import { useEffect, useRef, useState } from 'react';
import Offcanvas from 'bootstrap/js/dist/offcanvas';
import { getDeckHistory, restoreDeckVersion, copyDeckVersion } from '../../api.js';
import { PreviewFrame } from '../../components/PreviewFrame.jsx';
import { Icon } from '../../components/Icon.jsx';
import { formatDate } from '../../lib/presentation.js';

export function HistoryDrawer({ deck, onClose, onRestored, onCopied }) {
  const element = useRef(null);
  const drawer = useRef(null);
  const opener = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [action, setAction] = useState('');
  const [title, setTitle] = useState('');
  const request = useRef(0);
  useEffect(() => {
    const node = element.current;
    drawer.current = new Offcanvas(node);
    const hidden = () => { close.current(); if (opener.current?.isConnected) opener.current.focus(); };
    node.addEventListener('hidden.bs.offcanvas', hidden);
    return () => { node.removeEventListener('hidden.bs.offcanvas', hidden); drawer.current.dispose(); };
  }, []);
  async function load(id, offset = 0) {
    const token = ++request.current;
    setLoading(true); setError(''); setAction('');
    try {
      const result = await getDeckHistory(id, offset);
      if (token !== request.current) return;
      if (offset && result.revision !== data.revision) throw new Error('The deck changed. Refresh history to see the latest versions.');
      setData(offset ? { ...result, versions: [...data.versions, ...result.versions] } : result);
      if (!offset) setSelected(result.versions[0] ?? null);
    } catch (err) { if (token === request.current) setError(err.message); }
    finally { if (token === request.current) setLoading(false); }
  }
  useEffect(() => {
    setData(null); setSelected(null); setAction(''); setError('');
    if (deck) { opener.current = document.activeElement; drawer.current.show(); setTitle(`Copy of ${deck.title}`); void load(deck.id); }
    else { ++request.current; drawer.current.hide(); }
  }, [deck?.id]);
  const dismiss = () => drawer.current.hide();
  const preview = deck && selected ? `/api/decks/${encodeURIComponent(deck.id)}/history/${selected.sha}/preview/index.html#/1` : null;
  async function apply(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (action === 'restore') {
        const result = await restoreDeckVersion(deck.id, selected.sha, data.revision);
        onRestored(result);
      } else {
        const result = await copyDeckVersion(deck.id, selected.sha, title.trim());
        onCopied(result);
      }
      dismiss();
    } catch (err) { setError(err.message); setAction(''); }
    finally { setBusy(false); }
  }
  return (
    <div ref={element} className="offcanvas offcanvas-end w-100" tabIndex={-1} id="deck-history" aria-labelledby="deck-history-title">
      <div className="offcanvas-header border-bottom gap-3">
        <div className="d-flex align-items-center gap-3"><Icon name="history" size={28} className="text-primary" /><div><h2 className="offcanvas-title h4 mb-0" id="deck-history-title">Version history</h2><p className="small text-body-secondary mb-0">{deck?.title}</p></div></div>
        <button type="button" className="btn-close" aria-label="Close history" onClick={dismiss} disabled={busy} />
      </div>
      <div className="offcanvas-body">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <p className="text-body-secondary mb-0">Explore earlier versions without changing the current deck.</p>
          <div className="d-flex gap-2"><button type="button" className="btn btn-outline-secondary btn-sm" disabled={loading || busy || !deck} onClick={() => load(deck.id)}>Refresh history</button><button type="button" className="btn btn-outline-secondary btn-sm" disabled={busy} onClick={dismiss}>Return to current</button></div>
        </div>
        {error && <div className="toast show w-100 text-bg-danger mb-3" role="alert"><div className="toast-body d-flex align-items-center justify-content-between gap-3">{error}<button className="btn-close btn-close-white" aria-label="Dismiss history error" onClick={() => setError('')} /></div></div>}
        {data?.dirty && <p className="alert alert-warning small">The working deck has changes newer than the latest saved version. A restore will save these separately before replacing them.</p>}
        {loading && !data && <p role="status"><span className="spinner-border spinner-border-sm me-2" />Loading versions…</p>}
        {data && !data.versions.length && <div className="text-center py-5"><Icon name="history" size={48} className="text-body-secondary" /><h3 className="h5 mt-3">No versions yet</h3><p className="text-body-secondary">This older deck will get a baseline on its next agent run.</p></div>}
        {data?.versions.length > 0 && <div className="row g-4">
          <nav className="col-12 col-lg-3" aria-label="Saved versions">
            <label className="form-label d-lg-none w-100">Version<select className="form-select mt-1" value={selected?.sha ?? ''} disabled={busy} onChange={(event) => { setSelected(data.versions.find((version) => version.sha === event.target.value)); setAction(''); }}>{data.versions.map((version) => <option key={version.sha} value={version.sha}>{formatDate(version.createdAt)} · {version.author} · {version.summary}</option>)}</select></label>
            <div className="list-group mb-3 d-none d-lg-block">{data.versions.map((version) => <button key={version.sha} type="button" className={`list-group-item list-group-item-action p-3 ${selected?.sha === version.sha ? 'active' : ''}`} aria-current={selected?.sha === version.sha ? 'true' : undefined} disabled={busy} onClick={() => { setSelected(version); setAction(''); }}>
              <span className="d-flex justify-content-between gap-2 small mb-2"><time dateTime={version.createdAt}>{formatDate(version.createdAt)}</time>{version.sha === data.head && <span className="badge text-bg-light">Latest</span>}</span>
              <strong className="d-block text-break mb-2">{version.summary}</strong><span className="d-block small">{version.author}</span><span className="small opacity-75">{version.sha.slice(0, 8)}{version.kind === 'restore' ? ' · Restored version' : version.kind === 'external' ? ' · Outside agent' : ''}</span>
            </button>)}</div>
            {data.nextOffset !== null && <button type="button" className="btn btn-outline-secondary w-100" disabled={loading || busy} onClick={() => load(deck.id, data.nextOffset)}>{loading ? 'Loading…' : 'Load older versions'}</button>}
          </nav>
          <section className="col-12 col-lg-9" aria-label="Version preview">
            {selected && <><div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><div><span className="badge text-bg-warning me-2">{selected.sha === data.head ? 'Latest saved version' : 'Past version'}</span><span className="small text-body-secondary">Read-only preview</span></div><span className="small text-body-secondary">{selected.author} · {formatDate(selected.createdAt)}</span></div>
              <div className="card overflow-hidden shadow-sm mb-3"><PreviewFrame src={preview} /></div>
              <h3 className="h5 text-break">{selected.summary}</h3>
              {data.canEdit ? <div className="d-flex flex-wrap gap-2 mt-3"><button className="btn btn-primary" type="button" disabled={busy || data.lockedByOther || (selected.sha === data.head && !data.dirty)} onClick={() => setAction('restore')}>Restore this version</button><button className="btn btn-outline-secondary" type="button" disabled={busy} onClick={() => setAction('copy')}>Create a copy from here</button></div> : <p className="small text-body-secondary">You have view access. An editor can restore a version or create a copy.</p>}
              {data.canEdit && data.lockedByOther && <p className="small text-body-secondary mt-2">Another collaborator holds the edit lock. You can preview or create a copy, but cannot restore.</p>}
              {action && <form className="card card-body mt-3" onSubmit={apply}><h4 className="h6">{action === 'restore' ? 'Restore this version?' : 'Create a separate deck'}</h4><p className="small text-body-secondary">{action === 'restore' ? 'This replaces the working deck and its live share preview. All saved versions remain in history. Published exports are unchanged.' : 'Your copy will be private, with its own history. Collaborators and share links will not be copied.'}</p>{action === 'copy' && <label className="form-label">New deck title<input className="form-control mt-1" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={160} disabled={busy} /></label>}<div className="d-flex gap-2"><button className="btn btn-primary" type="submit" disabled={busy || (action === 'copy' && !title.trim())}>{busy ? 'Saving…' : action === 'restore' ? 'Confirm restore' : 'Create copy'}</button><button className="btn btn-outline-secondary" type="button" disabled={busy} onClick={() => setAction('')}>Cancel</button></div></form>}
            </>}
          </section>
        </div>}
      </div>
    </div>
  );
}
