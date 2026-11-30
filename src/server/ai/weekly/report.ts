/**
 * The weekly report (S12), built in code from the question log and the
 * per-question classifications, so it is deterministic and testable.
 * It holds no literal question text: render.ts joins that from the log.
 */
import type { Outcome, QuestionLogEntry } from '../store';
import {
  isClassifiable,
  type Answered,
  type ClassifiedQuestion,
  type Topic,
} from './classify';

export interface Count<K extends string = string> {
  key: K;
  count: number;
}

export interface UnansweredQuestion {
  requestId: string;
  at: string;
  outcome: Outcome;
  /** Null when the question could not be classified. */
  topic: Topic | null;
  answered: Answered | null;
  summary: string | null;
  missingContent: string | null;
}

export interface WeeklyReport {
  week: string;
  generatedAt: string;
  /** True when the batch was cancelled or expired before finishing. */
  incomplete: boolean;
  totals: {
    questions: number;
    /** Questions with turn 1. */
    conversations: number;
    classifiable: number;
    classified: number;
    /** Classifiable but without a valid classification (cap, error, schema). */
    unclassified: number;
    /** Batch requests the API answered with an error. */
    errored: number;
    /** All unanswered questions; `unanswered` keeps at most UNANSWERED_MAX. */
    unanswered: number;
  };
  byLocale: Count[];
  byMode: Count[];
  byOutcome: Count[];
  /** Scope gate verdicts (S17), when it ran. */
  byGate: Count[];
  /** What visitors' questions cost: model + scope gate. */
  visitorCostMicroUsd: number;
  /** What this analysis cost (batch price). */
  batchCostMicroUsd: number;
  topics: Count<Topic>[];
  topSources: Count[];
  /** Job offer analyses per `?company=` (S11). */
  companies: Count[];
  /** The most recent unanswered questions, at most UNANSWERED_MAX. */
  unanswered: UnansweredQuestion[];
  /** Distinct `missingContent` sentences, most frequent first (capped). */
  missingContent: Count[];
}

export interface ReportInput {
  week: string;
  entries: QuestionLogEntry[];
  classified: ClassifiedQuestion[];
  batchCostMicroUsd: number;
  incomplete: boolean;
  /** Batch requests that came back errored. */
  errored?: number;
  now: Date;
}

const TOP_SOURCES = 10;
/**
 * Caps on what the stored report keeps, so the weekly record stays well below
 * DynamoDB's 400 KB item limit (with the per-field caps of classify.ts, about
 * 100 KB at most). The totals still count everything.
 */
export const UNANSWERED_MAX = 200;
export const MISSING_CONTENT_MAX = 100;

function tally<K extends string>(keys: Iterable<K>): Count<K>[] {
  const counts = new Map<K, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** Case- and punctuation-insensitive key, so near-identical sentences merge. */
const normalize = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function tallyMissing(sentences: string[]): Count[] {
  const groups = new Map<string, { text: string; count: number }>();
  for (const text of sentences) {
    const key = normalize(text);
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { text, count: 1 });
  }
  return [...groups.values()]
    .map(({ text, count }) => ({ key: text, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

const isUnanswered = (outcome: Outcome, answered: Answered | null): boolean =>
  answered === 'no' ||
  answered === 'partial' ||
  outcome === 'refusal' ||
  outcome === 'max_tokens';

export function buildReport(input: ReportInput): WeeklyReport {
  const entries = [...input.entries].sort((a, b) => a.at.localeCompare(b.at));
  const byId = new Map(input.classified.map((c) => [c.requestId, c]));
  const classifiable = entries.filter(isClassifiable);
  const classified = classifiable.filter((e) => byId.has(e.requestId));

  const unanswered: UnansweredQuestion[] = [];
  for (const entry of classifiable) {
    const c = byId.get(entry.requestId);
    if (!isUnanswered(entry.outcome, c?.answered ?? null)) continue;
    unanswered.push({
      requestId: entry.requestId,
      at: entry.at,
      outcome: entry.outcome,
      topic: c?.topic ?? null,
      answered: c?.answered ?? null,
      summary: c?.summary ?? null,
      missingContent: c?.missingContent ?? null,
    });
  }

  return {
    week: input.week,
    generatedAt: input.now.toISOString(),
    incomplete: input.incomplete,
    totals: {
      questions: entries.length,
      conversations: entries.filter((e) => e.turn === 1).length,
      classifiable: classifiable.length,
      classified: classified.length,
      unclassified: classifiable.length - classified.length,
      errored: input.errored ?? 0,
      unanswered: unanswered.length,
    },
    byLocale: tally(entries.map((e) => e.locale)),
    byMode: tally(entries.map((e) => e.mode ?? 'chat')),
    byOutcome: tally(entries.map((e) => e.outcome)),
    byGate: tally(entries.flatMap((e) => (e.gate ? [e.gate] : []))),
    visitorCostMicroUsd: entries.reduce(
      (sum, e) => sum + (e.costMicroUsd ?? 0) + (e.gateCostMicroUsd ?? 0),
      0,
    ),
    batchCostMicroUsd: input.batchCostMicroUsd,
    topics: tally(classified.map((e) => byId.get(e.requestId)!.topic)),
    topSources: tally(entries.flatMap((e) => e.sources)).slice(0, TOP_SOURCES),
    companies: tally(
      entries.flatMap((e) =>
        e.mode === 'offer' && e.company ? [e.company] : [],
      ),
    ),
    unanswered: unanswered.slice(-UNANSWERED_MAX),
    missingContent: tallyMissing(
      unanswered.flatMap((u) => (u.missingContent ? [u.missingContent] : [])),
    ).slice(0, MISSING_CONTENT_MAX),
  };
}
