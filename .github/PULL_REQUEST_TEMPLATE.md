## What and why

<!-- What changes for users, action authors, operators or contributors, and why. Link the issue: "Closes #123". -->

## How to review

<!-- Where to start reading, what is generated or mechanical, what you are unsure about. -->

## Testing

<!-- What you ran (e.g. `pnpm verify`, the backend tests of the area, `pytest cli/tests`) and what you checked by hand. -->

## Checklist

- [ ] I read the whole diff myself and can explain every line of it.
- [ ] One change: the Pull Request does not mix a refactor, a feature and unrelated fixes. Under about 400 changed lines
      without generated files, or the description says why it cannot be split.
- [ ] Docs updated in this Pull Request, or the description says why none are needed.
- [ ] Migrations, if any: generated with `migration:generate:clean`, read line by line, and their caveats (locks, long
      backfills, manual steps, compatibility with the running backend) are listed below.
- [ ] Breaking changes, if any, are listed below for the release notes.

## Coding agent

<!-- Delete this section if you wrote the change without one. -->

- Agent and model:
- What it wrote (all, the tests, a first draft …):
- [ ] The bot review comments are answered or resolved.

## Migration caveats and breaking changes

<!-- Delete if there are none. -->
