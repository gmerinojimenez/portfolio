import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import {
  DynamoWeeklyStore,
  WEEKLY_PK,
  type WeeklySender,
} from './weekly-store';

class FakeClient implements WeeklySender {
  sent: unknown[] = [];
  constructor(private readonly reply: (command: unknown) => unknown) {}
  async send(command: unknown) {
    this.sent.push(command);
    return this.reply(command);
  }
}

const record = {
  week: '2026-W48',
  status: 'submitted' as const,
  batchId: 'b1',
  requestIds: ['r1'],
  skipped: 0,
  submittedAt: '2026-11-30T06:00:00.000Z',
};

describe('DynamoWeeklyStore', () => {
  it('reads every page of each day of the log', async () => {
    const client = new FakeClient((command) => {
      const input = (command as QueryCommand).input;
      if (
        input.ExpressionAttributeValues?.[':pk'] === 'log#2026-11-23' &&
        !input.ExclusiveStartKey
      ) {
        return { Items: [{ requestId: 'a' }], LastEvaluatedKey: { pk: 'x' } };
      }
      return { Items: [{ requestId: input.ExclusiveStartKey ? 'b' : 'c' }] };
    });
    const store = new DynamoWeeklyStore(client, 'table');
    const entries = await store.readLog(['2026-11-23', '2026-11-24']);
    expect(entries.map((e) => e.requestId)).toEqual(['a', 'b', 'c']);
    expect(client.sent).toHaveLength(3);
  });

  it('creates a week only once, with a conditional put', async () => {
    const conditional = Object.assign(new Error('exists'), {
      name: 'ConditionalCheckFailedException',
    });
    let calls = 0;
    const client = new FakeClient(() => {
      calls += 1;
      if (calls > 1) throw conditional;
      return {};
    });
    const store = new DynamoWeeklyStore(client, 'table');
    expect(await store.create(record)).toBe(true);
    expect(await store.create(record)).toBe(false);
    const put = client.sent[0] as PutCommand;
    expect(put.input).toMatchObject({
      Item: { pk: WEEKLY_PK, sk: '2026-W48', batchId: 'b1' },
      ConditionExpression: 'attribute_not_exists(pk)',
    });
  });

  it('lists submitted or unnotified weeks, without the keys', async () => {
    const client = new FakeClient(() => ({
      Items: [
        {
          pk: WEEKLY_PK,
          sk: '2026-W46',
          ...record,
          week: '2026-W46',
          status: 'collected',
          notifiedAt: 'x',
        },
        {
          pk: WEEKLY_PK,
          sk: '2026-W47',
          ...record,
          week: '2026-W47',
          status: 'collected',
        },
        { pk: WEEKLY_PK, sk: '2026-W48', ...record },
      ],
    }));
    const pending = await new DynamoWeeklyStore(client, 'table').listPending();
    expect(pending.map((r) => r.week)).toEqual(['2026-W47', '2026-W48']);
    expect(pending[0]).not.toHaveProperty('pk');
  });

  it('reads the newest week first', async () => {
    const client = new FakeClient(() => ({
      Items: [{ pk: WEEKLY_PK, sk: '2026-W48', ...record }],
    }));
    const latest = await new DynamoWeeklyStore(client, 'table').latest();
    expect(latest?.week).toBe('2026-W48');
    expect((client.sent[0] as QueryCommand).input).toMatchObject({
      ScanIndexForward: false,
      Limit: 1,
    });
  });

  it('saves the report with aliased reserved words', async () => {
    const client = new FakeClient(() => ({}));
    const report = { week: '2026-W48' } as never;
    await new DynamoWeeklyStore(client, 'table').saveReport('2026-W48', report);
    expect((client.sent[0] as UpdateCommand).input).toEqual({
      TableName: 'table',
      Key: { pk: WEEKLY_PK, sk: '2026-W48' },
      UpdateExpression: 'SET #status = :collected, #report = :report',
      ExpressionAttributeNames: { '#status': 'status', '#report': 'report' },
      ExpressionAttributeValues: {
        ':collected': 'collected',
        ':report': report,
      },
    });
  });

  it('marks the summary as sent, with its message id when there is one', async () => {
    const client = new FakeClient(() => ({}));
    const store = new DynamoWeeklyStore(client, 'table');
    await store.markSummarySent('2026-W48', 'at', 7);
    await store.markSummarySent('2026-W48', 'at');
    const [withId, withoutId] = client.sent as UpdateCommand[];
    expect(withId?.input).toMatchObject({
      UpdateExpression: 'SET summarySentAt = :at, summaryMessageId = :id',
      ExpressionAttributeValues: { ':at': 'at', ':id': 7 },
    });
    expect(withoutId?.input).toMatchObject({
      UpdateExpression: 'SET summarySentAt = :at',
      ExpressionAttributeValues: { ':at': 'at' },
    });
  });

  it('marks the week as notified', async () => {
    const client = new FakeClient(() => ({}));
    await new DynamoWeeklyStore(client, 'table').markNotified('2026-W48', 'at');
    expect((client.sent[0] as UpdateCommand).input).toMatchObject({
      Key: { pk: WEEKLY_PK, sk: '2026-W48' },
      UpdateExpression: 'SET notifiedAt = :at',
      ExpressionAttributeValues: { ':at': 'at' },
    });
  });
});
