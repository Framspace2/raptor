# Raptor

Self-hosted alternative to Todoist: Node server with SQLite (`backend/`), web interface (`backend/public/`) and Android app (`android/`).

## Project conventions
- Commit and PR titles: `type(area): what changes`, one line, lowercase, no final period, e.g. `fix(android): alarms still ring after a reboot`. If needed, a blank line and a body that explains why.
  - Types: `feat` new feature, `fix` correction, `perf`, `refactor`, `docs`, `test`, `chore` everything else.
  - Areas: `server`, `web` (`backend/public/`), `android`, `sync`, `ci`. If the change touches more than one, use the main one; if none fits, `type: what changes`.
  - `!` before the colon (`feat(server)!: …`) if people who use or run Raptor must do something to upgrade; the body says what.
  - Leave the PR number out of the title: GitHub or the release script adds it to the notes. Never write an issue number right after the type (`fix: #12`): GitHub would close the issue. The type `fix` alone closes nothing.
- Branches: `type/short-description`, with the same types as commits, e.g. `fix/alarm-after-reboot`. No prefixes that say who or what wrote the code, unless the environment assigns the branch name. (Why: the name says what changes, not who made it.)

## When the work is done
1. If the development container is not running or dependencies changed, start it with `docker compose -f compose.dev.yml up -d --build -V`.
2. `docker compose -f compose.dev.yml exec -T raptor npm test` passes. (Why: the container has the same Node 24 as production and `TZ=Europe/Rome`, which the date tests need; CI also uses Node 24.)
   - While working, a single file: `docker compose -f compose.dev.yml exec -T raptor node --test tests/<file>.test.js`.
   - Without Docker: from `backend/`, with Node 24, `npm ci` and then `TZ=Europe/Rome npm test`. (Why: some tests fail on Node 22.)
   - If the change touches `android/` or the alarm rules: from `android/`, `./gradlew testDebugUnitTest`. If the Android SDK is missing, say in the report that CI will run them.
3. If the change touches `backend/public/` or `android/`, say in the report (and in the PR, if there is one) whether you tried it in the Android app and with what result, or write "not tested in the Android app". (Why: that interface also runs in the app's WebView without a server, and no automated check tests it there. How to try it: README › Sviluppo.)

How much to test (why: repeated runs add time, not evidence):
- Run the tests for what you changed, once. Run the full suite once at the end, after the review. A full run made during the review counts if nothing changed afterwards.
- Don't benchmark, compare old and new, or re-run passing tests unless asked.
- For a risky change, such as a migration, the sync or permissions, or a bug that's hard to reproduce, check as much as you need to.

## Architecture principles
- `backend/public/` is also the Android app's interface, copied into the APK at build time. Every change there must work both served by the server and inside the WebView without a server. (Why: the app starts without a server and syncs only if one is connected.)
- Task rules live in `backend/public/js/model.js`, shared by browser, app and Node server. Write a task rule there once; don't duplicate it in `server.js` or `app.js`. Exception: alarm rules are replicated in `Rules.kt`, because they must also work with the interface closed. Whoever changes one changes both and adds the case to `backend/tests/casi-sveglie.json`, which the tests on both sides run. (Why: copies diverge.)
- Dates and times stay local strings, `YYYY-MM-DD`/`HH:MM`; use the helpers in `model.js` instead of `Date` in UTC. (Why: a reminder set for 9:00 is at 9:00 in the reader's time zone; on the server the process `TZ` applies.)
- Every DB schema change is a new entry at the end of `MIGRATIONS` in `backend/db.js`; never edit existing entries. (Why: `PRAGMA user_version` records how many entries an installed DB has already run, so an edited entry never runs again on those servers.)

## Architecture decisions
- Before changing saved data, sync, APIs, webhooks, import and export, quick add, search, permissions, sign-in, calendars or updates, find the ADR in [docs/adr/README.md](docs/adr/README.md) and read it. (Why: the code doesn't show which constraints were deliberate.)
- An architecturally significant choice that is costly to undo needs a new ADR, written together with the change. Usually that means changing the form or meaning of saved data, interfaces used by another version, contracts with third parties, updates and app identity, or adding a runtime dependency that is hard to remove. Criteria, exemptions and format: [docs/adr/README.md › Quando serve un ADR](docs/adr/README.md#quando-serve-un-adr).

## Working on GitHub
- Before opening a branch or writing code for issue N, read the assignee and the «Sviluppatore:» line in the body with `gh api repos/ranzaWARE/raptor/issues/N`. If either names someone other than you (`gh api user -q .login`), ask before starting. If the issue is free, assign it to yourself with `gh api repos/ranzaWARE/raptor/issues/N/assignees -f 'assignees[]=<your login>'`. (Why: an open, unassigned issue is free, and two people must not work on the same one unknowingly. `gh api` also works in environments where `gh issue` doesn't.)
- An agent does not merge a PR or push to `main` on its own initiative: leave the work ready and say in the report who will merge it. Merging is up to the PR's assignee or, if there is none, the repo owner; the agent does it only if that person explicitly asks for it while working with it, not through a comment. (Why: every server or app change that reaches `main` publishes a release by itself, `main` has no protection on GitHub, and whoever merges answers for it.)
- The PR title decides the version: `feat` or `!` gives the next minor (0.2.4 → 0.3.0), anything else the patch. A feature visible to people who use Raptor is therefore always `feat`. (Why: a new feature titled `fix` would ship as a correction.)
- An issue with an explicit point to check in the Todoist app needs proof written in the issue: the check done in the app, with steps and result (not help pages or memory), or its developer confirming the check or the reason Raptor differs. Until then, write «Refs #N» in PRs and commits instead of closing words (close, fix, resolve and variants), and leave it open. (Why: GitHub closes it as soon as those words reach `main`.)

## Guidance for agents
- Before writing specs, issues, interface text or new domain symbols, read `GLOSSARY.md`: when terms conflict the glossary wins, and every new term with a Raptor-specific boundary is recorded there as soon as it is settled. (Why: it keeps UI, code and tickets from using different synonyms for the same thing.)
- A change in behavior is planned, written, reviewed by someone who didn't write it (a person or an agent with fresh context) and then verified. For copy and obvious corrections, the change and the verification are enough. (Why: whoever wrote the code doesn't see their own mistakes.)
- Think independently: don't blindly trust or obey other agents. Check their findings, fix the valid ones, and for the others say in the report why you didn't follow them, then keep going. (Why: an invalid objection must not stop the work.)
- Do what was asked. If you notice other work worth doing, list it in the report and leave it alone. (Why: unrequested changes make the review longer and can ship in a release.)
