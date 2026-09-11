import type { ShareVisitorRecord } from "../core/types.js";
import type { ServerResponse } from "node:http";
import { sendHtml, type JsonRequest } from "../core/http.js";

import { ShareVisitorAccess } from './access.js';

export function sendShareVisitorGateIfNeeded(access: ShareVisitorAccess, req: JsonRequest, res: ServerResponse): boolean {
  if (!access.passwordSatisfied) {
    sendHtml(res, sharePasswordGateHtml(req.params.token, access.share.name));
    return true;
  }
  if (access.share.permission !== 'edit') return false;
  if (access.visitor) return false;
  sendHtml(res, shareVisitorGateHtml(req.params.token, access.share.name, access.share.email));
  return true;
}

export const SHARE_CHROME_CSS = `
  body { font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; background: #eef0f2; }
  .btn-primary { --bs-btn-bg: #17809f; --bs-btn-border-color: #17809f; --bs-btn-hover-bg: #126a85; --bs-btn-hover-border-color: #126a85; --bs-btn-active-bg: #126a85; --bs-btn-active-border-color: #126a85; --bs-btn-disabled-bg: #17809f; --bs-btn-disabled-border-color: #17809f; }
  :root { --bs-link-color-rgb: 23, 128, 159; --bs-link-hover-color-rgb: 18, 106, 133; --bs-primary-rgb: 23, 128, 159; }
  .card { --bs-card-border-color: #dfe3e8; --bs-card-cap-bg: transparent; }
  body.share-gate { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; background: radial-gradient(50rem 30rem at 85% -10%, rgba(58, 185, 213, 0.14), transparent 60%), #14181d; }
  body.share-gate main { width: 100%; }
  body.share-gate .card { border: 0; overflow: hidden; }
  body.share-gate .card-header { background: #1b2129; color: #c6cdd5; border-bottom: 1px solid rgba(255, 255, 255, 0.08); padding: 1.25rem 1.5rem; }
  body.share-gate .card-header h1 { color: #fff; }
`;

export function sharePasswordGateHtml(token: string, name: string): string {
  const shareUrl = `/share/${encodeURIComponent(token)}/#/1`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Share password required</title>
    <link rel="stylesheet" href="/vendor/halfmoon/halfmoon.min.css">
    <style>${SHARE_CHROME_CSS}</style>
  </head>
  <body class="share-gate">
    <main class="container py-5">
      <section class="card shadow-sm col-12 col-lg-5 mx-auto">
        <div class="card-header">
          <h1 class="h4 mb-1">Share password required</h1>
          <p class="text-body-secondary mb-0">This deck link for ${escapeHtml(name)} is password protected.</p>
        </div>
        <form class="card-body" id="passwordForm">
          <div class="mb-3">
            <label class="form-label" for="sharePassword">Password</label>
            <input class="form-control" id="sharePassword" name="password" type="password" autocomplete="current-password" required>
          </div>
          <div class="alert alert-danger d-none" id="passwordError" role="alert"></div>
          <button class="btn btn-primary" type="submit">Continue</button>
        </form>
      </section>
    </main>
    <script>
      document.getElementById('passwordForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('passwordError');
        error.classList.add('d-none');
        const form = new FormData(event.currentTarget);
        const response = await fetch('/api/share/${encodeURIComponent(token)}/password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password: form.get('password') }),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          error.textContent = payload.error || 'Could not continue.';
          error.classList.remove('d-none');
          return;
        }
        window.location.href = ${JSON.stringify(shareUrl)};
      });
    </script>
  </body>
</html>`;
}

export const SHARE_PRIVACY_NOTICE =
  'Your name and email are shared with the deck owner so they can see who opened this link and when. They are not used for anything else.';

export function shareVisitorGateHtml(token: string, name: string, email: string): string {
  const shareUrl = `/share/${encodeURIComponent(token)}/#/1`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Identify yourself</title>
    <link rel="stylesheet" href="/vendor/halfmoon/halfmoon.min.css">
    <style>${SHARE_CHROME_CSS}</style>
  </head>
  <body class="share-gate">
    <main class="container py-5">
      <section class="card shadow-sm col-12 col-lg-5 mx-auto">
        <div class="card-header">
          <h1 class="h4 mb-1">Identify yourself</h1>
          <p class="text-body-secondary mb-0">This editable deck link was shared with ${escapeHtml(name)}${email ? ` (${escapeHtml(email)})` : ''}.</p>
        </div>
        <form class="card-body" id="visitorForm">
          <div class="mb-3">
            <label class="form-label" for="visitorName">Name</label>
            <input class="form-control" id="visitorName" name="name" autocomplete="name" required>
          </div>
          <div class="mb-3">
            <label class="form-label" for="visitorEmail">Email</label>
            <input class="form-control" id="visitorEmail" name="email" type="email" autocomplete="email" required>
          </div>
          <p class="text-body-secondary small mb-3">${SHARE_PRIVACY_NOTICE}</p>
          <div class="alert alert-danger d-none" id="visitorError" role="alert"></div>
          <button class="btn btn-primary" type="submit">Continue</button>
        </form>
      </section>
    </main>
    <script>
      document.getElementById('visitorForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const error = document.getElementById('visitorError');
        error.classList.add('d-none');
        const form = new FormData(event.currentTarget);
        const response = await fetch('/api/share/${encodeURIComponent(token)}/visitor', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: form.get('name'), email: form.get('email') }),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          error.textContent = payload.error || 'Could not continue.';
          error.classList.remove('d-none');
          return;
        }
        window.location.href = ${JSON.stringify(shareUrl)};
      });
    </script>
  </body>
</html>`;
}

export function shareEditWorkbenchHtml(token: string, title: string, visitor: ShareVisitorRecord): string {
  const encodedToken = encodeURIComponent(token);
  const deckUrl = `/share/${encodedToken}/deck/#/1`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)} client workbench</title>
    <link rel="stylesheet" href="/vendor/halfmoon/halfmoon.min.css">
    <style>${SHARE_CHROME_CSS}</style>
  </head>
  <body>
    <main class="container-fluid py-3">
      <div class="d-flex align-items-center justify-content-between gap-3 mb-3">
        <div>
          <h1 class="h4 mb-1">${escapeHtml(title)}</h1>
          <p class="text-body-secondary mb-0">Editing as ${escapeHtml(visitor.name)} (${escapeHtml(visitor.email)})</p>
        </div>
        <a class="btn btn-secondary" href="${deckUrl}" target="_blank" rel="noreferrer">Open deck</a>
      </div>
      <div class="row g-3">
        <section class="col-12 col-xl-8">
          <div class="ratio ratio-16x9 border rounded">
            <iframe id="deckFrame" src="${deckUrl}" title="${escapeHtml(title)} preview"></iframe>
          </div>
        </section>
        <aside class="col-12 col-xl-4">
          <form class="card shadow-sm" id="instructionForm">
            <div class="card-header">
              <h2 class="h5 mb-1">Client workbench</h2>
              <p class="text-body-secondary mb-0">Request focused changes to this draft deck.</p>
            </div>
            <div class="card-body">
              <label class="form-label" for="instruction">Instruction</label>
              <textarea class="form-control mb-3" id="instruction" rows="10" required></textarea>
              <div class="alert alert-danger d-none" id="instructionError" role="alert"></div>
              <div class="alert alert-success d-none" id="instructionSuccess" role="status"></div>
              <button class="btn btn-primary" id="sendInstruction" type="submit">Send change</button>
            </div>
          </form>
        </aside>
      </div>
    </main>
    <script>
      const token = ${JSON.stringify(token)};
      const deckUrl = ${JSON.stringify(deckUrl)};
      const form = document.getElementById('instructionForm');
      const textarea = document.getElementById('instruction');
      const button = document.getElementById('sendInstruction');
      const frame = document.getElementById('deckFrame');
      const error = document.getElementById('instructionError');
      const success = document.getElementById('instructionSuccess');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        error.classList.add('d-none');
        success.classList.add('d-none');
        button.disabled = true;
        const originalText = button.textContent;
        button.textContent = 'Sending...';
        try {
          const response = await fetch('/api/share/' + encodeURIComponent(token) + '/instructions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ instruction: textarea.value }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || 'Could not apply the change.');
          textarea.value = '';
          success.textContent = 'Change applied. Preview refreshed.';
          success.classList.remove('d-none');
          frame.src = deckUrl.split('#')[0] + '?t=' + Date.now() + '#/1';
        } catch (caught) {
          error.textContent = caught instanceof Error ? caught.message : 'Could not apply the change.';
          error.classList.remove('d-none');
        } finally {
          button.disabled = false;
          button.textContent = originalText;
        }
      });
    </script>
  </body>
</html>`;
}

export function shareVisitorCookieName(token: string): string {
  return `deckhand_share_${token.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

export function sharePasswordCookieName(token: string): string {
  return `deckhand_share_pw_${token.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

export function shareVisitorCookie(token: string, visitorId: string): string {
  return `${shareVisitorCookieName(token)}=${encodeURIComponent(visitorId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}`;
}

export function sharePasswordCookie(token: string, value: string): string {
  return `${sharePasswordCookieName(token)}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}`;
}

export function readCookie(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return undefined;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
