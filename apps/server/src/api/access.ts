import type { ShareRecord, ShareVisitorRecord, UserRecord } from "../core/types.js";
import { DeckStore } from "../decks/decks.js";
import { type JsonRequest } from "../core/http.js";
import { ShareService } from "../decks/share.js";
import { CollaboratorService } from "../decks/collaborators.js";

import { shareVisitorCookieName, sharePasswordCookieName, readCookie } from './sharePages.js';

export async function decksVisibleToUser(decks: DeckStore, collaborators: CollaboratorService, user: UserRecord) {
  const allDecks = await decks.list();
  if (user.role === 'admin') return allDecks;
  const visible = [];
  for (const deck of allDecks) {
    if (await canAccessDeck(decks, collaborators, deck.id, user, 'view')) visible.push(deck);
  }
  return visible;
}

export async function requireDeckAccess(decks: DeckStore, collaborators: CollaboratorService, deckId: string, user: UserRecord, need: 'view' | 'edit'): Promise<void> {
  if (await canAccessDeck(decks, collaborators, deckId, user, need)) return;
  throw Object.assign(new Error('Deck access denied'), { statusCode: 403 });
}

export async function canAccessDeck(decks: DeckStore, collaborators: CollaboratorService, deckId: string, user: UserRecord, need: 'view' | 'edit'): Promise<boolean> {
  const deck = await decks.get(deckId);
  const configuredOrgId = await decks.configuredOrgId();
  if (configuredOrgId && deck.meta.orgId && deck.meta.orgId !== configuredOrgId) return false;
  if (user.role === 'admin') return true;
  if (!deck.meta.ownerUserId) return true;
  if (deck.meta.ownerUserId === user.id) return true;
  const role = await collaborators.roleFor(deckId, user.id);
  if (need === 'view') return role === 'viewer' || role === 'editor';
  return role === 'editor';
}

export interface ShareVisitorAccess {
  share: ShareRecord;
  visitor: ShareVisitorRecord | null;
  passwordSatisfied: boolean;
}

export async function shareVisitorAccess(shares: ShareService, req: JsonRequest): Promise<ShareVisitorAccess> {
  const share = await shares.getShare(req.params.token);
  const passwordSatisfied = await shares.isPasswordSatisfied(req.params.token, readCookie(req.headers.cookie ?? '', sharePasswordCookieName(req.params.token)));
  const visitor = await shares.visitorForShare(req.params.token, readCookie(req.headers.cookie ?? '', shareVisitorCookieName(req.params.token)));
  return { share, visitor, passwordSatisfied };
}

export async function requireShareEditVisitor(shares: ShareService, req: JsonRequest): Promise<{ share: ShareRecord; visitor: ShareVisitorRecord }> {
  const access = await shareVisitorAccess(shares, req);
  if (access.share.permission !== 'edit') {
    throw Object.assign(new Error('Share link is view-only'), { statusCode: 403 });
  }
  if (!access.passwordSatisfied) {
    throw Object.assign(new Error('Share password is required'), { statusCode: 401 });
  }
  if (!access.visitor) {
    throw Object.assign(new Error('Visitor identity is required'), { statusCode: 401 });
  }
  return { share: access.share, visitor: access.visitor };
}

export function shareVisitorUser(visitor: ShareVisitorRecord): UserRecord {
  return {
    id: `share:${visitor.id}`,
    email: visitor.email,
    name: visitor.name,
    role: 'employee',
    status: 'active',
    createdAt: visitor.createdAt,
    updatedAt: visitor.createdAt,
  };
}
