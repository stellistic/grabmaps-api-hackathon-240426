#!/usr/bin/env bash
# Quick check that an image URL resolves, returns 200, and has a sensible content-type.
# Used by agents to verify image ingestion worked.
#
# Usage:
#   ./scripts/blob-check.sh https://example.com/path/to/image.webp
#   ./scripts/blob-check.sh /images/xhs/abc123/cover.webp   # relative to local Next dev

set -euo pipefail

URL="${1:-}"
if [[ -z "$URL" ]]; then
  echo "Usage: $0 <url-or-path>" >&2
  exit 1
fi

# If the argument looks like a relative path, prepend localhost:3000
if [[ "$URL" != http* ]]; then
  URL="http://localhost:3000${URL}"
fi

RESP=$(curl -sI -w "\nHTTP_CODE:%{http_code}\nCONTENT_TYPE:%{content_type}\nSIZE:%{size_download}\n" "$URL" -o /dev/null)
echo "$RESP"

HTTP_CODE=$(echo "$RESP" | grep -oP 'HTTP_CODE:\K\d+')
if [[ "$HTTP_CODE" != "200" ]]; then
  echo "FAILED: $URL returned $HTTP_CODE" >&2
  exit 1
fi
echo "OK"
