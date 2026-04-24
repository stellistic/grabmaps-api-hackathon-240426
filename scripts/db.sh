#!/usr/bin/env bash
# Read-only psql wrapper used by the db-explorer subagent.
# Uses $AGENT_READER_URL which points at the agent_reader user (SELECT-only).
#
# Usage:
#   ./scripts/db.sh "SELECT count(*) FROM places;"
#   ./scripts/db.sh "SELECT name, neighborhood FROM places LIMIT 5;"
#
# If you see "extension postgis is not allow-listed", go to the Azure portal,
# add POSTGIS to azure.extensions server parameters, restart, then retry.

set -euo pipefail

if [[ -z "${AGENT_READER_URL:-}" ]]; then
  echo "ERROR: AGENT_READER_URL not set. Export it from .env.local or your shell." >&2
  exit 1
fi

if [[ $# -eq 0 ]]; then
  echo "Usage: $0 \"SELECT ...\"" >&2
  exit 1
fi

QUERY="$1"

# Guard: refuse anything that looks like a write. The agent_reader role denies it
# anyway, but failing fast here gives a clearer error than a permission denied.
if echo "$QUERY" | grep -iE '\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|TRUNCATE|GRANT|REVOKE)\b' > /dev/null; then
  echo "ERROR: write statements are not allowed from this wrapper." >&2
  exit 2
fi

psql "$AGENT_READER_URL" \
  --pset pager=off \
  --pset format=aligned \
  --pset null='∅' \
  -c "$QUERY"
