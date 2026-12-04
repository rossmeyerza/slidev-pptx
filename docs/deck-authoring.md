# Deck Authoring Conventions (HTML Runtime)

These are the rules for anyone — human or LLM agent — editing an HTML-runtime
deck. The agent's system prompt should enforce them.

## Deck layout

```
<deck-folder>/
  deck.json        # manifest: title, transition, ordered slide list
  theme.css        # design tokens, slide layouts, components (edit freely)
  slides/
    01-cover.html  # one <section class="slide"> fragment per file
    02-….html
  assets/          # images, fonts, logos referenced by slides/theme
  uploads/         # user-uploaded reference files; read-only to the agent
  index.html       # runtime shell — DO NOT EDIT
  runtime.js       # runtime shell — DO NOT EDIT
  runtime.css      # runtime shell — DO NOT EDIT
```

The runtime shell files are stamped copies of the canonical shell in
`runtime/` at the repo root; the server always serves the canonical version,
so per-deck copies exist only to keep deck folders self-contained. Never edit
either copy as part of deck work.

`package.json` and `meta.json` are platform bookkeeping; never edit them, and
never reference them from slides (the runtime refuses to serve them).

DeckHand manages a `.git` directory for content history. Do not read or edit it
as part of deck authoring. The platform commits changes after a successful
agent run and records the requesting user's identity. Do not run Git commands
or include `.git` in deck content. See [Deck history](deck-history.md).

## The canvas

- Every slide renders on a **fixed 1280x720 px stage** that the runtime scales
  to fit the viewport. Design in px against that canvas — no `vw`/`vh` units.
- Slides must not scroll. If content overflows 1280x720, cut content or split
  the slide; do not shrink text below readable sizes.
- The stage background defaults to white; give the slide its own background
  via a layout class or inline style when needed.

## Slide files

- One file per slide under `slides/`, named `NN-slug.html` (zero-padded order
  prefix, kebab-case slug). The order that matters is the `slides` array in
  `deck.json` — keep filenames and manifest order in sync.
- Each file contains exactly one fragment rooted at
  `<section class="slide …" data-title="…">`. No `<html>`, `<head>`, or
  `<body>` wrappers, no `<script>` tags, no external CDN references.
- `data-title` feeds the slide overview and goto search; keep it short.
- Reference assets with relative paths (`assets/…`).
- Preserve `data-deck-id` attributes. The visual editor uses these identifiers
  to find an element after a preview reload.
- Preserve `data-deck-shape` attributes. Supported values are `text box`,
  `rectangle`, `rounded rectangle`, `ellipse`, and `line`.

## Charts

Use `deck-chart` for local Apache ECharts charts. The runtime renders static SVG.
No author JavaScript or package installation is needed.

```html
<deck-chart label="Quarterly revenue" style="width:800px;height:360px">
{
  "xAxis": { "type": "category", "data": ["Q1", "Q2", "Q3"] },
  "yAxis": { "type": "value", "name": "Revenue" },
  "color": ["#16799f"],
  "series": [{ "type": "bar", "data": [30, 45, 62] }]
}
</deck-chart>
```

Supported series: `bar`, `line`, `pie`, `scatter`, `radar`, `heatmap`, `funnel`,
`gauge`, `sankey`, and `treemap`. For an area chart, add `"areaStyle": {}` to a
line series. For a donut, set `"radius": ["45%", "70%"]` on a pie series.
For stacked bars, give each bar series the same `stack` string.

Allowed top-level options: `title`, `legend`, `grid`, `xAxis`, `yAxis`, `radar`,
`series`, `color`, `backgroundColor`, `textStyle`, and `visualMap`.
Use ECharts JSON options, not ApexCharts options. Text inherits the deck font
and colour. Use `textStyle` and component label options to adjust the style.
The default chart height is 360px. Set explicit dimensions in the tag's style.

Always close the tag. Escape literal `<` and `&` in JSON strings as HTML
entities. Use at most 100,000 JSON characters, 20 series, and 2,000 data points.
Deeply nested or excessively large option objects are rejected.
HTML, images, URLs, executable callbacks, formatter options, transforms, and
animation options are disabled. Chart tooltips, zoom, and filtering are not
supported. Use `data-click` or slide transitions for entrance effects.

The runtime keeps the rendered SVG on unchanged click steps. It renders hidden
charts when they become visible. Previews and exports wait for chart rendering.
Flattened exports preserve the appearance; SVG charts use the raster fallback
in native PPTX exports and are not editable PowerPoint charts.

## Live audience interactions

Use trusted audience elements for polls, word clouds, quizzes, and Q&A. The
audience uses one join code for the presentation. The active slide selects the
active interaction.

```html
<deck-poll
  interaction-id="strategy-priority"
  question="Which priority matters most?"
  options="Speed,Quality,Trust">
</deck-poll>

<deck-word-cloud
  interaction-id="one-word"
  question="Describe the proposal in one word">
</deck-word-cloud>

<deck-quiz
  interaction-id="market-quiz"
  question="Which market grew fastest?"
  options="North,South,West"
  answer="West">
</deck-quiz>

<deck-qa
  interaction-id="closing-questions"
  question="What would you like to ask?">
</deck-qa>
```

Use an `interaction-id` that is unique in the deck. If it is absent, the
runtime generates an ID from the slide number, element type, and position.
Options are comma-separated. Use 2 to 12 options. A quiz `answer` must match
one option.

The presenter view shows the QR code, join code, live results, and controls.
The presenter can open or close responses, show results to the audience,
reveal a quiz answer, reset responses, and moderate Q&A items. A participant
can change one poll, quiz, or word-cloud response. A participant can submit up
to three Q&A items and can vote for visible items.

Session data is not deck content. DeckHand stores join codes, responses, and
votes outside the deck folder and its Git history. Exports show a static
version of the interaction. Do not add JavaScript, WebSocket code, or a remote
audience service to a deck.

## Build steps (progressive reveal)

- Add `data-click` to any element that should appear on a click/keypress,
  Elements reveal one per press, in DOM order.
- `data-click="3"` pins an element to an explicit step; bare `data-click`
  auto-increments. Steps can be shared (two elements with `data-click="2"`
  appear together).
- Navigation advances through all clicks before moving to the next slide.
  PPTX export always captures the fully-revealed slide.

### Click transition classes

Add a transition name to a reveal element. Define its CSS in `theme.css`:

```html
<p data-click data-transition="rise">A new point</p>
```

```css
.rise-enter-active, .rise-leave-active {
  transition: opacity 300ms ease, transform 300ms ease;
}
.rise-enter-from, .rise-leave-to {
  opacity: 0;
  transform: translateY(16px);
}
.rise-enter-to, .rise-leave-from {
  opacity: 1;
  transform: translateY(0);
}
```

The runtime adds `enter-from` and `enter-active`, then replaces `enter-from`
with `enter-to`. It removes the phase classes when the CSS finishes. Going
backward uses `leave-from`, `leave-active`, and `leave-to`. The element stays
visible until its leave transition finishes. Without `data-transition`, the
prefix is `reveal`, with a default opacity transition.

`data-reveal-state` is `entering`, `entered`, `leaving`, or `exited`.
Use finite transitions or animations of at most 10 seconds. Do not override
`click-hidden` or apply `display:none` to phase classes. CSS can use different
enter and leave durations. Rapid navigation cancels the previous transition.
Initial slide state, thumbnails, reduced-motion mode, and exports skip animation.
This applies to click reveals, not slide-to-slide transitions. No Vue or author
JavaScript is needed.

## AnimXYZ slide transitions

AnimXYZ is bundled in the trusted runtime stylesheet. Add `xyz` to the slide
to use it instead of the standard slide or fade transition:

```html
<section class="slide" xyz="fade up duration-5 stagger-1">
  <h2 xyz-nested>A clear story</h2>
  <div xyz-nested xyz="inherit stagger-2">
    <p class="xyz-nested">First point</p>
    <p class="xyz-nested">Second point</p>
  </div>
</section>
```

AnimXYZ uses the `xyz-nested` class. DeckHand also accepts a bare `xyz-nested`
attribute and adds that class automatically. Nested elements inherit their
animation context. A child `xyz="..."` resets the context; add `inherit` to
extend it. Stagger order follows sibling order. For lists beyond the library's
20 indexed siblings, set `--xyz-index` and `--xyz-index-rev` explicitly.

The runtime adds `xyz-in` to the incoming slide and `xyz-out` to the outgoing
slide. It waits for the longest nested animation, including delays, before
cleanup. Do not add those active classes yourself. The agent can use utilities
or CSS variables in `theme.css`, such as `--xyz-duration: 0.5s`,
`--xyz-stagger: 0.1s`, and `--xyz-ease: ease-out`.

Keep animations finite and below 10 seconds in total, including stagger.
Initial rendering, thumbnails, reduced-motion mode, and exports skip animation.
`deck.json` with `transition: "none"` disables slide animation. Slides without
`xyz` keep the existing behaviour. Click reveals still use `data-click` and
`data-transition`; use separate wrapper elements if combining both systems.

## Presenter notes

- Put speaker notes in `<aside class="notes">…</aside>` inside the slide
  section. Notes never render on the stage; they appear in presenter mode
  (with next-slide preview and timer). Plain HTML is fine.

## deck.json

- `title` — deck title (stamped by the platform on creation).
- `transition` — slide transition: `"slide"` (directional push, default for
  new decks), `"fade"`, or `"none"`.
- `slides` — ordered array of slide file paths.

## Adding, removing, reordering slides

1. Create/delete the file under `slides/`.
2. Update the `slides` array in `deck.json` to match.
3. Renumber file prefixes when order changes so the folder reads in deck order.

## Styling

- Put shared visual decisions in `theme.css`: design tokens on `:root`,
  layout classes (`layout-cover`, `layout-split`, `layout-statement`,
  `layout-grid`), and components (`data-card`, `stat`, `eyebrow`, `lead`).
- Prefer existing theme classes over per-slide inline styles; add a new theme
  class when a pattern repeats. Inline styles are fine for one-off tweaks.
- Keep the deck's fonts self-hosted under `assets/fonts` (`@font-face` in
  `theme.css`). No external font or asset URLs — decks must render offline
  and export deterministically.
- Visual-editor media uploads are stored under `assets/`. Supported image
  formats are PNG, JPEG, WebP, and SVG. Supported video formats are MP4, WebM,
  and Ogg.
- The runtime chrome accent color is `--deck-primary` (default `#3ab9d5`);
  a theme may override it on `:root` to match the deck brand.
- Animations are allowed for presentation polish but must settle quickly; the
  PPTX export screenshots the final state of each slide.

## Tailwind utilities (optional)

Tailwind v4 is available through the agent's `compile_tailwind` tool. It does
not require Bash or network access. The platform pins the compiler version.

1. Write complete `tw:` classes in slide HTML.
2. Call `compile_tailwind` with `{}` to enable Tailwind for the deck.
3. Read `theme.css` to check the result.

For example:

```html
<section class="slide" data-title="Our approach">
  <div class="tw:flex tw:gap-[24px] tw:p-[48px]">
    <h2 class="tw:m-0 tw:text-[48px] tw:text-[#123456]">Our approach</h2>
  </div>
</section>
```

The tool scans only the slides listed in `deck.json`. It writes CSS between
`/* deckhand:tailwind:start */` and `/* deckhand:tailwind:end */` in `theme.css`.
Keep this block and its markers. Edit custom CSS outside the block. After
Tailwind is enabled, DeckHand refreshes the block before each agent run saves
its files. Compilation failure prevents that run from saving its edits.
If you edit slide files outside the agent, call the tool again to update CSS.

The compiler does not include Preflight, Tailwind's page reset. Set margins,
padding, and border styles explicitly when needed. Existing theme selectors
with higher specificity can override utilities. Use px values for the fixed
slide canvas. Write full class names; do not construct them with JavaScript.

Do not add Tailwind imports, directives, config files, plugins, CDN scripts,
or npm commands. Custom rules stay in ordinary CSS outside the managed block.
The compiler reads trusted package CSS only. Slide text is input to its class
scanner, not executable code. Compilation runs in a worker with a 10-second
timeout and input/output limits; this is not a general-purpose code sandbox.

Generated CSS travels with the deck for previews, shares, snapshots, templates,
and exports. There is no browser compiler or rendering-time build. DeckHand's
application UI continues to use Halfmoon, not Tailwind.

## Icons

Use the built-in Phosphor duotone tag:

```html
<ph-icon name="chart-bar" size="48" style="color: #2563eb"></ph-icon>
```

Use `search_icons` to find an exact name. No `get_icon` call is needed.
The runtime inserts the exact local SVG. Always use a closing tag.
The size is in pixels. Color inherits from CSS. Add `label="Description"`
when the icon conveys meaning without visible text. Icons are decorative by
default. Unknown names show a question mark and a warning in the browser console.

The agent also has two local tools:

- `search_icons`: Find names by keyword or category. Results are limited to 40. Use a more specific query if needed.
- `get_icon`: Get the complete SVG for an exact name, such as `chart-bar`.

Use `get_icon` only when raw SVG is explicitly needed. In that case,
insert the returned SVG directly into a slide with `write_file` or `edit_file`.
Keep its license comment. Set its width and height in px. Use CSS `color` to
set the icon color. The second tone uses 20% opacity.

The SVG is part of the deck. It does not need a CDN, icon font, or React runtime.
Do not use an external icon URL. If you save an SVG in `assets/` for an `img`
element, set its color inside the SVG; it cannot inherit color from the slide.
Decorative icons use `aria-hidden="true"`. For an icon that conveys meaning
without visible text, remove that attribute and add `role="img"` and an
`aria-label`. Native PPTX export uses the existing SVG raster fallback.

## Rough Notation

Wrap text in a built-in tag. No tool call or script is needed:

```html
<rough-notation type="underline" color="#e64980">Key point</rough-notation>
<rough-notation type="highlight" color="#fde68a">Important text</rough-notation>
```

Supported types: `underline`, `box`, `circle`, `highlight`, `strike-through`,
`crossed-off`, and `bracket`. Optional attributes are `padding="5"`,
`stroke-width="2"`, `iterations="2"`, `multiline="true"`, and
`brackets="left right"`. Use a closing tag. Color defaults to `currentColor`.
Choose a light explicit color for highlights.

Annotations are static. The runtime draws them after fonts load and updates them
on slide navigation and resize. Do not add React or CDN scripts. Both tags work
with the canonical runtime in live, history, shared, and exported decks.
Native PPTX uses raster SVG fallback, not editable annotation strokes.

Platform developers: edit `runtime/src/` and run `npm run build:runtime`.
This builds the platform shell, not individual decks. `build:server` also runs it.
The generated `runtime/runtime.js` includes the icon catalog, Rough Notation,
and their licenses so no new network endpoint or CSP permission is needed.

## Diagrams

Write Mermaid syntax inside a `deck-diagram` tag:

```html
<deck-diagram theme="auto" label="Review workflow" style="height:320px">
flowchart LR
  Brief --> Draft --> Review --> Publish
</deck-diagram>
```

`auto` uses the surrounding text color, background, and font. It substitutes a
readable text color if the inherited color has low contrast. `light` and `dark`
use explicit presets. Default height is 320px. Set CSS width and height to fit
the slide. Always close the tag. Escape literal `<` and `&` as HTML entities.

Use plain text labels. Links, HTML labels, images, external URLs, configuration
directives, custom Mermaid styles, math, and YAML frontmatter are disabled. Definitions are limited to
20,000 characters and 200 edges. Invalid definitions show a readable error.

Mermaid is bundled with the platform runtime. No CDN, author script, or per-deck
build is needed. Rendering is static. Export waits for diagrams to finish.
Native PPTX uses the SVG raster fallback; diagram nodes are not editable shapes.

## Runtime behavior (for reference, not for editing)

The runtime shell provides presentation controls in vanilla JS:

- **Navigation**: arrows/space advance through clicks then slides
  (Shift+arrow or Up/Down skips clicks); Home/End; clicking the right/left
  half of a slide; `#/N` or `#/N/C` hash routing (slide/click).
- **Chrome**: hover the bottom-left corner for the icon bar — fullscreen,
  prev/next, overview, laser pointer, drawing, presenter mode, slide counter
  (click it for goto).
- **Overview** (`o`): grid of live slide thumbnails; type a number, arrows +
  Enter, or click to jump.
- **Goto** (`g`): jump by slide number or title search.
- **Presenter mode** (`?presenter`): current + next-slide panels, notes,
  timer; navigation and laser sync across windows via BroadcastChannel.
- **Drawing**: pen/line/arrow/ellipse/rect, 7 colors, adjustable width,
  eraser, undo/redo/clear; annotations are per-slide and session-only.
- The preview uses granular hot reload over SSE
  (`/api/decks/:id/runtime/events`): CSS edits restyle without a page reload,
  while slide and manifest edits patch the deck in place and preserve the
  current position. Resync errors fall back to a full page reload.
- Export tooling drives `window.__deck` (`count`, `current()`, `go(n)`) to
  screenshot each slide; `go(n)` lands with all clicks revealed and
  transitions disabled.
