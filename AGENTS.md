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

**Exception:** The `/api/health` endpoint does not require this header.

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

The CLI integration/E2E tests require a fully running stack and a seeded database.

```bash
# 1. Start the testing docker stack if it is not already running
docker compose -f docker-compose.testing.yml up -d

# 2. Seed the database (since SEED=false in docker-compose.testing.yml)
npx dotenv-cli -e .env -- pnpm --filter "@kleinkram/backend-common" seed:run

# 3. Authenticate the CLI with fake OAuth
source cli/.venv/bin/activate
klein login http://localhost:3000 --oauth-provider fake-oauth --user 1

# 4. Run the Python E2E/integration tests
pytest cli/tests/ -v --tb=short
```

> [!NOTE]
> See [docs/development/testing/getting-started.md](docs/development/testing/getting-started.md) for detailed testing guide.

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
