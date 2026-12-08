#!/usr/bin/env bash
# Runs the checks of the `eslint` workflow and the docs drift checks locally.
# pre-commit fixes Python formatting in place; review and commit what it changes.
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$*"; }

if ! command -v pre-commit >/dev/null; then
    echo "pre-commit is missing: pip install pre-commit" >&2
    exit 1
fi

step "docs sidebar"
python3 .github/scripts/check_docs_drift.py sidebar

PYTHON=python3
[ -x cli/.venv/bin/python ] && PYTHON=cli/.venv/bin/python
if "$PYTHON" -c 'import kleinkram' 2>/dev/null; then
    step "docs cli"
    "$PYTHON" .github/scripts/check_docs_drift.py cli
else
    echo "skipping the docs cli check: install the CLI with pip install -e cli" >&2
fi

step "pre-commit (black, flake8, isort, yaml, whitespace)"
SKIP=eslint,prettier pre-commit run --all-files --show-diff-on-failure

step "quasar prepare"
(cd frontend && sh ./create_build_info.sh && pnpm exec quasar prepare)

step "type-check"
pnpm run type-check

step "lint"
pnpm run lint:check

step "prettier"
pnpm run prettier:check
