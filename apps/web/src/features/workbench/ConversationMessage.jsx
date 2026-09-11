import { useId, useState } from 'react';
import { ToolActivity } from './ToolActivity.jsx';
import { toolPresentation } from './toolPresentation.js';
import { Icon } from '../../components/Icon.jsx';

export function ToolAccordion({ tools }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!tools?.length) return null;
  const failed = tools.some(tool => tool.status === 'failed');
  const running = tools.some(tool => tool.status === 'running' || tool.status === 'working');
  const status = failed ? 'Failed' : running ? 'Working' : 'Complete';
  const diffs = tools.map(tool => toolPresentation(tool).diff).filter(diff => diff?.available);
  return <div className="accordion my-2 text-wrap"><div>
    <button type="button" className="btn btn-sm rounded-pill bg-body-tertiary border d-inline-flex align-items-center gap-2 mw-100" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <Icon name={failed ? 'warning' : running ? 'bolt' : 'check'} className={failed ? 'text-danger' : running ? 'text-primary' : 'text-success'} size={15} />
      <span className="text-break">{tools.length === 1 ? toolPresentation(tools[0]).title : `${tools.length} tool calls`}</span>
      {diffs.length ? <span className="text-nowrap"><span className="text-success">+{diffs.reduce((sum, diff) => sum + diff.added, 0)}</span>{' '}<span className="text-danger">−{diffs.reduce((sum, diff) => sum + diff.removed, 0)}</span></span> : null}
      <span className="text-body-secondary small">{status}</span><Icon name={open ? 'caret-up' : 'caret-down'} size={13} />
    </button>
    <div id={id} className={`accordion-collapse collapse ${open ? 'show' : ''}`}><div className="accordion-body p-0 pt-2">
      {tools.map((tool, index) => <ToolActivity key={`${tool.id}-${index}`} tool={tool} />)}
    </div></div>
  </div></div>;
}

export function ConversationMessage({ message }) {
  // Providers can emit whitespace-only text between tool calls. Keep the raw
  // transcript intact, but do not turn those separators into visible lines.
  const content = message.role === 'agent' ? message.content.trim() : message.content;
  const thinking = message.thinking?.trim();
  return <article className={`chat-msg ${message.role === 'user' ? 'is-user' : 'is-agent w-100 mw-100 bg-transparent border-0 px-0'}`}>
    <span className="chat-role d-flex align-items-center gap-2 text-wrap mb-2">{message.role === 'user' ? 'You' : <><Icon name="sparkles" size={16} className="text-primary" />Deckhand</>}</span>
    {thinking && <details className="mb-3"><summary className="small text-body-secondary">Thinking</summary><div className="mt-2 text-body-secondary">{thinking}</div></details>}
    {content}
    <ToolAccordion tools={message.tools} />
  </article>;
}
