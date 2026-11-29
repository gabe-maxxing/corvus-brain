#!/usr/bin/env bash
# Environment overrides must reach the parser, reporter and lease policy together.
set -euo pipefail
export BRAIN_SEATS=amber,blue,operator BRAIN_DEFAULT_SEAT=amber BRAIN_COUNCIL_SEAT=blue
export BRAIN_MAX_LINE_LENGTH=20 BRAIN_LEASE_SECONDS=180 BRAIN_BEAT_SECONDS=30
cli=./scripts/brainbus
"$cli" check 'DONE T101 amber ok' | grep -F 'T101 amber'
if "$cli" check 'DONE T101 amber too many characters'; then exit 1; fi
"$cli" config | jq -e '.beat_seconds == 30 and .lease_seconds == 180'
"$cli" replay examples/night/brain/*.md | grep -F 'over_20,2.0'
if BRAIN_BEAT_SECONDS=200 "$cli" config; then exit 1; fi
