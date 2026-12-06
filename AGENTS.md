# AI Agent Instructions

This document provides a quick reference for AI agents working on the Kleinkram project. For detailed information, always refer to the official documentation in the `docs/` directory.

## 🚀 Quick Start (Launch)

To launch the full application stack:

```bash
docker compose up --build --watch -d
```

**Access Points:**

- **API Server**: [http://localhost:3000](http://localhost:3000)
- **Frontend**: [http://localhost:8003](http://localhost:8003)
- **SeaweedFS Dashboard**: [http://localhost:9333](http://localhost:9333)
- **Documentation**: [http://localhost:4000](http://localhost:4000)

> [!NOTE]
> See [docs/development/getting-started.md](docs/development/getting-started.md) for detailed setup instructions.

## 🌍 Kleinkram Runs on Other Instances Too

Kleinkram is open source, and other groups run their own dedicated instances. The RSL deployments
(datasets.leggedrobotics.com and its dev instance) are only two of them. So:

- Never assume a database is in the state of the RSL instance. A fix applied by hand there (an index, a data repair)
  must also come as a migration, so that every other instance gets it.
- Write such migrations so they work both where the hand fix was applied and where it was not (e.g.
  `CREATE INDEX IF NOT EXISTS`, under the same name the hand fix used).
- In code comments, migrations, docs and Pull Request descriptions, say "the RSL instance" or name the host instead of
  "production", and do not describe its state as the state of every installation.
- Note in the migration docs what a migration costs on a large instance (locks, run time), not only on ours.

## 📝 Keep the Documentation in Sync

The documentation in `docs/` is part of every change. Whenever you change behavior that a user, an action author, an
operator or a contributor can observe, update the matching page in the same commit or Pull Request:

| You changed                                                           | Update                                                                     |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A CLI command, option or default (`cli/kleinkram/cli/`)               | `docs/usage/python/cli.md` (and `setup.md` for login or endpoints)         |
| A function exported from `cli/kleinkram/__init__.py`                  | `docs/usage/python/sdk.md`                                                 |
| Action runtime, artifacts, diagnostics, states, environment variables | `docs/usage/actions/`                                                      |
| Triggers or webhooks                                                  | `docs/usage/actions/triggers.md`                                           |
| Access rights, access groups                                          | `docs/usage/access-control/` (and `docs/development/access-control/`)      |
| File types, upload or download behavior                               | `docs/usage/files/`                                                        |
| Ports, compose files, environment variables, required tool versions   | `docs/development/getting-started.md`, `environment-variables.md`          |
| CI workflows, versioning, releases                                    | `docs/development/contributing.md`, `github-actions.md`                    |
| Database schema or migrations                                         | `docs/development/migrations/`, `application-structure/database-schema.md` |

Rules:

- Before you finish, check the docs for every user-visible name you added, renamed or removed (commands, options,
  functions, endpoints, environment variables) with `grep -rn <name> docs/` and fix what is out of date.
- Removing or renaming something means removing or renaming it in the docs as well; do not leave stale examples.
- A new page must be added to the sidebar in `docs/.vitepress/config.mts`.
- CI enforces two of these rules with `.github/scripts/check_docs_drift.py`: every docs page must be in the sidebar
  (`sidebar`, in `eslint.yml`) and every visible `klein` command and option must appear in `docs/usage/python/cli.md`
  (`cli`, in `cli-tests.yml`). Run both locally before you push; deliberate omissions go into the allowlists in the
  script.
- If a change needs no docs update, say so in the Pull Request description.
- Keep this file (`AGENTS.md`) up to date too when the commands or workflows it describes change.

## 🛠️ Development Workflow

### API Interaction

**IMPORTANT**: All API calls to the backend must include the `kleinkram-client-version` header matching the current app version (the `version` in the root `package.json`).

```typescript
headers: {
    'kleinkram-client-version': '<version from package.json>',
    ...
}
```

**Exception:** The `/api/health` and `/metrics` endpoints do not require this header.

### Formatting & Linting

Run these commands before submitting changes:

```bash
# Format Python code
black .

# Format TypeScript/JavaScript/JSON/Markdown
pnpm run prettier

# Type-check and lint (CI runs the same: `pnpm run eslint:check`)
pnpm run eslint
```

### Testing

### Backend Tests

To run the NestJS API integration and unit tests, ensure the testing stack is running first, then execute the tests.

```bash
# Clear any previous test volumes and containers
docker compose -f docker-compose.testing.yml down -v

# Start the testing docker containers (api-server, database, loki, seaweedfs, fake-oauth, etc.)
docker compose -f docker-compose.testing.yml up -d

# Run all backend tests
pnpm --filter "./backend" test

# Run a specific backend test file
pnpm --filter "./backend" test -- tests/actions/action-crud.test.ts
```

### CLI / Python Tests

`pytest cli/tests` runs only the unit tests. They need no stack, never contact a server and never read or write
`~/.kleinkram.json`: the tests run with a throwaway `HOME` and may only open connections to `127.0.0.1`/`::1`.

```bash
source cli/.venv/bin/activate
pytest cli/tests
```

The end-to-end tests (marker `e2e`) need a running testing stack and a seeded database, and run only with `--run-e2e`.
They log in to `http://localhost:3000` with fake OAuth by themselves; set `KLEINKRAM_E2E_URL` for another local port.
They refuse any server that is not on this machine.

```bash
# 1. Start the testing docker stack if it is not already running
docker compose -f docker-compose.testing.yml up -d

# 2. Seed the database (since SEED=false in docker-compose.testing.yml)
npx dotenv-cli -e .env -- pnpm --filter "@kleinkram/backend-common" seed:run

# 3. Generate the bag files the tests upload (cli/tests/data)
python3 cli/tests/generate_test_data.py

# 4. Run the unit and end-to-end tests (add `-m e2e` for the end-to-end tests only)
pytest cli/tests --run-e2e -v --tb=short
```

> [!NOTE]
> See [docs/development/testing/getting-started.md](docs/development/testing/getting-started.md) for detailed testing guide.

## 💬 Code Comments

A comment says why the code is the way it is, where the code cannot say it itself. Rules:

- Do not restate what the code does. Rename or restructure the code instead.
- Do not tell the history of the code: no "used to", "was removed", "now", "no longer", and no account of the bug,
  CI failure or review that led to the change. That belongs in the commit message and the Pull Request description.
- Do not refer to Pull Requests, issues, CI runs or reviewers from a comment, except for a link to an open issue that
  explains a workaround which will go away.
- Keep comments short, and delete or fix a comment when the code under it changes.

## 🔤 Spelling: American English

Write American English everywhere: identifiers, enum values, API fields, user-facing text, comments, docs and test
names. It is the convention of the open-source and tech world and of the libraries Kleinkram builds on.

- `canceled`, `canceling`, `cancelable` (but `cancellation`), `color`, `behavior`, `honor`, `favor`, `center`, `meter`,
  `gray`, `artifact`, `defense`, `modeled`, `traveled`, and `-ize` / `-yze` (`normalize`, `recognize`, `analyze`), not
  the British forms.
- Keep names that a library, a standard or an older client defines: `aria-labelledby`, Python's
  `Future.cancelled()`, GitHub Actions' `cancelled()`, Quasar's `grey-*` colors, and the old `CANCELLED` action state
  that the API still accepts on input. Migrations that already ran stay as they are.
- Renaming a stored or returned value (an enum value, a JSON field) needs a migration and a way for old clients to keep
  working. See the canceled action state (`1796800000000`) and `docs/development/api/Introduction.md`.

## 📚 Documentation Reference

- **General Setup**: [docs/development/getting-started.md](docs/development/getting-started.md)
- **Testing**: [docs/development/testing/getting-started.md](docs/development/testing/getting-started.md)
- **Python/CLI**: [docs/development/python/getting-started.md](docs/development/python/getting-started.md)

## 🧪 Test Naming Conventions

To ensure consistency and readability, please adhere to the following naming conventions for test files and test cases:

### File Naming

- **Format**: `kebab-case.test.ts`
- **Location**: `tests/<component>/` or `tests/functional/`
- **Examples**:
    - `user-authentication.test.ts`
    - `file-upload.test.ts`
    - `action-execution.test.ts`

### Test Suite Naming (`describe`)

- **Format**: Title Case or Sentence case describing the component or feature under test.
- **Examples**:
    - `describe('User Authentication', ...)`
    - `describe('File Upload Service', ...)`

### Test Case Naming (`test` / `it`)

- **Format**: Should start with a verb (e.g., "should", "if") and describe the expected behavior or scenario.
- **Style**:
    - **"should" style**: `test('should return 200 OK when valid credentials are provided', ...)`
    - **"if" style**: `test('if a user can view details of a submitted action', ...)`
- **Clarity**: Be specific about the condition and the expected result.

### General Rules

- Keep tests focused on a single behavior.
- Use descriptive variable names within tests.
- Clean up resources in `afterEach` or `afterAll` to prevent state leakage.
