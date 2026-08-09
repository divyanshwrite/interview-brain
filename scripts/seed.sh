#!/usr/bin/env bash
#
# One-command refresh: ingest -> link -> restart the query server.
#
#   ./scripts/seed.sh --fixtures   synthetic corpus (no Google credentials)
#   ./scripts/seed.sh              real Gmail + Drive (needs `bun run auth` first)
#
# Why this script exists rather than a bare `bun run ingest`: PGLite is
# single-writer, so `gbrain serve --http` holds an exclusive lock on the
# database and any CLI write fails while it is running. Ingest and query
# cannot overlap. This script sequences them — stop the server, write, bring
# it back up — so the constraint is handled instead of hit.

set -euo pipefail

export PATH="$HOME/.bun/bin:$PATH"

PORT="${GBRAIN_PORT:-8787}"
MODE="${1:-}"

log() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# --- 1. stop the query server so the CLI can take the write lock ------------
if pgrep -f "gbrain serve" > /dev/null 2>&1; then
  log "Stopping gbrain serve (PGLite is single-writer) ..."
  pkill -f "gbrain serve" || true
  # Wait for the lock to clear rather than racing it.
  for _ in $(seq 1 20); do
    pgrep -f "gbrain serve" > /dev/null 2>&1 || break
    sleep 0.5
  done
fi

# --- 2. ingest + link -------------------------------------------------------
log "Ingesting ..."
if [ "$MODE" = "--fixtures" ]; then
  bun run connectors/ingest.ts --fixtures
else
  bun run connectors/ingest.ts
fi

# --- 3. embeddings, if a provider is configured -----------------------------
# Any of these keys enables vector search. OpenRouter is the common case here:
# one key serves both the agent and gbrain's embeddings.
if [ -n "${OPENROUTER_API_KEY:-}" ] || [ -n "${ZEROENTROPY_API_KEY:-}" ] || \
   [ -n "${OPENAI_API_KEY:-}" ] || [ -n "${VOYAGE_API_KEY:-}" ]; then
  log "Embedding new chunks ..."
  gbrain embed --stale || echo "  (embedding failed — retrieval falls back to keyword search)"
else
  log "No embedding provider configured — retrieval will use BM25 keyword search."
  echo "  That works, but it matches literal words only. To enable vector search:"
  echo "    gbrain config set embedding_model openrouter:openai/text-embedding-3-small"
  echo "    gbrain config set embedding_dimensions 1536"
  echo "    gbrain reindex && ./scripts/seed.sh ${MODE}"
fi

# --- 4. health --------------------------------------------------------------
log "Health check ..."
gbrain doctor --json 2>/dev/null | head -c 200
echo

# --- 5. bring the query server back up --------------------------------------
log "Starting gbrain serve on :${PORT} ..."
gbrain serve --http --port "$PORT" --enable-dcr-insecure > /tmp/gbrain-serve.log 2>&1 &

for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORT/health" > /dev/null 2>&1; then
    log "Ready."
    curl -s "http://127.0.0.1:$PORT/health"
    echo
    echo
    echo "Next:  bun run dev   → http://localhost:3000"
    exit 0
  fi
  sleep 1
done

echo "gbrain serve did not come up. See /tmp/gbrain-serve.log" >&2
exit 1
