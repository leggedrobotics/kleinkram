# GitHub Actions

This project uses GitHub Actions for CI/CD. This page lists the workflows and describes how to run them locally to
save time and avoid cluttering the commit history with `fix ci` commits.

## Workflows

All workflows live in `.github/workflows` and run on `ubuntu-latest`.

| Workflow                          | Runs on                                                                                                                                                                                                 | What it does                                                                                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eslint.yml`                      | PRs to `main` and `dev`, pushes to `dev`                                                                                                                                                                | Pre-commit hooks (including ruff), docs sidebar check, migration index check, type check, ESLint, Prettier, a build of the frontend and the frontend unit tests                                                                                                                             |
| `api-tests.yml`                   | PRs to `main` and `dev`                                                                                                                                                                                 | Queue consumer unit tests and API tests against the test stack, in two shards. PRs to `dev` skip them if they only change [paths the tests do not cover](#path-filters)                                                                                                                     |
| `cli-tests.yml`                   | PRs to `main` and `dev`                                                                                                                                                                                 | Type-checks the CLI with mypy, checks that `docs/usage/python/cli.md` names every CLI option, then CLI tests against the test stack: Python 3.14 for PRs to `dev`, 3.10 to 3.14 for PRs to `main`. PRs to `dev` skip them if they only change [paths the tests do not cover](#path-filters) |
| `check-migrations.yml`            | PRs to `main` and `dev` that change `backend/`, `packages/`, the schema page or its generator, `package.json`, `pnpm-lock.yaml` or the workflow                                                         | Checks that the migrations and the [database schema page](application-structure/database-schema.md) match the entities                                                                                                                                                                      |
| `check-version-number.yml`        | PRs to `main`                                                                                                                                                                                           | Checks that the version was bumped and is the same in every package                                                                                                                                                                                                                         |
| `dev-build.yml`                   | Pushes to `dev`                                                                                                                                                                                         | Builds the images with `docker-bake.hcl` and pushes them as `<service>-dev`                                                                                                                                                                                                                 |
| `production-build.yml`            | Pushes to `main`                                                                                                                                                                                        | Builds the images with `docker-bake.hcl` and pushes them as `<service>-latest` and `<service>-<version>`                                                                                                                                                                                    |
| `create-release.yml`              | Pushes to `main`                                                                                                                                                                                        | Creates the GitHub release                                                                                                                                                                                                                                                                  |
| `update-pypi.yml`                 | Pushes to `main` and `dev` that change `cli/`, the workflow or `.github/scripts/release.py`                                                                                                             | Publishes the CLI to PyPI, then calls `build-sample-actions.yml`                                                                                                                                                                                                                            |
| `build-sample-actions.yml`        | Called by `update-pypi.yml`; pushes to `main` and `dev` and PRs that change `examples/kleinkram-actions/`, `system-actions/` or the workflow (PRs also for `update-pypi.yml` and `release.py`); by hand | Builds the example action images, with the CLI wheel `update-pypi.yml` published or one built from the same commit. PRs build without pushing                                                                                                                                               |
| `automated-dependency-update.yml` | Mondays at midnight (UTC), or by hand                                                                                                                                                                   | Updates the npm dependencies within their ranges, bumps the patch version, opens a PR                                                                                                                                                                                                       |
| `draft-pdf.yml`                   | Pushes that change `openjournals/` or the workflow                                                                                                                                                      | Builds the draft of the JOSS paper                                                                                                                                                                                                                                                          |

## Pull Request Checks

The checks that run on every Pull Request are built to finish quickly without testing less:

- **Superseded runs are canceled.** `eslint`, `api-tests`, `cli-tests` and `check-migrations` cancel the run of a Pull
  Request when a newer commit is pushed to it (`concurrency` with `cancel-in-progress`). Runs of pushes to a branch are
  never canceled.
- **The test stack is built once per job, in the background.** `docker-compose.testing.yml` contains only the services
  the API and CLI tests use (no frontend, no `kleinkram-base` image). The composite action
  [`.github/actions/test-stack`](https://github.com/leggedrobotics/kleinkram/tree/dev/.github/actions/test-stack) builds
  it while the job installs dependencies on the host, then starts it, waits for the API and Loki, prints the container
  logs if a step failed, and stops it. `eslint.yml` builds the frontend instead.
- **The API tests run in two shards.** Each shard starts its own stack and runs about half of the test files, one at a
  time. `backend/tests/utils/shard-sequencer.js` splits the files by run time. It knows the files that take 5 s or
  more; update its `SLOW_FILES` list when a test file gets much slower or faster (CI prints the time of those files next
  to `PASS`). An outdated list only makes the shards less even, it never skips a test.

### Path Filters

A Pull Request to `dev` runs the API and CLI tests only if it changes a file they depend on. A `changes` job
([`dorny/paths-filter`](https://github.com/dorny/paths-filter)) checks the changed files against a list of paths that do
**not** affect the tests, so a new top-level directory runs everything by default:

| Suite     | Skipped if every changed file is in                                                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API tests | `frontend/`, `docs/`, `examples/`, `openjournals/`, `*.md` at the root, `cli/` (except `cli/tests/generate_test_data.py`)                                                       |
| CLI tests | `frontend/`, `docs/` (except `docs/usage/python/cli.md`), `examples/` (except `examples/kleinkram-actions/script-runner/requirements.txt`), `openjournals/`, `*.md` at the root |

Pull Requests to `main` always run every suite. If you add code that makes the tests depend on one of these paths,
remove it from the filter in the workflow.

### Required Checks

Branch protection requires a check by its name. A workflow skipped by `on.<event>.paths` never reports its checks, which
leaves required checks waiting forever, while a job skipped by `if:` reports success. So the test jobs are never
required themselves. A small gate job reports their combined result under the name branch protection expects:

| Required check | Reported by                 | Fails if                                                                            |
| -------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `test-api`     | gate job in `api-tests.yml` | `changes` failed, or a shard (`test-api (shard N/2)`) failed or was canceled        |
| `cli-tests`    | gate job in `cli-tests.yml` | `changes` failed, or a matrix job (`cli-tests (python 3.x)`) failed or was canceled |
| `eslint`       | `eslint.yml`                | Any lint, type check, format check, the frontend build or its unit tests failed     |

Never make a shard, a matrix job or a path-filtered workflow (such as `check-migrations`) a required check.

## Prerequisites

1. Docker: Ensure Docker is installed and running on your machine.
2. Act: We use gh act (an extension for the GitHub CLI) or the standalone act tool.

## Installation

1. Install the GitHub CLI extension:

    ```bash
    gh extension install https://github.com/nektos/gh-act
    ```

    (Or refer to the [official documentation](https://github.com/nektos/gh-act) for other installation methods.)

2. Crucial Configuration:

    Our workflows run on `ubuntu-latest`. Tell act which Docker image to use for that label in a configuration file, so you don't have to type long flags every time.

    Create or edit `~/.config/act/actrc` (Linux/macOS) or `%USERPROFILE%\.config\act\actrc` (Windows) and add:

    ```plaintext
    -P ubuntu-latest=catthehacker/ubuntu:act-latest
    ```

## Usage

Once configured, you can run actions from the repository root.

### List available jobs

See which jobs are available to run from your current workflows:

```bash
gh act -l
```

### Run a specific job

To run a specific job (e.g. `eslint` from `.github/workflows/eslint.yml`):

```bash
gh act -j eslint
```

To capture the logs of an action into a file use:

```bash
gh act -j eslint > eslint.log 2>&1
```

### Troubleshooting

Error: "Skipping unsupported platform" If you see this error, it means act doesn't know which Docker image to use for
the runner label. Ensure you have completed the Configuration step above to map `ubuntu-latest` to a valid Docker image.
