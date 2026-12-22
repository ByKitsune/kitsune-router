#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp" DATA_DIR="$tmp/data" NEXT_TELEMETRY_DISABLED=1
export KITSUNE_ROUTER_MIGRATION=skip DISABLE_BACKGROUND_TOKEN_REFRESH=1 MODEL_CATALOG_SYNC=off
export RUN_LIVE_TESTS=0 RUN_REAL=0 RUN_E2E=0 AG_CACHE_TEST=0 KITSUNE_ROUTER_DISABLE_MITM=1
export JWT_SECRET=long-random-test-secret-place-holder-for-kitsune-tests-local-only
bun --no-env-file run test --maxWorkers=3 --testTimeout=30000 --reporter=dot \
  tests/unit/9router-*.test.js \
  tests/unit/credential-routing-fences.test.js \
  tests/unit/stream-reasoning-preservation.test.js \
  tests/unit/upstream-capacity-regression.test.js \
  tests/unit/provider-model-probe-alias.test.js \
  tests/unit/reconciliation-cli-api-client.test.js \
  tests/unit/release-consistency.test.js \
  tests/unit/runtime-i18n.test.js \
  tests/unit/provider-speed-ui.test.js \
  tests/unit/react-warning-behavior.test.js \
  tests/unit/providers-status-filter.test.js \
  tests/unit/responses-namespace-*.test.js \
  tests/unit/usage-key-report.test.js \
  tests/unit/reconciliation-usage-pricing-ui.test.js \
  tests/unit/usage-stats-overlay.test.js \
  tests/unit/usage-stream-listener-leak.test.js \
  tests/unit/usage-compact-notation.test.js \
  tests/unit/request-details-tab.test.js \
  tests/unit/executor-can-refresh.test.js \
  tests/unit/custom-model-capabilities-3752.test.js \
  tests/unit/declared-capabilities-provider-scope.test.js \
  tests/unit/vision-capability-routing.test.js \
  tests/unit/antigravity-*.test.js \
  tests/unit/*google*.test.js \
  tests/unit/*gemini*.test.js \
  tests/unit/client-*.test.js \
  tests/unit/*refresh-client*.test.js \
  tests/unit/usage-producer-admission.test.js \
  tests/unit/reconciliation-transport-native-usage.test.js \
  tests/unit/*account-fallback*.test.js \
  tests/unit/*chat-fallback*.test.js \
  tests/unit/*policy*denial*.test.js \
  tests/unit/*claude*5*.test.js \
  tests/unit/*codex*wire*.test.js \
  tests/unit/*project*id*.test.js \
  tests/unit/*response*claude*.test.js \
  tests/unit/*provider*registry*.test.js \
  tests/unit/deep-chat-routing-failure.test.js \
  tests/unit/release-contracts.test.js \
  tests/unit/*claude*.test.js \
  tests/unit/*codex*.test.js \
  tests/unit/*token-refresh*.test.js \
  tests/unit/*refresh-project*.test.js \
  tests/unit/provider-catalog-strict-egress.test.js \
  tests/unit/upstream-combo-terminal-public.test.js \
  tests/unit/reconciliation-transport-delegated.test.js \
  tests/unit/reconciliation-request-body-chat.test.js \
  tests/unit/*model-lifecycle*.test.js \
  tests/unit/*pricing*coverage*.test.js \
  tests/unit/db-import-cache-public.test.js \
  tests/unit/*embedding*.test.js \
  tests/unit/mitm-upstream-tls.test.js \
  tests/unit/mitm-startup.test.js \
  tests/unit/*background*refresh*.test.js \
  tests/unit/dashboard-guard.test.js \
  tests/unit/*image*.test.js \
  tests/unit/*search*.test.js \
  tests/unit/usage-core-cancellation.test.js \
  tests/unit/deep-provider-services-initial-oauth-redirects.test.js
