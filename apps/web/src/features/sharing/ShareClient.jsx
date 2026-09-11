// @ts-check
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSharedDeck, identifyShareVisitor, queryKeys, sendShareInstruction, submitSharePassword } from "../../api.js";

import { CenteredPanel } from '../../components/Feedback.jsx';
import { PreviewFrame } from '../../components/PreviewFrame.jsx';

export function ShareClient({ token }) {
  const queryClient = useQueryClient();
  const shareQuery = useQuery({
    queryKey: queryKeys.share(token),
    queryFn: () => getSharedDeck(token),
  });
  const [password, setPassword] = useState('');
  const [visitorName, setVisitorName] = useState('');
  const [visitorEmail, setVisitorEmail] = useState('');
  const [instruction, setInstruction] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [previewReload, setPreviewReload] = useState(0);
  const [busy, setBusy] = useState('');
  const share = shareQuery.data?.share;
  const title = shareQuery.data?.title ?? share?.name ?? 'Shared deck';
  const deckUrl = `/share/${encodeURIComponent(token)}/deck/#/1`;

  if (shareQuery.isLoading) {
    return <CenteredPanel title="Shared deck" subtitle="Loading shared deck..." />;
  }

  if (shareQuery.isError) {
    return <CenteredPanel title="Shared deck unavailable" subtitle={shareQuery.error instanceof Error ? shareQuery.error.message : 'This share link could not be opened.'} tone="danger" />;
  }

  if (shareQuery.data?.passwordRequired) {
    return (
      <CenteredPanel title="Share password required" subtitle={`This deck link${share?.name ? ` for ${share.name}` : ''} is password protected.`}>
        <form
          className="d-grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setError('');
            setBusy('password');
            try {
              await submitSharePassword(token, password);
              setPassword('');
              await queryClient.invalidateQueries({ queryKey: queryKeys.share(token) });
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Could not continue.');
            } finally {
              setBusy('');
            }
          }}
        >
          {error ? <section className="alert alert-danger" role="alert">{error}</section> : null}
          <div>
            <label className="form-label" htmlFor="sharePassword">Password</label>
            <input className="form-control" id="sharePassword" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </div>
          <button className="btn btn-primary" disabled={busy === 'password'} type="submit">Continue</button>
        </form>
      </CenteredPanel>
    );
  }

  if (shareQuery.data?.visitorRequired) {
    return (
      <CenteredPanel title="Identify yourself" subtitle={`This editable deck link was shared with ${share?.name ?? 'you'}.`}>
        <form
          className="d-grid gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setError('');
            setBusy('visitor');
            try {
              await identifyShareVisitor(token, { name: visitorName, email: visitorEmail });
              setVisitorName('');
              setVisitorEmail('');
              await queryClient.invalidateQueries({ queryKey: queryKeys.share(token) });
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Could not continue.');
            } finally {
              setBusy('');
            }
          }}
        >
          {error ? <section className="alert alert-danger" role="alert">{error}</section> : null}
          <div>
            <label className="form-label" htmlFor="visitorName">Name</label>
            <input className="form-control" id="visitorName" value={visitorName} onChange={(event) => setVisitorName(event.target.value)} autoComplete="name" required />
          </div>
          <div>
            <label className="form-label" htmlFor="visitorEmail">Email</label>
            <input className="form-control" id="visitorEmail" type="email" value={visitorEmail} onChange={(event) => setVisitorEmail(event.target.value)} autoComplete="email" required />
          </div>
          <p className="text-body-secondary small mb-0">{shareQuery.data?.privacyNotice ?? 'Your name and email are shared with the deck owner so they can see who opened this link and when. They are not used for anything else.'}</p>
          <button className="btn btn-primary" disabled={busy === 'visitor'} type="submit">Continue</button>
        </form>
      </CenteredPanel>
    );
  }

  const canEdit = share?.permission === 'edit' && shareQuery.data?.visitor;
  return (
    <main className="share-client-shell">
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-4">
        <div>
          <p className="page-eyebrow mb-1">{canEdit ? `Editing as ${shareQuery.data.visitor.name}` : 'Shared view'}</p>
          <h1 className="h3 mb-0">{title}</h1>
        </div>
        <div className="btn-toolbar gap-2">
          <a className="btn btn-outline-secondary" href={deckUrl} target="_blank" rel="noreferrer">Open deck</a>
          <button className="btn btn-outline-secondary" type="button" onClick={() => setPreviewReload((value) => value + 1)}>Reload preview</button>
        </div>
      </div>

      <div className={canEdit ? 'share-client-grid' : ''}>
        <section className="card shadow-sm">
          <div className="card-header d-flex align-items-center justify-content-between gap-2">
            <h2 className="h5 mb-0">Preview</h2>
            <span className="badge text-bg-secondary">{share?.permission === 'edit' ? 'Editable link' : 'View only'}</span>
          </div>
          <PreviewFrame src={deckUrl} reloadToken={previewReload} />
        </section>

        {canEdit ? (
          <section className="card shadow-sm">
            <div className="card-header">
              <h2 className="h5 mb-1">Client workbench</h2>
              <p className="text-body-secondary small mb-0">Request focused changes to this draft deck.</p>
            </div>
            <form
              className="card-body"
              onSubmit={async (event) => {
                event.preventDefault();
                const value = instruction.trim();
                if (!value) return;
                setError('');
                setStatus('');
                setBusy('instruction');
                try {
                  await sendShareInstruction(token, value);
                  setInstruction('');
                  setStatus('Change applied. Preview refreshed.');
                  setPreviewReload((current) => current + 1);
                  await queryClient.invalidateQueries({ queryKey: queryKeys.share(token) });
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'Could not apply the change.');
                } finally {
                  setBusy('');
                }
              }}
            >
              {error ? <section className="alert alert-danger" role="alert">{error}</section> : null}
              {status ? <section className="alert alert-success" role="status">{status}</section> : null}
              <label className="form-label" htmlFor="shareInstruction">Instruction</label>
              <textarea className="form-control mb-3" id="shareInstruction" rows={10} value={instruction} onChange={(event) => setInstruction(event.target.value)} required />
              <button className="btn btn-primary" disabled={busy === 'instruction'} type="submit">{busy === 'instruction' ? 'Sending...' : 'Send change'}</button>
            </form>
          </section>
        ) : null}
      </div>
    </main>
  );
}
