// @ts-check
import { Icon } from './Icon.jsx';
import { useMemo, useState } from "react";

import { formatDate, deckStatusDot } from '../lib/presentation.js';

export function Sidebar({ user, decks, selectedDeckId, activeView, onSelectDeck, onView, onNewDeck, onLogout }) {
  const [query, setQuery] = useState('');
  const filteredDecks = useMemo(
    () => decks.filter((deck) => !query || deck.title.toLowerCase().includes(query.toLowerCase())),
    [decks, query],
  );
  const drawerDismissAttrs = {
    'data-bs-dismiss': 'offcanvas',
    'data-bs-target': '#workspace-sidebar',
  };

  const initial = (user.name ?? user.email ?? '?')[0].toUpperCase();

  return (
    <nav className="workspace-sidebar offcanvas offcanvas-start" tabIndex="-1" id="workspace-sidebar" aria-label="Workspace navigation">
      <div className="offcanvas-header border-bottom">
        <a className="sidebar-brand" href="#" onClick={(event) => { event.preventDefault(); onView('dashboard'); }}>
          <span className="brand-mark" aria-hidden="true">D</span>
          Deckhand
        </a>
        <button type="button" className="btn-close" data-bs-dismiss="offcanvas" aria-label="Close" data-bs-target="#workspace-sidebar"></button>
      </div>

      <div className="offcanvas-body d-flex flex-column">
        <ul className="sidebar-nav mb-3 d-grid gap-1">
          <li><h6 className="sidebar-header">Workspace</h6></li>
          <li><hr className="sidebar-divider" /></li>
          <li className="nav-item">
            <button {...drawerDismissAttrs} className={`nav-link d-flex align-items-center gap-2 w-100 text-start ${['dashboard', 'detail', 'workbench'].includes(activeView) ? 'active' : ''}`} type="button" onClick={() => onView('dashboard')}>
              <Icon name="templates" size={20} />
              Decks
            </button>
          </li>
          <li className="nav-item">
            <button {...drawerDismissAttrs} className={`nav-link d-flex align-items-center gap-2 w-100 text-start ${activeView === 'templates' ? 'active' : ''}`} type="button" onClick={() => onView('templates')}>
              <Icon name="presentation" size={20} />
              Templates
            </button>
          </li>
          {user.role === 'admin' ? (
            <li className="nav-item">
              <button {...drawerDismissAttrs} className={`nav-link d-flex align-items-center gap-2 w-100 text-start ${activeView === 'admin' ? 'active' : ''}`} type="button" onClick={() => onView('admin')}>
                <Icon name="settings" size={20} />
                Admin
              </button>
            </li>
          ) : null}
        </ul>

        <button {...drawerDismissAttrs} className="btn btn-primary w-100 mb-3" type="button" onClick={onNewDeck}>New deck</button>

        <div className="mb-3">
          <label className="form-label" htmlFor="deckSearch">Search decks</label>
          <input className="form-control" id="deckSearch" type="search" placeholder="Search by title" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>

        <ul className="sidebar-nav deck-list mb-4" aria-live="polite">
          <li><h6 className="sidebar-header">Decks</h6></li>
          <li><hr className="sidebar-divider" /></li>
          {filteredDecks.length ? filteredDecks.map((deck) => (
            <li className="nav-item" key={deck.id}>
              <button {...drawerDismissAttrs} type="button" className={`nav-link w-100 text-start ${deck.id === selectedDeckId ? 'active' : ''}`} onClick={() => onSelectDeck(deck.id)}>
                <span className="d-flex align-items-center gap-2">
                  <span className={`status-dot ${deckStatusDot(deck)}`} aria-hidden="true"></span>
                  <strong className="text-truncate">{deck.title}</strong>
                </span>
                <span className="d-block small text-body-secondary ps-4">{deck.status} · {formatDate(deck.updatedAt)}</span>
              </button>
            </li>
          )) : <li className="text-body-secondary small px-3 py-2">No decks found.</li>}
        </ul>

        <div className="dropup mt-auto border-top border-secondary border-opacity-25 pt-3">
          <button className="btn btn-outline-secondary w-100 d-flex align-items-center gap-2 text-start" type="button" data-bs-toggle="dropdown" aria-expanded="false">
            <span className="badge text-bg-primary rounded-circle d-inline-flex align-items-center justify-content-center" style={{ width: '1.75rem', height: '1.75rem', fontSize: '.75rem' }}>{initial}</span>
            <span className="text-truncate flex-grow-1">{user.name || user.email}</span>
            <Icon name="caret-up" size={20} />
          </button>
          <ul className="dropdown-menu w-100 shadow-sm">
            <li>
              <button {...drawerDismissAttrs} className="dropdown-item d-flex align-items-center gap-2" type="button" onClick={() => {}}>
                <Icon name="user" size={20} />
                Profile
              </button>
            </li>
            <li><hr className="dropdown-divider" /></li>
            <li>
              <button {...drawerDismissAttrs} className="dropdown-item d-flex align-items-center gap-2" type="button" onClick={onLogout}>
                <Icon name="logout" size={20} />
                Logout
              </button>
            </li>
          </ul>
        </div>
      </div>
    </nav>
  );
}
