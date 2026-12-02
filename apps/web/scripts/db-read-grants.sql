-- The production read role a session queries through `pnpm db:read`.
-- See docs/development/production-evidence.md#the-database-pnpm-dbread.
--
-- The OPERATOR runs this, in the Neon SQL editor as the database owner. A
-- session never does: it has no credential that could.
--
-- Create the role HERE, in SQL, and never in Neon's console or API. A role
-- made there is put in `neon_superuser`, which can read every column of every
-- table, students' contact details and class transcripts included. A role made
-- by CREATE ROLE belongs to nothing. `pnpm db:read` refuses to run for a role
-- that belongs to any other role, so a console-made one is caught either way.
--
-- What it may read is a list of COLUMNS, not tables. A column not named below
-- is unreadable, and so is every table created after this ran: nothing grants
-- by default. The list is what a session needs to diagnose a teacher's report
-- (her language settings, her classes, what the AI wrote her), and it leaves
-- out what identifies or quotes a person: names, emails, phone numbers,
-- tokens, transcripts, notes, messages, and an insight's evidence, which
-- quotes the student. apps/web/tests/config/db-read-grants.test.ts holds the
-- list to the schema and to that rule.
--
-- To widen it, add the column here in a pull request, say in it why, and run
-- the one new GRANT after it merges.
--
-- First time only, with a password made by `openssl rand -hex 24` (Neon needs
-- one at least that strong). The same password goes into the Keychain entry;
-- the docs page above has both commands.
--
--   CREATE ROLE claude_ro LOGIN PASSWORD '<the generated password>';

-- Belt to the grants' braces: every transaction starts read-only, and nothing
-- runs, or sits open, long enough to load the database.
ALTER ROLE claude_ro SET default_transaction_read_only = on;
ALTER ROLE claude_ro SET statement_timeout = '15s';
ALTER ROLE claude_ro SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE claude_ro CONNECTION LIMIT 2;

-- Start from nothing, so re-running this after a column is removed from the
-- list takes it away.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM claude_ro;
GRANT USAGE ON SCHEMA public TO claude_ro;

GRANT SELECT (
  id, locale, locale_chosen_at, booking_page_locale, teaching_language,
  target_language, timezone, country, pricing_currency, platform_region,
  test_account, onboarding_complete_at, disabled_at, stripe_charges_enabled,
  stripe_payouts_enabled, created_at, updated_at
) ON teachers TO claude_ro;

GRANT SELECT (
  id, locale, locale_chosen_at, native_language, timezone, test_account,
  onboarding_complete_at, disabled_at, created_at
) ON students TO claude_ro;

GRANT SELECT (
  teacher_id, student_id, currency, archived_at, share_progress,
  insights_consent_at, captions_consent_at, created_at
) ON teacher_students TO claude_ro;

GRANT SELECT (
  id, teacher_id, student_id, package_id, scheduled_start, scheduled_end,
  status, completed_at, created_at, teacher_language_override,
  student_language_override
) ON bookings TO claude_ro;

GRANT SELECT (
  id, booking_id, teacher_id, category, skill, summary, source, confirmed_at,
  dismissed_at, created_at, updated_at
) ON lesson_insights TO claude_ro;

GRANT SELECT (
  id, booking_id, teacher_id, language, provider, created_at, updated_at
) ON lesson_transcripts TO claude_ro;
