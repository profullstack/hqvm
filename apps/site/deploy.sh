#!/bin/sh
# Build the static site and (re)start its container on dev2. The edge (cli-tools dev2/edge/edge.json)
# routes hqvm.pwa.pit.world to 127.0.0.1:$PORT.
set -eu
cd "$(dirname "$0")"
PORT="${PORT:-3393}"
node build.mjs
docker build -q -t hqvm-site:latest . >/dev/null
docker rm -f hqvm-site >/dev/null 2>&1 || true
docker run -d --name hqvm-site --restart unless-stopped --memory 96m -p "127.0.0.1:${PORT}:80" hqvm-site:latest >/dev/null
sleep 1
curl -fsS -o /dev/null -w "hqvm-site up on 127.0.0.1:${PORT} (HTTP %{http_code})\n" "http://127.0.0.1:${PORT}/"
docker image prune -f >/dev/null 2>&1 || true
