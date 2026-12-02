// Types for scripts/db-read.mjs, a sibling declaration like tenancy-guard.d.mts:
// the script stays plain runnable .mjs and its test imports it with types.
import type { execFileSync } from "node:child_process";

export const KEYCHAIN_SERVICE: string;
export const ROLE: string;
export const DEFAULT_MAX_ROWS: number;
export const STATEMENT_TIMEOUT: string;
export const PRIVILEGE_CHECK_SQL: string;

export function parseArgs(argv: string[]): {
  sql: string | undefined;
  file: string | undefined;
  maxRows: number;
};
export function readConnectionString(run?: typeof execFileSync): string;
export function assertReadRoleUrl(url: string): void;
export function privilegeProblems(row: Record<string, unknown> | undefined): string[];
export function rawTimeTypes(base: { getTypeParser: (oid: number, format?: string) => unknown }): {
  getTypeParser: (oid: number, format?: string) => unknown;
};
export function runQuery(options: {
  sql: string;
  maxRows: number;
  connectionString: string;
  Client?: new (config: object) => unknown;
  out?: (s: string) => void;
  err?: (s: string) => void;
}): Promise<number>;
