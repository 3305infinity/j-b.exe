#!/usr/bin/env bash
#
# Dump the production database one table at a time, retrying each.
#
#     bash scripts/diagnostics/backup-by-table.sh /c/jb-backups
#
# ## Why not just pg_dump
#
# The only route to this database is Supabase's session pooler, and a
# single pg_dump holds one connection open for the whole run. On a
# database this size that is long enough for the pooler to drop it —
# observed as "SSL connection has been closed unexpectedly" part way
# through a large COPY. A dump that dies at 40% is worse than no dump,
# because it looks like a backup.
#
# One connection per table keeps each COPY short, and a failure costs
# only that table's attempt rather than the whole run. The result is a
# directory of per-table archives plus a schema-only file, which
# pg_restore reads individually.
#
# Exit status is non-zero if any table failed after its retries, so this
# cannot quietly report success on a partial backup.
set -uo pipefail

OUT="${1:-/c/jb-backups}"
ATTEMPTS="${ATTEMPTS:-3}"
IMAGE="postgres:17-alpine"

cd "$(dirname "$0")/../.." || exit 1

DB=$(grep -m1 '^DATABASE_URL=' .env | sed 's/^DATABASE_URL=//' | tr -d '"'"'"'')
if [ -z "$DB" ]; then echo "DATABASE_URL not found in .env" >&2; exit 1; fi
case "$DB" in *\?*) SEP="&";; *) SEP="?";; esac
CONN="${DB}${SEP}keepalives=1&keepalives_idle=20&keepalives_interval=10&keepalives_count=6"

mkdir -p "$OUT"
STAMP=$(date +%Y%m%d-%H%M%S)
DEST="$OUT/jb-$STAMP"
mkdir -p "$DEST"
echo "Writing to $DEST"

run() {  # run <args...> inside a throwaway postgres container
  MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" -v "$DEST":/backup \
    "$IMAGE" sh -c "$1"
}

echo "== schema =="
run 'pg_dump --no-owner --no-acl --schema-only -d "$PGCONN" -f /backup/_schema.sql' \
  || { echo "schema dump failed" >&2; exit 1; }

TABLES=$(run 'psql -At -d "$PGCONN" -c "select tablename from pg_tables where schemaname='"'"'public'"'"' order by pg_total_relation_size(quote_ident(tablename)::regclass) asc"' | tr -d '\r')
if [ -z "$TABLES" ]; then echo "could not list tables" >&2; exit 1; fi

FAILED=""
for T in $TABLES; do
  OK=0
  for N in $(seq 1 "$ATTEMPTS"); do
    # Smallest tables first, so a run that is going to fail on the big
    # ones has already banked everything else.
    if run "pg_dump --no-owner --no-acl --format=custom --compress=0 -t 'public.\"$T\"' -d \"\$PGCONN\" -f /backup/$T.dump" 2>/dev/null; then
      SIZE=$(stat -c %s "$DEST/$T.dump" 2>/dev/null || echo 0)
      printf '  ok   %-32s %s MB\n' "$T" "$((SIZE / 1048576))"
      OK=1; break
    fi
    echo "  retry $N/$ATTEMPTS $T"
    sleep 5
  done
  [ "$OK" = "1" ] || { printf '  FAIL %s\n' "$T"; FAILED="$FAILED $T"; }
done

if [ -n "$FAILED" ]; then
  echo
  echo "INCOMPLETE — these tables did not dump:$FAILED"
  echo "Do not treat $DEST as a backup."
  exit 1
fi

echo
echo "Complete. $DEST"
du -sh "$DEST" 2>/dev/null
