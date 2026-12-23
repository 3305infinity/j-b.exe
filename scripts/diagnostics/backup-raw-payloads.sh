#!/usr/bin/env bash
#
# Back up OpportunitySource.rawPayload for the rows that re-ingestion
# cannot recover.
#
#     bash scripts/diagnostics/backup-raw-payloads.sh /c/jb-backups/jb-…
#
# ## Why only some rows
#
# `rawPayload` is the verbatim JSON an ATS returned for a listing. The
# retention plan prunes it and calls it reversible, because a connector
# can fetch the listing again — which is true for a listing that still
# exists. Measured on this database: 18,964 of 35,934 rows are still live
# at source, and 16,970 have `disappearedAt` set. For those 16,970 the
# upstream posting is gone, so "re-ingest it" is not a recovery path and
# pruning them would be permanent.
#
# Every row keeps its sourceId, externalId and externalUrl either way —
# that was checked, and none are null. What is lost for a disappeared row
# is the ability to re-derive intelligence from the original payload with
# better extraction later.
#
# So this backs up exactly the unrecoverable set. At the measured rate of
# roughly 90 KB/s that is about an hour, against two and a half for all
# of them.
#
# Batch size is bound by duration, not rows: this link drops at about two
# minutes, and 150 rows of payload take roughly 31 seconds, so 150 leaves
# a wide margin.
set -uo pipefail

DEST="${1:?destination directory required}"
BATCH="${2:-150}"
IMAGE="postgres:17-alpine"
NAME="rawPayload-unrecoverable"

cd "$(dirname "$0")/../.." || exit 1
DB=$(grep -m1 '^DATABASE_URL=' .env | sed 's/^DATABASE_URL=//' | tr -d '"'"'"'')
case "$DB" in *\?*) SEP="&";; *) SEP="?";; esac
CONN="${DB}${SEP}keepalives=1&keepalives_idle=20&keepalives_interval=10&keepalives_count=6"

q() { MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" "$IMAGE" sh -c "psql -At -d \"\$PGCONN\" -c \"$1\"" 2>/dev/null | tr -d '\r'; }

FILTER='where \"disappearedAt\" is not null'
TOTAL=$(q "select count(*) from \\\"OpportunitySource\\\" $FILTER")
[ -n "$TOTAL" ] || { echo "cannot count" >&2; exit 1; }
echo "unrecoverable rows: $TOTAL, batches of $BATCH"

mapfile -t BOUNDS < <(q "select id from (select id, row_number() over (order by id) rn from \\\"OpportunitySource\\\" $FILTER) x where (rn-1) % $BATCH = 0 order by id")
echo "  ${#BOUNDS[@]} batches"

I=0
for IDX in "${!BOUNDS[@]}"; do
  I=$((I+1))
  FILE=$(printf '%s/%s.batch-%04d.csv' "$DEST" "$NAME" "$I")
  [ -s "$FILE" ] && { echo "  batch $I already present, skipping"; continue; }
  LO="${BOUNDS[$IDX]}"; NEXT=$((IDX+1))
  if [ "$NEXT" -lt "${#BOUNDS[@]}" ]; then
    RANGE="and id >= '${LO}' and id < '${BOUNDS[$NEXT]}'"
  else
    RANGE="and id >= '${LO}'"
  fi
  OK=0
  for N in 1 2 3 4 5; do
    if MSYS_NO_PATHCONV=1 docker run --rm -e PGCONN="$CONN" "$IMAGE" \
        sh -c "psql -v ON_ERROR_STOP=1 -d \"\$PGCONN\" -c \"\\copy (select id, \\\"rawPayload\\\" from \\\"OpportunitySource\\\" where \\\"disappearedAt\\\" is not null $RANGE order by id) to stdout with (format csv)\"" \
        > "$FILE" 2>/dev/null && [ -s "$FILE" ]; then OK=1; break; fi
    echo "    batch $I retry $N"; sleep $((N*5))
  done
  [ "$OK" = "1" ] || { echo "  FAILED batch $I" >&2; exit 1; }
  [ $((I % 20)) -eq 0 ] && echo "  ... $I/${#BOUNDS[@]} batches"
done

ROWS=$(cat "$DEST/$NAME".batch-*.csv 2>/dev/null | python -c "import sys,csv;csv.field_size_limit(10**9);print(sum(1 for _ in csv.reader(sys.stdin)))")
echo "$NAME $ROWS $TOTAL" > "$DEST/$NAME.manifest"
[ "$ROWS" = "$TOTAL" ] || { echo "  INCOMPLETE: $ROWS of $TOTAL" >&2; exit 1; }
echo "  complete: $ROWS of $TOTAL unrecoverable payloads backed up"
