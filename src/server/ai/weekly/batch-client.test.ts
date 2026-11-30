import { describe, expect, it } from 'vitest';
import { AnthropicBatchClient } from './batch-client';

type Batches = ConstructorParameters<typeof AnthropicBatchClient>[1];

const raw = [
  {
    custom_id: 'q0',
    result: {
      type: 'succeeded',
      message: {
        content: [
          { type: 'text', text: '{"topic":' },
          { type: 'thinking', thinking: 'ignored' },
          { type: 'text', text: '"ai"}' },
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: null,
          cache_creation_input_tokens: 2,
        },
      },
    },
  },
  {
    custom_id: 'q1',
    result: {
      type: 'errored',
      error: {
        type: 'error',
        request_id: null,
        error: { type: 'invalid_request_error', message: 'bad effort' },
      },
    },
  },
  { custom_id: 'q2', result: { type: 'expired' } },
];

function fakeBatches(): Batches {
  return {
    results: async () =>
      (async function* () {
        yield* raw;
      })(),
  } as unknown as Batches;
}

describe('AnthropicBatchClient', () => {
  it('maps every result type', async () => {
    const items = await new AnthropicBatchClient('k', fakeBatches()).results(
      'b1',
    );
    expect(items).toEqual([
      {
        customId: 'q0',
        type: 'succeeded',
        text: '{"topic":"ai"}',
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 2,
        },
      },
      {
        customId: 'q1',
        type: 'errored',
        error: 'invalid_request_error: bad effort',
      },
      { customId: 'q2', type: 'expired' },
    ]);
  });
});
