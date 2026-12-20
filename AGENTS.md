# Kleinkram

Kleinkram stores, browses and processes robotics recordings (ROS bags, MCAP) and runs user-defined actions on them.
The detailed documentation lives in `docs/`; this file holds what an agent needs on every task.

## Repository map

| Path                       | What it is                                                                    |
| -------------------------- | ----------------------------------------------------------------------------- |
| `backend/`                 | NestJS API server (port 3000); migrations in `migration/`, tests in `tests/`. |
| `queueConsumer/`           | NestJS worker: file processing, actions, triggers, cleanup jobs.              |
| `frontend/`                | Vue 3 + Quasar single-page app (port 8003).                                   |
| `packages/backend-common/` | TypeORM entities, seeds and services shared by API and worker.                |
| `packages/api-dto/`        | DTOs and validation decorators shared by API and frontend.                    |
| `packages/shared/`         | Enums and helpers used everywhere.                                            |
| `packages/validation/`     | Validation decorators and rules (names, files, metadata values).              |
| `cli/`                     | Python `klein` CLI and SDK (`kleinkram` on PyPI).                             |
| `system-actions/`          | Actions shipped with Kleinkram, e.g. `recover-mcap`.                          |
| `examples/`                | Example actions for users.                                                    |
| `docs/`                    | VitePress documentation (port 4000).                                          |
| `self-hosting/`            | Compose file and `.env.example` for running Kleinkram on your own server.     |
| `docker-bake.hcl`          | Builds the images CI pushes (`docker buildx bake -f docker-bake.hcl`).        |

## Done means

A task is done when these pass:

```bash
pnpm verify        # what CI's eslint workflow runs: pre-commit (black, flake8, isort), type-check, lint, prettier, docs checks
pytest cli/tests   # when you touched cli/
```

plus the tests for the area you changed: backend (see Testing), `pnpm --filter ./queueConsumer test` or
`pnpm --filter ./frontend test`. Format with `pnpm run prettier` and `black .`, and fix
lint with `pnpm run eslint`. Do not call a task done on a narrower check.

`pnpm verify` checks `docs/usage/python/cli.md` against the CLI only when `kleinkram` can be imported (from
`cli/.venv` or `python3`); otherwise it prints a warning and skips that check. Install the CLI with `pip install -e cli`
when you touched `cli/`.

## Running the stack

```bash
docker compose up --build -d && docker compose watch --no-up
```

API on 3000, frontend on 8003, SeaweedFS on 9333, docs on 4000. Every API request needs the header
`kleinkram-client-version: <version in the root package.json>`, except `/api/health` and `/metrics`. Setup details:
`docs/development/getting-started.md`.

## Testing

Backend (needs the testing stack; the `test` script already runs jest with `--runInBand --forceExit`):

```bash
docker compose -f docker-compose.testing.yml up -d
pnpm --filter "./backend" test -- tests/actions/action-crud.test.ts
```

Run `docker compose -f docker-compose.testing.yml down -v` only when the database must start empty, e.g. after
switching the base branch; it wipes the volumes.

`pytest cli/tests` runs the CLI unit tests. They need no stack, use a throwaway `HOME` and only connect to localhost.
The end-to-end tests run with `--run-e2e` against a seeded testing stack; see
`docs/development/testing/getting-started.md` for the steps.

## Ways to break things

- **Running `klein` or the CLI tests against a real server.** `klein` reads `~/.kleinkram.json`, which may point at the
  RSL instance. Run `klein` with `HOME` set to a scratch directory and log in to `http://localhost:3000` with
  `--oauth-provider fake-oauth`.
- **Running tests next to another stack.** `docker-compose.testing.yml` fixes container names and ports, and some tests
  talk to S3 at `localhost:9000`. Whatever owns those ports receives the test data.
- **Linting a fresh checkout.** Without `frontend/src/build.ts` (`sh create_build_info.sh` in `frontend/`) and
  `quasar prepare`, type-check fails and eslint reports types it cannot resolve. `pnpm verify` does both.
- **Optional booleans in request bodies.** The global `ValidationPipe` converts implicitly, so `"false"` passes
  `@IsBoolean()` as `true`. Use `@IsOptionalStrictBoolean()` from `@kleinkram/validation`; query parameters use
  `@TransformToBoolean()`.
- **Tables in the frontend.** Use `<app-table table-id="...">` (`frontend/src/components/common/app-table.vue`), not
  `<q-table>`, and pass no `rows-per-page-options`.
- **Overwriting `.env`.** It is tracked in git. Do not copy another checkout's `.env` over it.

## Other instances

Kleinkram is open source and other groups run their own instances. The RSL deployments (datasets.leggedrobotics.com and
its dev instance) are only two of them.

- Never assume a database is in the state of the RSL instance. A fix applied there by hand (an index, a data repair)
  must also ship as a migration, written to work both where the fix was applied and where it was not (e.g.
  `CREATE INDEX IF NOT EXISTS` under the same name).
- Say "the RSL instance" or name the host instead of "production" in comments, migrations, docs and Pull Requests.
- Note non-trivial migration caveats (locks, long backfills, incompatibility with the previous backend, manual steps) in
  the Pull Request description and release notes for operators, and put non-obvious implementation or rollback details in
  a short comment in the migration file itself rather than in `docs/development/migrations/migrations.md`.

## Migrations

Development stacks use TypeORM `synchronize`, so entity changes apply without a migration locally. Before a Pull
Request, in `backend/`:

```bash
pnpm run migration:generate:clean <name>   # generates against a clean Postgres in Docker
pnpm run migration:check                   # what CI's check-migrations runs
```

Read every generated migration: an index missing from the entity shows up as a `DROP INDEX`. Details:
`docs/development/migrations/migrations.md`.

## Documentation in sync

The docs are part of every change. When you change something a user, action author, operator or contributor can
observe, update the matching page in the same Pull Request:

| You changed                                                           | Update                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A CLI command, option or default (`cli/kleinkram/cli/`)               | `docs/usage/python/cli.md` (and `setup.md` for login or endpoints)    |
| A function exported from `cli/kleinkram/__init__.py`                  | `docs/usage/python/sdk.md`                                            |
| Action runtime, artifacts, diagnostics, states, environment variables | `docs/usage/actions/`                                                 |
| Triggers or webhooks                                                  | `docs/usage/actions/triggers.md`                                      |
| Access rights, access groups                                          | `docs/usage/access-control/` (and `docs/development/access-control/`) |
| File types, upload or download behavior                               | `docs/usage/files/`                                                   |
| Ports, compose files, environment variables, required tool versions   | `docs/development/getting-started.md`, `environment-variables.md`     |
| CI workflows, versioning, releases                                    | `docs/development/contributing.md`, `github-actions.md`               |
| Database schema                                                       | `docs/development/application-structure/database-schema.md`           |

- Check every name you added, renamed or removed with `grep -rn <name> docs/`; leave no stale examples.
- A new page goes into the sidebar in `docs/.vitepress/config.mts`. `pnpm verify` checks this and that `cli.md` names
  every `klein` command and option; deliberate omissions go into the allowlists in `.github/scripts/check_docs_drift.py`.
- If a change needs no docs update, say so in the Pull Request description.
- Docs describe how Kleinkram works now. Leave out history ("used to", "no longer", "any more", "currently") and
  sections that only say what something does not do. Keep a "does not" only where the limit would surprise the reader
  or matters for safety, and say what to do instead ("Kleinkram does not back up its own database; …").
- Describe API response fields in `@ApiProperty({ description })` on the DTO; the generated API reference shows them.
  Do not repeat them on a docs page.
- Breaking changes go into the Pull Request description and the release notes, not onto a docs page.
- Keep this file up to date when the commands or workflows it describes change.

## Git and Pull Requests

Branch from `dev` and open Pull Requests against `dev`. `main` only receives release Pull Requests from `dev` and
hotfixes. Do not bump the version in a feature Pull Request; the release does that with `pnpm bump` (see
`docs/development/contributing.md`).

Review rules are in `docs/development/contributing.md#code-review`. What they mean for an agent:

- Fill in `.github/PULL_REQUEST_TEMPLATE.md`, including the "Coding agent" section, and keep a Pull Request to one
  change (under about 400 changed lines without generated files; split larger work into a stack).
- Answer or resolve every bot review comment before the Pull Request is marked ready for review.
- Never approve a Pull Request, dismiss a review, or merge one that lacks its approvals. Enable auto-merge only when the
  person you work for asks for it.

## Conventions

**Comments** say why the code is the way it is, where the code cannot say it itself.

- Do not restate what the code does; rename or restructure instead.
- Explain why the code is written this way, not what would go wrong if it were written another way. Write "a query of
  its own keeps the topics at one row each", not "a join would multiply the rows".
- Do not tell the history of the code ("used to", "now", "no longer", the bug or review that led to it). That belongs
  in the commit message and the Pull Request description.
- Do not refer to Pull Requests, issues, CI runs or reviewers, except a link to an open issue explaining a temporary
  workaround.
- Keep comments short, and fix or delete them when the code under them changes.

**Tests**: files in `kebab-case.test.ts` under `tests/<component>/` or `tests/functional/`. `describe` names the
feature (`'File Upload Service'`), test names start with "should" or "if" and state the condition and the result. One
behavior per test; clean up in `afterEach`/`afterAll`.

**Spelling**: American English everywhere: identifiers, enum values, API fields, user-facing text, comments, docs and
test names.

**UI text**: sentence case for every title, button, tab, menu item, breadcrumb, label and toast ("Create access group",
"Edit metadata"); keep capitals only for proper names and acronyms (Kleinkram, MCAP, ROS, Foxglove, Google Drive, CLI,
UUID). See `docs/development/application-structure/frontend.md` for dialog, menu, drawer and toast conventions.
