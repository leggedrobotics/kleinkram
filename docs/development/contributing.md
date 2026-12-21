# Contributing to Kleinkram

Thank you for your interest in contributing to Kleinkram!

## Branching Strategy

Kleinkram uses a two-branch strategy with `main` and `dev` as protected branches.

| Branch | Purpose                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `main` | Production-ready code. All releases are made from this branch.                                                           |
| `dev`  | Main development branch. This is built and hosted as a staging environment for testing production builds before release. |

### Feature Branches

When developing a new feature or fix, create a branch from `dev` with one of the following prefixes:

| Prefix  | Purpose      | Example                       |
| ------- | ------------ | ----------------------------- |
| `feat/` | New features | `feat/add-mcap-visualization` |
| `fix/`  | Bug fixes    | `fix/upload-timeout`          |

## Pull Request Workflow

1.  **Create a feature branch** from `dev`.
2.  **Implement your changes** and ensure all tests pass locally.
3.  **Open a Pull Request** targeting the upstream `dev` branch.
4.  **Wait for CI checks** to pass. All PRs must pass the automated checks.
5.  **Address review comments** and get your PR approved.
6.  **Merge** your PR into `dev`.

::: tip
Every Pull Request must pass automated CI/CD checks. For details on what checks run and how to run tests locally see [Testing documentation](/development/testing/getting-started.md).
A Pull Request to `dev` that only changes the frontend, the documentation or other paths the tests do not cover skips the
API and CLI tests; their required checks still report success. Pushing a new commit cancels the checks still running for
the previous one. See [GitHub Actions](/development/github-actions.md#pull-request-checks) for details.
:::

## Release Workflow

When the `dev` branch is stable and ready for a new release, a Pull Request is opened from `dev` to `main`. After
approval, this is merged to create a new release.

1. **Bump the version on `dev`.** All packages and the CLI share one version number. Run one of

    ```bash
    pnpm bump         # 0.63.4 -> 0.63.5
    pnpm bump:minor   # 0.63.4 -> 0.64.0
    pnpm bump:major   # 0.63.4 -> 1.0.0
    ```

    This runs `scripts/version.mjs`, which sets the version in every `package.json`, in `cli/pyproject.toml` and in
    `KLEINKRAM_VERSION` of `self-hosting/.env.example`. `pnpm validateVersions` checks that they all match.

    Bumping the version does not block older clients by itself. Two separate checks exist:
    - **The `klein` CLI** compares its own version with the server's when a command starts. It refuses to run if the
      major versions differ and prints a warning if the minor versions differ. This check is part of the CLI commands
      only; the Python SDK and direct API calls skip it. Bump the minor version when the API changes in a way older
      CLIs should notice.
    - **The API server** rejects requests with `426 Upgrade Required` if the `kleinkram-client-version` header is
      not a valid version or the version is in `FORBIDDEN_RANGES` in
      `backend/src/routing/middlewares/version-checker-middleware.service.ts`. That list blocks everything below
      `MIN_CLIENT_VERSION` in `backend/src/routing/client-version.ts` (currently `0.67.0`, since older CLIs resolve
      metadata names globally). The CLI and the SDK send the header on every request, and the CLI also reads the
      minimum from `GET /cli/config` at login. The web app sends no version header; it reads the minimum from the
      `kleinkram-min-client-version` response header and asks the user to reload when its build is older. To stop
      older clients from talking to the new API, raise `MIN_CLIENT_VERSION` in the release.

2. **Open a Pull Request from `dev` to `main`.** The `check-version-number` workflow fails if the versions do not match
   or the version was not bumped. The required `dev-build` check only runs on pushes to `dev`, so the head commit of the
   Pull Request must also be on `dev`.

3. **Review the database migrations** of the release before merging. Pushing to `main` rolls out the new backend
   within minutes, and the new API runs the pending migrations when it starts. Check that each migration also works
   with the API and queue consumers of the version that is still running, and plan a quiet time for a long or locking one. See
   [Migrations](./migrations/migrations.md#release-checklist).

4. **Merge.** Pushing to `main` then:
    - creates a GitHub release with the tag `v<version>` (`create-release`). Its description is the merge commit
      message, so add the changelog to the release afterwards.
    - builds the Docker images with `docker-bake.hcl` and pushes them as `<service>-latest` and
      `<service>-<version>` (`production-build`). Self-hosted instances pin the version tags, see
      [Self-Hosting](./self-hosting.md).
    - publishes the CLI to PyPI if anything in `cli/` changed (`update-pypi`).

Every push to `dev` does the same for the dev instance: it pushes the `<service>-dev` images, and, if `cli/` changed,
publishes a pre-release of the CLI with the version `<version>-dev<timestamp>`.

The images go to the Docker Hub namespace in the repository variable `DOCKER_NAMESPACE` (`rslethz` when unset). The
web app image contains the URLs of one instance: the build takes them from the variables `BACKEND_URL`, `S3_ENDPOINT`,
`STATUS_PAGE_URL` and `ATTACHMENT_SANDBOX_URL` (with the suffix `_DEV` for `dev`).

## Reporting Issues

If you encounter a bug or have a feature request, please [open an issue on GitHub](https://github.com/leggedrobotics/kleinkram/issues).

## Seeking Support

For help and support:

1.  Check the [official documentation](https://kleinkram.dev/).
2.  If you can't find an answer, [open an issue on GitHub](https://github.com/leggedrobotics/kleinkram/issues).

## Next Steps

Ready to write code? Go to [Start Development](./getting-started.md) to set up your environment.
