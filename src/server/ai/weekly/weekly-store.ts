/**
 * Storage for the weekly analysis (S12), in the AI table of S09:
 *
 *   log#2026-11-23   / <iso>#<id>   question log, read by day (written by S09)
 *   weekly           / 2026-W48     one record per week, no TTL
 *
 * MemoryWeeklyStore is the fake for tests.
 */
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { QuestionLogEntry } from '../store';
import type { WeeklyReport } from './report';

export const WEEKLY_PK = 'weekly';

export interface WeeklyRecord {
  week: string;
  status: 'submitted' | 'collected';
  /** Absent when there was nothing to classify. */
  batchId?: string;
  /** Request ids sent to the batch; `custom_id` `q<i>` is index i. */
  requestIds: string[];
  /** Classifiable questions left out by the cap. */
  skipped: number;
  submittedAt: string;
  report?: WeeklyReport;
  /** The Telegram summary went out; a retry only sends the attachment. */
  summarySentAt?: string;
  summaryMessageId?: number;
  /** Every part for the mode went out: nothing left to do. */
  notifiedAt?: string;
}

export interface WeeklyStore {
  /** Every log entry of these days (`YYYY-MM-DD`). */
  readLog(days: string[]): Promise<QuestionLogEntry[]>;
  get(week: string): Promise<WeeklyRecord | null>;
  /** Writes the record unless the week exists; returns whether it wrote. */
  create(record: WeeklyRecord): Promise<boolean>;
  /** Submitted, or collected but not notified yet. */
  listPending(): Promise<WeeklyRecord[]>;
  /** Newest week first. */
  latest(): Promise<WeeklyRecord | null>;
  saveReport(week: string, report: WeeklyReport): Promise<void>;
  markSummarySent(week: string, at: string, messageId?: number): Promise<void>;
  markNotified(week: string, at: string): Promise<void>;
}

type Command = QueryCommand | GetCommand | PutCommand | UpdateCommand;

/** The subset of DynamoDBDocumentClient used here (easy to fake). */
export interface WeeklySender {
  send(command: Command): Promise<unknown>;
}

const isConditionalFailure = (error: unknown): boolean =>
  error instanceof Error && error.name === 'ConditionalCheckFailedException';

function toRecord(item: Record<string, unknown>): WeeklyRecord {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { pk, sk, ...rest } = item;
  return rest as unknown as WeeklyRecord;
}

const isPending = (r: WeeklyRecord): boolean =>
  r.status === 'submitted' || !r.notifiedAt;

export class DynamoWeeklyStore implements WeeklyStore {
  constructor(
    private readonly client: WeeklySender,
    private readonly tableName: string,
  ) {}

  private async queryAll(
    pk: string,
    extra: Partial<QueryCommand['input']> = {},
  ): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = (await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': pk },
          ExclusiveStartKey: start,
          ...extra,
        }),
      )) as {
        Items?: Record<string, unknown>[];
        LastEvaluatedKey?: Record<string, unknown>;
      };
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  async readLog(days: string[]): Promise<QuestionLogEntry[]> {
    const entries: QuestionLogEntry[] = [];
    for (const day of days) {
      const items = await this.queryAll(`log#${day}`);
      entries.push(...(items as unknown as QuestionLogEntry[]));
    }
    return entries;
  }

  async get(week: string): Promise<WeeklyRecord | null> {
    const result = (await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: WEEKLY_PK, sk: week },
      }),
    )) as { Item?: Record<string, unknown> };
    return result.Item ? toRecord(result.Item) : null;
  }

  async create(record: WeeklyRecord): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: { pk: WEEKLY_PK, sk: record.week, ...record },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return true;
    } catch (error) {
      if (isConditionalFailure(error)) return false;
      throw error;
    }
  }

  async listPending(): Promise<WeeklyRecord[]> {
    // Few records (one per week), so filtering in code is enough.
    return (await this.queryAll(WEEKLY_PK)).map(toRecord).filter(isPending);
  }

  async latest(): Promise<WeeklyRecord | null> {
    const result = (await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': WEEKLY_PK },
        ScanIndexForward: false,
        Limit: 1,
      }),
    )) as { Items?: Record<string, unknown>[] };
    const item = result.Items?.[0];
    return item ? toRecord(item) : null;
  }

  async saveReport(week: string, report: WeeklyReport): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk: WEEKLY_PK, sk: week },
        UpdateExpression: 'SET #status = :collected, #report = :report',
        ExpressionAttributeNames: { '#status': 'status', '#report': 'report' },
        ExpressionAttributeValues: {
          ':collected': 'collected',
          ':report': report,
        },
      }),
    );
  }

  async markSummarySent(
    week: string,
    at: string,
    messageId?: number,
  ): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk: WEEKLY_PK, sk: week },
        UpdateExpression:
          messageId === undefined
            ? 'SET summarySentAt = :at'
            : 'SET summarySentAt = :at, summaryMessageId = :id',
        ExpressionAttributeValues: {
          ':at': at,
          ...(messageId === undefined ? {} : { ':id': messageId }),
        },
      }),
    );
  }

  async markNotified(week: string, at: string): Promise<void> {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { pk: WEEKLY_PK, sk: week },
        UpdateExpression: 'SET notifiedAt = :at',
        ExpressionAttributeValues: { ':at': at },
      }),
    );
  }
}

/** In-memory store with the same behaviour, for tests and local runs. */
export class MemoryWeeklyStore implements WeeklyStore {
  readonly records = new Map<string, WeeklyRecord>();
  constructor(public log: QuestionLogEntry[] = []) {}

  async readLog(days: string[]): Promise<QuestionLogEntry[]> {
    return this.log.filter((e) => days.includes(e.at.slice(0, 10)));
  }
  async get(week: string): Promise<WeeklyRecord | null> {
    return structuredClone(this.records.get(week) ?? null);
  }
  async create(record: WeeklyRecord): Promise<boolean> {
    if (this.records.has(record.week)) return false;
    this.records.set(record.week, structuredClone(record));
    return true;
  }
  async listPending(): Promise<WeeklyRecord[]> {
    return [...this.records.values()]
      .filter(isPending)
      .map((r) => structuredClone(r));
  }
  async latest(): Promise<WeeklyRecord | null> {
    const weeks = [...this.records.keys()].sort();
    return this.get(weeks.at(-1) ?? '');
  }
  async saveReport(week: string, report: WeeklyReport): Promise<void> {
    const record = this.records.get(week);
    if (record) Object.assign(record, { status: 'collected', report });
  }
  async markSummarySent(
    week: string,
    at: string,
    messageId?: number,
  ): Promise<void> {
    const record = this.records.get(week);
    if (!record) return;
    record.summarySentAt = at;
    if (messageId !== undefined) record.summaryMessageId = messageId;
  }
  async markNotified(week: string, at: string): Promise<void> {
    const record = this.records.get(week);
    if (record) record.notifiedAt = at;
  }
}
