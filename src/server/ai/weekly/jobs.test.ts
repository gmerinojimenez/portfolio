import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});
import { collectPending, MAX_BATCH_AGE_MS } from './collect';
import { submitWeek, weekFromEvent } from './submit';
import { TelegramNotifier } from './telegram';
import {
  FakeBatchClient,
  FakeNotifier,
  classification,
  entry,
  usage,
} from './test-helpers';
import { MemoryWeeklyStore } from './weekly-store';

const MONDAY = new Date('2026-11-30T06:00:00Z');

function lastWeekLog() {
  const chat = entry({ at: '2026-11-24T10:00:00.000Z' });
  const refused = entry({ at: '2026-11-25T10:00:00.000Z', outcome: 'refusal' });
  const offTopic = entry({
    at: '2026-11-26T10:00:00.000Z',
    outcome: 'off_topic',
  });
  const offer = entry({
    at: '2026-11-26T11:00:00.000Z',
    mode: 'offer',
    company: 'acme',
  });
  const thisWeek = entry({ at: '2026-11-30T05:00:00.000Z' });
  return { chat, refused, all: [chat, refused, offTopic, offer, thisWeek] };
}

describe('submitWeek', () => {
  it('sends only last week’s classifiable chat questions and records the batch', async () => {
    const { chat, refused, all } = lastWeekLog();
    const store = new MemoryWeeklyStore(all);
    const batch = new FakeBatchClient();
    const result = await submitWeek({ store, batch, now: MONDAY });
    expect(result).toEqual({
      week: '2026-W48',
      action: 'submitted',
      batchId: 'batch-1',
      requests: 2,
      skipped: 0,
    });
    expect(batch.created[0]?.map((r) => r.custom_id)).toEqual(['q0', 'q1']);
    expect(await store.get('2026-W48')).toMatchObject({
      status: 'submitted',
      batchId: 'batch-1',
      requestIds: [chat.requestId, refused.requestId],
      submittedAt: MONDAY.toISOString(),
    });
  });

  it('respects the cap', async () => {
    const log = Array.from({ length: 502 }, () => entry());
    const batch = new FakeBatchClient();
    const result = await submitWeek({
      store: new MemoryWeeklyStore(log),
      batch,
      now: MONDAY,
    });
    expect(result).toMatchObject({ requests: 500, skipped: 2 });
    expect(batch.created[0]).toHaveLength(500);
  });

  it('is idempotent for a week that already exists', async () => {
    const store = new MemoryWeeklyStore(lastWeekLog().all);
    const batch = new FakeBatchClient();
    await submitWeek({ store, batch, now: MONDAY });
    expect(await submitWeek({ store, batch, now: MONDAY })).toEqual({
      week: '2026-W48',
      action: 'exists',
    });
    expect(batch.created).toHaveLength(1);
  });

  it('cancels its batch if another run recorded the week first', async () => {
    const store = new MemoryWeeklyStore(lastWeekLog().all);
    const batch = new FakeBatchClient();
    store.get = async () => null; // the race: both runs see no record
    await submitWeek({ store, batch, now: MONDAY });
    expect(await submitWeek({ store, batch, now: MONDAY })).toMatchObject({
      action: 'exists',
    });
    expect(batch.cancelled).toEqual(['batch-2']);
  });

  it('cancels its batch and fails if the record cannot be written', async () => {
    const store = new MemoryWeeklyStore(lastWeekLog().all);
    const batch = new FakeBatchClient();
    store.create = async () => {
      throw new Error('ProvisionedThroughputExceededException');
    };
    await expect(submitWeek({ store, batch, now: MONDAY })).rejects.toThrow(
      'ProvisionedThroughputExceededException',
    );
    expect(batch.cancelled).toEqual(['batch-1']);
  });

  it('reads the week only from a manual event', () => {
    expect(weekFromEvent({ week: '2026-W48' })).toBe('2026-W48');
    expect(weekFromEvent({ week: null })).toBeUndefined();
    expect(weekFromEvent({ week: '' })).toBeUndefined();
    expect(weekFromEvent({ 'detail-type': 'Scheduled Event' })).toBeUndefined();
    expect(weekFromEvent(undefined)).toBeUndefined();
  });

  it('reports an empty week without creating a batch', async () => {
    const store = new MemoryWeeklyStore([entry({ outcome: 'off_topic' })]);
    const batch = new FakeBatchClient();
    expect(await submitWeek({ store, batch, now: MONDAY })).toEqual({
      week: '2026-W48',
      action: 'empty',
      questions: 1,
    });
    expect(batch.created).toHaveLength(0);
    const record = await store.get('2026-W48');
    expect(record?.status).toBe('collected');
    expect(record?.report?.totals.questions).toBe(1);
    expect(record?.notifiedAt).toBeUndefined();
  });

  it('analyses a given week on manual runs', async () => {
    const store = new MemoryWeeklyStore([
      entry({ at: '2026-11-30T05:00:00.000Z' }),
    ]);
    const result = await submitWeek({
      store,
      batch: new FakeBatchClient(),
      now: MONDAY,
      week: '2026-W49',
    });
    expect(result).toMatchObject({
      week: '2026-W49',
      action: 'submitted',
      requests: 1,
    });
  });
});

async function submitted() {
  const log = lastWeekLog();
  const store = new MemoryWeeklyStore(log.all);
  const batch = new FakeBatchClient();
  await submitWeek({ store, batch, now: MONDAY });
  return { ...log, store, batch, notifier: new FakeNotifier() };
}

describe('collectPending', () => {
  it('waits while the batch runs', async () => {
    const { store, batch, notifier } = await submitted();
    batch.statusValue = 'in_progress';
    const now = new Date(MONDAY.getTime() + 3_600_000);
    expect(await collectPending({ store, batch, notifier, now })).toEqual([
      { week: '2026-W48', action: 'waiting' },
    ]);
    expect(notifier.summaries).toHaveLength(0);
    expect(batch.cancelled).toHaveLength(0);
  });

  it('stores the report and notifies when the batch ends', async () => {
    const { store, batch, notifier, refused } = await submitted();
    batch.items = [
      {
        customId: 'q0',
        type: 'succeeded',
        text: JSON.stringify(classification()),
        usage,
      },
      {
        customId: 'q1',
        type: 'succeeded',
        text: JSON.stringify(
          classification({
            answered: 'no',
            missingContent: 'Algo',
            summary: 'Resumen',
          }),
        ),
        usage,
      },
    ];
    const now = new Date(MONDAY.getTime() + 3_600_000);
    expect(await collectPending({ store, batch, notifier, now })).toEqual([
      { week: '2026-W48', action: 'notified' },
    ]);
    const record = await store.get('2026-W48');
    expect(record?.status).toBe('collected');
    expect(record?.notifiedAt).toBe(now.toISOString());
    expect(record?.report?.totals.classified).toBe(2);
    expect(record?.report?.batchCostMicroUsd).toBeGreaterThan(0);
    const [sent] = notifier.attachments;
    expect(sent?.attachment.fileName).toBe('report-2026-W48.md');
    expect(sent?.attachment.markdown).toContain(refused.question);
    expect(sent?.replyTo).toBe(7);
    expect(notifier.summaries[0]).not.toContain(refused.question);
    // The stored record holds no literal visitor text.
    const stored = JSON.stringify(record);
    for (const e of [refused, ...lastWeekLog().all]) {
      expect(stored).not.toContain(e.question);
    }
    expect(stored).not.toContain(refused.answer);
    // Nothing left to do on the next run.
    expect(await collectPending({ store, batch, notifier, now })).toEqual([]);
  });

  it('counts errored or invalid results as unclassified, and flags errors', async () => {
    const { store, batch, notifier } = await submitted();
    batch.items = [
      { customId: 'q0', type: 'succeeded', text: '{"topic":"cooking"}', usage },
      {
        customId: 'q1',
        type: 'errored',
        error: 'invalid_request_error: bad effort',
      },
    ];
    const errors: string[] = [];
    const spy = vi
      .spyOn(console, 'error')
      .mockImplementation((line: string) => void errors.push(line));
    await collectPending({ store, batch, notifier, now: MONDAY });
    spy.mockRestore();
    const report = (await store.get('2026-W48'))?.report;
    expect(report?.totals).toMatchObject({
      classified: 0,
      unclassified: 2,
      errored: 1,
    });
    expect(report?.incomplete).toBe(false);
    expect(notifier.summaries[0]).toContain('1 peticiones del batch fallaron');
    expect(errors.join()).toContain('bad effort');
  });

  it('retries the notification on the next run when Telegram fails', async () => {
    const { store, batch, notifier } = await submitted();
    notifier.failSummary = true;
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'collected_not_notified' }]);
    expect((await store.get('2026-W48'))?.notifiedAt).toBeUndefined();
    notifier.failSummary = false;
    batch.statusValue = 'in_progress'; // must not be asked again
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'notified' }]);
  });

  it('retries only the attachment when it fails, not the summary', async () => {
    const { store, batch, notifier } = await submitted();
    notifier.failAttachment = true;
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'collected_not_notified' }]);
    expect(await store.get('2026-W48')).toMatchObject({
      summarySentAt: MONDAY.toISOString(),
      summaryMessageId: 7,
    });
    notifier.failAttachment = false;
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'notified' }]);
    expect(notifier.summaries).toHaveLength(1);
    expect(notifier.attachments).toHaveLength(1);
    expect(notifier.attachments[0]?.replyTo).toBe(7);
  });

  it('sends no attachment in summary mode', async () => {
    const { store, batch } = await submitted();
    const notifier = new FakeNotifier(false);
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'notified' }]);
    expect(notifier.summaries).toHaveLength(1);
    expect(notifier.attachments).toHaveLength(0);
  });

  it('cancels a batch older than 30 h and reports what there is', async () => {
    const { store, batch, notifier } = await submitted();
    batch.statusValue = 'in_progress';
    const late = new Date(MONDAY.getTime() + MAX_BATCH_AGE_MS + 1);
    expect(await collectPending({ store, batch, notifier, now: late })).toEqual(
      [{ week: '2026-W48', action: 'cancelled' }],
    );
    expect(batch.cancelled).toEqual(['batch-1']);
    batch.statusValue = 'ended';
    batch.items = [
      {
        customId: 'q0',
        type: 'succeeded',
        text: JSON.stringify(classification()),
        usage,
      },
      { customId: 'q1', type: 'canceled' },
    ];
    await collectPending({ store, batch, notifier, now: late });
    expect((await store.get('2026-W48'))?.report?.incomplete).toBe(true);
    expect(notifier.summaries[0]).toContain('incompleto');
  });

  it('notifies an empty week without a batch', async () => {
    const store = new MemoryWeeklyStore([]);
    const batch = new FakeBatchClient();
    const notifier = new FakeNotifier();
    await submitWeek({ store, batch, now: MONDAY });
    expect(
      await collectPending({ store, batch, notifier, now: MONDAY }),
    ).toEqual([{ week: '2026-W48', action: 'notified' }]);
  });
});

type Call = { url: string; body: unknown };

function fakeFetch(fail?: string) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body });
    const ok = !fail || !url.endsWith(fail);
    return new Response(
      JSON.stringify(
        ok
          ? { ok: true, result: { message_id: 7 } }
          : { ok: false, description: 'Bad Request' },
      ),
      { status: ok ? 200 : 400 },
    );
  }) as unknown as typeof fetch;
  return { calls, fn };
}

const attachment = {
  fileName: 'report-2026-W48.md',
  markdown: '# Informe completo',
};

const notifier = (mode: 'full' | 'summary', fn: typeof fetch, botToken = 'T') =>
  new TelegramNotifier({ botToken, chatId: '1', mode, fetch: fn });

describe('TelegramNotifier', () => {
  it('sends the summary as HTML and returns its message id', async () => {
    const { calls, fn } = fakeFetch();
    const sent = await notifier('summary', fn).sendSummary('<b>Informe</b>');
    expect(sent).toEqual({ messageId: 7 });
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.telegram.org/botT/sendMessage',
    ]);
    expect(JSON.parse(calls[0]!.body as string)).toMatchObject({
      chat_id: '1',
      text: '<b>Informe</b>',
      parse_mode: 'HTML',
    });
  });

  it('only sends attachments in full mode', () => {
    const { fn } = fakeFetch();
    expect(notifier('full', fn).sendsAttachment).toBe(true);
    expect(notifier('summary', fn).sendsAttachment).toBe(false);
  });

  it('attaches the full report as a file, replying to the summary', async () => {
    const { calls, fn } = fakeFetch();
    await notifier('full', fn).sendAttachment(attachment, 7);
    expect(calls[0]!.url).toBe('https://api.telegram.org/botT/sendDocument');
    const form = calls[0]!.body as FormData;
    expect(JSON.parse(form.get('reply_parameters') as string)).toEqual({
      message_id: 7,
      allow_sending_without_reply: true,
    });
    const file = form.get('document') as File;
    expect(file.name).toBe('report-2026-W48.md');
    expect(await file.text()).toBe('# Informe completo');
  });

  it('fails when the attachment fails, without leaking the token', async () => {
    const { fn } = fakeFetch('sendDocument');
    const send = notifier('full', fn, 'SECRET').sendAttachment(attachment);
    await expect(send).rejects.toThrow(/sendDocument failed: 400 Bad Request/);
    await expect(send).rejects.not.toThrow(/SECRET/);
  });
});
