import { sendJson } from "../core/http.js";
import { BETTER_AUTH_BASE_PATH } from "../auth/betterAuth.js";

import { deckIdFromHost } from './runtimeFiles.js';
import { asObject, optionalString, requestIp, requiredString, optionalRole, optionalUserStatus } from './validation.js';
import type { ApiServices } from './services.js';

export function registerAuthRoutes(services: ApiServices): void {
  const { config, pool, decks, auth, loginRateLimiter, router } = services;

  router.add('GET', '/api/health', (_req, res) => {
    sendJson(res, 200, { ok: true, service: 'deckhand-server' });
  });

  router.add('GET', '/api/auth/provider', (_req, res) => {
    sendJson(res, 200, {
      compatibilityAuth: true,
      bypass: config.auth.bypass,
      betterAuth: {
        enabled: Boolean(pool),
        basePath: BETTER_AUTH_BASE_PATH,
        plugins: ['magic-link', 'organization', 'admin'],
      },
      smtp: {
        enabled: Boolean(config.smtp),
      },
    });
  });

  router.add('GET', '/internal/tls-check', async (req, res) => {
    const domain = req.urlObject.searchParams.get('domain') ?? req.headers.host ?? '';
    const deckId = deckIdFromHost(config, domain);
    if (!deckId) {
      sendJson(res, 404, { ok: false });
      return;
    }
    try {
      await decks.get(deckId);
    } catch {
      sendJson(res, 404, { ok: false });
      return;
    }
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/auth/me', async (req, res) => {
    const context = await auth.currentUser(req);
    sendJson(res, 200, { user: context?.user ?? null, hasUsers: (await auth.listUsers()).length > 0 });
  });

  router.add('POST', '/api/auth/bootstrap', async (req, res) => {
    const body = asObject(req.body);
    const users = await auth.listUsers();
    if (users.length) throw Object.assign(new Error('Bootstrap admin already exists'), { statusCode: 409 });
    const result = await auth.inviteUser({
      email: requiredString(body.email, 'email'),
      name: optionalString(body.name),
      role: 'admin',
      createdByUserId: 'bootstrap',
    });
    sendJson(res, 201, result);
  });

  router.add('POST', '/api/auth/login', async (req, res) => {
    const body = asObject(req.body);
    const email = requiredString(body.email, 'email').trim().toLowerCase();
    if (!loginRateLimiter.consume(`${requestIp(req)}:${email}`)) {
      throw Object.assign(new Error('Too many login attempts. Try again later.'), { statusCode: 429 });
    }
    sendJson(res, 200, await auth.requestLogin({ email }));
  });

  router.add('GET', '/auth/callback', async (req, res) => {
    const token = req.urlObject.searchParams.get('token');
    if (!token) throw Object.assign(new Error('Token is required'), { statusCode: 400 });
    const result = await auth.consumeToken(token);
    res.setHeader('set-cookie', await auth.sessionCookie(result.sessionToken, result.session));
    res.writeHead(302, { location: '/' });
    res.end();
  });

  router.add('POST', '/api/auth/logout', async (req, res) => {
    await auth.logout(req);
    res.setHeader('set-cookie', auth.clearCookie());
    sendJson(res, 200, { ok: true });
  });

  router.add('GET', '/api/users', async (req, res) => {
    await auth.requireAdmin(req);
    sendJson(res, 200, { users: await auth.listUsers() });
  });

  router.add('POST', '/api/users/invite', async (req, res) => {
    const context = await auth.requireAdmin(req);
    const body = asObject(req.body);
    const role = optionalRole(body.role) ?? 'employee';
    sendJson(res, 201, await auth.inviteUser({
      email: requiredString(body.email, 'email'),
      name: optionalString(body.name),
      role,
      createdByUserId: context.user.id,
    }));
  });

  router.add('PATCH', '/api/users/:id', async (req, res) => {
    await auth.requireAdmin(req);
    const body = asObject(req.body);
    const user = await auth.updateUser(req.params.id, {
      name: optionalString(body.name),
      role: optionalRole(body.role),
      status: optionalUserStatus(body.status),
    });
    sendJson(res, 200, { user });
  });

}
