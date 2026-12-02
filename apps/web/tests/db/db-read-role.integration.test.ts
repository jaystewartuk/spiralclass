import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { describeIntegration } from "../_setup/test-db";
import { PRIVILEGE_CHECK_SQL, ROLE, privilegeProblems, runQuery } from "../../scripts/db-read.mjs";

/**
 * The production read role, made for real in the migrated test database.
 *
 * tests/config/db-read.test.ts proves the wrapper's logic against a fake
 * client and the grants file against the schema's text. Neither proves what
 * Postgres does with them, which is the part production rests on: that the
 * grants file runs, that the role it makes passes the wrapper's own privilege
 * check, that a column it does not name is unreadable, that nothing can be
 * written, and that the check refuses the role once it is widened the way
 * Neon's console would widen it.
 */

const GRANTS = readFileSync(resolve(__dirname, "../../scripts/db-read-grants.sql"), "utf8");
const PASSWORD = randomBytes(18).toString("hex");

function roleUrl(): string {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.username = ROLE;
  url.password = PASSWORD;
  return url.toString();
}

const silent = { out: () => {}, err: () => {} };

async function read(sql: string): Promise<unknown[]> {
  let printed = "";
  await runQuery({
    sql,
    maxRows: 50,
    connectionString: roleUrl(),
    out: (s) => (printed += s),
    err: () => {},
  });
  return JSON.parse(printed) as unknown[];
}

describeIntegration("the db:read role, in Postgres", () => {
  let owner: Client;

  beforeAll(async () => {
    owner = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await owner.connect();
    await owner.query(`DROP OWNED BY ${ROLE}`).catch(() => {});
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await owner.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
    await owner.query(GRANTS);
  });

  afterAll(async () => {
    await owner.query(`DROP OWNED BY ${ROLE}`).catch(() => {});
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await owner.end();
  });

  it("passes the wrapper's own privilege check", async () => {
    const client = new Client({ connectionString: roleUrl() });
    await client.connect();
    const { rows } = await client.query(PRIVILEGE_CHECK_SQL);
    await client.end();
    expect(privilegeProblems(rows[0])).toEqual([]);
  });

  it("reads the columns it is granted", async () => {
    await expect(
      read(
        "select t.locale, t.target_language, li.summary from lesson_insights li join teachers t on t.id = li.teacher_id",
      ),
    ).resolves.toBeInstanceOf(Array);
  });

  it("prints a time the same whatever zone the machine is in", async () => {
    // The regression: in Mexico a stored 01:48 was printed as 07:48Z.
    const before = process.env.TZ;
    process.env.TZ = "America/Mexico_City";
    try {
      expect(new Date(2026, 10, 13).getTimezoneOffset()).toBe(360);
      await expect(
        read(
          "select timestamp '2026-11-13 01:48:28.575' as zoneless, date '2026-11-13' as day, timestamptz '2026-11-13 01:48:28.575+00' as zoned",
        ),
      ).resolves.toEqual([
        {
          zoneless: "2026-11-13 01:48:28.575",
          day: "2026-11-13",
          zoned: "2026-11-13T01:48:28.575Z",
        },
      ]);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it.each([
    ["a column it is not granted", "select email from teachers"],
    ["every column", "select * from students"],
    ["a class transcript", "select utterances from lesson_transcripts"],
    ["a table it is not granted at all", "select body from messages"],
  ])("cannot read %s", async (_label, sql) => {
    await expect(read(sql)).rejects.toThrow(/permission denied/);
  });

  it("cannot write, even outside the wrapper's transaction", async () => {
    const client = new Client({ connectionString: roleUrl() });
    await client.connect();
    try {
      // The role's default makes every transaction read-only; the grants
      // would refuse it anyway.
      await expect(client.query("update teachers set locale = 'en'")).rejects.toThrow(
        /read-only transaction|permission denied/,
      );
      await expect(client.query("set default_transaction_read_only = off")).resolves.toBeDefined();
      await expect(client.query("update teachers set locale = 'en'")).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await client.end();
    }
  });

  it("refuses a second statement smuggled after the first", async () => {
    await expect(read("select 1; commit; select 2")).rejects.toThrow(/multiple commands/);
  });

  it("refuses to run once the role can read everything", async () => {
    await owner.query(`GRANT pg_read_all_data TO ${ROLE}`);
    try {
      await expect(
        runQuery({ sql: "select 1", maxRows: 1, connectionString: roleUrl(), ...silent }),
      ).rejects.toThrow(/member of another role/);
    } finally {
      await owner.query(`REVOKE pg_read_all_data FROM ${ROLE}`);
    }
  });

  it("refuses to run once the role holds a whole table", async () => {
    await owner.query(`GRANT SELECT ON teachers TO ${ROLE}`);
    try {
      await expect(
        runQuery({ sql: "select 1", maxRows: 1, connectionString: roleUrl(), ...silent }),
      ).rejects.toThrow(/table-level grants/);
    } finally {
      await owner.query(`REVOKE SELECT ON teachers FROM ${ROLE}`);
    }
  });
});
