# Contributing to Kleinkram

Thank you for your interest in contributing to Kleinkram!

## Branching Strategy

Kleinkram uses a two-branch strategy with `main` and `dev` as protected branches.

| Branch | Purpose                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `main` | Production-ready code. All releases are made from this branch.                                                           |
| `dev`  | Main development branch. This is built and hosted as a staging environment for testing production builds before release. |

### Branches

Create a branch from `dev` and open the Pull Request against `dev`. Name the branch after the kind of change, e.g.
`feat/mcap-visualization`, `fix/upload-timeout`, `docs/…`, `chore/…` or `refactor/…`. Branches created by a coding agent
may keep the prefix of the tool, such as `t3/`. Only release Pull Requests (from `dev`) and hotfixes (from `main`) target
`main`.

## Pull Request Workflow

1.  **Create a branch** from `dev`.
2.  **Implement your changes**, run `pnpm verify` and the tests of the area you changed.
3.  **Open a Pull Request** against `dev` and fill in the template. Open it as a draft while you are still working.
4.  **Read the whole diff yourself** before you mark it ready for review, also when a coding agent wrote it.
5.  **Wait for CI** and for the bot reviews, and answer or resolve their comments.
6.  **Get the approvals** described in [Code Review](#code-review). GitHub requests a review from the code owners in
    [`.github/CODEOWNERS`](https://github.com/leggedrobotics/kleinkram/blob/dev/.github/CODEOWNERS).
7.  **Squash and merge** once the approvals and checks are green. The author merges, or enables auto-merge.

::: tip
Every Pull Request must pass automated CI/CD checks. For details on what checks run and how to run tests locally see [Testing documentation](/development/testing/getting-started.md).
A Pull Request to `dev` that only changes the frontend, the documentation or other paths the tests do not cover skips the
API and CLI tests; their required checks still report success. Pushing a new commit cancels the checks still running for
the previous one. See [GitHub Actions](/development/github-actions.md#pull-request-checks) for details.
:::

## Code Review

Every Pull Request is reviewed by a person other than its author before it is merged. The rules below are enforced by
the rulesets of `dev` and `main`.

### Approvals

| The Pull Request changes                                                                                              | Approvals                                  |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Migrations (`backend/migration/`)                                                                                     | 2 from `kleinkram-backend`                 |
| Sign-in, sessions, API keys, access control, audit log (the `kleinkram-security` code in `CODEOWNERS`)                | 2 from `kleinkram-security`                |
| CI and deployment: `.github/`, `docker/`, `docker-bake.hcl`, `docker-compose*.yml`, `self-hosting/`, `observability/` | 2 from `kleinkram-maintainers`             |
| `main` (release or hotfix)                                                                                            | 2 from `kleinkram-maintainers`             |
| Any other path                                                                                                        | 1, from a code owner of every touched area |

- The approval must come after the last push. A new commit dismisses earlier approvals, and the person who pushed last
  cannot give the approval that counts.
- All review conversations must be resolved before merging.
- Approve with **Approve** or ask for changes with **Request changes**. A comment does not count.
- Reviewers answer within one working day, even if only to say when they will review or to hand the review to someone
  else on the team.

### Bot reviews

The review bots (Greptile, Copilot) comment on every Pull Request. Their comments do not count as approvals, and no
workflow or bot may approve a Pull Request. The author answers or resolves every bot comment before asking for a human
review; the reviewer may rely on that and does not have to re-check each bot comment.

### Pull Requests written by coding agents

- The person who started the agent is the author and answers for the change like for their own code. The Pull Request is
  opened under their name, and the template asks which agent wrote what.
- The author reads the whole diff before marking the Pull Request ready for review. An agent's self-review or summary
  does not replace this.
- Only people approve. An agent may review and comment, but never approves, never dismisses reviews and never bypasses
  the rules. The author may let an agent enable auto-merge once the Pull Request is approved.
- Pushes by an agent after an approval dismiss it like any other push.

### Size

Review effort grows faster than the size of a change, so keep Pull Requests small and about one thing:

- Aim for under 400 changed lines, not counting generated files, lock files and test data.
- Above 1,000 lines, split the change (e.g. a stack of Pull Requests: schema and migration, backend, frontend) or say in
  the description why it cannot be split and where the reviewer should start.
- Keep refactorings, formatting and dependency updates out of feature Pull Requests.
- Put each migration in a Pull Request that reviewers from `kleinkram-backend` can read on its own.

### Code owners and learning reviewers

Each area in [`.github/CODEOWNERS`](https://github.com/leggedrobotics/kleinkram/blob/dev/.github/CODEOWNERS) belongs to a
team of at least three people. An area that only one person knows well gets a **learning reviewer**: they are added to
the team, review every Pull Request of the area together with the experienced owner for the first weeks, and approve on
their own once the experienced owner agrees. Ask the owner of an area for a walkthrough before your first review there.

### Merging

- Pull Requests into `dev` are squashed. The title of the Pull Request becomes the commit message, so write it in the
  form `type(scope): summary`, e.g. `fix(cli): retry uploads after a timeout`.
- Release Pull Requests from `dev` into `main` use a merge commit, so that `main` keeps the commits of `dev`.
- The author merges their own Pull Request after approval. A maintainer may merge an approved Pull Request of an
  external contributor.

### Hotfixes

A hotfix for a released version is branched from `main` as `hotfix/…` and opened against `main`. It needs the same
checks and two maintainer approvals as a release. After the merge, cherry-pick the fix onto a branch from `dev` and
open a Pull Request into `dev`, so the next release keeps it.

## Release Workflow

When the `dev` branch is stable and ready for a new release, a maintainer opens a Pull Request from `dev` to `main`.
After two maintainer approvals, it is merged with a merge commit to create a new release.

1. **Bump the version on `dev`.** All packages and the CLI share one version number. Run one of

    ```bash
    pnpm bump         # 0.63.4 -> 0.63.5
    pnpm bump:minor   # 0.63.4 -> 0.64.0
    pnpm bump:major   # 0.63.4 -> 1.0.0
    ```

    This sets the version in every `package.json`, in `cli/setup.cfg` and in `KLEINKRAM_VERSION` of
    `self-hosting/.env.example`. `pnpm validateVersions` checks that they all
    match.

    Bumping the version does not block older clients by itself. Two separate checks exist:
    - **The `klein` CLI** compares its own version with the server's when a command starts. It refuses to run if the
      major versions differ and prints a warning if the minor versions differ. This check is part of the CLI commands
      only; the Python SDK and direct API calls skip it. Bump the minor version when the API changes in a way older
      CLIs should notice.
    - **The API server** rejects requests with `426 Upgrade Required` if the `kleinkram-client-version` header is
      missing or not a valid version, or if the version is in `FORBIDDEN_RANGES` in
      `backend/src/routing/middlewares/version-checker-middleware.service.ts`. That list blocks everything below
      `MIN_CLIENT_VERSION` (currently `0.67.0`, since older CLIs resolve metadata names globally), which the CLI also
      reads from `GET /cli/config`. To stop older CLIs and SDKs from talking to the new API, raise
      `MIN_CLIENT_VERSION` in the release.

2. **Open a Pull Request from `dev` to `main`.** The `check-version-number` workflow fails if the versions do not match
   or the version was not bumped. The required `dev-build` check builds the images without pushing them.

3. **Run the database migrations** on the production database if the release contains any, before merging. Pushing
   to `main` rolls out the new backend within minutes, and it must not run against the old schema. Check that each
   migration also works with the backend that is still running. See [Migrations](./migrations/migrations.md#release-checklist).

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
