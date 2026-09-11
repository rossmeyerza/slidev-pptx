import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Modal from 'bootstrap/js/dist/modal';
import { Diff, Hunk } from 'react-diff-view';
import { diffModel } from './diffModel.js';
import { useCodeTheme } from './useCodeTheme.js';
import 'react-diff-view/style/index.css';
import './DiffViewer.css';
import 'prism-color-variables/variables.css';

function Fullscreen({ children, path, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    const modal = new Modal(ref.current);
    const node = ref.current;
    const close = () => { onClose(); opener?.focus(); };
    node.addEventListener('hidden.bs.modal', close);
    modal.show();
    return () => { node.removeEventListener('hidden.bs.modal', close); modal.hide(); modal.dispose(); };
  }, [onClose]);
  return createPortal(<div ref={ref} className="modal" tabIndex={-1} aria-label={`Diff for ${path}`}>
    <div className="modal-dialog modal-fullscreen"><div className="modal-content">
      <div className="modal-header"><h2 className="modal-title fs-5 text-break">{path}</h2><button type="button" className="btn-close" data-bs-dismiss="modal" aria-label="Close diff" /></div>
      <div className="modal-body">{children}</div>
    </div></div>
  </div>, document.body);
}

export default function DiffViewer({ diff, path }) {
  const [mode, setMode] = useState('unified');
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef(null);
  const wasExpanded = useRef(false);
  useEffect(() => {
    if (!expanded && wasExpanded.current) expandButton.current?.focus();
    wasExpanded.current = expanded;
  }, [expanded]);
  const close = useMemo(() => () => setExpanded(false), []);
  const theme = useCodeTheme();
  const model = useMemo(() => {
    try { return diffModel(diff.lines, path); } catch { return null; }
  }, [diff.lines, path]);
  const content = <section className="mt-2 mw-100" aria-label={`Diff for ${path}`} style={{
    '--diff-background-color': 'var(--bs-body-bg)', '--diff-text-color': 'var(--bs-body-color)',
    '--diff-gutter-insert-background-color': 'var(--bs-success-bg-subtle)',
    '--diff-gutter-delete-background-color': 'var(--bs-danger-bg-subtle)',
    '--diff-code-insert-background-color': 'var(--bs-success-bg-subtle)',
    '--diff-code-delete-background-color': 'var(--bs-danger-bg-subtle)',
    '--diff-code-insert-edit-background-color': theme === 'dark' ? '#245c3c' : '#acf2bd',
    '--diff-code-delete-edit-background-color': theme === 'dark' ? '#743338' : '#ffc1c7',
    '--code-highlight-tag-color': theme === 'dark' ? '#f48fb1' : '#a31545',
    '--code-highlight-attr-name-color': theme === 'dark' ? '#c3e88d' : '#357000',
    '--code-highlight-attr-value-color': theme === 'dark' ? '#ce9178' : '#a13b12',
    '--code-highlight-property-color': theme === 'dark' ? '#9cdcfe' : '#005a9c',
    '--code-highlight-selector-color': theme === 'dark' ? '#d7ba7d' : '#705300',
    '--code-highlight-punctuation-color': 'var(--bs-body-color)',
  }}>
    <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
      <div className="btn-group btn-group-sm" role="group" aria-label="Diff layout">
        <button type="button" className={`btn btn-outline-secondary ${mode === 'unified' ? 'active' : ''}`} aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>Unified</button>
        <button type="button" className={`btn btn-outline-secondary ${mode === 'split' ? 'active' : ''}`} aria-pressed={mode === 'split'} onClick={() => setMode('split')}>Side by side</button>
      </div>
      {!expanded && <button ref={expandButton} type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setExpanded(true)}>Full screen</button>}
    </div>
    {mode === 'split' && <div className="row g-0 small text-body-secondary"><div className="col-6">Before</div><div className="col-6">After</div></div>}
    <div className="border rounded overflow-auto small">
      {model?.hunks.length ? <Diff className="deck-diff" viewType={mode} diffType="modify" hunks={model.hunks} tokens={model.tokens}>
        {hunks => hunks.map((hunk, index) => <Hunk key={index} hunk={hunk} />)}
      </Diff> : <pre className="m-0 p-2">{diff.lines.join('\n')}</pre>}
    </div>
    {diff.truncated && <p className="small text-body-secondary mt-2">Diff preview shortened. Counts include the full change.</p>}
  </section>;
  return expanded ? <Fullscreen path={path} onClose={close}>{content}</Fullscreen> : content;
}
