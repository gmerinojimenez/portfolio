/**
 * Hourly job on Mondays and Tuesdays (S12): collects finished batches,
 * stores the report and sends it to Telegram. Anything that fails is retried
 * on the next run; one week's failure does not block another's.
 */
import { batchCostMicroUsd, emptyUsage, type TokenUsage } from '../pricing';
import type { QuestionLogEntry } from '../store';
import type { BatchClient } from './batch-client';
import {
  parseClassification,
  requestIndex,
  type ClassifiedQuestion,
} from './classify';
import { renderReportMarkdown, renderTelegramSummary } from './render';
import { buildReport } from './report';
import type { Notifier } from './telegram';
import { parseWeekKey } from './week';
import type { WeeklyRecord, WeeklyStore } from './weekly-store';

/** Batches expire after 24 h; past this, cancel and report what there is. */
export const MAX_BATCH_AGE_MS = 30 * 3_600_000;

export interface CollectDeps {
  store: WeeklyStore;
  batch: BatchClient;
  notifier: Notifier;
  now: Date;
}

export type CollectAction =
  'waiting' | 'cancelled' | 'notified' | 'collected_not_notified' | 'error';

export interface CollectResult {
  week: string;
  action: CollectAction;
  error?: string;
}

function addUsage(total: TokenUsage, usage: TokenUsage): void {
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.cacheReadInputTokens += usage.cacheReadInputTokens;
  total.cacheCreationInputTokens += usage.cacheCreationInputTokens;
}

export const reportFileName = (week: string): string => `report-${week}.md`;

async function collectBatch(
  deps: CollectDeps,
  record: WeeklyRecord,
  entries: QuestionLogEntry[],
): Promise<'waiting' | 'cancelled' | 'collected'> {
  const { batch, store, now } = deps;
  const batchId = record.batchId!;
  const status = await batch.status(batchId);
  if (status !== 'ended') {
    const age = now.getTime() - new Date(record.submittedAt).getTime();
    if (age > MAX_BATCH_AGE_MS && status === 'in_progress') {
      await batch.cancel(batchId);
      return 'cancelled';
    }
    return 'waiting';
  }

  const classified: ClassifiedQuestion[] = [];
  const usage = emptyUsage();
  let incomplete = false;
  const errors: string[] = [];
  for (const item of await batch.results(batchId)) {
    if (item.type === 'errored') {
      errors.push(item.error);
      continue;
    }
    if (item.type !== 'succeeded') {
      incomplete = true;
      continue;
    }
    addUsage(usage, item.usage);
    const index = requestIndex(item.customId);
    const requestId = index === null ? undefined : record.requestIds[index];
    const classification = parseClassification(item.text);
    if (requestId && classification) {
      classified.push({ requestId, ...classification });
    }
  }

  if (errors.length) {
    // A rejected request shape errors every item: make that visible.
    console.error(
      JSON.stringify({
        week: record.week,
        batchId,
        errored: errors.length,
        firstError: errors[0],
      }),
    );
  }

  const report = buildReport({
    week: record.week,
    entries,
    classified,
    batchCostMicroUsd: batchCostMicroUsd(usage),
    incomplete,
    errored: errors.length,
    now,
  });
  await store.saveReport(record.week, report);
  record.report = report;
  record.status = 'collected';
  return 'collected';
}

/**
 * Sends what is still missing: the summary once, then (in `full` mode) the
 * attachment, so a failed attachment does not repeat the summary.
 */
async function notify(
  deps: CollectDeps,
  record: WeeklyRecord,
  entries: QuestionLogEntry[],
): Promise<void> {
  const { notifier, store, now } = deps;
  const report = record.report!;
  let messageId = record.summaryMessageId;
  if (!record.summarySentAt) {
    ({ messageId } = await notifier.sendSummary(renderTelegramSummary(report)));
    await store.markSummarySent(record.week, now.toISOString(), messageId);
  }
  if (!notifier.sendsAttachment) return;
  const markdown = renderReportMarkdown(
    report,
    new Map(entries.map((e) => [e.requestId, e])),
  );
  await notifier.sendAttachment(
    { fileName: reportFileName(record.week), markdown },
    messageId,
  );
}

async function collectWeek(
  deps: CollectDeps,
  record: WeeklyRecord,
): Promise<CollectAction> {
  const entries = await deps.store.readLog(parseWeekKey(record.week).days);

  if (record.status === 'submitted') {
    const step = await collectBatch(deps, record, entries);
    if (step !== 'collected') return step;
  }
  if (!record.report) return 'waiting';

  try {
    await notify(deps, record, entries);
  } catch (error) {
    console.error(
      JSON.stringify({
        week: record.week,
        notify: 'failed',
        error: String(error),
      }),
    );
    return 'collected_not_notified';
  }
  await deps.store.markNotified(record.week, deps.now.toISOString());
  return 'notified';
}

export async function collectPending(
  deps: CollectDeps,
): Promise<CollectResult[]> {
  const results: CollectResult[] = [];
  for (const record of await deps.store.listPending()) {
    try {
      results.push({
        week: record.week,
        action: await collectWeek(deps, record),
      });
    } catch (error) {
      results.push({
        week: record.week,
        action: 'error',
        error: String(error),
      });
    }
  }
  return results;
}
