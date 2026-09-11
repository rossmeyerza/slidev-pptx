// @ts-check
import { useState } from "react";

import { Icon } from '../../components/Icon.jsx';

export function AuthScreen({ loading = false, hasUsers = true, notice = '', onLogin, onBootstrap }) {
  const [email, setEmail] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminName, setAdminName] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <section className="auth-shell" data-bs-theme="light">
      <div className="card auth-card auth-card-split overflow-hidden shadow">
        <div className="row g-0">
        <div className="col-12 col-md-6 auth-intro">
          <span className="brand-mark mb-3" style={{ width: '2rem', height: '2rem', fontSize: '1rem' }} aria-hidden="true">D</span>
          <h1 className="h4 mb-1">Deckhand</h1>
          <p className="mb-0 small auth-intro-lead">Describe the deck. The agent builds it.</p>
          <ul className="auth-intro-points">
            <li>
              <span className="hero-step-icon"><Icon name="chat" size={18} /></span>
              <span>Brief an agent in plain language and it writes branded slides for you.</span>
            </li>
            <li>
              <span className="hero-step-icon"><Icon name="eye" size={18} /></span>
              <span>Watch the deck take shape in a live preview while the agent works.</span>
            </li>
            <li>
              <span className="hero-step-icon"><Icon name="share" size={18} /></span>
              <span>Share a secure client link or export a pixel-perfect PPTX.</span>
            </li>
          </ul>
        </div>
        <div className="col-12 col-md-6">
        <div className="card-body p-4">
        {notice ? <section className="alert alert-warning" role="alert">{notice}</section> : null}
        {loading ? <p className="text-body-secondary">Checking session...</p> : null}

        {!loading ? (
          <form
            className="d-grid gap-3"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              try {
                await onLogin?.(email);
                setEmail('');
              } finally {
                setBusy(false);
              }
            }}
          >
            <div>
              <label className="form-label" htmlFor="loginEmail">Email</label>
              <input className="form-control" id="loginEmail" value={email} onChange={(event) => setEmail(event.target.value)} type="email" placeholder="you@company.com" required />
            </div>
            <button className="btn btn-primary" disabled={busy} type="submit">Send sign-in link</button>
          </form>
        ) : null}

        {!loading && !hasUsers ? (
          <form
            className="d-grid gap-3 mt-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              try {
                await onBootstrap?.({ email: adminEmail, name: adminName });
                setAdminEmail('');
                setAdminName('');
              } finally {
                setBusy(false);
              }
            }}
          >
            <div>
              <label className="form-label" htmlFor="bootstrapEmail">First admin email</label>
              <input className="form-control" id="bootstrapEmail" value={adminEmail} onChange={(event) => setAdminEmail(event.target.value)} type="email" placeholder="admin@company.com" required />
            </div>
            <div>
              <label className="form-label" htmlFor="bootstrapName">Name</label>
              <input className="form-control" id="bootstrapName" value={adminName} onChange={(event) => setAdminName(event.target.value)} type="text" placeholder="Admin" />
            </div>
            <button className="btn btn-outline-primary" disabled={busy} type="submit">Create first admin</button>
          </form>
        ) : null}
        </div>
        </div>
        </div>
      </div>
    </section>
  );
}
