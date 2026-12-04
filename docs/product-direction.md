# Product Direction — LLM-Authored HTML Deck Platform

Ratified 2026-07-02. This replaces the original build plan
(`interview-me-relentlessly-about-humming-wigderson.md`, removed), which
described a Slidev-centric platform that the codebase had already drifted away
from.

## The product

Employees open a deck and chat with an LLM that generates and edits static HTML
slides, rendered live in the workbench. Decks support internal collaborators
and edit locks, and are shared with clients via tokenized links (optional
password, visitor identity capture). Flattened PPTX and PDF preserve the
rendered appearance. Native PPTX is an optional, lossy editable format.

## Decisions and non-goals

- **Per-deck Git history.** New decks start with a content commit. Successful
  agent runs commit changed content under the requester's identity. This is
  platform-managed local history, not an agent shell capability. Existing
  snapshots remain available. See [Deck history](deck-history.md).
- **Deck substrate: static HTML deck folders.** Per-slide HTML files +
  `deck.json` manifest + theme CSS, served statically inside a fixed 1280x720
  slide runtime (the promoted `themes/custom-html` format). The LLM edits these
  files directly through the pi-agent-core runtime.
- **Managed Tailwind is optional for deck authoring.** The agent can use
  `compile_tailwind` to generate static CSS from `tw:` classes in slide HTML.
  DeckHand uses a pinned local compiler. It refreshes the managed CSS before
  agent edits are saved. There is no rendering-time build, browser compiler,
  per-deck npm installation, or plugin execution. The app UI remains Halfmoon.
- **Slidev is retired as the runtime.** With the LLM as the author, Slidev's
  human-authoring ergonomics stopped paying for its operational cost (a Vite
  dev server per deck, preview supervision, build pipeline). The per-deck
  dev-server supervisor, `/live` proxy, and HMR upgrade path were removed.
- **PPTX has two formats.** Flattened `pptx` remains the default. It uses
  Playwright screenshots and pptxgenjs to preserve the rendered appearance.
  Native `pptx-native` uses browser-computed geometry to create editable text
  and shapes, with raster fallback for unsupported elements. Native export is
  intentionally lossy. Do not hand-parse HTML or CSS to compute layout.
- **Collaboration v1** = collaborators, edit locks, share links. Real-time CRDT
  co-editing is deliberately out of scope.
- **Visual editing uses the HTML source.** The workbench can select, move,
  resize, style, add, and remove simple slide elements. It does not create a
  second canvas or JSON document model. A first drag converts a flow-layout
  element to fixed slide coordinates after the pointer is released.
- **Visual markup is prompt context.** A user can mark rendered slide elements,
  add review notes, and attach them to the next agent request. Markup records an
  existing stable ID, a DOM path fallback, element details, and slide geometry.
  It does not change the deck or create a history version by itself.
- **Live audience state is platform data.** Deck authors use trusted declarative
  elements for polls, word clouds, quizzes, and Q&A. DeckHand owns the join
  page, QR code, WebSocket protocol, validation, moderation, and response
  storage. Session activity does not change deck files or deck Git history.
- **Auth**: compatibility magic-link auth is the active path; the better-auth
  migration is parked, mounted only for Postgres deployments.

## Edit and export consistency

Run one application server per data directory. The JSON fallback serialises
complete storage updates within that process. It does not support multiple
writers in separate processes. Postgres deployments also use one application
process while deck files, agent cancellation, and export queues remain local.

One deck operation can run at a time. Agent requests, file saves, restores,
and export input capture share this guard. A competing request returns 409.
Client edits also respect the employee edit lock.

The agent checks its final response and the deck revision before it saves
changes. Failed or canceled model runs do not save their virtual workspace.
Once the completed edit starts saving, cancellation returns 409.

Exports copy deck content and the runtime before entering the queue. The job
records a source revision hash. Later deck edits do not change this input.
Temporary input copies are removed after the job finishes or at recovery.

See [review follow-up](review-follow-up.md) for deferred deck isolation and
the accepted client-share response design.

## As-built architecture (kept)

- `apps/server` — Express/TS by domain: `agent` (pi-agent-core, path-jailed
  filesystem, SSE streaming), `api`, `auth`, `core`, `db` (Postgres optional,
  JSON fallback), `decks` (CRUD, locks, collaborators, shares, settings),
  `export` (queued screenshot and native jobs with fixed input copies).
- `apps/web` — React 19 + TanStack Query + Halfmoon; dashboard, deck detail,
  workbench (preview iframe + chat), templates, admin, `/client/:token` share
  surface.
- API route registration is split by domain under `apps/server/src/api`.
  Shared access checks, input validation, response formatting, and instruction
  execution have separate modules. `routes.ts` assembles the router.
- Web feature components are under `apps/web/src/features`. Shared components
  are under `components`, and presentation helpers are under `lib`.
  The workbench file-loading hook is `features/workbench/useDeckFiles.js`.
- `scripts/smoke-*.sh` — app, HTML exporter, exporter reconciliation,
  security, auth-bridge, and auth-org; Pi runtime smokes are opt-in.

## Phased plan

1. **Consolidation (done 2026-07-02).** Checkpoint commit; removed dead vanilla
   frontend, orphaned packages, pnpm config, preview supervisor + `/live`
   proxy, editable/hybrid export modes; docs rewritten to this direction.
2. **Deck runtime promotion (done 2026-07-03, UI parity 2026-07-11).** The
   custom-html format is first-class: `deck.json` manifest, per-slide HTML
   files, branded scaffolds, and a written authoring convention
   (`docs/deck-authoring.md`). The runtime shell ships a full presentation UI
   implemented in vanilla JS (icon nav bar, thumbnail
   overview, goto, click/build steps, slide transitions, presenter mode with
   notes/timer/sync, drawing + laser). The shell lives canonically in
   `runtime/` at the repo root and is always served from there — deck folders
   carry stamped copies purely for self-containment, so shell upgrades reach
   every existing deck immediately.
3. **Wire the loop (done 2026-07-11).** Agent prompts teach the runtime
   conventions; workbench preview reloads on file writes through the
   `/api/decks/:id/runtime/events` SSE hub; the deck library shows cached,
   access-controlled PNG previews of each deck's first slide; the exporter screenshots the runtime
   directly (the `window.__deck` hook reveals all click steps and skips
   transitions); share links serve the runtime.
4. **Ship v1 runtime cleanup (done 2026-07-12).** Removed PPTX import, the
   server's legacy converter export branch, static draft/published builds and
   routes, markdown agent/store paths, legacy themes, and runtime dependencies.
   The founding standalone converter CLI was later moved to the sibling
   `slidev-pptx-converters` project. It remains separate from the server.
