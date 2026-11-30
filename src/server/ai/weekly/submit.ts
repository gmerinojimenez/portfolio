/**
 * Monday job (S12): sends last week's questions to the Message Batches API.
 * Idempotent per week. A week with nothing to classify gets its report right
 * away, and the collect job notifies it.
 */
import { planBatch } from './classify';
import type { BatchClient } from './batch-client';
import { buildReport } from './report';
import { parseWeekKey, previousWeek } from './week';
import type { WeeklyStore } from './weekly-store';

export interface SubmitDeps {
  store: WeeklyStore;
  batch: BatchClient;
  now: Date;
  /** Manual runs: analyse this week (`2026-W48`) instead of the last one. */
  week?: string;
}

export type SubmitResult =
  | { week: string; action: 'exists' }
  | { week: string; action: 'empty'; questions: number }
  | {
      week: string;
      action: 'submitted';
      batchId: string;
      requests: number;
      skipped: number;
    };

/** Lambda event: `{"week": "2026-W48"}` on manual runs; anything else (the cron) is none. */
export function weekFromEvent(event: unknown): string | undefined {
  if (typeof event !== 'object' || event === null) return undefined;
  const week = (event as { week?: unknown }).week;
  return typeof week === 'string' && week ? week : undefined;
}

export async function submitWeek(deps: SubmitDeps): Promise<SubmitResult> {
  const { store, batch, now } = deps;
  const week = deps.week ? parseWeekKey(deps.week) : previousWeek(now);
  if (await store.get(week.key)) return { week: week.key, action: 'exists' };

  const entries = await store.readLog(week.days);
  const plan = planBatch(entries);
  const base = {
    week: week.key,
    requestIds: plan.requestIds,
    skipped: plan.skipped,
    submittedAt: now.toISOString(),
  };

  if (plan.requests.length === 0) {
    const report = buildReport({
      week: week.key,
      entries,
      classified: [],
      batchCostMicroUsd: 0,
      incomplete: false,
      now,
    });
    await store.create({ ...base, status: 'collected', report });
    return { week: week.key, action: 'empty', questions: entries.length };
  }

  const { id } = await batch.create(plan.requests);
  let created: boolean;
  try {
    created = await store.create({ ...base, status: 'submitted', batchId: id });
  } catch (error) {
    // Without a record nobody would collect (or retry) this batch: drop it,
    // so a manual rerun for the week starts clean.
    await batch.cancel(id).catch(() => undefined);
    throw error;
  }
  if (!created) {
    // Another run won the race: drop this batch rather than pay twice.
    await batch.cancel(id);
    return { week: week.key, action: 'exists' };
  }
  return {
    week: week.key,
    action: 'submitted',
    batchId: id,
    requests: plan.requests.length,
    skipped: plan.skipped,
  };
}
