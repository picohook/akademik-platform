#!/usr/bin/env bash
# Isolated acceptance of the real backup-oracle.sh; never uses production paths.
# Requires Docker, age, age-keygen, Python 3 and a Linux shell (or WSL).
set -euo pipefail
for cmd in docker age age-keygen python3; do
  command -v "$cmd" >/dev/null || { echo "Missing prerequisite: $cmd" >&2; exit 2; }
done
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(mktemp -d "${TMPDIR:-/tmp}/libread-backup-acceptance.XXXXXXXX")
container="libread-backup-acceptance-$(date +%s)-$$"
started=0
cleanup() {
  if [ "$started" = 1 ]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$root"
}
trap cleanup EXIT
mkdir -p "$root/live/data/uploads" "$root/live/data/ocr" "$root/live/seed" \
  "$root/live/config" "$root/v137/config" "$root/v137/releases/fixture/config" \
  "$root/backups" "$root/status" "$root/unpacked"
printf 'fixture PDF\n' > "$root/live/seed/sample.pdf"
printf 'fixture upload\n' > "$root/live/data/uploads/fixture.txt"
printf 'FIXTURE_ONLY=1\n' > "$root/live/config/web-runtime.env"
printf 'FIXTURE_ONLY=1\n' > "$root/v137/config/reader-integration.env"
printf 'FIXTURE_ONLY=1\n' > "$root/v137/releases/fixture/config/web-release.env"
age-keygen -o "$root/key.txt" 2>/dev/null
recipient=$(age-keygen -y "$root/key.txt")
# No host port, bind mounts, production data, or production credentials.
docker run -d --name "$container" -e POSTGRES_HOST_AUTH_METHOD=trust \
  -e POSTGRES_DB=fixture postgres:16-alpine >/dev/null
started=1
ready=0
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -U postgres -d fixture >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ "$ready" = 1 ] || { echo 'Fixture PostgreSQL did not start' >&2; exit 1; }
docker exec -i "$container" psql -U postgres -d fixture -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE TABLE schema_migrations(filename text PRIMARY KEY);
INSERT INTO schema_migrations VALUES ('fixture-only.sql');
CREATE TABLE acceptance_probe(id integer PRIMARY KEY, value text);
INSERT INTO acceptance_probe VALUES (1, 'backup-roundtrip');
SQL
export BACKUP_AGE_RECIPIENT="$recipient" LIVE_ROOT="$root/live" V137_ROOT="$root/v137"
export DB_CONTAINER="$container" DB_NAME=fixture DB_SUPERUSER=postgres
export BACKUP_DIR="$root/backups" LIBREAD_OPS_STATUS_DIR="$root/status"
export DOCKER_CMD=docker SUDO_CMD=env BACKUP_ALLOW_LOCAL_ONLY=1 BACKUP_RCLONE_REMOTE=''
export BACKUP_ROLES_FLAGS=--no-role-passwords KEEP_LOCAL=7 MIN_FREE_MB=1
bash "$script_dir/backup-oracle.sh"
archives=("$root/backups"/*.tar.gz.age)
[ "${#archives[@]}" = 1 ] && [ -f "${archives[0]}" ]
archive="${archives[0]}"
(cd "$root/backups" && sha256sum -c "$(basename "$archive").sha256")
age -d -i "$root/key.txt" "$archive" | tar -xz -C "$root/unpacked"
docker exec "$container" createdb -U postgres restored
docker exec -i "$container" pg_restore -U postgres -d restored --exit-on-error < "$root/unpacked/db/akademik.dump"
[ "$(docker exec "$container" psql -U postgres -d restored -Atc 'select value from acceptance_probe where id=1')" = backup-roundtrip ]
[ "$(docker exec "$container" psql -U postgres -d restored -Atc 'select filename from schema_migrations')" = fixture-only.sql ]
(cd "$root/unpacked" && sed -n '/^[a-f0-9]\{64\}  /p' manifest.txt | sha256sum -c -)
tar -tf "$root/unpacked/files/seed.tar" | grep -qx 'seed/sample.pdf'
for name in web-runtime.env reader-integration.env web-release.env; do
  tar -tf "$root/unpacked/config/config.tar" | grep -q "/$name$"
done
python3 - "$root/status/backup.json" "$archive" <<'PY'
import hashlib, json, pathlib, sys
status = json.loads(pathlib.Path(sys.argv[1]).read_text())
assert status['status'] == 'success' and status['scope'] == 'local'
assert status['archiveSha256'] == hashlib.sha256(pathlib.Path(sys.argv[2]).read_bytes()).hexdigest()
assert set(status) == {'status', 'scope', 'completedAt', 'archiveSha256'}
PY
# A subsequent failed invocation must not replace the last successful record.
cp "$root/status/backup.json" "$root/previous-status.json"
cp "$root/backups/last-success" "$root/previous-success"
if DB_CONTAINER="${container}-absent" bash "$script_dir/backup-oracle.sh"; then
  echo 'Expected missing-container failure' >&2; exit 1
fi
cmp "$root/previous-status.json" "$root/status/backup.json"
cmp "$root/previous-success" "$root/backups/last-success"
echo 'PASS: real backup script, encrypted archive, PostgreSQL roundtrip, status SHA and failed-run preservation'
echo 'Scope: local-only isolated fixture; offsite upload and production mount are not tested.'
