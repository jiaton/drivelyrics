#!/usr/bin/env bash
# Routes frontend/nginx.conf in front of a stub backend and checks where each request
# lands: the API (proxied untouched, no redirect), the app page, a real file or a 404.
# The gate's other checks use Vite's proxy, so nginx routing bugs only showed in
# production (2026-11-30: POST /api/rooms got a 301 and no room could start).
#
# Needs Docker (nginx:alpine, python:3.12-alpine, curlimages/curl). Run from anywhere:
#   frontend/scripts/check-nginx-routes.sh
# The bind mount is nginx.conf's real path, which the Docker daemon must be able to see.
set -euo pipefail

conf=$(realpath "$(dirname "$0")/../nginx.conf")
id="nginx-routes-$$"
net="$id"
cleanup() { docker rm -f "$id-backend" "$id-nginx" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker network create "$net" >/dev/null
# The stub answers every method with "<METHOD> <path as received>".
docker run -d --name "$id-backend" --network "$net" --network-alias backend python:3.12-alpine python -c '
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def answer(self):
        body = f"API {self.command} {self.path}".encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = answer
    def log_message(self, *a): pass
HTTPServer(("0.0.0.0", 8000), H).serve_forever()' >/dev/null
docker run -d --name "$id-nginx" --network "$net" --mount "type=bind,src=$conf,dst=/etc/nginx/nginx.conf,readonly" \
  nginx:alpine sh -c 'mkdir -p /usr/share/nginx/html/assets && echo SPA > /usr/share/nginx/html/index.html &&
    echo FILE > /usr/share/nginx/html/favicon.svg && echo FILE > /usr/share/nginx/html/assets/index-x.js &&
    exec nginx -g "daemon off;"' >/dev/null

# METHOD PATH EXPECT — EXPECT: api (reaches the backend with the same path), spa, file, 404.
cases='
GET /api/auth/me api
POST /api/auth/email/start api
GET /api/auth/google/start api
GET /api/auth/google/callback?code=x&state=y api
DELETE /api/auth/sessions/abc api
POST /api/auth/logout api
GET /api/now-playing/stream api
GET /api/spotify/now-playing/stream api
PUT /api/now-playing/source api
GET /api/lyrics/search?q=a+b api
PUT /api/preferences api
PATCH /api/preferences api
DELETE /api/account api
POST /api/recognize api
GET /api/feed/v1/events api
POST /api/feed/v1/now-playing api
DELETE /api/feed/tokens/3 api
GET /api/admin/stats api
POST /api/rooms api
POST /api/rooms/ api
GET /api/rooms/current?tab_id=x api
POST /api/rooms/current/lease api
PATCH /api/rooms/current/presentation api
POST /api/rooms/current/rotate api
DELETE /api/rooms/current api
POST /api/rooms/join api
GET /api/rooms/stream api
GET /api/rooms/time api
GET /api/rooms/lyrics?revision=1 api
GET /api/preferences/ api
PUT /api/preferences/track-offset api
GET /api/openapi.json api
GET /health api
GET / spa
GET /search?q=x&song=lrclib:1 spa
GET /listen spa
GET /pair?code=ABC spa
GET /privacy spa
GET /spotify/setup spa
GET /feed spa
GET /link?code=x spa
GET /devices spa
GET /admin spa
GET /r spa
GET /r/ABC234 spa
GET /r/abc-234 spa
GET /favicon.svg file
GET /assets/index-x.js file
GET /assets/missing.js 404
GET /wp-admin/install.php 404
GET /wp-login.php 404
GET /.env 404
GET /.git/config 404
GET /cgi-bin/x 404
'

# One curl container runs every request; each prints "status|redirect|body|cache|referrer".
out=$(printf '%s\n' "$cases" | docker run -i --rm --network "$net" --entrypoint sh curlimages/curl -c '
for i in $(seq 1 50); do curl -s -o /dev/null "http://'"$id"'-nginx/health" && break; sleep 0.2; done
while read -r method path expect; do
  [ -z "$method" ] && continue
  h=$(mktemp)
  body=$(curl -s -D "$h" -X "$method" -o - "http://'"$id"'-nginx$path" | head -c 200 | tr "\n" " ")
  status=$(head -1 "$h" | cut -d" " -f2)
  cache=$(grep -i "^cache-control:" "$h" | tr -d "\r" | cut -d" " -f2-)
  ref=$(grep -i "^referrer-policy:" "$h" | tr -d "\r" | cut -d" " -f2-)
  echo "$method $path $expect|$status|$body|$cache|$ref"
done')

fail=0
while IFS='|' read -r case status body cache ref; do
  read -r method path expect <<<"$case"
  body=${body% }
  case $expect in
    api) want_status=200; want_body="API $method $path" ;;
    spa) want_status=200; want_body=SPA ;;
    file) want_status=200; want_body=FILE ;;
    404) want_status=404; want_body= ;;
  esac
  problem=
  [ "$status" = "$want_status" ] || problem="status $status, want $want_status"
  if [ -z "$problem" ] && [ -n "$want_body" ] && [ "$body" != "$want_body" ]; then problem="got \"$body\", want \"$want_body\""; fi
  if [ -z "$problem" ] && [[ $path == /r || $path == /r/* ]]; then
    [[ $cache == "private, no-store" && $ref == no-referrer ]] || problem="invite page headers: cache-control \"$cache\", referrer-policy \"$ref\""
  fi
  if [ -n "$problem" ]; then echo "FAIL $method $path ($expect): $problem"; fail=1; else echo "ok   $method $path → $expect"; fi
done <<<"$out"

[ "$(grep -c . <<<"$out")" -eq "$(grep -c . <<<"$cases")" ] || { echo "FAIL: not every case ran"; fail=1; }
exit $fail
