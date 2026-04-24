#!/usr/bin/env bash
# Vercel log fetch wrapper used by the log-investigator subagent.
# Defaults to the last 5 minutes of logs from the production deployment.
#
# Usage:
#   ./scripts/logs.sh               # last 5 min
#   ./scripts/logs.sh 15            # last 15 min
#   ./scripts/logs.sh 5 grep-term   # last 5 min, filter to grep-term
#
# Assumes `vercel` CLI is installed and you're linked to the project
# (run `vercel link` once).

set -euo pipefail

MINUTES=${1:-5}
GREP_TERM=${2:-}

SINCE="${MINUTES}m"

if [[ -n "$GREP_TERM" ]]; then
  vercel logs --since "$SINCE" 2>/dev/null | grep --color=auto -i -E "$GREP_TERM"
else
  vercel logs --since "$SINCE" 2>/dev/null
fi
