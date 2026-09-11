import type { DeckRecord } from "../core/types.js";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { sendHtml, sendJson } from "../core/http.js";

import { shareVisitorAccess, requireShareEditVisitor, shareVisitorUser } from './access.js';
import { sendShareVisitorGateIfNeeded, SHARE_PRIVACY_NOTICE, shareEditWorkbenchHtml, shareVisitorCookieName, sharePasswordCookieName, shareVisitorCookie, sharePasswordCookie, readCookie } from './sharePages.js';
import { formatDeck, formatShare } from './deckResponses.js';
import { recordInstruction, withShareVisitorInstruction } from './instructions.js';
import { sendRuntimeFile } from './runtimeFiles.js';
import { asObject, optionalString, requestIp } from './validation.js';
import { viewEmail, editEmail, notifyDeckOwner } from './notifications.js';
import type { ApiServices } from './services.js';

export function registerShareRoutes(services: ApiServices): void {
  const { config, decks, shares, chat, agentRuns, auth, mailer, runtimeEvents, sharePasswordRateLimiter, runtimeShellDir, router, logger } = services;

  router.add('GET', '/api/share/:token', async (req, res) => {
    const share = await shares.getShare(req.params.token);
    const passwordSatisfied = await shares.isPasswordSatisfied(req.params.token, readCookie(req.headers.cookie ?? '', sharePasswordCookieName(req.params.token)));
    if (!passwordSatisfied) {
      sendJson(res, 200, {
        share: formatShare(share),
        passwordRequired: true,
        visitorRequired: false,
      });
      return;
    }
    const deck = await shares.getSharedDeck(req.params.token);
    const visitor = await shares.visitorForShare(req.params.token, readCookie(req.headers.cookie ?? '', shareVisitorCookieName(req.params.token)));
    const visitorRequired = share.permission === 'edit' && !visitor;
    const viewedShare = visitorRequired ? share : await shares.recordView(req.params.token);
    sendJson(res, 200, {
      ...(await formatDeck(deck, [], chat, decks)),
      share: formatShare(viewedShare),
      visitor,
      passwordRequired: false,
      visitorRequired,
      privacyNotice: SHARE_PRIVACY_NOTICE,
    });
  });

  router.add('POST', '/api/share/:token/password', async (req, res) => {
    if (!sharePasswordRateLimiter.consume(`${req.params.token}:${requestIp(req)}`)) {
      throw Object.assign(new Error('Too many password attempts. Try again later.'), { statusCode: 429 });
    }
    const body = asObject(req.body);
    const value = await shares.verifyPassword(req.params.token, optionalString(body.password));
    res.setHeader('set-cookie', sharePasswordCookie(req.params.token, value));
    sendJson(res, 200, { ok: true });
  });

  router.add('POST', '/api/share/:token/visitor', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (!access.passwordSatisfied) {
      throw Object.assign(new Error('Share password is required'), { statusCode: 401 });
    }
    const body = asObject(req.body);
    const visitor = await shares.identifyVisitor(req.params.token, {
      name: optionalString(body.name),
      email: optionalString(body.email),
    });
    res.setHeader('set-cookie', shareVisitorCookie(req.params.token, visitor.id));
    void (async () => {
      try {
        const all = await shares.visitorsForShare(req.params.token);
        const priorForEmail = all.filter((candidate) => candidate.email === visitor.email).length;
        if (priorForEmail <= 1) {
          const deck = await shares.getSharedDeck(req.params.token);
          void notifyDeckOwner(auth, mailer, logger, deck.meta.ownerUserId, viewEmail(visitor, deck.meta.title))
            .catch((error) => logger.warn({ error: String(error) }, 'notification error'));
        }
      } catch (error) {
        logger.warn({ error: String(error) }, 'notification error');
      }
    })();
    sendJson(res, 200, { visitor });
  });

  router.add('POST', '/api/share/:token/instructions', async (req, res) => {
    const { share, visitor } = await requireShareEditVisitor(shares, req);
    const deck = await shares.getSharedDeck(req.params.token);
    const requestBody = asObject(req.body);
    const instructionText = (optionalString(requestBody.instruction) ?? optionalString(requestBody.message) ?? '').trim().slice(0, 500);
    const body = withShareVisitorInstruction(requestBody, visitor);
    const updated = await recordInstruction(config, decks, chat, agentRuns, deck.meta.id, body, shareVisitorUser(visitor));
    runtimeEvents.emit(updated.meta.id);
    void notifyDeckOwner(auth, mailer, logger, updated.meta.ownerUserId, editEmail(visitor, updated.meta.title, instructionText))
      .catch((error) => logger.warn({ error: String(error) }, 'notification error'));
    sendJson(res, 200, {
      ...(await formatDeck(updated, [], chat, decks)),
      previewUrl: `/share/${encodeURIComponent(req.params.token)}/deck/#/1`,
      share: formatShare(share),
      visitor,
    });
  });

  const sendSharedDeckFile = async (res: ServerResponse, deck: DeckRecord, requestPath: string) => {
    await sendRuntimeFile(res, runtimeShellDir, decks.deckPath(deck.meta.id), requestPath);
  };

  router.add('GET', '/share/:token', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    if (access.share.permission === 'edit' && access.visitor) {
      sendHtml(res, shareEditWorkbenchHtml(req.params.token, deck.meta.title, access.visitor));
      return;
    }
    await sendSharedDeckFile(res, deck, 'index.html');
  });

  router.add('GET', '/share/:token/', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    if (access.share.permission === 'edit' && access.visitor) {
      sendHtml(res, shareEditWorkbenchHtml(req.params.token, deck.meta.title, access.visitor));
      return;
    }
    await sendSharedDeckFile(res, deck, 'index.html');
  });

  router.add('GET', '/share/:token/deck', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    await sendSharedDeckFile(res, deck, 'index.html');
  });

  router.add('GET', '/share/:token/deck/', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    await sendSharedDeckFile(res, deck, 'index.html');
  });

  router.add('GET', '/share/:token/deck/*path', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    await sendSharedDeckFile(res, deck, req.params.path);
  });

  router.add('GET', '/share/:token/*path', async (req, res) => {
    const access = await shareVisitorAccess(shares, req);
    if (sendShareVisitorGateIfNeeded(access, req, res)) return;
    const deck = await shares.getSharedDeck(req.params.token);
    await sendSharedDeckFile(res, deck, req.params.path);
  });

}
