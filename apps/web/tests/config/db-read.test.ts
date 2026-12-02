import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_MAX_ROWS,
  KEYCHAIN_SERVICE,
  PRIVILEGE_CHECK_SQL,
  ROLE,
  STATEMENT_TIMEOUT,
  assertReadRoleUrl,
  parseArgs,
  privilegeProblems,
  rawTimeTypes,
  readConnectionString,
  runQuery,
} from "../../scripts/db-read.mjs";

/**
 * `pnpm db:read` and the role it reads through (docs/development/
 * production-evidence.md). Two halves: the wrapper refuses anything but a
 * read-only role and one read-only statement, and the grants file stays a list
 * of columns that exist and that identify nobody. Neither half can be proved
 * against production from here; both are proved against what decides them.
 */

const WEB_ROOT = process.cwd();
const GRANTS = readFileSync(join(WEB_ROOT, "scripts", "db-read-grants.sql"), "utf8");
const SCHEMA = readFileSync(join(WEB_ROOT, "prisma", "schema.prisma"), "utf8");
const DOC = readFileSync(
  resolve(WEB_ROOT, "..", "..", "docs", "development", "production-evidence.md"),
  "utf8",
);

const URL_OK = `postgresql://${ROLE}:password@db.example.test/app?sslmode=require`;

const CLEAN_ROLE = {
  role: ROLE,
  superuser: false,
  create_role: false,
  create_db: false,
  bypass_rls: false,
  member_of: 0,
  table_grants: 0,
  column_write_grants: 0,
  owned_relations: 0,
};

/** A pg.Client stand-in that records every query it is sent. */
function fakeClient(opts: { check?: object; rows?: object[]; failOn?: string } = {}) {
  const sent: unknown[] = [];
  const Client = vi.fn(function (this: Record<string, unknown>) {
    this.connect = async () => {};
    this.end = async () => {};
    this.query = async (q: string | { text: string }) => {
      sent.push(q);
      const text = typeof q === "string" ? q : q.text;
      if (opts.failOn && text === opts.failOn) throw new Error("boom");
      if (text === PRIVILEGE_CHECK_SQL) return { rows: [opts.check ?? CLEAN_ROLE] };
      if (typeof q === "object") return { rows: opts.rows ?? [] };
      return { rows: [] };
    };
  });
  return { Client, sent };
}

describe("parseArgs", () => {
  it("takes one quoted query, or a file, and a row cap", () => {
    expect(parseArgs(["select 1"])).toEqual({
      sql: "select 1",
      file: undefined,
      maxRows: DEFAULT_MAX_ROWS,
    });
    expect(parseArgs(["--", "--file", "q.sql", "--max-rows", "5"])).toEqual({
      sql: undefined,
      file: "q.sql",
      maxRows: 5,
    });
  });

  it("refuses an unquoted query, both sources, and a bad cap", () => {
    expect(() => parseArgs(["select", "1"])).toThrow(/ONE argument/);
    expect(() => parseArgs(["select 1", "--file", "q.sql"])).toThrow(/not both/);
    expect(() => parseArgs(["select 1", "--max-rows", "0"])).toThrow(/positive/);
    expect(() => parseArgs(["--write"])).toThrow(/unknown option/);
  });
});

describe("the credential", () => {
  it("is read from the Keychain entry, and nowhere else", () => {
    const run = vi.fn(() => `${URL_OK}\n`);
    expect(readConnectionString(run as never)).toBe(URL_OK);
    expect(run).toHaveBeenCalledWith(
      "security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"],
      expect.objectContaining({ stdio: ["ignore", "pipe", "ignore"] }),
    );
  });

  it("names the missing entry and where to make it", () => {
    const run = vi.fn(() => {
      throw new Error("not found");
    });
    expect(() => readConnectionString(run as never)).toThrow(
      /spiralclass-db-read.*production-evidence\.md/,
    );
  });

  it("refuses any user but the read role, without echoing the string", () => {
    expect(() => assertReadRoleUrl(URL_OK)).not.toThrow();
    for (const url of [
      "postgresql://neondb_owner:password@db.example.test/app",
      "mysql://claude_ro:password@db.example.test/app",
      "password",
    ]) {
      let message = "";
      try {
        assertReadRoleUrl(url);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, url).not.toBe("");
      expect(message).not.toContain("password");
    }
  });
});

describe("privilegeProblems", () => {
  it("passes a role that can only read columns", () => {
    expect(privilegeProblems(CLEAN_ROLE)).toEqual([]);
  });

  it.each([
    ["superuser", { superuser: true }],
    ["made in Neon's console (a member of neon_superuser)", { member_of: 1 }],
    ["granted a whole table", { table_grants: 1 }],
    ["able to write a column", { column_write_grants: 2 }],
    ["owning a table", { owned_relations: 1 }],
    ["able to create roles", { create_role: true }],
    ["another user", { role: "neondb_owner" }],
  ])("refuses a role %s", (_label, change) => {
    expect(privilegeProblems({ ...CLEAN_ROLE, ...change })).not.toEqual([]);
  });

  it("refuses when the role cannot be found", () => {
    expect(privilegeProblems(undefined)).not.toEqual([]);
  });
});

describe("rawTimeTypes", () => {
  const base = { getTypeParser: vi.fn(() => () => "parsed by pg") };
  const parse = (oid: number, value: string) =>
    (rawTimeTypes(base).getTypeParser(oid, "text") as (v: string) => unknown)(value);

  it("leaves a value that has no time zone exactly as stored", () => {
    expect(parse(1114, "2026-11-13 01:48:28.575")).toBe("2026-11-13 01:48:28.575");
    expect(parse(1082, "2026-11-13")).toBe("2026-11-13");
  });

  it("leaves every other type to pg, timestamptz included", () => {
    expect(parse(1184, "2026-11-13 01:48:28+00")).toBe("parsed by pg");
    expect(base.getTypeParser).toHaveBeenCalledWith(1184, "text");
  });
});

describe("runQuery", () => {
  it("checks the role, then runs ONE statement read-only, and rolls back", async () => {
    const { Client, sent } = fakeClient({ rows: [{ locale: "es" }] });
    const out = vi.fn();
    const count = await runQuery({
      sql: "select locale from teachers",
      maxRows: 10,
      connectionString: URL_OK,
      Client: Client as never,
      out,
      err: vi.fn(),
    });
    expect(count).toBe(1);
    expect(sent).toEqual([
      PRIVILEGE_CHECK_SQL,
      "BEGIN READ ONLY",
      `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`,
      // The extended protocol is what refuses `select 1; commit; ...`.
      { text: "select locale from teachers", queryMode: "extended" },
      "ROLLBACK",
    ]);
    expect(JSON.parse(out.mock.calls[0][0])).toEqual([{ locale: "es" }]);
  });

  it("never sends the query when the role can do more than read", async () => {
    const { Client, sent } = fakeClient({ check: { ...CLEAN_ROLE, member_of: 1 } });
    await expect(
      runQuery({
        sql: "select 1",
        maxRows: 10,
        connectionString: URL_OK,
        Client: Client as never,
        out: vi.fn(),
        err: vi.fn(),
      }),
    ).rejects.toThrow(/not read-only/);
    expect(sent).toEqual([PRIVILEGE_CHECK_SQL]);
  });

  it("rolls back when the statement fails", async () => {
    const { Client, sent } = fakeClient({ failOn: "select broken" });
    await expect(
      runQuery({
        sql: "select broken",
        maxRows: 10,
        connectionString: URL_OK,
        Client: Client as never,
        out: vi.fn(),
        err: vi.fn(),
      }),
    ).rejects.toThrow("boom");
    expect(sent.at(-1)).toBe("ROLLBACK");
  });

  it("prints at most maxRows rows and says how many there were", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ i }));
    const { Client } = fakeClient({ rows });
    const out = vi.fn();
    const err = vi.fn();
    await runQuery({
      sql: "select i",
      maxRows: 2,
      connectionString: URL_OK,
      Client: Client as never,
      out,
      err,
    });
    expect(JSON.parse(out.mock.calls[0][0])).toHaveLength(2);
    expect(err.mock.calls[0][0]).toMatch(/5 rows; showing the first 2/);
  });
});

// ── The grants file ─────────────────────────────────────────────────────────

/** table name → the column names its Prisma model maps to. */
function schemaColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const [, body] of SCHEMA.matchAll(/^model \w+ \{\n([\s\S]*?)^\}/gm)) {
    const table = body.match(/@@map\("([^"]+)"\)/)?.[1];
    if (!table) continue;
    const columns = new Set<string>();
    for (const line of body.split("\n")) {
      const field = line.match(/^\s+(\w+)\s+\S/)?.[1];
      if (!field) continue;
      columns.add(line.match(/@map\("([^"]+)"\)/)?.[1] ?? field);
    }
    tables.set(table, columns);
  }
  return tables;
}

const statements = GRANTS.split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .split(";")
  .map((s) => s.replace(/\s+/g, " ").trim())
  .filter(Boolean);

const columnGrants = statements.flatMap((s) => {
  const m = s.match(/^GRANT SELECT \(([^)]+)\) ON (\w+) TO (\w+)$/);
  return m ? [{ table: m[2], role: m[3], columns: m[1].split(",").map((c) => c.trim()) }] : [];
});

// A column whose value identifies, reaches or quotes a person, or holds a
// secret. A grant of one is a decision to make in the open, by changing this
// list in the same pull request — not something to slip into the grants.
const NEVER_GRANTED =
  /(^|_)(email|phone|name|token|secret|password|hash|utterances|transcript|evidence|suggestion|body|bio|headline|interests|goals|note|notes|path|address|iban|account_id|auth_user_id|custom_instructions|ip)($|_)/;

describe("db-read-grants.sql", () => {
  it("is written for the role the wrapper connects as", () => {
    expect(GRANTS).toContain(`CREATE ROLE ${ROLE} LOGIN`);
    expect(columnGrants.length).toBeGreaterThan(0);
    for (const g of columnGrants) expect(g.role).toBe(ROLE);
  });

  it("grants nothing but column-level SELECT and the schema's USAGE", () => {
    const grants = statements.filter((s) => /^GRANT\b/.test(s));
    const other = grants.filter(
      (s) =>
        !/^GRANT SELECT \([^)]+\) ON \w+ TO \w+$/.test(s) &&
        s !== `GRANT USAGE ON SCHEMA public TO ${ROLE}`,
    );
    expect(other).toEqual([]);
    expect(GRANTS).not.toMatch(/\bGRANT\s+(ALL|INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
    expect(GRANTS).not.toMatch(/ALTER DEFAULT PRIVILEGES/i);
  });

  it("makes every session read-only and time-boxed at the role", () => {
    expect(statements).toContain(`ALTER ROLE ${ROLE} SET default_transaction_read_only = on`);
    expect(statements.some((s) => s.startsWith(`ALTER ROLE ${ROLE} SET statement_timeout`))).toBe(
      true,
    );
  });

  it("names only columns the schema has", () => {
    const tables = schemaColumns();
    for (const { table, columns } of columnGrants) {
      const known = tables.get(table);
      expect(known, `no model maps to table ${table}`).toBeDefined();
      for (const column of columns) expect(known!.has(column), `${table}.${column}`).toBe(true);
    }
  });

  it("grants no column that identifies, reaches or quotes a person", () => {
    const granted = columnGrants.flatMap(({ table, columns }) =>
      columns.map((c) => `${table}.${c}`),
    );
    expect(granted.filter((tc) => NEVER_GRANTED.test(tc.split(".")[1]))).toEqual([]);
  });

  it("is what the docs page tells the operator to run", () => {
    expect(DOC).toContain("apps/web/scripts/db-read-grants.sql");
    expect(DOC).toContain(KEYCHAIN_SERVICE);
    expect(DOC).toContain("pnpm db:read");
  });
});
