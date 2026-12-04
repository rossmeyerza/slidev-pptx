# Agent Rules

## Product Direction

- The product: employees chat with an LLM that generates and edits **static HTML slide decks**, previewed live in the web app, collaborative internally, and shareable with clients via tokenized links.
- Decks are folders of plain files (per-slide HTML + `deck.json` + theme CSS) served statically in a fixed 1280x720 slide runtime — the promoted `themes/custom-html` format. No per-deck dev servers or rendering-time builds. Optional managed Tailwind compilation is allowed during authoring: a pinned platform compiler generates static CSS in `theme.css`. The deck agent cannot install npm packages or load Tailwind plugins/configs. The app UI still uses Halfmoon.
- PPTX export has two formats. (1) **Flattened** (`pptx`): pixel-perfect Playwright screenshots via pptxgenjs — the default, lossless-fidelity artifact; keep it. (2) **Native/editable** (`pptx-native`, in progress as of 2026-07-13): HTML → IR → real pptxgenjs shapes, where the IR is built from **browser-computed geometry** (Playwright walks the rendered DOM reading getBoundingClientRect + getComputedStyle), with a per-element raster fallback for anything that won't map cleanly (gradients, shadows, transforms, SVG). Native is intentionally lossy but produces editable text/shapes. This reverses the earlier "editable PPTX is a non-goal" decision (Ross, 2026-07-13). DOM-to-shapes is now an approved path via the browser-geometry approach; do NOT hand-parse HTML/CSS to build the IR — let the browser compute layout.
- The HTML runtime is the only deck runtime. The standalone Slidev converters
  are in `../slidev-pptx-converters`. Do not reintroduce them into DeckHand
  preview, authoring, import, or export flows.
- The trusted HTML runtime provides declarative elements for Phosphor icons,
  Rough Notation, Mermaid diagrams, and Apache ECharts charts. Use
  `<deck-chart>` with validated JSON for charts. It renders static SVG. Do not
  allow deck-authored JavaScript, remote chart data, or executable callbacks.
  Keep runtime libraries and their licence notices in the generated runtime.
- Live audience interactions use the trusted `<deck-poll>`,
  `<deck-word-cloud>`, `<deck-quiz>`, and `<deck-qa>` elements. Deck files hold
  the questions and options only. The platform owns join codes, WebSocket
  messages, responses, votes, and presenter controls. Store session state
  outside deck folders and deck Git history. Do not add deck-authored scripts.
- Edit runtime sources under `runtime/src`. Run `npm run build:runtime` after a
  runtime change. Do not edit generated `runtime/runtime.js` or
  `runtime/runtime.css` by hand.
- Collaboration in v1 = deck collaborators + edit locks + share links (optional password, visitor identity capture). Real-time CRDT co-editing is out of scope for v1.
- Admins manage users, templates, model/provider settings, and deck-level project tools.

## Stack Decisions

- Use React for the web UI.
- Use TypeScript on the server.
- npm is the package manager (no pnpm).
- All deck edits run through the pi-agent-core runtime (path-jailed filesystem tools); the LLM edits deck files directly.
- DeckHand owns per-deck Git history. Create an initial content commit for new decks. Commit successful agent changes under the requesting user's identity. Attribute app content changes made outside an agent run to the authenticated user, not to the DeckHand system identity.
- Treat a visual editing session as one history version. Defer its individual file and asset commits. When the user selects **Done editing** or leaves through **Back to deck**, wait for pending visual saves and uploads, then create one user-attributed checkpoint. Do not create a version when content did not change.
- Keep visual markup notes temporary. Target an existing `data-deck-id` when available, and include a DOM child path as a fallback. Send validated notes to the agent as structured Markdown context. Do not add IDs, edit deck files, or create history versions only because a user marked an element. Clear submitted notes only after the agent request succeeds.
- Keep `.git` outside agent writes, templates, shares, and exports. See `docs/deck-history.md`.
- Keep server source organized by domain under `apps/server/src`:
  - `agent`
  - `api`
  - `auth`
  - `core`
  - `db`
  - `decks`
  - `export`

## UI Rules

- Use Halfmoon components and utilities first.
- Do not create custom CSS when a Halfmoon component, layout class, helper, or utility can do the job.
- Ask Ross before adding new custom CSS.
- Existing custom CSS should be treated as technical debt unless it handles app-specific fixed-format layout that Halfmoon does not provide, such as deck preview frames, workbench split panes, scrollable chat streams, or dashboard grids.
- Sidebar navigation must use Halfmoon sidebar/offcanvas patterns: `.sidebar`, `.offcanvas-start`, `.sidebar-brand`, `.sidebar-nav`, `.sidebar-header`, and `.sidebar-divider`. The sidebar is a collapsible drawer on all screen sizes, toggled by a hamburger button.
- Use Halfmoon/Bootstrap toast markup for transient action feedback such as invites, settings saves, and recoverable workflow errors.
- Bootstrap JS may be imported only as the behavior layer for Halfmoon components that require it, such as offcanvas drawers, dropdowns, and dismissible toasts.
- The approved custom CSS exception for the sidebar is `.workspace-sidebar { --bs-offcanvas-width: 18rem; }`.

## Local Verification

- Run focused builds and smoke tests after meaningful changes.
- Common commands:
  - `npm run build:server`
  - `npm run build:web`
  - `bash scripts/smoke-app.sh`
  - `npm run smoke:exporter`
  - `npm run smoke:security`
  - `npm run smoke:auth-bridge`
  - `npm run smoke:auth-org`
- `npm run smoke:pi-agent` is opt-in and skips unless `RUN_PI_AGENT_SMOKE=true`.

## Operational Notes

- SMTP is configured in `.env.local` for `mail.21436587.xyz:465` with implicit TLS.
- If SMTP delivery fails in development, auth returns a one-time dev link for existing users only. This is not public sign-up.
- Before production exposure, dev-link fallback should be gated behind an explicit environment flag.
- The better-auth migration is parked: compatibility magic-link auth (`auth/auth.ts`) is the active path; `auth/betterAuth.ts` stays mounted for Postgres deployments but should not be extended until the migration is deliberately resumed.

## Plan

See `docs/product-direction.md` for the current-state architecture and completed runtime migration plan.

When editing deck content, follow `docs/deck-authoring.md`: edit `deck.json`, `slides/*.html`, `theme.css`, and `assets/` only — never the runtime shell files (`index.html`, `runtime.js`, `runtime.css`) or platform bookkeeping (`package.json`, `meta.json`).
