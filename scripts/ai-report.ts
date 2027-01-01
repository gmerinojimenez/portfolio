/**
 * Prints the weekly question report (S12) in Markdown, with the literal
 * questions joined from the question log. Needs an AWS session:
 * `aws login --profile gmj`.
 *
 *   pnpm ai:report                   the latest week
 *   pnpm ai:report --week 2026-W48   a given week
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { renderReportMarkdown } from '../src/server/ai/weekly/render';
import { parseWeekKey } from '../src/server/ai/weekly/week';
import { DynamoWeeklyStore } from '../src/server/ai/weekly/weekly-store';
import { findAiTable, region } from './lib/ai-table';

function weekArg(argv: string[]): string | undefined {
  const i = argv.indexOf('--week');
  if (i === -1) return undefined;
  const week = argv[i + 1] ?? '';
  parseWeekKey(week); // throws on a malformed week
  return week;
}

async function main(): Promise<void> {
  const week = weekArg(process.argv.slice(2));
  const client = new DynamoDBClient({ region });
  const store = new DynamoWeeklyStore(
    DynamoDBDocumentClient.from(client),
    await findAiTable(client),
  );
  const record = week ? await store.get(week) : await store.latest();
  if (!record) {
    console.log(week ? `No report for ${week}.` : 'No weekly reports yet.');
    return;
  }
  if (!record.report) {
    console.log(
      `${record.week}: the batch is still running (${record.batchId}).`,
    );
    return;
  }
  const entries = await store.readLog(parseWeekKey(record.week).days);
  console.log(
    renderReportMarkdown(
      record.report,
      new Map(entries.map((e) => [e.requestId, e])),
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
