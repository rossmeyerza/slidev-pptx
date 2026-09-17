import { useEffect, useRef, useState } from 'react';
import { startDashboardTour } from '../../tour.js';
import { Icon } from '../../components/Icon.jsx';
import { formatDate, formatExportStatus, exportStatusClass } from '../../lib/presentation.js';

function DeckThumbnail({ deck }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [deck.thumbnailUrl]);
  return <div className="ratio ratio-16x9 bg-body-tertiary border-bottom overflow-hidden">
    {!failed && deck.thumbnailUrl
      ? <img className="w-100 h-100 object-fit-cover" src={deck.thumbnailUrl} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      : <span className="d-flex align-items-center justify-content-center text-body-secondary"><Icon name="presentation" size={40} /></span>}
  </div>;
}

export function DeckDashboard({ decks, scaffolds, loading, onSelectDeck, onCreate, createRequest }) {
  const composer = useRef(null);
  const titleInput = useRef(null);
  const [title, setTitle] = useState('');
  const [scaffold, setScaffold] = useState('');
  const [audience, setAudience] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const selectedScaffold = scaffold || scaffolds.find((item) => item.isDefault)?.key || scaffolds[0]?.key || '';
  const openComposer = () => {
    composer.current.open = true;
    titleInput.current?.focus();
    composer.current.scrollIntoView({ block: 'nearest' });
  };
  useEffect(() => { if (createRequest) openComposer(); }, [createRequest]);
  const visible = [...decks]
    .filter((deck) => deck.title.toLowerCase().includes(search.trim().toLowerCase()))
    .filter((deck) => filter === 'all' || (filter === 'shared' ? Boolean(deck.shares?.length || deck.visibility === 'shared') : deck.status === filter))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  return (
    <section aria-labelledby="workspace-title">
      <header className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-4" data-tour="hero">
        <div><p className="page-eyebrow mb-1">Workspace</p><h2 className="h2 mb-1" id="workspace-title">Your decks</h2><p className="text-body-secondary mb-0">Create, refine, and share your next presentation.</p></div>
        <div className="d-flex align-items-center gap-2">
          <button className="btn btn-link text-body-secondary text-decoration-none" type="button" onClick={startDashboardTour}>Quick tour</button>
          <button className="btn btn-primary d-inline-flex align-items-center gap-2" type="button" onClick={openComposer}><Icon name="presentation" />New deck</button>
        </div>
      </header>
      <details ref={composer} className="card mb-4" data-tour="start-deck">
        <summary className="card-header p-3 fw-semibold">Create a deck <span className="text-body-secondary fw-normal small ms-2">Choose a starting template</span></summary>
        <form className="card-body p-3 p-md-4" onSubmit={async (event) => {
          event.preventDefault(); setBusy(true); setError('');
          try {
            await onCreate({ title: title.trim(), scaffold: selectedScaffold, audience, goal });
            setTitle(''); setScaffold(''); setAudience(''); setGoal('');
          } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not create the deck. Try again.'); }
          finally { setBusy(false); }
        }}>
          <div className="row g-4">
            <div className="col-12 col-lg-5">
              <label className="form-label fw-semibold" htmlFor="newDeckTitle">Deck title</label>
              <input ref={titleInput} className="form-control form-control-lg mb-3" id="newDeckTitle" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Quarterly business review" required disabled={busy} />
              <details><summary className="small text-body-secondary mb-3">Add a brief (optional)</summary>
                <label className="form-label" htmlFor="newDeckAudience">Who is it for?</label>
                <input className="form-control mb-3" id="newDeckAudience" value={audience} onChange={(event) => setAudience(event.target.value)} placeholder="Client team or leadership" disabled={busy} />
                <label className="form-label" htmlFor="newDeckGoal">What should it achieve?</label>
                <textarea className="form-control" id="newDeckGoal" rows={3} value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="The decision or idea you want to communicate" disabled={busy} />
              </details>
            </div>
            <fieldset className="col-12 col-lg-7">
              <legend className="fs-6 fw-semibold mb-2">Starting template</legend>
              <div className="row row-cols-1 row-cols-sm-2 g-3">
                {scaffolds.map((item) => <div className="col" key={item.key}>
                  <label className={`card h-100 overflow-hidden ${selectedScaffold === item.key ? 'border-primary' : ''}`}>
                    <div className="ratio ratio-16x9 bg-body-tertiary">{item.thumbnailUrl ? <img className="w-100 h-100 object-fit-cover" src={item.thumbnailUrl} alt="" loading="lazy" /> : <span className="d-flex align-items-center justify-content-center"><Icon name="presentation" size={32} /></span>}</div>
                    <span className="d-flex align-items-center gap-2 p-3">
                      <input className="form-check-input mt-0" type="radio" name="scaffold" value={item.key} checked={selectedScaffold === item.key} onChange={() => setScaffold(item.key)} disabled={busy} />
                      <span className="small fw-semibold">{item.name}</span>{item.isDefault ? <span className="badge text-bg-light ms-auto">Default</span> : null}
                    </span>
                  </label>
                </div>)}
              </div>
            </fieldset>
          </div>
          {error ? <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div> : null}
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mt-4">
            <p className="small text-body-secondary mb-0">Start with a template. Use the chat to shape your deck.</p>
            <div className="d-flex gap-2"><button className="btn btn-outline-secondary" type="button" disabled={busy} onClick={() => { composer.current.open = false; }}>Cancel</button><button className="btn btn-primary" type="submit" disabled={busy || !selectedScaffold || !title.trim()}>{busy ? 'Creating…' : 'Create deck'}</button></div>
          </div>
        </form>
      </details>
      <section aria-label="Deck library" data-tour="recent-decks">
        <div className="row g-3 align-items-end mb-4">
          <div className="col-12 col-md-6"><div className="d-flex flex-wrap gap-2" role="group" aria-label="Filter decks">
            {[['all', 'All decks'], ['draft', 'Drafts'], ['shared', 'Shared'], ['published', 'Published']].map(([value, label]) => <button className={`btn btn-sm rounded-pill ${filter === value ? 'btn-primary' : 'btn-outline-secondary'}`} key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
          </div></div>
          <div className="col-12 col-md-6 col-lg-4 ms-auto"><label className="visually-hidden" htmlFor="deck-search">Search decks</label><input id="deck-search" className="form-control" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by title…" /></div>
        </div>
        <p className="small text-body-secondary mb-3" role="status">{loading ? 'Loading your decks…' : `${visible.length} deck${visible.length === 1 ? '' : 's'} · Most recently updated first`}</p>
        {!loading && !decks.length ? <div className="card bg-body-tertiary border-0 text-center p-4 p-md-5"><div className="text-primary mb-3"><Icon name="presentation" size={40} /></div><h3 className="h4 mb-2">A new presentation starts here</h3><p className="text-body-secondary mb-4">Choose a template, then make it yours with the agent.</p><div><button className="btn btn-primary" type="button" onClick={openComposer}>Create your first deck</button></div></div>
        : !loading && !visible.length ? <div className="card text-center p-5"><h3 className="h5">No matching decks</h3><p className="text-body-secondary">Try another title or clear your filters.</p><div><button className="btn btn-outline-secondary" type="button" onClick={() => { setSearch(''); setFilter('all'); }}>Clear filters</button></div></div>
        : <div className="row row-cols-1 row-cols-md-2 row-cols-xl-3 g-3">
          {visible.map((deck) => <div className="col" key={deck.id}><article className="card h-100 deck-card overflow-hidden"><DeckThumbnail deck={deck} /><div className="card-body p-4 d-flex flex-column">
            <div className="d-flex align-items-center justify-content-between gap-2 mb-4"><span className="text-primary"><Icon name="presentation" size={24} /></span><span className={`badge ${deck.status === 'published' ? 'text-bg-success' : 'text-bg-light'}`}>{deck.status === 'published' ? 'Published' : 'Draft'}</span></div>
            <h3 className="h5 text-break mb-2"><button className="btn btn-link p-0 text-start text-body text-decoration-none stretched-link fw-semibold" type="button" onClick={() => onSelectDeck(deck.id)}>{deck.title}</button></h3>
            <p className="small text-body-secondary mb-3">Updated {formatDate(deck.updatedAt)}</p>
            <div className="d-flex flex-wrap gap-2 mt-auto">{deck.shares?.length ? <span className="badge text-bg-light">{deck.shares.length} client link{deck.shares.length === 1 ? '' : 's'}</span> : null}{deck.activeEditorUserId ? <span className="badge text-bg-warning">In editing</span> : null}{deck.pptx?.status ? <span className={`badge ${exportStatusClass(deck.pptx.status)}`}>{formatExportStatus(deck.pptx.status)}</span> : null}</div>
          </div></article></div>)}
        </div>}
      </section>
    </section>
  );
}
