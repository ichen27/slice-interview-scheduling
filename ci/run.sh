#!/usr/bin/env bash
# The project's checks, the same locally and in CI: bash ci/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== Tools installed"
npm ci --no-fund --no-audit

echo "== Types"
npm run --silent types

echo "== Tests"
npm test --silent

echo "== The app, as Slice OS would take it"
npm run --silent check
