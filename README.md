# DeckHand

See [Agent capabilities](docs/agent-capabilities.md) for tools, built-in slide
elements, styling, sandbox options, conversation history, and workflow limits.

DeckHand is an LLM-authored static HTML deck platform. Employees create and
edit decks through chat, preview changes in the web app, collaborate with other
employees, and share decks with clients.

## Install

Install Git 2.28 or later on the server. DeckHand uses it for local deck history.
The Docker image includes Git. No remote repository or Git account is required.

```sh
npm install
npm run build
```

## Project structure

This repository includes:

- static UI in `apps/web`
- Node HTTP server in `apps/server`, with domain code under
  `src/{agent,api,auth,core,db,decks,export}`
- static HTML deck runtime in `runtime/`
- HTML scaffolds in `themes/custom-html`, `themes/commercial-html`, and
  `themes/wpp-enterprise-solutions`
- local JSON/file state under `.data`

Each new deck has an independent Git repository. Successful agent runs commit
content changes under the requesting user's identity. Existing decks get a
baseline on their next agent run. See [Deck history](docs/deck-history.md).

For current implementation rules, see `AGENTS.md`. For the current build status,
see `docs/status-2026-06-23.md`.

Run it locally:

```sh
npm install
npm run build
npm run build:server
npm run db:migrate # optional; no-op unless DATABASE_URL is set
npm run start:server
```

Open `http://127.0.0.1:4321`.

To start the development stack with a temporary public Cloudflare Quick Tunnel,
run:

```sh
npm run dev:tunnel
```

The command tunnels the BrowserSync development proxy on port 3000. The public
`trycloudflare.com` URL appears in the `tunnel` output and changes each time.
Set `DEV_PROXY_PORT` to use a different local proxy port. The command refuses to
start a public tunnel when `AUTH_BYPASS=true` in the environment, `.env`, or
`.env.local`.

Quick Tunnels do not provide a stable external base URL. Use a named tunnel and
set `PUBLIC_BASE_URL` and `BETTER_AUTH_URL` when externally generated login links
must use a fixed hostname.

Useful environment variables:

```sh
PORT=4545
HOST=127.0.0.1
DECKHAND_DATA_DIR=.data
DECKHAND_WEB_DIR=apps/web
DEFAULT_SCAFFOLD=commercial-html
DATABASE_URL=
DATABASE_SSL=false
PUBLIC_BASE_URL=http://127.0.0.1:4545
APP_DOMAIN=app.example.com
DECKS_DOMAIN=decks.example.com
LOG_LEVEL=info
AUTH_BYPASS=false
AUTH_DEV_LINK=false
AUTH_BOOTSTRAP_ADMIN_EMAIL=admin@example.com
AUTH_BOOTSTRAP_ADMIN_NAME="Admin"
AUTH_ORG_ID=default-org
AUTH_ORG_NAME="Deckhand"
AUTH_ORG_SLUG=default
AUTH_SESSION_DAYS=14
AUTH_TOKEN_MINUTES=30
BETTER_AUTH_SECRET=
BETTER_AUTH_URL=
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=apikey-or-user
SMTP_PASS=secret
SMTP_FROM="Deckhand <no-reply@example.com>"
EXPORT_CONCURRENCY=1
EXPORT_TIMEOUT_MS=180000
AGENT_BASE_URL=http://127.0.0.1:3033/v1
AGENT_API_KEY=
AGENT_MODEL=
MEMBER_AGENT_MODEL=
ADMIN_AGENT_MODEL=
AGENT_TIMEOUT_MS=120000
```

The server lists HTML scaffold templates from `themes/`, creates decks as plain
file workspaces, serves authenticated previews at `/runtime/:id/#/1`, exposes
React client share links at `/client/:token`, applies model-backed instruction
edits, and queues flattened PPTX/PDF exports. `EXPORT_CONCURRENCY` limits the
number of Chromium-heavy exports running at once. Queued or running export jobs
found at server startup are marked failed because v1 export workers are
process-local; users can retry from the deck.

HTML-runtime decks are the product's native format. A deck is a folder of
plain files — `deck.json` (title + ordered slide list), one
`<section class="slide">` fragment per file under `slides/`, `theme.css`, and
`assets/` — rendered by a do-not-edit runtime shell (`index.html`,
`runtime.js`, `runtime.css`) on a fixed 1280x720 stage scaled to the viewport,
with keyboard navigation, a slide-index overlay, hash routing, and SSE
auto-reload. They are served through the authenticated `/runtime/:deckId/#/1`
route with no rendering-time build and no dev server. Optional managed Tailwind
compilation runs during agent authoring and saves static CSS in `theme.css`.
Three scaffolds ship in `themes/`: `custom-html` (clean starter),
`commercial-html` (branded: TCCC Unity fonts, partner logo cover, stat cards),
and `wpp-enterprise-solutions` (WPP typography, WPP Enterprise Solutions
branding, orange signal colours, and editorial layouts). `commercial-html` is
the default for new decks. Any scaffold containing a `deck.json` is treated as
an HTML-runtime scaffold. See `docs/deck-authoring.md` for the authoring
conventions.

User-uploaded reference files are stored separately under each deck's
`uploads/` folder. They are visible in the workbench file drawer and are
read-only to the agent.

Previews are static: the authenticated `/api/decks/:id/live` endpoint returns
`/runtime/:deckId/#/1` for the workbench iframe. There are no per-deck dev
servers or builds; draft, published, share, deck-host, and export flows all use
the file-based runtime served by the app.

When `DECKS_DOMAIN` is set, previews return deck-host URLs such as
`https://<deck-id>.decks.example.com/#/1`. Caddy should terminate the wildcard
TLS certificate and reverse proxy `*.DECKS_DOMAIN` to the server; Express
authenticates the cookie, resolves the deck id from the hostname, and serves the
deck through the HTML runtime. See
`deploy/Caddyfile.example` for the expected reverse proxy shape. The
unauthenticated `/internal/tls-check?domain=<deck-host>` endpoint returns 200
only for configured deck-domain hosts backed by an existing deck, which supports
Caddy's on-demand TLS `ask` fallback.
Set `LOG_LEVEL=debug` while running `npm run dev:server` or nodemon directly to
see export queue transitions and per-request HTTP logs.

Admins can curate scaffold templates from the Admin screen without editing
environment variables: display name, description, active status, minimum role,
and default scaffold are stored in `DECKHAND_DATA_DIR/settings.json`.
Employees only see active employee-level templates when creating decks.
The deck dashboard is role-aware: admins see workspace operations metrics
covering decks, client links, locks/exports, and template availability, while
employees see a focused summary of their visible decks and active work.

Admins also get deck-local project tools on the deck detail screen. These create
Vue components under `theme/components`, create custom layouts under
`theme/layouts`, update deck `package.json` dependencies, and refresh the deck
preview. These tools are explicit admin-only endpoints; employee
and client edit flows remain content-scoped to deck instructions.

Admins can also override agent model settings for a single deck from the same
deck detail area. Per-deck `baseUrl`, employee model, admin model, and timeout
settings are stored in deck metadata and take precedence over global Admin
settings when that deck runs an agent instruction.

Admins can control the sandbox from Admin settings. The global switches set the
default for sandboxed Bash, network access, Python, and JavaScript. Admin deck
tools can override each switch with `Use global setting`, `Enabled`, or
`Disabled`. The sandbox is disabled by default. Enabling network access allows
external requests from the virtual runtime.

Agent edits are recorded as runs. The workbench receives a run id over the SSE
stream, can cancel an in-flight run, and stores run status in Postgres when
available or local JSON fallback state during development. All deck edits run
through `@earendil-works/pi-agent-core`, with a path-jailed filesystem tool set
and role-scoped write permissions. Pi uses the configured OpenAI-compatible
model provider underneath and forwards message tokens, tool-call/tool-result
events, thinking deltas, and file activity over the same deck message SSE
stream. Models that do not support reasoning still show their normal response
and tool activity.

Share links can be created with `view` or `edit` permission. The product-facing
URL is `/client/:token`, a React client surface that handles optional share
passwords, visitor identity capture, view-only preview, and edit-request
workbench. The HTML deck iframe is served from `/share/:token/deck/#/1`, and
the older `/share/:token` gate/workbench pages remain available for
compatibility. Edit-capable anonymous links require the visitor to enter a
name/email first; the visitor identity is persisted in Postgres when available
or in local JSON fallback state during development.

Internal deck collaborators are managed from the deck detail screen. Editors can
add existing teammates by email, switch them between viewer/editor, and remove
access. The same deck-level roles gate preview, workbench locks, agent edits,
publishing, exports, and share management.

When `DATABASE_URL` is set, startup and `npm run db:migrate` apply SQL migrations
from `packages/db-schema`. Deck metadata is written to Postgres while deck working
files remain on disk under `DECKHAND_DATA_DIR/decks`. Share links are also
written to Postgres when available. Deck owners and collaborators gate deck APIs,
runtime preview routes, exports, and deck-domain requests. In Postgres mode,
decks are also bound to the configured app org row derived from `AUTH_ORG_NAME`
and `AUTH_ORG_SLUG`; deck access denies records outside that app org even for
admins. Chat history is stored as one append-only JSONL transcript per deck
under `DECKHAND_DATA_DIR/deck-sessions`. The transcript contains the full Pi
message history, including tool calls and tool results. The Pi agent replays
the effective transcript and reads the current deck files from disk for each
run. Older turns are compacted when the configured character threshold is
reached. XState manages the in-flight run lifecycle and adds its current state
to SSE status events. Without `DATABASE_URL`, the rest of the local JSON
metadata fallback remains active for development and smoke tests.

Authentication uses one-time email links. With `DATABASE_URL` configured, the
current `/api/auth/*` compatibility endpoints store users, invite tokens, and
sessions in Postgres using better-auth's `"user"`/`"session"` tables plus app
extension tables. They also sync each user into the configured single
better-auth `organization`/`member` record (`AUTH_ORG_*`) so organization-aware
better-auth APIs share the same admin/employee boundary. Without Postgres, the
local JSON fallback remains active.
For local development only, set `AUTH_BYPASS=true` to skip login entirely and
serve every request as an active admin user. Do not enable this for shared or
production environments.
Without SMTP configured, setting `AUTH_DEV_LINK=true` makes the API return dev
links in the JSON response so local setup can continue. Never enable it in
production. Admins can invite employees or other admins from the app
sidebar, change user roles/statuses, and disabling a user revokes active
sessions while preserving at least one active admin.

The committed Postgres migrations now include the better-auth magic-link,
organization, and admin schema that will replace the compatibility auth service.
The better-auth handler is mounted at `/api/better-auth/*` when `DATABASE_URL` is
configured. Compatibility login also issues `better-auth.session_token`, and the
deck APIs accept either that signed cookie or the compatibility `deckhand_session` cookie;
this lets the frontend move onto better-auth client APIs incrementally. The React
app now includes a better-auth client wrapper and uses better-auth magic-link
requests when both better-auth and SMTP are available; otherwise it falls back to
the compatibility endpoint, where `AUTH_DEV_LINK=true` can expose local dev links.
Regenerate the committed schema with `npm run auth:schema` after changing
better-auth plugins or auth schema options.

## Standalone Slidev converters

The standalone Slidev-to-PPTX and PPTX-to-Slidev tools are in the sibling
`../slidev-pptx-converters` project. DeckHand does not call them.
