import { Icon } from '../../components/Icon.jsx';

const ROUGH_TYPES = [
  ['underline', 'Emphasize a word or short phrase.'],
  ['box', 'Group an important statement.'],
  ['circle', 'Draw attention to a word or number.'],
  ['highlight', 'Mark a key phrase with color.'],
  ['strike-through', 'Show content that is no longer valid.'],
  ['crossed-off', 'Show an option that was rejected.'],
  ['bracket', 'Connect or group nearby content.'],
];

const CHART_TYPES = ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'radar', 'heatmap', 'funnel', 'gauge', 'sankey', 'treemap'];

function Prompt({ children }) {
  return (
    <div className="alert alert-primary mb-3" role="note">
      <div className="d-flex align-items-center gap-2 mb-1">
        <Icon name="chat" size={18} />
        <strong className="small text-uppercase">Try this prompt</strong>
      </div>
      <p className="mb-0">“{children}”</p>
    </div>
  );
}

function CodeExample({ children }) {
  return (
    <pre className="bg-body-tertiary border rounded-3 p-3 mb-0 overflow-auto"><code className="small">{children}</code></pre>
  );
}

function GuideCard({ id, icon, title, summary, children }) {
  return (
    <article className="card shadow-sm h-100" id={id}>
      <div className="card-body p-3 p-md-4">
        <div className="d-flex align-items-start gap-3 mb-3">
          <span className="text-primary" aria-hidden="true"><Icon name={icon} size={28} /></span>
          <div>
            <h2 className="h5 mb-1">{title}</h2>
            <p className="text-body-secondary mb-0">{summary}</p>
          </div>
        </div>
        {children}
      </div>
    </article>
  );
}

export function AgentGuide() {
  return (
    <section>
      <p className="page-eyebrow mb-1">Agent guide</p>
      <h1 className="h3 mb-2">Build better decks with the agent</h1>
      <p className="lead text-body-secondary mb-4">Tell the agent what the slide must communicate and how it should feel. The agent can select the supported markup for you.</p>

      <div className="card border-primary shadow-sm mb-4">
        <div className="card-body p-3 p-md-4">
          <div className="row g-4 align-items-center">
            <div className="col-12 col-lg-5">
              <h2 className="h5 mb-2">A useful prompt has four parts</h2>
              <ol className="mb-0 ps-3">
                <li className="mb-1">The audience and purpose.</li>
                <li className="mb-1">The one message to communicate.</li>
                <li className="mb-1">The layout or visual treatment.</li>
                <li>The reveal or motion behavior.</li>
              </ol>
            </div>
            <div className="col-12 col-lg-7">
              <Prompt>Create an executive summary for a client review. Show three priorities in a clean card layout. Use duotone icons and highlight the most important metric. Reveal the cards from left to right.</Prompt>
            </div>
          </div>
        </div>
      </div>

      <nav className="card shadow-sm mb-4" aria-label="Agent guide sections">
        <div className="card-body d-flex flex-wrap align-items-center gap-2">
          <span className="small fw-semibold me-1">Jump to:</span>
          <a className="btn btn-sm btn-outline-secondary" href="#icons">Icons</a>
          <a className="btn btn-sm btn-outline-secondary" href="#rough-notation">Rough Notation</a>
          <a className="btn btn-sm btn-outline-secondary" href="#diagrams">Diagrams</a>
          <a className="btn btn-sm btn-outline-secondary" href="#charts">Charts</a>
          <a className="btn btn-sm btn-outline-secondary" href="#audience-interactions">Audience interactions</a>
          <a className="btn btn-sm btn-outline-secondary" href="#reveals">Reveals and motion</a>
          <a className="btn btn-sm btn-outline-secondary" href="#tailwind">Tailwind</a>
          <a className="btn btn-sm btn-outline-secondary" href="#references">References</a>
        </div>
      </nav>

      <div className="row g-4">
        <div className="col-12 col-lg-6">
          <GuideCard id="icons" icon="sparkles" title="Phosphor icons" summary="Use consistent duotone icons without a CDN or pasted SVG code.">
            <Prompt>Use small duotone Phosphor icons for speed, trust, and collaboration. Keep the icons the same size and let them inherit each card color.</Prompt>
            <p className="small text-body-secondary">The agent can search the local icon library for the exact name. Add a label when an icon has meaning without visible text.</p>
            <p className="small mb-3"><a href="https://phosphoricons.com/" target="_blank" rel="noopener noreferrer">Browse Phosphor Icons <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{'<ph-icon name="chart-bar" size="48" style="color:#2563eb"></ph-icon>'}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12 col-lg-6">
          <GuideCard id="rough-notation" icon="edit" title="Rough Notation" summary="Add a hand-drawn annotation to selected text or content.">
            <Prompt>Highlight “42% growth” with a pale yellow Rough Notation effect. Circle the final recommendation after its reveal.</Prompt>
            <div className="table-responsive mb-3">
              <table className="table table-sm align-middle mb-0">
                <thead><tr><th scope="col">Type</th><th scope="col">Good use</th></tr></thead>
                <tbody>{ROUGH_TYPES.map(([type, use]) => <tr key={type}><td><code>{type}</code></td><td className="small text-body-secondary">{use}</td></tr>)}</tbody>
              </table>
            </div>
            <p className="small mb-3"><a href="https://roughnotation.com/" target="_blank" rel="noopener noreferrer">Rough Notation examples <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{'<rough-notation type="highlight" color="#fde68a">Key point</rough-notation>'}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12 col-lg-6">
          <GuideCard id="diagrams" icon="share" title="Mermaid diagrams" summary="Turn a process, sequence, or relationship into a local static diagram.">
            <Prompt>Create a left-to-right Mermaid process diagram for Brief, Draft, Review, and Publish. Use the automatic theme and short labels.</Prompt>
            <p className="small text-body-secondary">Available themes are <code>auto</code>, <code>light</code>, and <code>dark</code>. The runtime blocks links, remote images, custom scripts, and Mermaid configuration directives.</p>
            <p className="small mb-3"><a href="https://mermaid.js.org/" target="_blank" rel="noopener noreferrer">Mermaid documentation <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{`<deck-diagram theme="auto" label="Review workflow" style="height:320px">
flowchart LR
  Brief --> Draft --> Review --> Publish
</deck-diagram>`}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12 col-lg-6">
          <GuideCard id="charts" icon="presentation" title="ECharts charts" summary="Create clean SVG charts from data stored in the deck.">
            <Prompt>Add a clean horizontal bar chart for these four values. Use our theme colors, direct labels, and no legend. Reveal it after the headline.</Prompt>
            <div className="d-flex flex-wrap gap-1 mb-3" aria-label="Supported chart types">
              {CHART_TYPES.map((type) => <span className="badge text-bg-light border" key={type}>{type}</span>)}
            </div>
            <p className="small text-body-secondary mb-3">Charts use validated JSON and local data. They do not use remote data, executable callbacks, zoom, or click filters.</p>
            <p className="small mb-3"><a href="https://echarts.apache.org/" target="_blank" rel="noopener noreferrer">Apache ECharts documentation <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{`<deck-chart aria-label="Revenue by region">
{"xAxis":{"type":"value"},"yAxis":{"type":"category","data":["North","South"]},"series":[{"type":"bar","data":[42,31]}]}
</deck-chart>`}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12">
          <GuideCard id="audience-interactions" icon="people" title="Live audience interactions" summary="Let the audience join from a phone and send responses to the presentation.">
            <Prompt>Add a live poll that asks which priority matters most. Show the QR code and join code for this presentation. Reveal the results after the audience votes.</Prompt>
            <p className="small text-body-secondary">Each presentation session has one QR code and join code. The audience scans the QR code or opens the join website, enters the code, and responds from a phone. The presentation receives updates over its live audience connection.</p>
            <div className="table-responsive mb-3">
              <table className="table table-sm align-middle mb-0">
                <thead><tr><th scope="col">Element</th><th scope="col">Use</th></tr></thead>
                <tbody>
                  <tr><td><code>&lt;deck-poll&gt;</code></td><td className="small text-body-secondary">Collect votes from a set of choices.</td></tr>
                  <tr><td><code>&lt;deck-word-cloud&gt;</code></td><td className="small text-body-secondary">Collect short answers and show repeated words.</td></tr>
                  <tr><td><code>&lt;deck-quiz&gt;</code></td><td className="small text-body-secondary">Ask a question and reveal the correct answer when ready.</td></tr>
                  <tr><td><code>&lt;deck-qa&gt;</code></td><td className="small text-body-secondary">Collect audience questions for moderation and display.</td></tr>
                </tbody>
              </table>
            </div>
            <div className="row g-3 mb-3">
              <div className="col-12 col-lg-6">
                <h3 className="h6 mb-2">Presenter controls</h3>
                <ul className="small text-body-secondary mb-0 ps-3">
                  <li className="mb-1">Open or close the interaction.</li>
                  <li className="mb-1">Lock responses before showing results.</li>
                  <li className="mb-1">Reveal live results or the quiz answer.</li>
                  <li>Reset the responses before a new round.</li>
                </ul>
              </div>
              <div className="col-12 col-lg-6">
                <h3 className="h6 mb-2">Authoring rules</h3>
                <ul className="small text-body-secondary mb-0 ps-3">
                  <li className="mb-1">Ask the agent to add a trusted audience element to a slide.</li>
                  <li className="mb-1">Keep prompts and choices short enough for a phone.</li>
                  <li>Do not add deck-authored JavaScript or WebSocket code.</li>
                </ul>
              </div>
            </div>
            <CodeExample>{`<deck-poll question="Which priority matters most?" options="Speed,Quality,Trust"></deck-poll>
<deck-word-cloud question="What should we improve?" max-words="40"></deck-word-cloud>
<deck-quiz question="Which option is correct?" options="A,B,C" answer="B"></deck-quiz>
<deck-qa question="What would you like to ask?"></deck-qa>`}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12 col-lg-6">
          <GuideCard id="reveals" icon="bolt" title="Reveals and motion" summary="Control when content appears and how slide elements move.">
            <Prompt>Reveal each recommendation on a separate click. Make each card rise into place over 350 milliseconds. Stagger the icons inside each card.</Prompt>
            <p className="small text-body-secondary">Use click steps for the story sequence. Use a named transition when the theme needs custom enter and exit styles. AnimXYZ can animate nested elements during a slide transition.</p>
            <p className="small mb-3"><a href="https://animxyz.com/" target="_blank" rel="noopener noreferrer">AnimXYZ examples and documentation <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{`<article data-click data-transition="rise">Next recommendation</article>

<section xyz="fade left-5 duration-5 stagger-1">
  <div xyz-nested>First item</div>
  <div xyz-nested>Second item</div>
</section>`}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12 col-lg-6">
          <GuideCard id="tailwind" icon="palette" title="Tailwind utilities" summary="Use optional utilities that compile to static deck CSS during authoring.">
            <Prompt>Build this slide with Tailwind utilities. Use a two-column grid, 48 pixel padding, and a 24 pixel gap. Compile the classes when finished.</Prompt>
            <p className="small text-body-secondary">Deck utilities use the <code>tw:</code> prefix. The platform compiler generates static CSS. The agent cannot install npm packages, plugins, or custom Tailwind configuration.</p>
            <p className="small mb-3"><a href="https://tailwindcss.com/docs" target="_blank" rel="noopener noreferrer">Tailwind CSS documentation <span aria-hidden="true">↗</span></a></p>
            <CodeExample>{'<div class="tw:grid tw:grid-cols-2 tw:gap-[24px] tw:p-[48px]">...</div>'}</CodeExample>
          </GuideCard>
        </div>

        <div className="col-12">
          <GuideCard id="references" icon="attach" title="References and focused edits" summary="Give the agent source material and limit the edit when you need precise control.">
            <div className="row g-3">
              <div className="col-12 col-lg-6">
                <Prompt>Use the attached report as the source of truth. Update only the current slide. Keep all figures exact and add the page number to the speaker notes.</Prompt>
              </div>
              <div className="col-12 col-lg-6">
                <ul className="mb-0">
                  <li className="mb-2">Attach source files before you send the request.</li>
                  <li className="mb-2">Select <strong>Current slide only</strong> for a focused change.</li>
                  <li className="mb-2">Use <strong>Markup</strong> to attach a note to a specific slide element.</li>
                  <li className="mb-2">Ask for speaker notes when a presenter needs more context.</li>
                  <li>State what must not change, such as data, wording, or brand colors.</li>
                </ul>
              </div>
            </div>
          </GuideCard>
        </div>
      </div>

      <div className="card bg-body-tertiary border-0 mt-4">
        <div className="card-body p-3 p-md-4">
          <h2 className="h5 mb-2">Safe by design</h2>
          <p className="mb-0 text-body-secondary">Decks use static HTML and CSS. The agent cannot add deck-authored JavaScript, load runtime features from a CDN, install arbitrary npm packages, or use remote chart data. Built-in icons, annotations, diagrams, and charts work in previews, shared decks, and exports.</p>
        </div>
      </div>
    </section>
  );
}
