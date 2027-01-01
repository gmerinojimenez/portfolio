/** Reading SST secrets and environment variables in the AI Lambdas. */
import { Resource } from 'sst';

export function secret(name: string): string {
  const linked = (Resource as unknown as Record<string, { value?: string }>)[
    name
  ];
  if (!linked?.value) throw new Error(`Secret ${name} is not linked or empty`);
  return linked.value;
}

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
