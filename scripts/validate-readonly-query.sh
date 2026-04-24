#!/usr/bin/env bash
# PreToolUse hook for the db-explorer subagent.
# Reads tool input JSON from stdin, blocks any Bash command that looks like a
# SQL write operation. Belt-and-braces alongside the agent_reader GRANT.
#
# Called automatically by Claude Code — you do not invoke this directly.

set -euo pipefail

INPUT=$(cat)
COMMAND=$(echo "$INPUT" | jq -r '.tool_input.command // empty')

if [[ -z "$COMMAND" ]]; then
  exit 0
fi

# Block SQL write operations anywhere in the command string (case-insensitive)
if echo "$COMMAND" | grep -iE '\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|TRUNCATE|REPLACE|MERGE|GRANT|REVOKE)\b' > /dev/null; then
  echo "Blocked: db-explorer is read-only. Use SELECT queries only." >&2
  exit 2
fi

exit 0
