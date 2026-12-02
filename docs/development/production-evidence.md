# Reading production

Where a session reads what production is doing: errors, usage and logs. Read
the live system before naming a cause. A cause inferred from code is a
hypothesis, and the report should say which of the two it is.

| Question                         | Where                        | Filter that matters                         |
| -------------------------------- | ---------------------------- | ------------------------------------------- |
| What is failing, and since when? | Sentry                       | `environment:production`, then `surface`    |
| Is anyone real using it?         | PostHog                      | person property `is_test_account` not true  |
| What did the server log?         | Cloud Logging, service `web` | `jsonPayload.level`, `jsonPayload.surface`  |
| Does every public page answer?   | `pnpm local synthetic`       | none; it probes production's public surface |
| What is in the database?         | `pnpm db:read`               | the columns the read role is granted        |

The repository is public, so this page names tools and filters, never project,
organisation or account identifiers. Ask the operator for those.

## How a session gets access

- **Sentry and PostHog** are read through their MCP connectors when the operator
  has connected them to the session. PostHog's organisation can hold more than
  one project, so check which project is active before you trust a number. With
  no connector, say so and ask; do not estimate.
- **Cloud Logging** is read with `gcloud`. Reading (`logging read`, `describe`,
  `list`) is allowed in a session; writing is denied (CLAUDE.md). If the
  credentials have expired, `gcloud` says `invalid_grant`. Report that, because
  re-authenticating is the operator's step.
- **The production database** is read through `pnpm db:read`, and only
  that way (below). Every other credential for it is the operator's, and none
  is in a session's environment.

## Errors: Sentry

Error tracking is Sentry's job, not PostHog's ([analytics.md](analytics.md)).

- Filter on **`environment:production`**. The value comes from `APP_URL` on the
  server and from the hostname in the browser
  (`apps/web/src/lib/sentry-environment.ts`), so local and preview errors do not
  mix in.
- Then narrow by **`surface`**. Every `logger({ surface })` call in
  `apps/web/src/lib/logger.ts` sends its base fields to Sentry as tags, so
  `surface:stripe-webhook` gives one subsystem's errors.
- Known noise is dropped before it is sent (`apps/web/src/lib/sentry-noise-filters.ts`).
  An error you expected and cannot find may have been filtered there.

## Usage: PostHog

> [!WARNING]
> Without a test-account filter, the operator's own test traffic reads as real
> teachers and students. Add the filter to every usage figure.

- Filter on the person property **`is_test_account`**. The server sets it when
  it identifies a user (`apps/web/src/lib/analytics/posthog.ts`) and the browser
  sets it on every signed-in page (`apps/web/src/components/posthog-identify.tsx`).
- Filter it as **is not `true`**, never as equal to `false`. Most persons never
  signed in (anonymous visitors to the public funnel) and have no value, and
  `= false` drops them all. In SQL:

  ```sql
  coalesce(toString(person.properties.is_test_account), '') != 'true'
  ```

- **Do not rely on PostHog's own "filter out internal and test users" switch.**
  It is configured in the PostHog project, not in this repository. Nothing here
  checks what it matches, and it does not have to key on `is_test_account`.
  Add the property filter yourself, even with the switch on.
- Events recorded before an account was marked are not rewritten, so a count
  over older events can still include its traffic. Check a surprising figure
  against the person list.
- Production reports `$web_vitals` too, so page speed is read here as well.

The database has its own definition of a test account, used by every figure the
admin console shows: `apps/web/src/lib/marketing/test-accounts.ts`. What it
covers and does not cover yet is in
[admin-portal.md](../features/admin-portal.md#test-accounts).

## Logs: Cloud Logging

Production runs on Cloud Run as the service `web` in `us-east4`. The app logs one
JSON object per line through `apps/web/src/lib/logger.ts`, and Cloud Logging
parses each line into `jsonPayload`:

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND resource.labels.service_name="web"
   AND jsonPayload.level="error"' \
  --freshness=1h --limit=50 \
  --format='value(timestamp,jsonPayload.surface,jsonPayload.msg)'
```

- Filter on **`jsonPayload.level`**, not on `severity`. The logger writes no
  `severity` field, so Cloud Logging sets one from the stream: `console.warn` and
  `console.error` both arrive on stderr, so warnings show as errors there.
- Narrow with **`jsonPayload.surface="<surface>"`**, the same value Sentry tags.
  `jsonPayload.correlationId` follows one request or webhook event where the
  caller set it.
- Logs also show what Sentry does not: info lines, cold starts, and a process
  that stopped answering without throwing.

## The database: `pnpm db:read`

A teacher's report usually turns on what her row says, which no log records.
`pnpm db:read` runs one read-only statement against production as `claude_ro`,
a role that can read a list of columns and nothing else:

```bash
pnpm db:read "select locale, locale_chosen_at, target_language from teachers where not test_account"
pnpm db:read --file query.sql --max-rows 50
```

It prints the rows as JSON. A time ending in `Z` is UTC. A time with no zone is
printed as stored, and the app stores UTC, so search the logs for it as UTC.
What it refuses, and why, is at the top of
`apps/web/scripts/db-read.mjs`: it runs only as that role, only after checking
the role cannot write or belong to another role, one statement at a time,
inside a read-only transaction it rolls back.

**What the role can read** is `apps/web/scripts/db-read-grants.sql`: language
and locale settings, ids, dates and statuses of teachers, students, pairings and
classes, and what the AI wrote a teacher (an insight's summary, not the
evidence that quotes the student). It cannot read names, emails, phone numbers,
tokens, transcripts, notes or messages. Whatever a session reads goes through
the model provider's API, so that boundary is deliberate, and
`apps/web/tests/config/db-read.test.ts` fails a grant that crosses it. A column
the session needs is added in a pull request that says why.

**The credential** is a connection string in the operator's macOS Keychain,
under the entry `spiralclass-db-read`. The script reads it and never prints it,
and the Bash guard blocks every other way a session could read it
(`.claude/hooks/guard-bash.sh`). It is in no file, no environment and no CI
secret.

### Setting it up (operator, once)

1. In the Neon SQL editor, as the owner, create the role with a generated
   password (`openssl rand -hex 24`). Create it **in SQL**: a role made in
   Neon's console joins `neon_superuser`, which reads every column, and the
   script refuses to run as one.

   ```sql
   CREATE ROLE claude_ro LOGIN PASSWORD '<generated>';
   ```

2. Run all of `apps/web/scripts/db-read-grants.sql` there.
3. Store the direct (not pooled) connection string in the Keychain:

   ```bash
   security add-generic-password -a "$USER" -s spiralclass-db-read -w \
     'postgresql://claude_ro:<generated>@<direct host>/<database>?sslmode=require'
   ```

4. `pnpm db:read "select count(*) from teachers"` answers with one row.

After a grants change merges, run the new `GRANT` line, or the whole file again.
To withdraw access, `DROP ROLE claude_ro;` in Neon and
`security delete-generic-password -s spiralclass-db-read`.

## After a deploy

[workflow.md](workflow.md#6-promote--it-happens-by-itself-and-you-approve-it) asks for about
fifteen minutes of watching after a deploy. That means: the probes passed (the
deploy runs them last), Sentry shows no new `environment:production` issue, and
the server log shows no new `jsonPayload.level="error"` surface.
