/** Fixtures shared by the weekly analysis tests (S12). */
import type { QuestionLogEntry } from '../store';
import type { BatchClient, BatchItemResult, BatchStatus } from './batch-client';
import type { BatchRequest, Classification } from './classify';
import type { Notifier, ReportAttachment } from './telegram';

let counter = 0;

export function entry(
  overrides: Partial<QuestionLogEntry> = {},
): QuestionLogEntry {
  counter += 1;
  return {
    requestId: `req-${counter}`,
    at: '2026-11-24T10:00:00.000Z',
    locale: 'es',
    mode: 'chat',
    question: `Pregunta ${counter}`,
    turn: 1,
    answer: 'Respuesta',
    sources: [],
    outcome: 'answered',
    model: 'claude-haiku-5-5',
    inputTokens: 100,
    outputTokens: 50,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costMicroUsd: 200,
    latencyMs: 900,
    ...overrides,
  };
}

export const classification = (
  overrides: Partial<Classification> = {},
): Classification => ({
  topic: 'experience',
  answered: 'yes',
  missingContent: null,
  summary: '¿Dónde ha trabajado?',
  ...overrides,
});

export class FakeBatchClient implements BatchClient {
  created: BatchRequest[][] = [];
  cancelled: string[] = [];
  statusValue: BatchStatus = 'ended';
  items: BatchItemResult[] = [];

  async create(requests: BatchRequest[]) {
    this.created.push(requests);
    return { id: `batch-${this.created.length}` };
  }
  async status() {
    return this.statusValue;
  }
  async results() {
    return this.items;
  }
  async cancel(id: string) {
    this.cancelled.push(id);
  }
}

export class FakeNotifier implements Notifier {
  summaries: string[] = [];
  attachments: { attachment: ReportAttachment; replyTo?: number }[] = [];
  failSummary = false;
  failAttachment = false;
  constructor(public sendsAttachment = true) {}

  async sendSummary(html: string) {
    if (this.failSummary) throw new Error('telegram down');
    this.summaries.push(html);
    return { messageId: 7 };
  }
  async sendAttachment(attachment: ReportAttachment, replyTo?: number) {
    if (this.failAttachment) throw new Error('telegram down');
    this.attachments.push({ attachment, replyTo });
  }
}

export const usage = {
  inputTokens: 1000,
  outputTokens: 100,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};
