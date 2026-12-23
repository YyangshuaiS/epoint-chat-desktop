#!/usr/bin/env bash
# Fast & reliable sync of dist/ release assets to the cloud update server:
# 1) Primary mode: remote server pulls .exe/.blockmap directly from GitHub Release
#    via its local proxy (auto-probes socks5h://127.0.0.1:10808 etc., ~9 MB/s, ~10s),
#    and verifies SHA-256 against the CI-built local file before atomic move.
# 2) Fallback mode: if remote proxy pull fails, automatically falls back to
#    8-way parallel chunked SCP upload with per-chunk retries + SHA-256 verify.
# 3) Always updates latest.yml last (atomically) and retains only the latest 2 versions.
set -euo pipefail

if [ -z "${UPDATE_SSH_HOST:-}" ] || [ -z "${UPDATE_SSH_KEY:-}" ]; then
  echo "[sync-update] UPDATE_SSH_HOST or UPDATE_SSH_KEY not configured, skipping."
  exit 0
fi

PORT="${UPDATE_SSH_PORT:-22}"
USER="${UPDATE_SSH_USER:-ubuntu}"
REMOTE_DIR="${UPDATE_REMOTE_DIR:-/var/www/epoint-chat-desktop}"
REMOTE_PROXY="${UPDATE_REMOTE_PROXY:-}"
REPO="${GITHUB_REPOSITORY:-YyangshuaiS/epoint-chat-desktop}"
TAG="${GITHUB_REF_NAME:-}"
PARALLEL="${UPDATE_UPLOAD_PARALLEL:-8}"
CHUNK_SIZE_BYTES=$((10 * 1024 * 1024))

mkdir -p "$HOME/.ssh"
KEY_FILE="$HOME/.ssh/update_deploy_key"
printf '%s\n' "$UPDATE_SSH_KEY" | tr -d '\r' > "$KEY_FILE"
chmod 600 "$KEY_FILE"
ssh-keyscan -p "$PORT" "$UPDATE_SSH_HOST" >> "$HOME/.ssh/known_hosts" 2>/dev/null || true

SSH_OPTS=(-i "$KEY_FILE" -p "$PORT" -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
SCP_OPTS=(-i "$KEY_FILE" -P "$PORT" -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
TARGET="${USER}@${UPDATE_SSH_HOST}"

scp_with_retry() {
  local src="$1"
  local dst="$2"
  local attempt
  for attempt in 1 2 3; do
    if scp "${SCP_OPTS[@]}" "$src" "${TARGET}:${dst}"; then
      return 0
    fi
    echo "[sync-update] scp $(basename "$src") failed (attempt ${attempt}/3), retrying in 3s..." >&2
    sleep 3
  done
  return 1
}

try_remote_proxy_pull() {
  local file="$1"
  local base
  base="$(basename "$file")"
  local local_sha
  local_sha="$(sha256sum "$file" | awk '{print $1}')"

  if [ -z "$TAG" ]; then
    return 1
  fi

  local download_url="https://github.com/${REPO}/releases/download/${TAG}/${base}"
  echo "[sync-update] Attempting fast remote proxy pull for ${base} from ${TAG}..."

  ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- "$REMOTE_DIR" "$base" "$download_url" "$local_sha" "$REMOTE_PROXY" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
BASE="$2"
URL="$3"
EXPECTED_SHA="$4"
CONFIGURED_PROXY="$5"

TMP_FILE="${REMOTE_DIR}/${BASE}.uploading"
rm -f "$TMP_FILE"

PROXIES=()
if [ -n "$CONFIGURED_PROXY" ]; then
  PROXIES+=("$CONFIGURED_PROXY")
fi
PROXIES+=(
  "socks5h://127.0.0.1:10808"
  "http://127.0.0.1:10809"
  "http://127.0.0.1:10810"
  "http://127.0.0.1:10808"
)

for proxy in "${PROXIES[@]}"; do
  echo "[remote] Trying proxy ${proxy} -> ${BASE}"
  if curl -fSL --proxy "$proxy" --connect-timeout 8 --max-time 180 --retry 2 --retry-delay 2 -o "$TMP_FILE" "$URL"; then
    ACTUAL_SHA="$(sha256sum "$TMP_FILE" | awk '{print $1}')"
    if [ "$ACTUAL_SHA" = "$EXPECTED_SHA" ]; then
      chmod 644 "$TMP_FILE"
      mv -f "$TMP_FILE" "${REMOTE_DIR}/${BASE}"
      echo "[remote] Verified SHA-256 and installed ${BASE} via ${proxy}"
      exit 0
    else
      echo "[remote] SHA-256 mismatch via ${proxy} (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})" >&2
      rm -f "$TMP_FILE"
    fi
  else
    rm -f "$TMP_FILE"
  fi
done

exit 1
REMOTE_EOF
}

upload_via_scp_fallback() {
  local file="$1"
  local base
  base="$(basename "$file")"
  local size
  size="$(wc -c < "$file" | tr -d '[:space:]')"
  local local_sha
  local_sha="$(sha256sum "$file" | awk '{print $1}')"

  if [ "$size" -lt "$CHUNK_SIZE_BYTES" ]; then
    echo "[sync-update] Direct SCP upload ${base} (${size} bytes)..."
    scp_with_retry "$file" "${REMOTE_DIR}/${base}.uploading"
    ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- "$REMOTE_DIR" "$base" "$local_sha" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
BASE="$2"
EXPECTED_SHA="$3"
ACTUAL_SHA="$(sha256sum "${REMOTE_DIR}/${BASE}.uploading" | awk '{print $1}')"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  rm -f "${REMOTE_DIR}/${BASE}.uploading"
  echo "[remote] SHA-256 mismatch for ${BASE}" >&2
  exit 1
fi
chmod 644 "${REMOTE_DIR}/${BASE}.uploading"
mv -f "${REMOTE_DIR}/${BASE}.uploading" "${REMOTE_DIR}/${BASE}"
REMOTE_EOF
    return 0
  fi

  local tmp_local
  tmp_local="$(mktemp -d)"
  local remote_chunks="${REMOTE_DIR}/.chunks-${base}-$$"

  split -b 10m -d -a 3 "$file" "${tmp_local}/part_"
  local parts=("${tmp_local}"/part_*)
  echo "[sync-update] Parallel SCP fallback for ${base} (${size} bytes, ${#parts[@]} chunks, concurrency ${PARALLEL})..."

  ssh "${SSH_OPTS[@]}" "$TARGET" "rm -rf '${remote_chunks}' && mkdir -p '${remote_chunks}'"

  local pids=()
  local running=0
  local failed=0
  local part
  for part in "${parts[@]}"; do
    local pbase
    pbase="$(basename "$part")"
    (
      scp_with_retry "$part" "${remote_chunks}/${pbase}"
    ) &
    pids+=("$!")
    running=$((running + 1))
    if [ "$running" -ge "$PARALLEL" ]; then
      if ! wait "${pids[0]}"; then
        failed=1
      fi
      pids=("${pids[@]:1}")
      running=$((running - 1))
    fi
  done

  local pid
  for pid in "${pids[@]}"; do
    if ! wait "$pid"; then
      failed=1
    fi
  done

  rm -rf "$tmp_local"

  if [ "$failed" -ne 0 ]; then
    ssh "${SSH_OPTS[@]}" "$TARGET" "rm -rf '${remote_chunks}'" || true
    echo "[sync-update] Parallel SCP upload failed for ${base}" >&2
    return 1
  fi

  ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- "$REMOTE_DIR" "$base" "$remote_chunks" "$local_sha" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
BASE="$2"
CHUNKS="$3"
EXPECTED_SHA="$4"
cat "${CHUNKS}"/part_* > "${REMOTE_DIR}/${BASE}.uploading"
rm -rf "${CHUNKS}"
ACTUAL_SHA="$(sha256sum "${REMOTE_DIR}/${BASE}.uploading" | awk '{print $1}')"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  rm -f "${REMOTE_DIR}/${BASE}.uploading"
  echo "[remote] SHA-256 mismatch for ${BASE}" >&2
  exit 1
fi
chmod 644 "${REMOTE_DIR}/${BASE}.uploading"
mv -f "${REMOTE_DIR}/${BASE}.uploading" "${REMOTE_DIR}/${BASE}"
REMOTE_EOF
  echo "[sync-update] Fallback upload verified and installed ${base}."
}

sync_asset() {
  local file="$1"
  local size
  size="$(wc -c < "$file" | tr -d '[:space:]')"
  # Small files (< 1MB, e.g. latest.yml & .blockmap) upload directly in <1s;
  # large files try remote proxy pull first (~10s), falling back to parallel SCP.
  if [ "$size" -ge 1048576 ]; then
    if try_remote_proxy_pull "$file"; then
      return 0
    fi
    echo "[sync-update] Remote proxy pull unavailable, switching to parallel SCP fallback..." >&2
  fi
  upload_via_scp_fallback "$file"
}

ssh "${SSH_OPTS[@]}" "$TARGET" "mkdir -p '${REMOTE_DIR}'"

# 1. Sync installers and blockmaps first
for f in dist/*.exe dist/*.exe.blockmap; do
  [ -f "$f" ] || continue
  sync_asset "$f"
done

# 2. Atomically replace latest.yml last
if [ -f dist/latest.yml ]; then
  sync_asset dist/latest.yml
fi

# 3. Retain only the latest 2 versions and clean up temporary files
ssh "${SSH_OPTS[@]}" "$TARGET" bash -s -- "$REMOTE_DIR" <<'REMOTE_EOF'
set -euo pipefail
REMOTE_DIR="$1"
cd "$REMOTE_DIR"
rm -rf .chunks-* *.uploading
ls -1t *.exe 2>/dev/null | tail -n +3 | while IFS= read -r old_exe; do
  rm -f "$old_exe" "${old_exe}.blockmap"
done
ls -lh "$REMOTE_DIR"
REMOTE_EOF
echo "[sync-update] Cloud update feed sync completed."
