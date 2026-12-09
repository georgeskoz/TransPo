#!/usr/bin/env bash
# Takes a second, independent copy of the database and proves it restores.
#
# The managed database already keeps daily backups with point-in-time restore. This adds a copy
# that lives outside the database provider, and checks it: a backup nobody has restored is a hope,
# not a backup.
#
#   1. pg_dump DATABASE_URL to $BACKUP_DIR/transpo-<UTC time>.dump (custom format, compressed)
#   2. restore it into a scratch database on RESTORE_URL (a throwaway PostGIS server)
#   3. compare row counts of every table and the applied migrations with the live database
#   4. drop the scratch database, delete dumps older than BACKUP_KEEP_DAYS
#
# Exit code 0 = the dump restores and matches; anything else = alert someone.
# With deploy/docker-compose.prod.yml:  docker compose ... --profile tools run --rm backup
#
# Env:
#   DATABASE_URL       live database (read-only use)
#   RESTORE_URL        superuser URL of a scratch PostGIS server, e.g. postgres://postgres:x@restore-db/postgres
#   BACKUP_DIR         default /backups
#   BACKUP_KEEP_DAYS   default 14
#   BACKUP_TOLERANCE   rows a table may have gained between dump and comparison, in percent (default 1)
#   OPS_WEBHOOK_URL    optional: POSTed a one-line JSON result (e.g. a Slack or uptime "push" URL)
set -euo pipefail

: "${DATABASE_URL:?set DATABASE_URL}"
: "${RESTORE_URL:?set RESTORE_URL (scratch PostGIS server)}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
TOLERANCE="${BACKUP_TOLERANCE:-1}"
SCRATCH="transpo_restore_check"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump="$BACKUP_DIR/transpo-$stamp.dump"

notify() {
  echo "$2"
  if [[ -n "${OPS_WEBHOOK_URL:-}" ]] && command -v curl >/dev/null; then
    curl -fsS -m 10 -X POST -H 'content-type: application/json' \
      --data "{\"text\":\"TransPo backup check: $1 - $2\"}" "$OPS_WEBHOOK_URL" >/dev/null || true
  fi
}
fail() { notify FAILED "$1"; exit 1; }
trap 'fail "stopped at line $LINENO"' ERR

# URL of the scratch database on the restore server (same credentials, other database name).
scratch_url() { python3 - "$RESTORE_URL" "$SCRATCH" <<'PY' 2>/dev/null || sed -E "s#/[^/?]*(\?|$)#/$SCRATCH\1#" <<<"$RESTORE_URL"
import sys, urllib.parse as u
p = u.urlsplit(sys.argv[1]); print(u.urlunsplit(p._replace(path='/' + sys.argv[2])))
PY
}
SCRATCH_URL="$(scratch_url)"

mkdir -p "$BACKUP_DIR"
echo "dumping to $dump"
pg_dump --format=custom --no-owner --no-privileges --file="$dump" "$DATABASE_URL"
size=$(du -h "$dump" | cut -f1)

psql -q -v ON_ERROR_STOP=1 "$RESTORE_URL" -c "DROP DATABASE IF EXISTS $SCRATCH" -c "CREATE DATABASE $SCRATCH"
# Extensions first (managed servers list them in the dump but the scratch server needs them created).
psql -q -v ON_ERROR_STOP=1 "$SCRATCH_URL" -c "CREATE EXTENSION IF NOT EXISTS postgis" -c "CREATE EXTENSION IF NOT EXISTS pgcrypto"
# --exit-on-error is off on purpose: "extension already exists"-style notices are not data loss;
# the row-count comparison below is what decides.
pg_restore --no-owner --no-privileges --dbname="$SCRATCH_URL" "$dump" 2>/tmp/pg_restore.log || true

# Row counts of every user table (exact count; the database is small enough for this to be quick).
COUNT_SQL="
SELECT format('SELECT %L AS t, count(*) AS n FROM %I.%I', table_schema || '.' || table_name, table_schema, table_name)
  FROM information_schema.tables
 WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema', 'tiger', 'topology')
   AND table_name <> 'spatial_ref_sys'
 ORDER BY 1
"
counts() { printf '%s\n\\gexec\n' "$COUNT_SQL" | psql -qAtX -F ' ' -v ON_ERROR_STOP=1 "$1"; }
counts "$DATABASE_URL" | sort >/tmp/live.counts
counts "$SCRATCH_URL" | sort >/tmp/restored.counts

problems=$(awk -v tol="$TOLERANCE" '
  NR == FNR { live[$1] = $2; next }
  { restored[$1] = $2 }
  END {
    for (t in live) {
      if (!(t in restored)) { print "missing table " t; continue }
      # The live database keeps changing after the dump (new trips, expired codes cleaned up):
      # allow a small difference either way, never a missing table or a large gap.
      d = live[t] - restored[t]; if (d < 0) d = -d
      if (d > (live[t] * tol / 100) + 5)
        print t ": live " live[t] ", restored " restored[t]
    }
  }' /tmp/live.counts /tmp/restored.counts)

mig_live=$(psql -qAtX "$DATABASE_URL" -c "SELECT string_agg(name, ',' ORDER BY name) FROM schema_migrations")
mig_restored=$(psql -qAtX "$SCRATCH_URL" -c "SELECT string_agg(name, ',' ORDER BY name) FROM schema_migrations")
[[ "$mig_live" == "$mig_restored" ]] || problems+=$'\n'"migrations differ"

psql -q "$RESTORE_URL" -c "DROP DATABASE IF EXISTS $SCRATCH"
find "$BACKUP_DIR" -name 'transpo-*.dump' -mtime +"$KEEP_DAYS" -delete

tables=$(wc -l </tmp/live.counts)
if [[ -n "${problems//[$'\n ']/}" ]]; then
  echo "$problems"
  tail -20 /tmp/pg_restore.log || true
  fail "restore of $dump does not match: $(echo "$problems" | head -3 | tr '\n' ';')"
fi
trap - ERR
notify OK "$dump ($size) restored, $tables tables match"
