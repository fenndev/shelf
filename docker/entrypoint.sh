#!/bin/sh
# First start: crawl the first library in SEED_KEYS before serving, the rest in the background (the site picks them up live).
# Then keep the index fresh: availability every night, full re-crawl every Sunday; reading levels and page counts
# (cli.py details: OverDrive + Open Library) for new books after each crawl.
#   SEED_KEYS  comma-separated OverDrive keys, or "all" for every library in pipeline/libraries.py (default tacoma,everett,anytime-puyallup)
set -e
cd /app
mkdir -p data
KEYS=$(echo "${SEED_KEYS:-tacoma,everett,anytime-puyallup}" | tr ',' ' ')
cli() { python3 pipeline/cli.py "$@"; }

if [ ! -s data/books.db ]; then
  if [ "$KEYS" = all ]; then first=$(python3 -c "import sys; sys.path.insert(0,'pipeline'); from libraries import WASHINGTON as W; print(W[0][0])")
  else first=${KEYS%% *}; fi
  echo "[shelf] no database yet: crawling $first first (a few minutes for a small library)"
  cli add --key "$first"
fi

(
  set +e
  if [ "$KEYS" = all ]; then cli seed; else for k in $KEYS; do cli add --key "$k"; done; fi   # already-indexed keys are skipped
  cli details
  while true; do
    sleep 86400
    if [ "$(date +%u)" = 7 ]; then cli refresh --all && cli details; else cli availability --all; fi
  done
) >> data/maintenance.log 2>&1 &

exec node build
