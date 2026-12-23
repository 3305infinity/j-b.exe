#!/usr/bin/env bash
#
# Export one large table in chunks, over a single connection.
#
#     bash scripts/diagnostics/backup-large-table.sh Opportunity /c/jb-backups/jb-… 500
#
# ## Why this shape
#
# Supabase's pooler closes a connection that streams one COPY for too
# long, which put `Opportunity` (325 MB) and `OpportunitySource` (241 MB)
# out of pg_dump's reach — three attempts, three "SSL connection has been
# closed unexpectedly" part way through a COPY.
#
# Chunking fixes the duration problem, but chunking with one psql process
# per chunk replaces it with a reconnect problem: a fresh connection every
# few seconds got refused often enough to need three attempts a chunk.
#
# So boundaries are computed once, and every chunk runs as its own short
# \copy inside a SINGLE psql session. One connection, continuously busy,
# each individual COPY lasting seconds.
#
# Restore, together with the _schema.sql the per-table run wrote:
#     psql -d "$TARGET" -f _schema.sql
#     cat Opportunity.chunk-*.csv | psql -d "$TARGET" \
#       -c '\copy "Opportunity" FROM STDIN WITH (FORMAT csv)'
#
# The run verifies itself: summed chunk rows must equal the table's own
# count. A shortfall exits non-zero, because the point of a backup is
# knowing whether it is real.
set -uo pipefail

TABLE="${1:?table name required}"
DEST="${2:?destination directory required}"
CHUNK="${3:-500}"
IMAGE="postgres:17-alpine"

cd "$(dirname "$0")/../.." || exit 1
DB=$(grep -m1 '^DATABASE_URL=' .env | sed 's/^DATABASE_URL=//' | tr -d '"'"'"'')
[ -n "$DB" ] || { echo "DATABASE_URL not found" >&2; exit 1; }
case "$DB" in *\?*) SEP="&";; *) SEP="?";; esac
CONN="${DB}${SEP}keepalives=1&keepalives_idle=20&keepalives_interval=10&keepalives_count=6"

inpg() { MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" -v "$DEST":/backup "$IMAGE" sh -c "$1"; }

rm -f "${DEST:?}/${TABLE:?}".chunk-*.csv "${DEST:?}/${TABLE:?}.manifest"

TOTAL=$(inpg "psql -At -d \"\$PGCONN\" -c 'select count(*) from \"$TABLE\"'" 2>/dev/null | tr -d '\r')
[ -n "$TOTAL" ] || { echo "could not count $TABLE" >&2; exit 1; }
echo "$TABLE: $TOTAL rows, chunks of $CHUNK"

# Boundaries once, so no chunk pays for an OFFSET scan.
inpg "psql -At -d \"\$PGCONN\" -c \"select id from (select id, row_number() over (order by id) rn from \\\"$TABLE\\\") x where (rn - 1) % $CHUNK = 0 order by id\"" 2>/dev/null | tr -d '\r' > "$DEST/.bounds"
echo "  $(wc -l < "$DEST/.bounds" | tr -d ' ') chunk boundaries"

: > "$DEST/.chunks.sql"
I=0
PREV=""
while read -r ID; do
  [ -z "$ID" ] && continue
  I=$((I + 1))
  if [ -n "$PREV" ]; then
    F=$(printf '%s.chunk-%04d.csv' "$TABLE" "$((I - 1))")
    printf '\\copy (select * from "%s" where id >= '"'"'%s'"'"' and id < '"'"'%s'"'"' order by id) to '"'"'/backup/%s'"'"' with (format csv)\n' \
      "$TABLE" "$PREV" "$ID" "$F" >> "$DEST/.chunks.sql"
  fi
  PREV="$ID"
done < "$DEST/.bounds"
F=$(printf '%s.chunk-%04d.csv' "$TABLE" "$I")
printf '\\copy (select * from "%s" where id >= '"'"'%s'"'"' order by id) to '"'"'/backup/%s'"'"' with (format csv)\n' \
  "$TABLE" "$PREV" "$F" >> "$DEST/.chunks.sql"

echo "  running $(wc -l < "$DEST/.chunks.sql" | tr -d ' ') COPY statements on one connection"
for ATTEMPT in 1 2 3; do
  if inpg "psql -v ON_ERROR_STOP=1 -d \"\$PGCONN\" -f /backup/.chunks.sql" >/dev/null 2>"$DEST/.err"; then
    break
  fi
  echo "  session attempt $ATTEMPT failed: $(tail -1 "$DEST/.err")"
  [ "$ATTEMPT" = "3" ] && { echo "  giving up on $TABLE" >&2; exit 1; }
  sleep 10
done

WRITTEN=$(cat "$DEST/$TABLE".chunk-*.csv 2>/dev/null | wc -l | tr -d ' ')
echo "$TABLE $WRITTEN $TOTAL" > "$DEST/$TABLE.manifest"
rm -f "${DEST:?}/.bounds" "${DEST:?}/.chunks.sql" "${DEST:?}/.err"

if [ "$WRITTEN" != "$TOTAL" ]; then
  echo "  INCOMPLETE: $WRITTEN of $TOTAL rows" >&2
  exit 1
fi
echo "  complete: $WRITTEN rows"
