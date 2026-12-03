# How to Run the Test Suite

Kleinkram comes with various test suites to ensure the quality of the codebase. This document explains how to run the
test suite.

## CI/CD Checks

Every Pull Request is validated by GitHub Actions. The following checks must pass:

| Check                         | Workflow               | Directory         | Command                                                                                                        |
| ----------------------------- | ---------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------- |
| Pre-commit hooks              | `eslint.yml`           | `.` (root)        | `SKIP=eslint,prettier pre-commit run --all-files` (includes Black, flake8, isort)                              |
| Type check                    | `eslint.yml`           | `.` (root)        | `pnpm run type-check` (after `pnpm exec quasar prepare` in `frontend`)                                         |
| Linting                       | `eslint.yml`           | `.` (root)        | `pnpm run lint:check`                                                                                          |
| Formatting (JS/TS/Markdown)   | `eslint.yml`           | `.` (root)        | `pnpm run prettier:check`                                                                                      |
| Frontend build                | `eslint.yml`           | `.` (root)        | `pnpm --filter "kleinkram-frontend..." run build`                                                              |
| Queue consumer unit tests     | `api-tests.yml`        | `./queueConsumer` | `pnpm test --ci`                                                                                               |
| API tests                     | `api-tests.yml`        | `./backend`       | `pnpm test --ci` (in CI split into two shards, see [GitHub Actions](../github-actions.md#pull-request-checks)) |
| CLI tests (Python, see below) | `cli-tests.yml`        | `./cli`           | `pytest tests/ -v --tb=short`                                                                                  |
| Migrations                    | `check-migrations.yml` | `./backend`       | `pnpm run migration:check`                                                                                     |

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

## Automated CLI Testing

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
