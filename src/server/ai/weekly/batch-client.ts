/**
 * The Message Batches API behind a small seam (S12), so submit/collect can
 * be tested with a fake.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { TokenUsage } from '../pricing';
import type { BatchRequest } from './classify';

export type BatchStatus = 'in_progress' | 'canceling' | 'ended';

export type BatchItemResult =
  | { customId: string; type: 'succeeded'; text: string; usage: TokenUsage }
  | { customId: string; type: 'errored'; error: string }
  | { customId: string; type: 'canceled' | 'expired' };

export interface BatchClient {
  create(requests: BatchRequest[]): Promise<{ id: string }>;
  status(id: string): Promise<BatchStatus>;
  results(id: string): Promise<BatchItemResult[]>;
  cancel(id: string): Promise<void>;
}

type Batches = Pick<
  Anthropic['messages']['batches'],
  'create' | 'retrieve' | 'results' | 'cancel'
>;

export class AnthropicBatchClient implements BatchClient {
  private readonly batches: Batches;

  /** `batches` is for tests; by default it is the SDK's. */
  constructor(apiKey: string, batches?: Batches) {
    this.batches =
      batches ??
      new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 }).messages
        .batches;
  }

  async create(requests: BatchRequest[]): Promise<{ id: string }> {
    const batch = await this.batches.create({ requests });
    return { id: batch.id };
  }

  async status(id: string): Promise<BatchStatus> {
    return (await this.batches.retrieve(id)).processing_status;
  }

  async results(id: string): Promise<BatchItemResult[]> {
    const items: BatchItemResult[] = [];
    for await (const item of await this.batches.results(id)) {
      const { custom_id: customId, result } = item;
      if (result.type === 'errored') {
        const { type, message } = result.error.error;
        items.push({ customId, type: 'errored', error: `${type}: ${message}` });
        continue;
      }
      if (result.type !== 'succeeded') {
        items.push({ customId, type: result.type });
        continue;
      }
      const { message } = result;
      const text = message.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      items.push({
        customId,
        type: 'succeeded',
        text,
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          cacheReadInputTokens: message.usage.cache_read_input_tokens ?? 0,
          cacheCreationInputTokens:
            message.usage.cache_creation_input_tokens ?? 0,
        },
      });
    }
    return items;
  }

  async cancel(id: string): Promise<void> {
    await this.batches.cancel(id);
  }
}
