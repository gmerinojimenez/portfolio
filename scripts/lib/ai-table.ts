/**
 * Finds the production AI table (S09) for the local AI scripts. Needs an AWS
 * session: `aws login --profile gmj`.
 */
import { DynamoDBClient, ListTablesCommand } from '@aws-sdk/client-dynamodb';

export const TABLE_PREFIX = 'portfolio-production-AiTable';
export const region = process.env.PORTFOLIO_AWS_REGION ?? 'eu-north-1';

export async function findAiTable(client: DynamoDBClient): Promise<string> {
  const { TableNames = [] } = await client.send(new ListTablesCommand({}));
  const table = TableNames.find((name) => name.startsWith(TABLE_PREFIX));
  if (!table)
    throw new Error(`No DynamoDB table starting with ${TABLE_PREFIX}`);
  return table;
}
