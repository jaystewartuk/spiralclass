#!/usr/bin/env node
// `pnpm db:read "<one SELECT>"` — read production through the narrow role
// scripts/db-read-grants.sql makes, and through nothing else.
//
// WHY. A teacher's report could not be diagnosed without the operator running
// a query and pasting the answer back: the logs said WHEN focus areas were
// written, never what her row said. This lets a session read the few columns
// that answer that kind of question, and no others. The rules it keeps, and
// why each one is here rather than trusted to the database alone:
//
//   * The credential is the macOS Keychain entry `spiralclass-db-read`, read
//     here and never printed. It is not in the repository, an env file, or the
//     session's environment, and the Bash guard blocks reading the entry any
//     other way (.claude/hooks/guard-bash.sh).
//   * It refuses to run unless the role it connected as can only read: not a
//     superuser, a member of no other role (Neon's console puts the roles it
//     makes in `neon_superuser`, which reads everything), granted nothing but
//     column-level SELECT, owning nothing. The grants are the protection; this
//     check is what notices when the Keychain holds the wrong credential.
//   * One statement, in a READ ONLY transaction that is rolled back, under a
//     statement timeout. The extended protocol refuses a second statement, so
//     `select 1; commit; ...` cannot step outside the transaction.
//   * At most --max-rows rows are printed (default 200).
//   * A date or a timestamp without a time zone is printed as Postgres stores
//     it. See rawTimeTypes below for the wrong answer this prevents.
//
// Types: db-read.d.mts. Tests: tests/config/db-read.test.ts.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const KEYCHAIN_SERVICE = "spiralclass-db-read";
export const ROLE = "claude_ro";
export const DEFAULT_MAX_ROWS = 200;
export const STATEMENT_TIMEOUT = "15s";

const USAGE = `usage: pnpm db:read "<one SQL statement>" [--max-rows N]
       pnpm db:read --file query.sql [--max-rows N]`;

/** @param {string[]} argv */
export function parseArgs(argv) {
  let sql;
  let file;
  let maxRows = DEFAULT_MAX_ROWS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--file") file = argv[++i];
    else if (arg === "--max-rows") maxRows = Number(argv[++i]);
    else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else if (sql === undefined) sql = arg;
    else throw new Error(`pass the query as ONE argument (quote it)\n${USAGE}`);
  }
  if (file !== undefined && sql !== undefined)
    throw new Error(`a query or --file, not both\n${USAGE}`);
  if (!Number.isInteger(maxRows) || maxRows < 1)
    throw new Error(`--max-rows takes a positive whole number`);
  return { sql, file, maxRows };
}

/**
 * The Keychain entry's connection string. Never logged: an error names the
 * entry, not its contents.
 * @param {typeof execFileSync} run
 */
export function readConnectionString(run = execFileSync) {
  try {
    return String(
      run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
  } catch {
    throw new Error(
      `no Keychain entry "${KEYCHAIN_SERVICE}". The operator creates it: ` +
        `docs/development/production-evidence.md#the-database-pnpm-dbread`,
    );
  }
}

/**
 * Refuses a connection string for any user but the read role, before a
 * connection is made. Errors never echo the string.
 * @param {string} url
 */
export function assertReadRoleUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`the Keychain entry "${KEYCHAIN_SERVICE}" is not a postgres:// URL`);
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    throw new Error(`the Keychain entry "${KEYCHAIN_SERVICE}" is not a postgres:// URL`);
  }
  if (decodeURIComponent(parsed.username) !== ROLE) {
    throw new Error(
      `the Keychain entry "${KEYCHAIN_SERVICE}" is for a user other than ${ROLE}; ` +
        `it must hold the read role's credential and no other`,
    );
  }
}

// One row describing what the connected role can do. Every count must be zero
// and every flag false for privilegeProblems() to pass.
export const PRIVILEGE_CHECK_SQL = `
select
  r.rolname as role,
  r.rolsuper as superuser,
  r.rolcreaterole as create_role,
  r.rolcreatedb as create_db,
  r.rolbypassrls as bypass_rls,
  (select count(*) from pg_auth_members m where m.member = r.oid)::int as member_of,
  (select count(*) from information_schema.table_privileges
     where grantee in (current_user, 'PUBLIC') and table_schema = 'public')::int as table_grants,
  (select count(*) from information_schema.column_privileges
     where grantee = current_user and privilege_type <> 'SELECT')::int as column_write_grants,
  (select count(*) from pg_class c where c.relowner = r.oid)::int as owned_relations
from pg_roles r
where r.rolname = current_user`;

/**
 * Pure: what is wrong with the role, given PRIVILEGE_CHECK_SQL's row.
 * `table_grants` counts table-level grants of any kind, SELECT included: the
 * role reads columns, so a table-level SELECT is a widening too.
 * @param {Record<string, unknown> | undefined} row
 */
export function privilegeProblems(row) {
  if (!row) return ["the connected role was not found in pg_roles"];
  const problems = [];
  if (row.role !== ROLE) problems.push(`connected as ${String(row.role)}, not ${ROLE}`);
  if (row.superuser) problems.push("the role is a superuser");
  if (row.create_role) problems.push("the role can create roles");
  if (row.create_db) problems.push("the role can create databases");
  if (row.bypass_rls) problems.push("the role bypasses row security");
  if (Number(row.member_of) > 0)
    problems.push("the role is a member of another role (made in Neon's console?)");
  if (Number(row.table_grants) > 0)
    problems.push("the role holds table-level grants; it should hold column-level SELECT only");
  if (Number(row.column_write_grants) > 0) problems.push("the role can write a column");
  if (Number(row.owned_relations) > 0) problems.push("the role owns tables");
  return problems;
}

// date, date[], timestamp, timestamp[]: the types that carry no time zone.
const ZONELESS_OIDS = new Set([1082, 1182, 1114, 1115]);

/**
 * node-postgres turns these into a Date by assuming the MACHINE's time zone,
 * and JSON then prints that as UTC. On a laptop in Mexico a stored 01:48 came
 * out as 07:48Z, the logs were searched six hours late, and an ordinary click
 * was reported as a possible break-in. Prisma's columns hold UTC, but a query
 * can also return `x at time zone '...'`, so no zone is right for every value:
 * print the text as stored and add none.
 * @param {{ getTypeParser: (oid: number, format?: string) => unknown }} base
 */
export function rawTimeTypes(base) {
  return {
    /** @param {number} oid @param {string} [format] */
    getTypeParser: (oid, format) =>
      ZONELESS_OIDS.has(oid)
        ? (/** @type {string} */ value) => value
        : base.getTypeParser(oid, format),
  };
}

/**
 * @param {{ sql: string, maxRows: number, connectionString: string,
 *   Client?: new (config: object) => any, out?: (s: string) => void,
 *   err?: (s: string) => void }} options
 */
export async function runQuery({ sql, maxRows, connectionString, Client, out, err }) {
  const write = out ?? ((s) => process.stdout.write(s));
  const note = err ?? ((s) => process.stderr.write(s));
  const pg = (await import("pg")).default;
  const PgClient = Client ?? pg.Client;
  const client = new PgClient({
    connectionString,
    application_name: "spiralclass-db-read",
    types: rawTimeTypes(pg.types),
  });
  await client.connect();
  try {
    const check = await client.query(PRIVILEGE_CHECK_SQL);
    const problems = privilegeProblems(check.rows[0]);
    if (problems.length) {
      throw new Error(
        `refusing to query: the role is not read-only.\n  - ${problems.join("\n  - ")}\n` +
          `Re-create it with apps/web/scripts/db-read-grants.sql.`,
      );
    }
    await client.query("BEGIN READ ONLY");
    try {
      await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
      const result = await client.query({ text: sql, queryMode: "extended" });
      const rows = result.rows ?? [];
      write(`${JSON.stringify(rows.slice(0, maxRows), null, 2)}\n`);
      note(
        rows.length > maxRows
          ? `${rows.length} rows; showing the first ${maxRows} (--max-rows)\n`
          : `${rows.length} row${rows.length === 1 ? "" : "s"}\n`,
      );
      return rows.length;
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const { sql: inline, file, maxRows } = parseArgs(process.argv.slice(2));
  const sql = file !== undefined ? readFileSync(file, "utf8") : inline;
  if (!sql || !sql.trim()) throw new Error(USAGE);
  const connectionString = readConnectionString();
  assertReadRoleUrl(connectionString);
  try {
    await runQuery({ sql, maxRows, connectionString });
  } catch (error) {
    // A driver error names the statement's problem, never the credential, but
    // strip it anyway: this output goes straight into a session's context.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.split(connectionString).join("<redacted>"));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`db:read: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
