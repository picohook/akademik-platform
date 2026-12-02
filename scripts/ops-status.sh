#!/usr/bin/env bash
# Optional, non-secret status publication. The operator provisions this dedicated
# directory; never mount the backup/config directory in the web container.
write_ops_status() {
  [ -n "${LIBREAD_OPS_STATUS_DIR:-}" ] || return 0
  local kind="$1" result="$2" scope="$3" sha="${4:-}" tmp
  case "$kind:$result:$scope" in
    backup:success:local|backup:success:offsite|restore:success:production|restore:success:generic|restore:failed:production|restore:failed:generic) ;;
    *) return 1 ;;
  esac
  [[ "$sha" =~ ^[a-f0-9]{64}$ || -z "$sha" ]] || return 1
  tmp=$(mktemp "$LIBREAD_OPS_STATUS_DIR/.${kind}.XXXXXX") || return 1
  if ! printf '{"status":"%s","scope":"%s","completedAt":"%s","archiveSha256":"%s"}\n' \
    "$result" "$scope" "$(date -u +%FT%TZ)" "$sha" >"$tmp"; then
    rm -f -- "$tmp"; return 1
  fi
  # Only timestamps, fixed enums and an archive hash. Readers need no secret access.
  chmod 644 "$tmp" && mv -f -- "$tmp" "$LIBREAD_OPS_STATUS_DIR/$kind.json" || {
    rm -f -- "$tmp"; return 1
  }
}
