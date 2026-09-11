import { lazy, Suspense } from 'react';
import { formatToolValue } from '../../lib/presentation.js';
import { readableToolValue, toolPresentation } from './toolPresentation.js';
const DiffViewer = lazy(() => import('../../components/DiffViewer.jsx'));

export function ToolActivity({ tool }) {
  const view = toolPresentation(tool);
  const diff = view.diff;
  return <details className="border rounded-3 p-2 mb-2 bg-body-tertiary">
    <summary className="small text-break">
      <span className="fw-medium">{view.title}</span>
      {diff?.available ? <span className="ms-2 text-nowrap"><span className="text-success">+{diff.added}</span>{' '}<span className="text-danger">−{diff.removed}</span></span> : null}
      <span className={`ms-2 small ${tool.status === 'failed' ? 'text-danger' : 'text-body-secondary'}`}>{tool.status}</span>
    </summary>
    {tool.status === 'failed' ? <pre className="text-danger mt-2">{view.result || 'The tool failed.'}</pre>
      : diff?.available ? <>
        {!diff.lines.length ? <p className="small text-body-secondary mt-2 mb-0">No content changes.</p> : <Suspense fallback={<p role="status">Loading diff…</p>}><DiffViewer diff={diff} path={view.path} /></Suspense>}
      </> : view.action === 'Write' ? <>
        <p className="small text-body-secondary mt-2">{diff?.reason || (tool.status === 'complete' ? 'Written content. The previous version was not saved with this older tool call.' : 'Proposed file content; not yet confirmed.')}</p>
        <pre className="small overflow-auto">{tool.input?.content ?? view.result}</pre>
      </> : view.action === 'Edit' ? <>
        <p className="small text-body-secondary mt-2">{diff?.reason || 'Replacement preview. Full-file diff was not saved with this call.'}</p>
        <h5 className="small">Before</h5><pre className="text-danger">{tool.input?.oldText}</pre>
        <h5 className="small">After</h5><pre className="text-success">{tool.input?.newText}</pre>
      </> : <>
        {!view.action && tool.input !== undefined ? <pre className="small overflow-auto">{readableToolValue(tool.input)}</pre> : null}
        {view.result ? <pre className="small overflow-auto">{view.result}</pre> : null}
      </>}
    <details className="small text-body-secondary mt-2"><summary>Technical details</summary>
      {tool.input !== undefined ? <pre>{formatToolValue(tool.input)}</pre> : null}
      {tool.output !== undefined ? <pre>{formatToolValue(tool.output)}</pre> : null}
    </details>
  </details>;
}
