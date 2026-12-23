#!/usr/bin/env bash
#
# Export a large table in chunks, each streamed over its own connection
# to the host's stdout.
#
#   backup-stream-chunks.sh <table> <dest> <chunk-rows> [column-list]
#
# ## Why
#
# This database's link to Supabase dies at roughly two minutes, whatever
# is being transferred — measured, not guessed: 500 rows of
# `OpportunitySource` reached 6.8 MB in 112 s and then "SSL connection
# has been closed unexpectedly", and the same happened writing to a bind
# mount, so it is the connection rather than local I/O.
#
# The fix is to size each chunk to finish well inside that window, and to
# stream it to the host rather than through a Docker bind mount. A
# fourth argument narrows the column list, which matters for one table
# here: `OpportunitySource.rawPayload` is 176.8 MB of jsonb whose
# detoasting is so slow that 351 rows exhausted the window, while 3,000
# rows of every other column took 6.7 s.
#
# Self-verifying: chunk row counts are summed with a CSV-aware reader —
# descriptions contain newlines, so `wc -l` would overcount badly — and
# compared against the table's own count.
set -uo pipefail

TABLE="${1:?table}"; DEST="${2:?dest}"; CHUNK="${3:-1000}"; COLS="${4:-*}"
# The column list travels through bash -> sh -c -> psql -c, and every
# layer strips a level of quoting. Pre-escaping the identifier quotes
# here is what stops `"opportunityId"` from closing the sh string.
COLS_ESC=${COLS//\"/\\\"}
IMAGE="postgres:17-alpine"

cd "$(dirname "$0")/../.." || exit 1
DB=$(grep -m1 '^DATABASE_URL=' .env | sed 's/^DATABASE_URL=//' | tr -d '"'"'"'')
case "$DB" in *\?*) SEP="&";; *) SEP="?";; esac
CONN="${DB}${SEP}keepalives=1&keepalives_idle=20&keepalives_interval=10&keepalives_count=6"

q() { MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" "$IMAGE" sh -c "psql -At -d \"\$PGCONN\" -c \"$1\"" 2>/dev/null | tr -d '\r'; }

TOTAL=$(q "select count(*) from \\\"$TABLE\\\"")
[ -n "$TOTAL" ] || { echo "cannot count $TABLE" >&2; exit 1; }
echo "$TABLE: $TOTAL rows, chunks of $CHUNK, columns: $COLS"

mapfile -t BOUNDS < <(q "select id from (select id, row_number() over (order by id) rn from \\\"$TABLE\\\") x where (rn-1) % $CHUNK = 0 order by id")
echo "  ${#BOUNDS[@]} chunks"

I=0
for IDX in "${!BOUNDS[@]}"; do
  I=$((I+1))
  LO="${BOUNDS[$IDX]}"
  NEXT=$((IDX+1))
  if [ "$NEXT" -lt "${#BOUNDS[@]}" ]; then
    WHERE="where id >= '${LO}' and id < '${BOUNDS[$NEXT]}'"
  else
    WHERE="where id >= '${LO}'"
  fi
  FILE=$(printf '%s/%s.chunk-%04d.csv' "$DEST" "$TABLE" "$I")
  OK=0
  for N in 1 2 3 4; do
    if MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" "$IMAGE" \
        sh -c "psql -v ON_ERROR_STOP=1 -d \"\$PGCONN\" -c \"\\copy (select $COLS_ESC from \\\"$TABLE\\\" $WHERE order by id) to stdout with (format csv)\"" \
        > "$FILE" 2>/dev/null; then OK=1; break; fi
    echo "    chunk $I retry $N"; sleep $((N*5))
  done
  [ "$OK" = "1" ] || { echo "  FAILED chunk $I" >&2; exit 1; }
  printf '  chunk %-4s %s bytes\n' "$I" "$(stat -c %s "$FILE")"
done

ROWS=$(cat "$DEST/$TABLE".chunk-*.csv 2>/dev/null | python -c "import sys,csv;csv.field_size_limit(10**9);print(sum(1 for _ in csv.reader(sys.stdin)))")
echo "$TABLE $ROWS $TOTAL $COLS" > "$DEST/$TABLE.manifest"
[ "$ROWS" = "$TOTAL" ] || { echo "  INCOMPLETE: $ROWS of $TOTAL" >&2; exit 1; }
echo "  complete: $ROWS rows"
