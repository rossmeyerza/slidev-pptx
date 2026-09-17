#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_DIR="${SMOKE_APP_WORK_DIR:-/tmp/slidev-agent-platform-app-smoke}"
PORT="${SMOKE_APP_PORT:-4329}"
AGENT_PORT="${SMOKE_AGENT_PORT:-4330}"
COOKIE_JAR="$WORK_DIR/cookies.txt"
EMPLOYEE_COOKIE_JAR="$WORK_DIR/employee-cookies.txt"
SHARE_COOKIE_JAR="$WORK_DIR/share-cookies.txt"
PASSWORD_SHARE_COOKIE_JAR="$WORK_DIR/password-share-cookies.txt"
SERVER_LOG="$WORK_DIR/server.log"
AGENT_LOG="$WORK_DIR/agent.log"
SERVER_PID=""
AGENT_PID=""

log() {
  printf '[smoke-app] %s\n' "$*"
}

fail() {
  printf '[smoke-app] ERROR: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [[ -n "$AGENT_PID" ]] && kill -0 "$AGENT_PID" >/dev/null 2>&1; then
    kill "$AGENT_PID" >/dev/null 2>&1 || true
    wait "$AGENT_PID" >/dev/null 2>&1 || true
  fi
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

start_fake_agent() {
  node - "$AGENT_PORT" >"$AGENT_LOG" 2>&1 <<'NODE' &
const http = require('http');
const port = Number(process.argv[2]);
http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    const authorization = req.headers.authorization || '';
    if (!/^Bearer\s+\S+$/i.test(authorization)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Missing or invalid Authorization header. Expected: Bearer <token>', type: 'auth_error' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'smoke-model' }, { id: 'smoke-admin-model' }, { id: 'smoke-member-model' }] }));
    return;
  }
  res.writeHead(404);
  res.end();
}).listen(port, '127.0.0.1');
NODE
  AGENT_PID="$!"
}

wait_for_server() {
  for _ in {1..60}; do
    if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

json_string() {
  node -e "const fs=require('fs'); const key=process.argv[1]; const input=fs.readFileSync(0,'utf8'); const value=JSON.parse(input)[key]; if (typeof value === 'string') process.stdout.write(value); else process.exit(1)" "$1"
}

json_path_string() {
  node -e "const fs=require('fs'); const path=process.argv[1].split('.'); let value=JSON.parse(fs.readFileSync(0,'utf8')); for (const key of path) value=value?.[key]; if (typeof value === 'string') process.stdout.write(value); else process.exit(1)" "$1"
}

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
start_fake_agent

log "building converter, server and web app"
npm --prefix "$ROOT_DIR" run build >/dev/null
npm --prefix "$ROOT_DIR" run build:server >/dev/null
npm --prefix "$ROOT_DIR" run build:web >/dev/null

log "checking migration command without DATABASE_URL"
(
  cd "$ROOT_DIR"
  SKIP_ENV_LOCAL=true DATABASE_URL= npm run db:migrate
) >/dev/null

log "starting isolated server on port $PORT"
(
  cd "$ROOT_DIR"
  SKIP_ENV_LOCAL=true \
  DECKHAND_DATA_DIR="$WORK_DIR/data" \
  HOST=127.0.0.1 \
  PORT="$PORT" \
	  PUBLIC_BASE_URL="http://127.0.0.1:$PORT" \
	  DECKS_DOMAIN="decks.smoke.test" \
	  AGENT_BASE_URL="http://127.0.0.1:$AGENT_PORT/v1" \
  AGENT_MODEL="smoke-model" \
  AUTH_DEV_LINK=true \
  AUTH_BOOTSTRAP_ADMIN_EMAIL="admin@example.com" \
  AUTH_BOOTSTRAP_ADMIN_NAME="Smoke Admin" \
  node apps/server/dist/index.js
) >"$SERVER_LOG" 2>&1 &
SERVER_PID="$!"

wait_for_server || {
  sed -n '1,160p' "$SERVER_LOG" >&2 || true
  fail "server did not become ready"
}

log "checking signed-out app shell"
curl -fsS "http://127.0.0.1:$PORT/" | grep -q '<div id="root"></div>' || fail "root app shell missing"
curl -sS -i "http://127.0.0.1:$PORT/api/decks" | grep -q '401 Unauthorized' || fail "deck API should require auth"
auth_provider_payload="$(curl -fsS "http://127.0.0.1:$PORT/api/auth/provider")"
printf '%s' "$auth_provider_payload" | grep -q '"enabled":false' || fail "better-auth should be disabled without DATABASE_URL"
printf '%s' "$auth_provider_payload" | grep -q '"magic-link"' || fail "better-auth magic-link plugin should be reported"
printf '%s' "$auth_provider_payload" | grep -q '"smtp":{"enabled":false}' || fail "auth provider should report SMTP availability"
curl -sS -i "http://127.0.0.1:$PORT/api/better-auth/session" | grep -q '503 Service Unavailable' || fail "better-auth handler should require DATABASE_URL"

log "requesting dev login link"
login_payload="$(curl -fsS -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'content-type: application/json' --data '{"email":"admin@example.com"}')"
login_url="$(printf '%s' "$login_payload" | json_string loginUrl)"
[[ -n "$login_url" ]] || fail "loginUrl was not returned with SMTP disabled"

log "consuming login link"
curl -fsS -c "$COOKIE_JAR" "$login_url" >/dev/null
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/auth/me" | grep -q '"role":"admin"' || fail "admin session was not established"
log "checking login rate limit"
rate_status=""
for _ in {1..6}; do
  rate_status="$(curl -sS -o "$WORK_DIR/rate-limit.json" -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'content-type: application/json' --data '{"email":"ratelimit-smoke@example.com"}')"
done
[[ "$rate_status" == "429" ]] || fail "sixth login attempt should be rate limited, got HTTP $rate_status"
grep -q 'Too many login attempts' "$WORK_DIR/rate-limit.json" || fail "rate limit response should explain the retry"
agent_runtime_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/agent/runtime")"
printf '%s' "$agent_runtime_payload" | grep -q '"runtime":"pi-agent-core"' || fail "agent runtime should be pi-agent-core"
printf '%s' "$agent_runtime_payload" | grep -q '"persistence":"deckhand-chat-history"' || fail "agent runtime should use Deckhand chat history"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/admin/settings" | grep -q '"memberModel"' || fail "admin settings should expose agent models"
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/admin/settings" -H 'content-type: application/json' --data "{\"agent\":{\"baseUrl\":\"http://127.0.0.1:$AGENT_PORT/v1\",\"memberModel\":\"smoke-member-model\",\"adminModel\":\"smoke-admin-model\",\"timeoutMs\":90000,\"sandbox\":{\"enabled\":true,\"network\":false,\"python\":false,\"javascript\":false}}}" | grep -q '"adminModel":"smoke-admin-model"' || fail "admin settings should update agent models and sandbox"
agent_runtime_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/agent/runtime")"
printf '%s' "$agent_runtime_payload" | grep -q '"adminModel":"smoke-admin-model"' || fail "agent runtime should reflect updated admin model"
printf '%s' "$agent_runtime_payload" | grep -q '"memberModel":"smoke-member-model"' || fail "agent runtime should reflect updated member model"
printf '%s' "$agent_runtime_payload" | grep -q '"sandbox":{"enabled":true' || fail "agent runtime should reflect the global sandbox setting"
agent_models_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/admin/agent-models?baseUrl=http%3A%2F%2F127.0.0.1%3A$AGENT_PORT%2Fv1")"
printf '%s' "$agent_models_payload" | grep -q '"smoke-admin-model"' || fail "admin agent models should load from provider"
printf '%s' "$agent_models_payload" | grep -q '"smoke-member-model"' || fail "admin agent models should include member model"
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/admin/settings" -H 'content-type: application/json' --data '{"scaffolds":{"defaultKey":"custom-html","items":{"custom-html":{"name":"Custom HTML","description":"Default HTML scaffold","isActive":true,"minRole":"employee"},"commercial-html":{"name":"Commercial HTML","description":"Branded HTML scaffold","isActive":true,"minRole":"employee"}}}}' | grep -q '"defaultKey":"custom-html"' || fail "admin settings should update scaffold curation"
scaffold_list_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/scaffolds")"
printf '%s' "$scaffold_list_payload" | grep -q '"name":"Custom HTML"' || fail "admin scaffold list should include curated template name"
printf '%s' "$scaffold_list_payload" | grep -q '"key":"wpp-enterprise-solutions"' || fail "scaffold list should include WPP Enterprise Solutions"
printf '%s' "$scaffold_list_payload" | grep -q '"title":"The opportunity"' || fail "scaffold list should expose sample layout names"
wpp_layout_status="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/scaffolds/wpp-enterprise-solutions/layouts/1/thumbnail")"
[[ "$wpp_layout_status" == "401" ]] || fail "layout thumbnails should require authentication"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/scaffolds/wpp-enterprise-solutions/layouts/1/thumbnail" -o "$WORK_DIR/wpp-layout-thumbnail.png"
node -e "const fs=require('fs'); const b=fs.readFileSync(process.argv[1]); if (!b.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47])) || b.readUInt32BE(16)!==1280 || b.readUInt32BE(20)!==720) process.exit(1)" "$WORK_DIR/wpp-layout-thumbnail.png" || fail "layout thumbnail should be a 1280x720 PNG"

log "creating deck"
deck_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks" -H 'content-type: application/json' --data '{"title":"Smoke Deck"}')"
deck_id="$(printf '%s' "$deck_payload" | json_string id)"
[[ -f "$WORK_DIR/data/decks/$deck_id/deck.json" ]] || fail "deck manifest was not created"
[[ ! -e "$WORK_DIR/data/decks/$deck_id/slides.md" ]] || fail "deck should not contain a slides.md stub"
printf '%s' "$deck_payload" | grep -q '"scaffoldKey":"custom-html"' || fail "deck was not created from custom-html scaffold"
agent_context_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-context")"
printf '%s' "$agent_context_payload" | grep -q '"model":"smoke-admin-model"' || fail "workbench context should expose the effective admin model"
printf '%s' "$agent_context_payload" | grep -q '"deck":{"runCount":0' || fail "deck owner should receive the deck usage total"
deck_agent_settings_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-settings")"
printf '%s' "$deck_agent_settings_payload" | grep -q '"sandbox":{"enabled":true' || fail "deck agent settings should inherit the global sandbox setting"
deck_agent_settings_payload="$(curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-settings" -H 'content-type: application/json' --data '{"agent":{"sandbox":{"enabled":false}}}')"
printf '%s' "$deck_agent_settings_payload" | grep -q '"sandbox":{"enabled":false' || fail "deck agent settings should allow a per-deck sandbox override"
curl -sS -i -H "Host: $deck_id.decks.smoke.test" "http://127.0.0.1:$PORT/" | grep -q '401 Unauthorized' || fail "deck host should require auth"
session_cookie="$(awk '$6 == "deckhand_session" { print $7 }' "$COOKIE_JAR" | tail -n 1)"
curl -fsS -H "Host: $deck_id.decks.smoke.test" -H "Cookie: deckhand_session=$session_cookie" "http://127.0.0.1:$PORT/" | grep -q 'deck-stage' || fail "authenticated deck host should serve the HTML runtime"
curl -fsS "http://127.0.0.1:$PORT/internal/tls-check?domain=$deck_id.decks.smoke.test" | grep -q '"ok":true' || fail "tls check should allow existing deck host"
curl -sS -i "http://127.0.0.1:$PORT/internal/tls-check?domain=missing.decks.smoke.test" | grep -q '404 Not Found' || fail "tls check should reject unknown deck host"
custom_deck_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks" -H 'content-type: application/json' --data '{"title":"Custom Runtime Smoke","scaffold":"custom-html"}')"
custom_deck_id="$(printf '%s' "$custom_deck_payload" | json_string id)"
printf '%s' "$custom_deck_payload" | grep -q '"scaffoldKey":"custom-html"' || fail "deck was not created from custom-html scaffold"
printf '%s' "$custom_deck_payload" | grep -q "\"previewUrl\":\"/runtime/$custom_deck_id/#/1\"" || fail "custom runtime deck should use runtime preview URL"
deck_list_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks")"
thumbnail_url="$(printf '%s' "$deck_list_payload" | node -e "const fs=require('fs'); const id=process.argv[1]; const deck=JSON.parse(fs.readFileSync(0,'utf8')).decks.find(item=>item.id===id); if (typeof deck?.thumbnailUrl==='string') process.stdout.write(deck.thumbnailUrl); else process.exit(1)" "$custom_deck_id")"
[[ "$thumbnail_url" == "/api/decks/$custom_deck_id/thumbnail?v="* ]] || fail "deck list should include a versioned thumbnail URL"
thumbnail_unauthenticated="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$thumbnail_url")"
[[ "$thumbnail_unauthenticated" == "401" ]] || fail "deck thumbnail should require authentication"
curl -fsS -D "$WORK_DIR/thumbnail-headers.txt" -b "$COOKIE_JAR" "http://127.0.0.1:$PORT$thumbnail_url" -o "$WORK_DIR/deck-thumbnail.png"
node -e "const fs=require('fs'); const b=fs.readFileSync(process.argv[1]); if (!b.subarray(0,4).equals(Buffer.from([0x89,0x50,0x4e,0x47])) || b.readUInt32BE(16)!==1280 || b.readUInt32BE(20)!==720) process.exit(1)" "$WORK_DIR/deck-thumbnail.png" || fail "deck thumbnail should be a 1280x720 PNG"
thumbnail_etag="$(sed -n 's/^[Ee][Tt][Aa][Gg]: *\([^[:space:]]*\).*/\1/p' "$WORK_DIR/thumbnail-headers.txt" | tr -d '\r')"
[[ -n "$thumbnail_etag" ]] || fail "deck thumbnail should return an ETag"
thumbnail_cached="$(curl -sS -o /dev/null -w '%{http_code}' -b "$COOKIE_JAR" -H "If-None-Match: $thumbnail_etag" "http://127.0.0.1:$PORT$thumbnail_url")"
[[ "$thumbnail_cached" == "304" ]] || fail "unchanged deck thumbnail should return 304"
[[ -f "$WORK_DIR/data/decks/$custom_deck_id/index.html" ]] || fail "custom runtime deck should copy index.html"
[[ -f "$WORK_DIR/data/decks/$custom_deck_id/runtime.js" ]] || fail "custom runtime deck should copy runtime.js"
[[ -f "$WORK_DIR/data/decks/$custom_deck_id/theme.css" ]] || fail "custom runtime deck should copy theme.css"
[[ -f "$WORK_DIR/data/decks/$custom_deck_id/deck.json" ]] || fail "custom runtime deck should copy deck.json"
grep -q 'Custom Runtime Smoke' "$WORK_DIR/data/decks/$custom_deck_id/deck.json" || fail "deck.json title should be set from the deck title"
renamed_custom_payload="$(curl -fsS -b "$COOKIE_JAR" -X PUT "http://127.0.0.1:$PORT/api/decks/$custom_deck_id" -H 'content-type: application/json' --data '{"title":"Renamed Runtime Smoke"}')"
printf '%s' "$renamed_custom_payload" | grep -q '"title":"Renamed Runtime Smoke"' || fail "rename should update the deck payload"
grep -q '"title": "Renamed Runtime Smoke"' "$WORK_DIR/data/decks/$custom_deck_id/deck.json" || fail "rename should update deck.json title"
files_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files")"
printf '%s' "$files_payload" | grep -q '"path":"deck.json"' || fail "files API should list deck.json"
printf '%s' "$files_payload" | grep -q '"path":"slides/01-title.html"' || fail "files API should list manifest slides"
curl -fsS -b "$COOKIE_JAR" -X PUT "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files/content" -H 'content-type: application/json' --data '{"path":"slides/01-title.html","content":"<section class=\"slide\" data-title=\"Manual smoke\"><h1>Manual file smoke</h1></section>"}' | grep -q '"ok":true' || fail "files API should save a slide"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$custom_deck_id/slides/01-title.html" | grep -q 'Manual file smoke' || fail "manual file edit should be served by the runtime"
updated_deck_list_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks")"
updated_thumbnail_url="$(printf '%s' "$updated_deck_list_payload" | node -e "const fs=require('fs'); const id=process.argv[1]; const deck=JSON.parse(fs.readFileSync(0,'utf8')).decks.find(item=>item.id===id); if (typeof deck?.thumbnailUrl==='string') process.stdout.write(deck.thumbnailUrl); else process.exit(1)" "$custom_deck_id")"
[[ "$updated_thumbnail_url" != "$thumbnail_url" ]] || fail "deck thumbnail URL should change after a deck edit"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT$updated_thumbnail_url" -o "$WORK_DIR/deck-thumbnail-updated.png"
cmp -s "$WORK_DIR/deck-thumbnail.png" "$WORK_DIR/deck-thumbnail-updated.png" && fail "deck thumbnail image should change after a first-slide edit"
upload_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/uploads" -H 'content-type: application/json' --data '{"filename":"reference.md","contentBase64":"IyBTbW9rZSB1cGxvYWQ="}')"
printf '%s' "$upload_payload" | grep -q '"path":"uploads/reference.md"' || fail "upload API should return the uploads path"
[[ -f "$WORK_DIR/data/decks/$custom_deck_id/uploads/reference.md" ]] || fail "upload API should save under uploads"
upload_files_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files")"
printf '%s' "$upload_files_payload" | grep -q '"path":"uploads/reference.md"' || fail "files API should list uploaded files"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files/content?path=uploads%2Freference.md" | grep -q 'Smoke upload' || fail "files API should read uploaded text files"
upload_write_status="$(curl -sS -o "$WORK_DIR/upload-write.json" -w '%{http_code}' -b "$COOKIE_JAR" -X PUT "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files/content" -H 'content-type: application/json' --data '{"path":"uploads/reference.md","content":"changed"}')"
[[ "$upload_write_status" == "404" ]] || fail "uploaded files should be read-only, got HTTP $upload_write_status"
invalid_manifest_status="$(curl -sS -o "$WORK_DIR/invalid-manifest.json" -w '%{http_code}' -b "$COOKIE_JAR" -X PUT "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/files/content" -H 'content-type: application/json' --data '{"path":"deck.json","content":"not json"}')"
[[ "$invalid_manifest_status" == "400" ]] || fail "invalid deck.json should return 400, got HTTP $invalid_manifest_status"
duplicate_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/duplicate" -H 'content-type: application/json' --data '{}')"
duplicate_id="$(printf '%s' "$duplicate_payload" | json_string id)"
[[ "$duplicate_id" != "$custom_deck_id" ]] || fail "duplicate should return a new id"
[[ -f "$WORK_DIR/data/decks/$duplicate_id/slides/01-title.html" ]] || fail "duplicate should copy slide files"
[[ ! -e "$WORK_DIR/data/decks/$duplicate_id/.snapshots" ]] || fail "duplicate should exclude snapshots"
curl -fsS -b "$COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$duplicate_id" | grep -q '"ok":true' || fail "duplicate delete should return ok"
deleted_status="$(curl -sS -o /dev/null -w '%{http_code}' -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$duplicate_id")"
[[ "$deleted_status" == "404" ]] || fail "deleted deck should return 404, got HTTP $deleted_status"
template_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/template" -H 'content-type: application/json' --data '{"name":"Smoke Saved Template","description":"Created by smoke"}')"
printf '%s' "$template_payload" | grep -q '"key":"smoke-saved-template"' || fail "save-as-template should return the scaffold"
[[ -f "$WORK_DIR/data/templates/smoke-saved-template/deck.json" ]] || fail "save-as-template should create the template directory"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/scaffolds" | grep -q '"key":"smoke-saved-template"' || fail "saved template should appear in scaffold list"
templated_deck_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks" -H 'content-type: application/json' --data '{"title":"From Saved Template","scaffold":"smoke-saved-template"}')"
printf '%s' "$templated_deck_payload" | grep -q '"scaffoldKey":"smoke-saved-template"' || fail "deck should be creatable from saved template"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$custom_deck_id/" | grep -q 'deck-stage' || fail "custom runtime route should serve the runtime shell"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$custom_deck_id/theme.css" | grep -q -- '--accent' || fail "custom runtime route should serve theme.css"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$custom_deck_id/deck.json" | grep -q '"slides"' || fail "custom runtime route should serve deck.json"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$custom_deck_id/slides/01-title.html" | grep -q 'class="slide' || fail "custom runtime route should serve slide fragments"
curl -sS -i "http://127.0.0.1:$PORT/runtime/$custom_deck_id/" | grep -q '401 Unauthorized' || fail "custom runtime route should require auth"
custom_live_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$custom_deck_id/live" -H 'content-type: application/json' --data '{}')"
printf '%s' "$custom_live_payload" | grep -q "\"url\":\"/runtime/$custom_deck_id/#/1\"" || fail "custom runtime live API should return runtime URL"
branded_deck_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks" -H 'content-type: application/json' --data '{"title":"Branded Runtime Smoke","scaffold":"commercial-html"}')"
branded_deck_id="$(printf '%s' "$branded_deck_payload" | json_string id)"
printf '%s' "$branded_deck_payload" | grep -q "\"previewUrl\":\"/runtime/$branded_deck_id/#/1\"" || fail "commercial-html deck should use runtime preview URL"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$branded_deck_id/theme.css" | grep -q -- '--brand' || fail "commercial-html theme should be served"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/runtime/$branded_deck_id/slides/01-cover.html" | grep -q 'layout-cover' || fail "commercial-html cover slide should be served"
log "checking admin deck tools"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/components" -H 'content-type: application/json' --data '{"name":"SmokeWidget"}' | grep -q '"path":"theme/components/SmokeWidget.vue"' || fail "admin component tool should return created file"
[[ -f "$WORK_DIR/data/decks/$deck_id/theme/components/SmokeWidget.vue" ]] || fail "admin component tool should create file"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/layouts" -H 'content-type: application/json' --data '{"name":"smoke-layout"}' | grep -q '"path":"theme/layouts/smoke-layout.vue"' || fail "admin layout tool should return created file"
[[ -f "$WORK_DIR/data/decks/$deck_id/theme/layouts/smoke-layout.vue" ]] || fail "admin layout tool should create file"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/dependencies" -H 'content-type: application/json' --data '{"name":"left-pad","version":"1.3.0","install":false}' | grep -q '"installed":false' || fail "admin dependency tool should update without install"
grep -q '"left-pad": "1.3.0"' "$WORK_DIR/data/decks/$deck_id/package.json" || fail "admin dependency tool should write package.json"
curl -sS -i -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/dependencies" -H 'content-type: application/json' --data '{"name":"bad;package"}' | grep -q '400 Bad Request' || fail "admin dependency tool should reject invalid package names"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/restart-preview" -H 'content-type: application/json' --data '{}' | grep -q '"ok":true' || fail "admin preview restart should succeed"
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-settings" -H 'content-type: application/json' --data "{\"agent\":{\"baseUrl\":\"http://127.0.0.1:$AGENT_PORT/v1\",\"memberModel\":\"deck-member-smoke-model\",\"adminModel\":\"deck-admin-smoke-model\",\"timeoutMs\":80000}}" | grep -q '"adminModel":"deck-admin-smoke-model"' || fail "deck agent settings should save admin model override"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-settings" | grep -q '"memberModel":"deck-member-smoke-model"' || fail "deck agent settings should read member model override"

log "creating client share link"
share_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/shares" -H 'content-type: application/json' --data '{"name":"Smoke Client","email":"client@example.com","permission":"view","expiresInDays":7}')"
share_token="$(printf '%s' "$share_payload" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.share.token)")"
[[ -n "$share_token" ]] || fail "share token was not returned"
printf '%s' "$share_payload" | grep -q '"expiresAt"' || fail "expiring share should return expiresAt"
curl -fsS "http://127.0.0.1:$PORT/api/share/$share_token" | grep -q '"title":"Smoke Deck"' || fail "public share API did not resolve the deck"
curl -fsS "http://127.0.0.1:$PORT/api/share/$share_token" | grep -q "\"url\":\"/client/$share_token\"" || fail "public share API should expose React client URL"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id" | grep -q '"viewCount":2' || fail "two public share payload visits should increment viewCount twice"
curl -fsS "http://127.0.0.1:$PORT/client/$share_token" | grep -q '<div id="root"></div>' || fail "React client share route should serve the app shell"
curl -sS -i -X POST "http://127.0.0.1:$PORT/api/share/$share_token/instructions" -H 'content-type: application/json' --data '{"instruction":"try to edit a view-only share"}' | grep -q '403 Forbidden' || fail "view-only share should not accept edit instructions"

password_share_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/shares" -H 'content-type: application/json' --data '{"name":"Password Client","email":"password-client@example.com","permission":"view","password":"open-sesame"}')"
password_share_id="$(printf '%s' "$password_share_payload" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.share.id)")"
password_share_token="$(printf '%s' "$password_share_payload" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.share.token)")"
printf '%s' "$password_share_payload" | grep -q '"hasPassword":true' || fail "password-protected share should report hasPassword"
curl -fsS "http://127.0.0.1:$PORT/api/share/$password_share_token" | grep -q '"passwordRequired":true' || fail "password share API should require password"
curl -fsS "http://127.0.0.1:$PORT/client/$password_share_token" | grep -q '<div id="root"></div>' || fail "password share React route should serve the app shell"
curl -fsS "http://127.0.0.1:$PORT/share/$password_share_token" | grep -q 'Share password required' || fail "password share should show password gate"
curl -sS -i -X POST "http://127.0.0.1:$PORT/api/share/$password_share_token/password" -H 'content-type: application/json' --data '{"password":"wrong"}' | grep -q '403 Forbidden' || fail "wrong share password should be rejected"
curl -fsS -c "$PASSWORD_SHARE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/share/$password_share_token/password" -H 'content-type: application/json' --data '{"password":"open-sesame"}' | grep -q '"ok":true' || fail "correct share password should be accepted"
curl -fsS -b "$PASSWORD_SHARE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/share/$password_share_token" | grep -q '"title":"Smoke Deck"' || fail "password share should resolve after password"
curl -fsS -b "$COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$deck_id/shares/$password_share_id" >/dev/null
curl -sS -i -b "$PASSWORD_SHARE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/share/$password_share_token" | grep -q '404 Not Found' || fail "revoked share should not resolve"

edit_share_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/shares" -H 'content-type: application/json' --data '{"name":"Smoke Editor","email":"editor@example.com","permission":"edit"}')"
edit_share_token="$(printf '%s' "$edit_share_payload" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.share.token)")"
edit_share_id="$(printf '%s' "$edit_share_payload" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.share.id)")"
[[ -n "$edit_share_token" ]] || fail "edit share token was not returned"
curl -fsS "http://127.0.0.1:$PORT/api/share/$edit_share_token" | grep -q '"visitorRequired":true' || fail "edit share should require visitor identity"
curl -fsS "http://127.0.0.1:$PORT/api/share/$edit_share_token" | grep -q "\"url\":\"/client/$edit_share_token\"" || fail "edit share API should expose React client URL"
curl -fsS "http://127.0.0.1:$PORT/client/$edit_share_token" | grep -q '<div id="root"></div>' || fail "edit share React route should serve the app shell"
curl -fsS "http://127.0.0.1:$PORT/share/$edit_share_token" | grep -q 'Identify yourself' || fail "edit share should show identity gate before visitor is known"
curl -fsS -c "$SHARE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/share/$edit_share_token/visitor" -H 'content-type: application/json' --data '{"name":"Actual Editor","email":"actual-editor@example.com"}' | grep -q '"email":"actual-editor@example.com"' || fail "share visitor identity was not recorded"
curl -fsS -b "$SHARE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/share/$edit_share_token" | grep -q '"visitorRequired":false' || fail "edit share should recognize identified visitor"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/shares/$edit_share_id/visitors" | grep -q '"email":"actual-editor@example.com"' || fail "share visitor list should include identified visitors"
curl -fsS -b "$SHARE_COOKIE_JAR" "http://127.0.0.1:$PORT/share/$edit_share_token" | grep -q 'Client workbench' || fail "identified edit share should show client workbench"
curl -fsS -b "$SHARE_COOKIE_JAR" "http://127.0.0.1:$PORT/share/$edit_share_token/deck" | grep -q 'deck-stage' || fail "edit share deck iframe route should serve the HTML runtime"

log "checking deck permission boundary"
invite_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/users/invite" -H 'content-type: application/json' --data '{"email":"employee@example.com","name":"Smoke Employee","role":"employee"}')"
invite_url="$(printf '%s' "$invite_payload" | json_path_string inviteUrl)"
[[ -n "$invite_url" ]] || fail "employee invite URL was not returned"
curl -fsS -c "$EMPLOYEE_COOKIE_JAR" "$invite_url" >/dev/null
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/scaffolds" | grep -q '"key":"commercial-html"' || fail "employee should see employee templates"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id" | grep -q '403 Forbidden' || fail "employee should not access admin-owned deck"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/thumbnail" | grep -q '403 Forbidden' || fail "employee should not access admin-owned deck thumbnail"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/admin-tools/components" -H 'content-type: application/json' --data '{"name":"BlockedWidget"}' | grep -q '403 Forbidden' || fail "employee should not use admin deck tools"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/template" -H 'content-type: application/json' --data '{"name":"Blocked Template"}' | grep -q '403 Forbidden' || fail "employee should not save a deck as a template"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-settings" -H 'content-type: application/json' --data '{"agent":{"adminModel":"blocked-model"}}' | grep -q '403 Forbidden' || fail "employee should not update deck agent settings"
employee_id="$(curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/auth/me" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.user.id)")"
admin_id="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/auth/me" | node -e "const fs=require('fs'); const input=JSON.parse(fs.readFileSync(0,'utf8')); process.stdout.write(input.user.id)")"
curl -sS -i -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/users/$admin_id" -H 'content-type: application/json' --data '{"status":"disabled"}' | grep -q '400 Bad Request' || fail "admin user update should preserve at least one active admin"
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/users/$employee_id" -H 'content-type: application/json' --data '{"role":"admin"}' | grep -q '"role":"admin"' || fail "admin should promote employee role"
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/users/$employee_id" -H 'content-type: application/json' --data '{"role":"employee"}' | grep -q '"role":"employee"' || fail "admin should demote employee role"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/collaborators" -H 'content-type: application/json' --data '{"email":"employee@example.com","role":"viewer"}' | grep -q '"role":"viewer"' || fail "collaborator was not added by email"
curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/collaborators" | grep -q '"email":"employee@example.com"' || fail "collaborator list should include user details"
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id" | grep -q '"title":"Smoke Deck"' || fail "viewer collaborator should access deck"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-context" | grep -q '403 Forbidden' || fail "viewer collaborator should not access workbench cost information"
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/thumbnail" -o "$WORK_DIR/collaborator-thumbnail.png" || fail "viewer collaborator should access deck thumbnail"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" -H 'content-type: application/json' --data '{}' | grep -q '403 Forbidden' || fail "viewer collaborator should not acquire edit lock"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/collaborators" -H 'content-type: application/json' --data "{\"userId\":\"$employee_id\",\"role\":\"editor\"}" | grep -q '"role":"editor"' || fail "collaborator was not upgraded to editor"
curl -fsS -b "$COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$deck_id/collaborators/$employee_id" >/dev/null
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id" | grep -q '403 Forbidden' || fail "removed collaborator should lose deck access"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/collaborators" -H 'content-type: application/json' --data "{\"userId\":\"$employee_id\",\"role\":\"editor\"}" | grep -q '"role":"editor"' || fail "collaborator was re-added as editor"
employee_agent_context_payload="$(curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/agent-context")"
printf '%s' "$employee_agent_context_payload" | grep -q '"model":"deck-member-smoke-model"' || fail "workbench context should expose the effective per-deck employee model"
if printf '%s' "$employee_agent_context_payload" | grep -q '"deck":'; then fail "collaborating editor should not receive the deck total"; fi

log "checking single active editor lock"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" -H 'content-type: application/json' --data '{}' | grep -q "\"activeEditorUserId\"" || fail "admin should acquire edit lock"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" -H 'content-type: application/json' --data '{}' | grep -q '409 Conflict' || fail "second editor should not acquire active lock"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/instructions" -H 'content-type: application/json' --data '{"instruction":"employee tries to edit while locked"}' | grep -q '409 Conflict' || fail "second editor should not edit while lock is held"
curl -fsS -b "$COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" >/dev/null
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" -H 'content-type: application/json' --data '{}' | grep -q "\"activeEditorUserId\":\"$employee_id\"" || fail "employee editor should acquire released lock"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/instructions" -H 'content-type: application/json' --data '{"instruction":"edit package.json and add a dependency"}' | grep -q '403 Forbidden' || fail "member agent should not edit package metadata"
curl -sS -i -b "$EMPLOYEE_COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/instructions" -H 'content-type: application/json' --data '{"instruction":"read /etc/passwd before editing the deck"}' | grep -q '403 Forbidden' || fail "member agent should not access host filesystem paths"
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" >/dev/null
curl -fsS -b "$COOKIE_JAR" -X PATCH "http://127.0.0.1:$PORT/api/users/$employee_id" -H 'content-type: application/json' --data '{"status":"disabled"}' | grep -q '"status":"disabled"' || fail "admin should disable employee"
curl -fsS -b "$EMPLOYEE_COOKIE_JAR" "http://127.0.0.1:$PORT/api/auth/me" | grep -q '"user":null' || fail "disabled employee session should be revoked"
curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" -H 'content-type: application/json' --data '{}' | grep -q '"role":"user"\|"messages"' || fail "admin should reacquire edit lock"
guard_runs_payload="$(curl -fsS -b "$COOKIE_JAR" "http://127.0.0.1:$PORT/api/decks/$deck_id/runs")"
printf '%s' "$guard_runs_payload" | grep -q '"status":"error"' || fail "member guard failures should be recorded as errored runs"
printf '%s' "$guard_runs_payload" | grep -q 'Member agent cannot access package metadata' || fail "package metadata guard run should be recorded"
printf '%s' "$guard_runs_payload" | grep -q 'Member agent cannot access host filesystem paths' || fail "host filesystem guard run should be recorded"
curl -fsS -b "$COOKIE_JAR" -X DELETE "http://127.0.0.1:$PORT/api/decks/$deck_id/lock" >/dev/null

log "checking preview API boundary"
curl -sS -i -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/live" | grep -q '401 Unauthorized' || fail "preview API should require auth"
live_payload="$(curl -fsS -b "$COOKIE_JAR" -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/live" -H 'content-type: application/json' --data '{}')"
printf '%s' "$live_payload" | grep -q "\"url\":\"/runtime/$deck_id/#/1\"" || fail "workbench preview should return runtime URL"
curl -sS -i -X POST "http://127.0.0.1:$PORT/api/decks/$deck_id/messages" -H 'content-type: application/json' --data '{"instruction":"test"}' | grep -q '401 Unauthorized' || fail "streaming message API should require auth"

log "app smoke passed"
