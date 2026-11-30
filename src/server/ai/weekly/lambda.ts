/**
 * Lambda entry points of the weekly analysis (S12), run by two crons (see
 * infra/ai-weekly.ts). They wire the real dependencies into submit.ts and
 * collect.ts.
 *
 * Environment: AI_TABLE_NAME, AI_WEEKLY_TELEGRAM (full | summary).
 * Secrets (SST links): AnthropicApiKey; collect also TelegramBotToken and
 * TelegramChatId.
 *
 * Manual run for a given week: invoke with {"week": "2026-W48"} (submit).
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { required, secret } from '../env';
import { AnthropicBatchClient } from './batch-client';
import { collectPending } from './collect';
import { submitWeek } from './submit';
import {
  TELEGRAM_MODES,
  TelegramNotifier,
  type TelegramMode,
} from './telegram';
import { DynamoWeeklyStore } from './weekly-store';

function createStore(): DynamoWeeklyStore {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    // Optional fields (batchId, nullable report fields) may be undefined.
    marshallOptions: { removeUndefinedValues: true },
  });
  return new DynamoWeeklyStore(client, required('AI_TABLE_NAME'));
}

function telegramMode(): TelegramMode {
  const mode = (process.env.AI_WEEKLY_TELEGRAM ?? 'summary') as TelegramMode;
  if (!TELEGRAM_MODES.includes(mode)) {
    throw new Error(
      `AI_WEEKLY_TELEGRAM must be one of ${TELEGRAM_MODES.join(', ')}`,
    );
  }
  return mode;
}

export async function submitHandler(event: unknown): Promise<unknown> {
  const week =
    typeof event === 'object' && event !== null && 'week' in event
      ? String((event as { week: unknown }).week)
      : undefined;
  const result = await submitWeek({
    store: createStore(),
    batch: new AnthropicBatchClient(secret('AnthropicApiKey')),
    now: new Date(),
    ...(week ? { week } : {}),
  });
  console.log(JSON.stringify(result));
  return result;
}

export async function collectHandler(): Promise<unknown> {
  const results = await collectPending({
    store: createStore(),
    batch: new AnthropicBatchClient(secret('AnthropicApiKey')),
    notifier: new TelegramNotifier({
      botToken: secret('TelegramBotToken'),
      chatId: secret('TelegramChatId'),
      mode: telegramMode(),
    }),
    now: new Date(),
  });
  console.log(JSON.stringify(results));
  return results;
}
