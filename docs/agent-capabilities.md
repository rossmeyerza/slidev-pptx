# DeckHand agent capabilities

The agent can answer questions, create slides, and edit an existing deck through
conversation. File changes require a user request. Decks use static HTML on a
fixed 1280 × 720 canvas, not React or a per-deck development server.

## Files and reference material

The agent can edit `deck.json`, `slides/*.html`, `theme.css`, `assets/`, and
`public/`. It can read uploaded reference files in `uploads/`, but cannot change
them. Runtime shell files and platform metadata are protected.

| Tool | Purpose | Chat display |
| --- | --- | --- |
| `read_file` | Read a file | File path; expand to read the returned text |
| `write_file` | Create or replace a complete file | Path, line counts, and a before/after diff |
| `edit_file` | Replace one exact text block | Path, line counts, and a before/after diff |
| `ls` | List a directory | Directory and returned file list |
| `glob` | Find files by pattern | Pattern and matching paths |
| `grep` | Search file contents | Search expression and matches |
| `search_icons` | Find Phosphor icon names | Query and results |
| `get_icon` | Retrieve raw SVG when explicitly needed | SVG text; normal icon use needs only a tag |
| `compile_tailwind` | Compile optional Tailwind utilities | Compilation result |
| `bash` | Run supported commands in a virtual workspace, when enabled | Command, output, and exit status |

Tool details are collapsed by default. Technical JSON remains available under
“Technical details”. Diff counts describe that tool operation, not a whole turn
or commit. Large diffs can have a shortened preview or an explicit unavailable
notice. Older calls without saved diff metadata show their original content or
replacement block. Failed calls do not show changes as successfully applied.

Diffs support unified and side-by-side layouts, with line numbers and HTML/CSS
syntax colours. Select **Full screen** for a wider comparison.
The **Files** drawer uses a code editor with HTML, CSS, and JSON syntax colours, line
numbers, and search. Uploaded files and files locked by another user are read-only.

## Charts

The agent can add `<deck-chart>` with ECharts JSON options. Charts render locally
as static SVG, with deck fonts and configurable colours. Supported types include
bar, line, area, pie, donut, scatter, radar, heatmap, funnel, gauge, sankey, and
treemap. See [chart examples and limits](deck-authoring.md#charts).

No author scripts, remote data, or package installation are needed. Tooltips,
zoom, and click-to-filter are disabled. Normal slide reveals still work.
Native PPTX exports preserve charts as images, not editable chart objects.

## Styling and reusable elements

The agent can write normal CSS in `theme.css`, including layout, typography,
colours, and transitions. It can also use these built-in features:

| Feature | Authoring syntax |
| --- | --- |
| Phosphor duotone icons | `<ph-icon name="chart-bar" size="48"></ph-icon>` |
| Rough Notation | `<rough-notation type="highlight" color="#fde68a">Key point</rough-notation>` |
| Mermaid diagrams | `<deck-diagram theme="auto">flowchart LR; A --> B</deck-diagram>` |
| Live poll | `<deck-poll question="Pick one" options="A,B,C"></deck-poll>` |
| Word cloud | `<deck-word-cloud question="One word?"></deck-word-cloud>` |
| Live quiz | `<deck-quiz question="Pick one" options="A,B,C" answer="B"></deck-quiz>` |
| Audience Q&A | `<deck-qa question="What would you like to ask?"></deck-qa>` |
| Progressive reveals | `<p data-click>Next point</p>` or `data-click="2"` |
| Named reveal transitions | `data-click data-transition="rise"` with matching CSS phase classes |
| Nested slide animations | `xyz="fade up stagger-1"` on a slide, with `xyz-nested` children |
| Speaker notes | `<aside class="notes">Presenter guidance</aside>` |

Icons inherit CSS colour. Diagram themes are `auto`, `light`, and `dark`.
Diagrams and Rough Notation are static. Reveal transitions and AnimXYZ can be
animated, with reduced-motion and export handling provided by the runtime.
No CDN or author JavaScript is needed for these features.

Live audience elements use one session for the deck. The presenter view shows
a QR code and join code. Audience responses update over the platform WebSocket.
The platform validates messages and stores session data outside deck files and
deck Git history. See [live audience authoring](deck-authoring.md#live-audience-interactions).

Optional Tailwind uses complete `tw:` classes and the `compile_tailwind` tool.
Once enabled, the platform refreshes generated CSS before it saves an agent edit.
It does not provide arbitrary Tailwind plugins, configuration, or npm installs.

See [Deck authoring](deck-authoring.md) for full syntax, examples, timing limits,
and diagram security restrictions.

## Optional sandbox tools

Deck settings control whether Bash, network access, Python, and JavaScript are
available. Bash runs supported commands in a virtual filesystem, not the host
shell. These settings do not give unrestricted host access or package installation.
The agent receives the current settings in its instructions. Do not assume a
tool is available on every deck.

## Conversation and edit workflow

- Use “Current slide only” to focus an instruction on the slide in the preview.
- Use **Markup** to select slide elements and add review notes. **Add to prompt**
  attaches the notes to the next request. The server sends the agent validated
  Markdown with the slide source, element ID or DOM path, text, attributes, and
  1280 × 720 bounds. Markup notes do not edit the deck and are not saved as a
  history version. DeckHand clears submitted notes only after a successful run.
- Select a thinking level for the next request.
- Attach reference material for the agent to inspect.
- Use Stop to cancel an active run.
- The agent receives conversation history, including tool results. Long sessions
  can be compacted into a summary. The visible transcript remains available.
- Failed-turn display history is separate from the messages replayed to the model.
- Edit locks prevent another collaborator from editing the deck at the same time.

See [Agent memory](agent-memory.md) for history and compaction behaviour.

## History, sharing, and exports

The platform records changed agent turns in Git, attributed to the requesting
user. History supports version preview, restoration as a new commit, and an
independent copy. It does not provide merging. These are platform controls, not
unrestricted Git tools for the agent. See [Deck history](deck-history.md).

Sharing and export are also platform actions. PDF and flattened PPTX preserve
the rendered appearance. Native PPTX provides editable supported text and shapes,
with raster fallback for SVG and other unsupported effects. It is not lossless.
Exports reveal all click steps, finish built-in element rendering, and skip
runtime-controlled transition animations.
