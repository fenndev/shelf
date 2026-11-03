#!/bin/sh
# rebuild (optional: ./restart.sh build) and restart the production server, detached
cd "$(dirname "$0")"
pkill -f "node build$" 2>/dev/null
[ "$1" = build ] && npm run build > data/npmbuild.log 2>&1
HOST=${HOST:-0.0.0.0} PORT=${PORT:-4173} exec node build > data/server.log 2>&1
