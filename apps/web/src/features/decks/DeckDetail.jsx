// @ts-check
import { useEffect, useState } from "react";
import { listShareVisitors } from "../../api.js";

import { Icon } from '../../components/Icon.jsx';
import { PreviewFrame } from '../../components/PreviewFrame.jsx';
import { ExportMenu } from '../../components/ExportMenu.jsx';
import { DeckAdminTools } from './DeckAdminTools.jsx';
import { formatDate, formatExportStatus, exportStatusClass, deckStatusDot } from '../../lib/presentation.js';

export function DeckDetail({ deck, currentUser, loading, exportJob, onWork, onHistory, onRename, onDuplicate, onDelete, onPublish, onExport, onShare, onRevokeShare, collaborators = [], collaboratorsLoading = false, onSaveCollaborator, onRemoveCollaborator, onAdminTool, onLoadDeckAgentSettings, onSaveDeckAgentSettings }) {
  const [shareName, setShareName] = useState('');
  const [shareEmail, setShareEmail] = useState('');
  const [sharePermission, setSharePermission] = useState('view');
  const [sharePassword, setSharePassword] = useState('');
  const [shareExpiry, setShareExpiry] = useState('');
  const [collaboratorEmail, setCollaboratorEmail] = useState('');
  const [collaboratorRole, setCollaboratorRole] = useState('viewer');
  const [exporting, setExporting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [detailPanel, setDetailPanel] = useState('sharing');
  const [titleValue, setTitleValue] = useState(deck?.title ?? '');
  useEffect(() => { if (!renaming) setTitleValue(deck?.title ?? ''); }, [deck?.title, renaming]);
  if (loading) return <p className="text-body-secondary">Loading deck...</p>;
  if (!deck) return <p className="text-body-secondary">Select a deck from the list.</p>;
  const currentExport = exportJob ?? deck.pptx ?? null;
  const exportStatus = currentExport?.status ?? 'not_exported';
  const exportInProgress = exporting || ['queued', 'running'].includes(String(exportStatus).toLowerCase());
  const currentExportFormat = currentExport?.format ?? 'pptx';
  const currentExportLabel = currentExportFormat === 'pdf' ? 'PDF' : currentExportFormat === 'markdown' ? 'Markdown' : currentExportFormat === 'pptx-native' ? 'PPTX (editable)' : 'PPTX';

  return (
    <section>
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-4">
        <div>
          <p className="page-eyebrow mb-1 d-flex align-items-center gap-2">
            <span className={`status-dot ${deckStatusDot(deck)}`} aria-hidden="true"></span>
            {deck.status} · Updated {formatDate(deck.updatedAt)}
          </p>
          {renaming ? (
            <form className="d-flex flex-wrap align-items-center gap-2 mb-1" onSubmit={async (event) => {
              event.preventDefault();
              const title = titleValue.trim();
              if (!title) return;
              await onRename?.(title);
              setRenaming(false);
            }}>
              <input className="form-control" value={titleValue} onChange={(event) => setTitleValue(event.target.value)} aria-label="Deck title" autoFocus />
              <button className="btn btn-primary btn-sm" type="submit">Save</button>
              <button className="btn btn-outline-secondary btn-sm" type="button" onClick={() => { setTitleValue(deck.title); setRenaming(false); }}>Cancel</button>
            </form>
          ) : (
            <div className="d-flex align-items-center gap-2 mb-1">
              <h2 className="h3 mb-0">{deck.title}</h2>
              <button className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center" type="button" onClick={() => setRenaming(true)} aria-label="Rename deck" title="Rename deck"><Icon name="edit" size={15} /></button>
            </div>
          )}
          {deck.owner ? <p className="text-body-secondary small mb-0">{deck.owner}</p> : null}
        </div>
        <div className="btn-toolbar gap-2" role="toolbar" aria-label="Deck actions">
          <button className="btn btn-primary d-inline-flex align-items-center gap-2" type="button" onClick={onWork}><Icon name="edit" size={16} />Edit deck</button>
          <button className="btn btn-outline-secondary d-inline-flex align-items-center gap-2" type="button" onClick={onHistory}><Icon name="history" />History</button>
          <button className="btn btn-outline-secondary" type="button" onClick={onDuplicate}>Duplicate</button>
          <a className="btn btn-outline-secondary" href={deck.previewUrl || '#'} target="_blank" rel="noreferrer">Open preview</a>
          <button className="btn btn-outline-secondary" type="button" onClick={onPublish}>Publish</button>
          <ExportMenu busy={exportInProgress} onExport={async (format) => {
            setDetailPanel('export');
            setExporting(true);
            try { await onExport?.(format); } finally { setExporting(false); }
          }} />
        </div>
      </div>

      <div className="row g-3 align-items-start">
        <section className="col-12 col-xl-8">
          <section className="card shadow-sm">
            <div className="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
              <h3 className="h5 mb-0">Preview</h3>
              <span className="small text-body-secondary">Live preview</span>
            </div>
            <PreviewFrame src={deck.previewUrl} />
          </section>
        </section>

        <section className="col-12 col-xl-4">
          <div className="nav nav-pills nav-fill gap-1 mb-3" role="group" aria-label="Deck management">
            {[['sharing', 'Client links'], ['team', 'Team'], ['export', 'Downloads']].map(([panel, label]) => <button id={`deck-panel-${panel}-button`} key={panel} type="button" className={`nav-link ${detailPanel === panel ? 'active' : ''}`} aria-pressed={detailPanel === panel} aria-controls={`deck-panel-${panel}`} onClick={() => setDetailPanel(panel)}>{label}</button>)}
          </div>
          <section id="deck-panel-sharing" aria-labelledby="deck-panel-sharing-button" hidden={detailPanel !== 'sharing'} className="card shadow-sm mb-3">
            <div className="card-header">
              <h3 className="h5 mb-1">Client share links</h3>
              <p className="text-body-secondary small mb-0">Create named client links with view/edit access.</p>
            </div>
            <div className="card-body border-bottom">
              <form
                className="d-grid gap-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  await onShare({
                    name: shareName,
                    email: shareEmail,
                    permission: sharePermission,
                    password: sharePassword,
                    ...(shareExpiry ? { expiresInDays: Number(shareExpiry) } : {}),
                  });
                  setShareName('');
                  setShareEmail('');
                  setSharePermission('view');
                  setSharePassword('');
                  setShareExpiry('');
                }}
              >
                <input className="form-control" aria-label="Client name" value={shareName} onChange={(event) => setShareName(event.target.value)} placeholder="Client name" required />
                <input className="form-control" aria-label="Client email" value={shareEmail} onChange={(event) => setShareEmail(event.target.value)} type="email" placeholder="client@example.com" required />
                <select className="form-select" aria-label="Client access" value={sharePermission} onChange={(event) => setSharePermission(event.target.value)}>
                  <option value="view">View only</option>
                  <option value="edit">Can request edits</option>
                </select>
                <input className="form-control" aria-label="Share password (optional)" value={sharePassword} onChange={(event) => setSharePassword(event.target.value)} type="password" placeholder="Optional password" />
                <select className="form-select" value={shareExpiry} onChange={(event) => setShareExpiry(event.target.value)} aria-label="Share expiry">
                  <option value="">Never expires</option>
                  <option value="7">Expires in 7 days</option>
                  <option value="30">Expires in 30 days</option>
                </select>
                <button className="btn btn-outline-secondary" type="submit">Create link</button>
              </form>
            </div>
            <ul className="list-group list-group-flush">
              {deck.shares?.length ? deck.shares.map((share) => (
                <li className="list-group-item" key={share.id ?? share.url}>
                  <div className="d-flex align-items-start justify-content-between gap-2">
                    <span>
                      <strong className="d-block">{share.name ?? 'Client'}</strong>
                      <span className="d-block small text-body-secondary">{share.email ?? 'Email not provided'}</span>
                    </span>
                    <button className="btn btn-outline-danger btn-sm" type="button" onClick={() => onRevokeShare?.(share.id)}>Revoke</button>
                  </div>
                  <span className="d-block small text-body-secondary">{share.permission === 'edit' ? 'Can request edits' : 'View only'}{share.hasPassword ? ' · Password protected' : ''}</span>
                  <span className="d-block small text-body-secondary">Viewed {share.viewCount ?? 0}x{share.lastViewedAt ? ` · last ${formatDate(share.lastViewedAt)}` : ''}{share.expiresAt ? ` · expires ${formatDate(share.expiresAt)}` : ''}</span>
                  <a className="d-block small" href={share.url} target="_blank" rel="noreferrer">{share.url}</a>
                  <ShareVisitors deckId={deck.id} shareId={share.id} />
                </li>
              )) : <li className="list-group-item text-body-secondary small">No client links yet.</li>}
            </ul>
          </section>

          <section id="deck-panel-team" aria-labelledby="deck-panel-team-button" hidden={detailPanel !== 'team'} className="card shadow-sm mb-3">
            <div className="card-header">
              <h3 className="h5 mb-1">Internal collaborators</h3>
              <p className="text-body-secondary small mb-0">Grant existing teammates deck-level view or edit access.</p>
            </div>
            <div className="card-body border-bottom">
              <form
                className="d-grid gap-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  await onSaveCollaborator?.({
                    email: collaboratorEmail,
                    role: collaboratorRole,
                  });
                  setCollaboratorEmail('');
                  setCollaboratorRole('viewer');
                }}
              >
                <input className="form-control" aria-label="Teammate email" value={collaboratorEmail} onChange={(event) => setCollaboratorEmail(event.target.value)} type="email" placeholder="teammate@example.com" required />
                <select className="form-select" aria-label="Teammate access" value={collaboratorRole} onChange={(event) => setCollaboratorRole(event.target.value)}>
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                </select>
                <button className="btn btn-outline-secondary" type="submit">Add collaborator</button>
              </form>
            </div>
            <ul className="list-group list-group-flush">
              {collaboratorsLoading ? <li className="list-group-item text-body-secondary small">Loading collaborators...</li> : null}
              {!collaboratorsLoading && collaborators.length ? collaborators.map((collaborator) => (
                <li className="list-group-item" key={collaborator.id}>
                  <div className="d-flex align-items-start justify-content-between gap-2">
                    <span>
                      <strong className="d-block">{collaborator.user?.name ?? collaborator.user?.email ?? collaborator.userId}</strong>
                      <span className="d-block small text-body-secondary">{collaborator.user?.email ?? collaborator.userId}</span>
                    </span>
                    <button className="btn btn-outline-danger btn-sm" type="button" onClick={() => onRemoveCollaborator?.(collaborator.userId)}>Remove</button>
                  </div>
                  <div className="d-flex align-items-center justify-content-between gap-2 mt-2">
                    <span className="badge text-bg-light">{collaborator.role}</span>
                    <select
                      className="form-select form-select-sm collaborator-role-select"
                      value={collaborator.role}
                      onChange={(event) => onSaveCollaborator?.({ userId: collaborator.userId, role: event.target.value })}
                      aria-label="Collaborator role"
                    >
                      <option value="viewer">Viewer</option>
                      <option value="editor">Editor</option>
                    </select>
                  </div>
                </li>
              )) : null}
              {!collaboratorsLoading && !collaborators.length ? <li className="list-group-item text-body-secondary small">No internal collaborators yet.</li> : null}
            </ul>
          </section>

          <section id="deck-panel-export" aria-labelledby="deck-panel-export-button" hidden={detailPanel !== 'export'} className="card shadow-sm">
            <div className="card-header">
              <div className="d-flex align-items-center justify-content-between gap-2">
                <div>
                  <h3 className="h5 mb-1">{currentExportLabel} export</h3>
                  <p className="text-body-secondary small mb-0">Your latest exported file.</p>
                </div>
                <span className={`badge ${exportStatusClass(exportStatus)}`}>{formatExportStatus(exportStatus)}</span>
              </div>
            </div>
            <div className="card-body export-card">
              {exportInProgress ? <div className="progress mb-3" role="progressbar" aria-label={`${currentExportLabel} export running`}><div className="progress-bar progress-bar-striped progress-bar-animated" style={{ width: '100%' }} /></div> : null}
              {currentExport?.updatedAt ? <p className="text-body-secondary small mb-2">Updated {formatDate(currentExport.updatedAt)}</p> : null}
              {currentExport?.error ? <section className="alert alert-danger py-2 mb-3" role="alert">{currentExport.error}</section> : null}
              {currentExport?.downloadUrl ? <a className="btn btn-outline-primary btn-sm" href={currentExport.downloadUrl} target="_blank" rel="noreferrer">Download {currentExportLabel}</a> : <span className="text-body-secondary" role="status">{exportInProgress ? 'Preparing your file. The download will appear here.' : 'Choose a format from the Export menu to create a download.'}</span>}
              {currentExport?.verification ? (
                currentExportFormat === 'pptx-native'
                  ? <p className="text-body-secondary small mb-0 mt-2">Verified {currentExport.verification.slideCount} slides, {currentExport.verification.textRuns} editable text runs, {currentExport.verification.images} images, and {currentExport.verification.rects} rectangles.</p>
                  : <p className="text-body-secondary small mb-0 mt-2">Verified {currentExport.verification.slideCount} slides and {currentExport.verification.imageCount} images.</p>
              ) : null}
            </div>
          </section>
          {currentUser?.role === 'admin' ? <div className="mt-3">
            <button className="btn btn-outline-secondary w-100" type="button" aria-expanded={showAdvanced} aria-controls="advanced-deck-tools" onClick={() => setShowAdvanced(!showAdvanced)}>{showAdvanced ? 'Hide advanced settings' : 'Advanced settings'}</button>
            {showAdvanced ? <div id="advanced-deck-tools"><DeckAdminTools deck={deck} onAdminTool={onAdminTool} onLoadAgentSettings={onLoadDeckAgentSettings} onSaveAgentSettings={onSaveDeckAgentSettings} /></div> : null}
          </div> : null}
        </section>
      </div>
      <details className="card mt-4">
        <summary className="card-header text-body-secondary small p-3">Delete this deck</summary>
        <div className="card-body d-flex flex-wrap align-items-center justify-content-between gap-3">
          <div><h3 className="h6 mb-1">Danger zone</h3><p className="text-body-secondary small mb-0">Permanently delete this deck and its local files.</p></div>
          <button className="btn btn-outline-danger" type="button" onClick={() => { if (window.confirm(`Delete “${deck.title}”? This cannot be undone.`)) onDelete?.(); }}>Delete deck</button>
        </div>
      </details>
    </section>
  );
}

export function ShareVisitors({ deckId, shareId }) {
  const [expanded, setExpanded] = useState(false);
  const [visitors, setVisitors] = useState([]);
  const [loading, setLoading] = useState(false);
  const toggle = async () => {
    const next = !expanded;
    setExpanded(next);
    if (next && !visitors.length) {
      setLoading(true);
      try { setVisitors(await listShareVisitors(deckId, shareId)); } finally { setLoading(false); }
    }
  };
  return (
    <div className="mt-2">
      <button className="btn btn-link btn-sm p-0" type="button" onClick={toggle}>{expanded ? 'Hide visitors' : 'Visitors'}</button>
      {expanded ? <ul className="list-unstyled small mt-2 mb-0">
        {loading ? <li className="text-body-secondary">Loading...</li> : null}
        {!loading && !visitors.length ? <li className="text-body-secondary">No identified visitors yet.</li> : null}
        {visitors.map((visitor) => <li key={visitor.id}>{visitor.name} · {visitor.email} · {formatDate(visitor.createdAt)}</li>)}
      </ul> : null}
    </div>
  );
}
