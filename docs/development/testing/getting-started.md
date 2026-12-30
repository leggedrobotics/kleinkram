# How to Run the Test Suite

Kleinkram comes with various test suites to ensure the quality of the codebase. This document explains how to run the
test suite.

## CI/CD Checks

Every Pull Request is validated by GitHub Actions. The following checks must pass:

| Check                         | Workflow               | Directory         | Command                                                                                                                                    |
| ----------------------------- | ---------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Pre-commit hooks              | `eslint.yml`           | `.` (root)        | `SKIP=eslint,prettier pre-commit run --all-files` (includes ruff)                                                                          |
| Type check                    | `eslint.yml`           | `.` (root)        | `pnpm run type-check` (after `pnpm exec quasar prepare` in `frontend`)                                                                     |
| Linting                       | `eslint.yml`           | `.` (root)        | `pnpm run lint:check`                                                                                                                      |
| Formatting (JS/TS/Markdown)   | `eslint.yml`           | `.` (root)        | `pnpm run prettier:check`                                                                                                                  |
| Frontend build                | `eslint.yml`           | `.` (root)        | `pnpm --filter "kleinkram-frontend..." run build`                                                                                          |
| Frontend unit tests           | `eslint.yml`           | `./frontend`      | `pnpm test` (`node --test`, resolving `src/…` imports as Vite does; after the build, which builds the workspace packages the tests import) |
| Queue consumer unit tests     | `api-tests.yml`        | `./queueConsumer` | `pnpm test --ci`                                                                                                                           |
| API tests                     | `api-tests.yml`        | `./backend`       | `pnpm test --ci` (in CI split into two shards, see [GitHub Actions](../github-actions.md#pull-request-checks))                             |
| CLI type check                | `cli-tests.yml`        | `./cli`           | `mypy kleinkram`                                                                                                                           |
| CLI tests (Python, see below) | `cli-tests.yml`        | `./cli`           | `pytest tests/ --run-e2e -v --tb=short`                                                                                                    |
| Migrations                    | `check-migrations.yml` | `./backend`       | `pnpm run migration:check`                                                                                                                 |

`pnpm verify` runs the `eslint.yml` checks above except the frontend build and unit tests, plus the docs drift checks
(`.github/scripts/check_docs_drift.py`), in one go. It needs `pre-commit` installed. The `cli` docs check runs only when
the `kleinkram` package can be imported from `cli/.venv` or `python3`; otherwise `pnpm verify` prints a warning, skips it
and can still pass. Install the CLI with `pip install -e cli` to include it. Likewise, `mypy` on the CLI runs only when
it is installed next to the CLI: `pip install -e cli --group cli/pyproject.toml:dev`.

The CLI tests run on Python 3.14 for PRs to `dev`, and on every supported version (3.10 to 3.14) for PRs to `main`.

`pnpm lint` and `pnpm prettier` (without `:check`) rewrite files instead of only checking them. PRs to `dev` that only
change the frontend, the documentation or other paths the tests do not cover skip the API and CLI tests (see
[Path Filters](../github-actions.md#path-filters)).

## Running the Test Suite

The API tests are located in `backend/tests`, the queue consumer unit tests in `queueConsumer/tests` and the CLI tests
in `cli/tests`.

The queue consumer unit tests need no running stack, only built workspace packages:

```bash
pnpm install
pnpm -r run build
cd queueConsumer && pnpm test
```

The API tests run against the application stack in test mode. They also need the endpoint list, which the API server
generates on startup in development; generate it once beforehand:

```bash
pnpm -r run build
cd backend && mkdir -p .endpoints && npm run gen:docs -- .endpoints && cd ..

# clear any previous test containers and volumes
docker compose -f docker-compose.testing.yml down --volumes

# start the application stack in test mode
docker compose -f docker-compose.testing.yml up --build [--watch]
```

::: info
This command will start the application stack in test mode and optionally watches for changes in the codebase.
:::

You can then run the tests from the `backend` directory:

```bash
cd backend
pnpm run test
```

::: warning Run the tests one at a time
`pnpm run test` runs the test files one after another (`--runInBand`), because they share one database.
`pnpm run test:verbose` prints more output but runs them in parallel, which can make tests fail at random. Use
`pnpm run test --silent=false` for verbose output instead.
:::

### How do the Tests Work?

Some of the tests directly interact with the database in order to seed the database with test data.
Thus, it is important to run the tests in a separate environment to avoid data corruption in the development or
production environment.

### CLI Tests

`pytest cli/tests` runs the CLI unit tests only. They need no stack and never contact a server:

- `cli/tests/conftest.py` points `HOME` to a throwaway directory and clears the `KLEINKRAM_*` environment variables
  before the CLI is imported, so the tests never read or change your `~/.kleinkram.json`.
- [pytest-socket](https://github.com/miketheman/pytest-socket) (in the `dev` group of `cli/pyproject.toml`) lets the unit tests open
  connections to `127.0.0.1` and `::1` only. Any other connection fails the test.

The end-to-end tests are marked `e2e` and run only with `--run-e2e`. They need the testing stack, a seeded database and
the [CLI test data](#cli-test-data):

```bash
docker compose -f docker-compose.testing.yml up -d
npx dotenv-cli -e .env -- pnpm --filter "@kleinkram/backend-common" seed:run
python3 cli/tests/generate_test_data.py

pytest cli/tests --run-e2e          # unit and end-to-end tests
pytest cli/tests --run-e2e -m e2e   # end-to-end tests only
```

You don't need to run `klein login` first: before the first end-to-end test, the tests log in as user 1 of the fake
OAuth provider at `http://localhost:3000`, inside the throwaway `HOME`. Set `KLEINKRAM_E2E_URL` to use another port
(e.g. `KLEINKRAM_E2E_URL=http://localhost:3001`). The tests stop with an error if that address is not `localhost`,
`127.0.0.1` or `::1`, so they never run against a deployed server.

A new test that needs the stack must be marked: put `pytestmark = pytest.mark.e2e` in the file, or
`@pytest.mark.e2e` on the test. Tests that use the `project`, `mission`, `empty_mission` or `action_template` fixtures
are marked automatically. `--strict-markers` is on, so a misspelled marker fails the run.

## Automated CLI Testing

`pytest` does not need this; use it to run `klein` commands by hand against the local stack.

For automated testing of CLI commands, you can use the fake OAuth provider with the `--user` parameter to automatically authenticate without browser interaction:

```bash
# Add the local server and authenticate as admin user
klein login http://localhost:3000 --oauth-provider fake-oauth --user 1

# Run your CLI commands
klein project list
klein file list

# Test with different user permissions
klein login --oauth-provider fake-oauth --user 2
klein project create test-project-2 --description "Created by user 2"
```

This is particularly useful for:

- CI/CD pipelines
- Integration tests
- Automated scripts
- Testing different permission levels

See the [Fake OAuth Provider](/development/getting-started#fake-oauth-provider) documentation for more details on available users.

### CLI Test Data

The CLI tests require specific test data (ROS bag files) to be present. These files are automatically generated by a script.

To generate the test data manually:

```bash
# Install dependencies
pip install rosbags

# Generate data
python3 cli/tests/generate_test_data.py
```

This will create the necessary `.bag` files in `cli/tests/data` and `backend/tests/fixtures`.

## End-to-End Testing

There are no end-to-end tests of the web app.
