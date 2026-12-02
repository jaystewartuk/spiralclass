#!/bin/bash
# PreToolUse(Bash) — the rules that must not depend on a model remembering them.
#
# WHY THIS EXISTS, GIVEN .claude/settings.json ALREADY HAS A DENY LIST.
# A permission rule matches a command PREFIX. That covers `pnpm promote` well,
# and covers the two shapes that actually matter here not at all:
#
#   SKIP_GATE=1 git push        an environment assignment in front of the command
#   git push --no-verify        a flag in the middle of one
#
# Both are the gate bypass CLAUDE.md forbids, and both are exactly what a model
# reaches for when a push looks stuck — which, on this machine, it usually is,
# because the gate queues on a lock shared with every other worktree. The cost of
# guessing wrong is red code leaving the machine and a pull request that cannot
# merge, so the rule is enforced here where the whole command line is visible.
#
# It also covers reads of the credential-bearing files, which the `Read` deny
# rules cannot: `cat config/env/production.local.env` is a Bash call, not a Read.
#
# CONTRACT. stdin is the hook payload as JSON. Exit 0 to allow, exit 2 to block
# with the reason on stderr. Anything else is treated as a non-blocking error, so
# every failure path below FAILS OPEN on purpose — a guard that breaks the
# session when `node` is briefly unavailable is a guard that gets removed.
set -uo pipefail

# Extract the command properly rather than grepping the raw payload: a session
# that runs `grep -rn "pnpm promote" docs/` is asking a question, not deploying,
# and a guard that cannot tell the difference trains people to work around it.
command_line="$(
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        process.stdout.write(JSON.parse(s).tool_input?.command ?? "");
      } catch {
        process.stdout.write("");
      }
    });
  ' 2>/dev/null
)" || exit 0

[[ -z "$command_line" ]] && exit 0

# ── The command, with heredoc BODIES removed ─────────────────────────────────
#
# A heredoc body is DATA the command writes, not command the shell runs, and
# the rules below could not tell the two apart. The first casualty was a commit
# message: `git commit -F - <<'MSG'` whose message explained a change to
# push-cloudrun-env.sh was blocked as a deploy of it. A guard that blocks
# writing ABOUT the deploy path is not stricter, it is wrong — and it teaches
# the reflex of working around the guard, which is the one habit this file
# exists to prevent.
#
# Stripping the body rather than loosening the match is the narrower fix: every
# rule below keeps matching its name ANYWHERE in the real command, so nothing
# that was blocked before stops being blocked. Only the prose goes.
#
# The line that OPENS the heredoc is kept — `git commit -F -` is a command, and
# a redirect on that line still deserves to be read.
strip_heredocs() {
  local line tag="" out=""
  while IFS= read -r line; do
    if [[ -n "$tag" ]]; then
      # A `<<-` heredoc allows leading tabs before the terminator.
      [[ "${line//[$'\t ']/}" == "$tag" ]] && tag=""
      continue
    fi
    if [[ "$line" =~ \<\<-?[[:space:]]*[\'\"]?([A-Za-z_][A-Za-z0-9_]*)[\'\"]? ]]; then
      tag="${BASH_REMATCH[1]}"
    fi
    out+="$line"$'\n'
  done <<< "$1"
  printf '%s' "$out"
}

command_only="$(strip_heredocs "$command_line")"

block() {
  echo "BLOCKED by .claude/hooks/guard-bash.sh: $1" >&2
  echo "" >&2
  echo "$2" >&2
  exit 2
}

# ── Credential-bearing files ─────────────────────────────────────────────────
# FIRST, and before the read-only exemption below. This check was written after
# it, and putting it second was a real hole for exactly as long as it took to
# run the hook against `cat config/env/production.local.env`: the exemption saw
# a `cat` and allowed it. Reading a secret IS a read, so an exemption for
# readers has to come after the rule about what may not be read.
if [[ "$command_line" =~ (config/env/[^[:space:]]*\.local\.env|/\.env($|[[:space:]])|[[:space:]]\.env($|[[:space:]])|terraform\.tfvars|backend\.hcl|apps/web/\.auth/) ]]; then
  block "That file holds real credentials or a real session." \
    "The committed, non-secret templates are the ones to read: apps/web/.env.example,
config/env/*.env, and the *.example files under infra/."
fi

# ── Keychain secrets ─────────────────────────────────────────────────────────
# Also before the read-only exemption, for the same reason. The production read
# role's connection string lives in the Keychain entry `spiralclass-db-read`,
# and `pnpm db:read` is the one way a session uses it: that wrapper checks the
# role can only read and never prints the string (docs/development/
# production-evidence.md). Printing a Keychain secret would put it in the
# session's context, so no command may: not the `security` subcommands that
# reveal one, and not anything that names the entry, which is how a script
# written to get around the first would have to find it. The `security` rule
# sits above the read-only exemption because `cat <(security ...)` starts with
# a `cat`; the name rule sits below it (search for KEYCHAIN_ENTRY), because
# `grep -rn` for the name reveals nothing. Both match outside heredoc bodies,
# so a commit message may still mention them.
keychain_block() {
  block "That reads a Keychain secret into the session." \
    "Query production through 'pnpm db:read', which uses the read role's credential without
showing it. Anything else in the Keychain is the operator's."
}
if [[ "$command_only" =~ (^|[[:space:]\&|\;\(\`])security[[:space:]]+(find-generic-password|find-internet-password|dump-keychain|export) ]]; then
  keychain_block
fi

# A command that only READS is never blocked for what it happens to CONTAIN.
# This is what keeps `grep -rn "pnpm promote" docs/` working — a session asking a
# question about the deploy path is not deploying, and a guard that cannot tell
# the difference is one people learn to work around.
if [[ "$command_line" =~ ^[[:space:]]*(grep|rg|ag|cat|head|tail|less|wc|find|ls|file|git[[:space:]]+grep)[[:space:]] ]]; then
  exit 0
fi

# KEYCHAIN_ENTRY — see "Keychain secrets" above.
if [[ "$command_only" == *spiralclass-db-read* ]]; then
  keychain_block
fi

# ── The gate bypasses ────────────────────────────────────────────────────────
if [[ "$command_line" == *SKIP_GATE* ]]; then
  block "SKIP_GATE bypasses the pre-push gate." \
    "Red code must not leave the machine. If the push looks stuck it is queuing on the
machine lock and says so — wait, or run 'pnpm gate:lock' to see who holds it. If the
gate is red, fix it and report what failed."
fi

if [[ "$command_line" =~ (git[[:space:]]+push|git[[:space:]]+commit).*(--no-verify|[[:space:]]-n[[:space:]]|[[:space:]]-n$) ]]; then
  block "--no-verify skips the hook that IS the gate (D-157)." \
    "The pre-push hook is what posts the 'local-gate' status branch protection requires.
A push without it leaves a pull request that cannot merge."
fi

if [[ "$command_line" =~ git[[:space:]]+push.*(--force([[:space:]]|=|$)|[[:space:]]-f([[:space:]]|$)) ]]; then
  block "A force-push rewrites a branch other sessions and the gate may be reading." \
    "Use '--force-with-lease' deliberately and with the operator's say-so, or rebase and
push normally."
fi

# ── The operator's decisions, not a session's ────────────────────────────────
# Merging is deliberately NOT here. `gh pr merge` is an `ask` rule at user
# level, the same in every repository the operator works in, so each merge is a
# prompt they answer. A deny or a block here would override that ask in this one
# repository — which is exactly the inconsistency it was removed to fix.
if [[ "$command_line" =~ (^|[[:space:]&|;])pnpm[[:space:]]+promote ]]; then
  block "Promoting is the operator's call, taken per change." \
    "A promote fast-forwards 'production' and starts a real deploy. Since D-199 a
merge does that by itself, behind the operator's approval on the deploy."
fi

# The third production target ([D-184]). `gcloud run deploy` and the two
# operator scripts in infra/gcp/ — the first ships an image to a live service,
# and the other two create identities or write the production secret. Read-only
# gcloud (describe, list, logging read) is deliberately NOT matched: measuring
# the target is how the decision behind it was taken.
if [[ "$command_only" == *cloudrun-deploy.sh* ]] ||
  [[ "$command_only" == *push-cloudrun-env.sh* ]] ||
  [[ "$command_only" == *setup-deploy-identity.sh* ]] ||
  [[ "$command_line" =~ (^|[[:space:]&|;])gcloud[[:space:]]+(run[[:space:]]+(deploy|services[[:space:]]+(replace|update|delete)|domain-mappings)|secrets[[:space:]]+(create|versions|delete)|iam[[:space:]]+service-accounts[[:space:]]+keys) ]]; then
  block "This deploys to, writes a secret for, or mints a key for the live Cloud Run target." \
    "It is the third production target ([D-184]) and the one built to take the domain.
Production only ever ships through 'pnpm promote', run by the operator, and the
infra/gcp/ scripts are the operator's own."
fi

# The database half of every deploy, on its own since the production targets
# were split ([D-184]). Matched on the name anywhere in the COMMAND,
# like the Cloud Run scripts: `bash -c` or a path prefix is a likelier way a session
# would reach it than a bare invocation.
#
# ⚠️ The original reason given for matching anywhere was that "nothing ordinary
# spells it". That turned out to be false — a commit message explaining a change
# to one of these scripts spells it, and was blocked as a deploy. Hence
# `$command_only`: the name still matches anywhere a command could run, and no
# longer matches inside a heredoc body. See strip_heredocs above.
if [[ "$command_only" == *database-deploy.sh* ]]; then
  block "This checkpoints and migrates a live, shared database." \
    "It is the first job of every production deploy, and run by hand it skips the promote gate.
Production only ever migrates through 'pnpm promote', run by the operator."
fi

if [[ "$command_line" == *migrate:prod* ]] || [[ "$command_line" == *migrate:preview* ]]; then
  block "This runs migrations against a shared database." \
    "Production migrations run inside the deploy, behind a Neon checkpoint (D-178).
Locally, use 'pnpm --filter spiralclass-web prisma:migrate'."
fi

if [[ "$command_line" =~ (^|[[:space:]&|;])infisical([[:space:]]|$) ]] || [[ "$command_line" == *infra/infisical/run.sh* ]]; then
  block "Infisical hands out real credentials for a live environment." \
    "Local work runs from config/env/*.env and needs none of them."
fi

# ── The shared stash stack ───────────────────────────────────────────────────
# Several worktrees share one stash stack, so a bare pop can take another
# session's work. This is a warning, not a block: exit 0 still allows it.
if [[ "$command_line" =~ git[[:space:]]+stash([[:space:]]+(pop|apply))?([[:space:]]*$|[[:space:]]-) ]]; then
  echo "note: the stash stack is shared with every other worktree on this machine." >&2
  echo "      Prefer a WIP commit; if you must stash, use 'git stash push -u -m <tag>'" >&2
  echo "      and recover with 'git stash apply <sha>' rather than a bare pop." >&2
fi

exit 0
