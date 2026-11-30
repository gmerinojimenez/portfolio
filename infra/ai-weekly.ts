import type { AiConfig } from './ai-config';

/**
 * Weekly analysis of the AI question log (S12): two crons in the project
 * Region that classify last week's questions with the Message Batches API
 * and send the report to an internal Telegram chat.
 *
 *   AiWeeklySubmit    Mondays 06:00 UTC: sends the batch.
 *   AiWeeklyCollect   hourly on Mondays and Tuesdays: collects finished
 *                     batches, stores the report and notifies Telegram.
 *
 * Set the Telegram secrets once per stage before deploying:
 *   pnpm exec sst secret set TelegramBotToken <token> --stage <stage>
 *   pnpm exec sst secret set TelegramChatId <chat id> --stage <stage>
 */
export function createWeekly(
  config: AiConfig,
  ai: { table: sst.aws.Dynamo; anthropicApiKey: sst.Secret },
) {
  const telegramBotToken = new sst.Secret('TelegramBotToken');
  const telegramChatId = new sst.Secret('TelegramChatId');

  const common = {
    runtime: 'nodejs24.x' as const,
    architecture: 'arm64' as const,
    memory: '256 MB' as const,
    timeout: '5 minutes' as const,
    logging: { retention: '1 month' as const },
    environment: {
      AI_TABLE_NAME: ai.table.name,
      AI_WEEKLY_TELEGRAM: config.weeklyTelegram,
    },
  };

  const submit = new sst.aws.CronV2('AiWeeklySubmit', {
    schedule: 'cron(0 6 ? * MON *)',
    // The next run (or the collect job) is the retry.
    retries: 0,
    function: {
      ...common,
      handler: 'src/server/ai/weekly/lambda.submitHandler',
      // Only the secret is linked: linking the table would grant dynamodb:*.
      link: [ai.anthropicApiKey],
      permissions: [
        {
          actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:PutItem'],
          resources: [ai.table.arn],
        },
      ],
    },
  });

  const collect = new sst.aws.CronV2('AiWeeklyCollect', {
    schedule: 'cron(0 * ? * MON-TUE *)',
    retries: 0,
    function: {
      ...common,
      handler: 'src/server/ai/weekly/lambda.collectHandler',
      link: [ai.anthropicApiKey, telegramBotToken, telegramChatId],
      permissions: [
        {
          actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
          resources: [ai.table.arn],
        },
      ],
    },
  });

  return { submit, collect };
}
