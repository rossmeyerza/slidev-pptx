import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import type { AppConfig } from '../core/types.js';
import { withStorageLock } from '../core/operations.js';
import { readJson, writeJson } from '../core/storage.js';

export type AudienceInteractionType = 'poll' | 'word-cloud' | 'quiz' | 'qa';

export interface AudienceInteractionDefinition {
  id: string;
  type: AudienceInteractionType;
  question: string;
  options?: string[];
  correctOption?: number;
}

interface AudienceQuestion {
  id: string;
  text: string;
  participantId: string;
  createdAt: string;
  votes: string[];
  answered: boolean;
  hidden: boolean;
}

interface AudienceInteractionState {
  definition: AudienceInteractionDefinition;
  open: boolean;
  showResults: boolean;
  revealAnswer: boolean;
  responses: Record<string, number | string>;
  questions: AudienceQuestion[];
}

interface AudienceSessionRecord {
  id: string;
  code: string;
  deckId: string;
  deckTitle: string;
  status: 'open' | 'closed';
  activeInteractionId: string | null;
  interactions: Record<string, AudienceInteractionState>;
  createdAt: string;
  updatedAt: string;
}

interface AudienceStore {
  sessions: AudienceSessionRecord[];
}

export interface AudienceSessionAccess {
  code: string;
  joinUrl: string;
  qrUrl: string;
  presenterToken: string;
}

export interface AudienceView {
  code: string;
  deckTitle: string;
  status: 'open' | 'closed';
  activeInteractionId: string | null;
  active: AudienceInteractionView | null;
  participantCount: number;
}

export interface AudienceInteractionView {
  definition: AudienceInteractionDefinition;
  open: boolean;
  showResults: boolean;
  revealAnswer: boolean;
  responseCount: number;
  counts?: number[];
  words?: Array<{ text: string; count: number }>;
  questions?: Array<{ id: string; text: string; votes: number; answered: boolean }>;
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Stores live audience state outside deck files and deck Git history. */
export class AudienceInteractionService {
  private readonly filePath: string;
  private readonly lockKey: string;

  constructor(private readonly config: AppConfig) {
    this.filePath = path.join(config.dataDir, 'audience-sessions.json');
    this.lockKey = `audience:${this.filePath}`;
  }

  async createOrResume(deckId: string, deckTitle: string, origin: string): Promise<AudienceSessionAccess> {
    return withStorageLock(this.lockKey, async () => {
      const store = await this.read();
      let session = store.sessions.find((candidate) => candidate.deckId === deckId && candidate.status === 'open');
      if (session && Date.now() - Date.parse(session.updatedAt) > 12 * 60 * 60_000) {
        session.status = 'closed';
        session = undefined;
      }
      if (!session) {
        session = {
          id: randomUUID(),
          code: this.uniqueCode(store.sessions),
          deckId,
          deckTitle: cleanText(deckTitle, 160, 'Deck'),
          status: 'open',
          activeInteractionId: null,
          interactions: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        store.sessions.push(session);
      } else if (session.deckTitle !== deckTitle) {
        session.deckTitle = cleanText(deckTitle, 160, 'Deck');
        session.updatedAt = new Date().toISOString();
      }
      await this.write(store);
      return this.access(session, origin);
    });
  }

  async sessionForCode(code: string): Promise<AudienceSessionRecord | null> {
    const normalized = normalizeCode(code);
    const store = await this.read();
    return store.sessions.find((session) => session.code === normalized) ?? null;
  }

  async requirePresenter(code: string, token: string): Promise<AudienceSessionRecord> {
    const session = await this.sessionForCode(code);
    if (!session || !this.validPresenterToken(session, token)) {
      throw httpError('Audience session not found', 404);
    }
    return session;
  }

  async register(code: string, token: string, input: unknown): Promise<void> {
    const definition = validateDefinition(input);
    await this.mutate(code, (session) => {
      this.assertPresenter(session, token);
      const current = session.interactions[definition.id];
      if (current && sameDefinition(current.definition, definition)) return;
      session.interactions[definition.id] = {
        definition,
        open: current?.open ?? true,
        showResults: current?.showResults ?? false,
        revealAnswer: current?.revealAnswer ?? false,
        responses: {},
        questions: [],
      };
    });
  }

  async activate(code: string, token: string, interactionId: string | null): Promise<void> {
    await this.mutate(code, (session) => {
      this.assertPresenter(session, token);
      if (interactionId !== null && !session.interactions[interactionId]) {
        throw httpError('Audience interaction not found', 404);
      }
      session.activeInteractionId = interactionId;
    });
  }

  async respond(code: string, participantId: string, value: unknown): Promise<void> {
    await this.mutate(code, (session) => {
      const state = this.activeState(session);
      if (session.status !== 'open' || !state.open) throw httpError('Responses are closed', 409);
      if (state.definition.type === 'poll' || state.definition.type === 'quiz') {
        const option = Number(value);
        if (!Number.isInteger(option) || option < 0 || option >= (state.definition.options?.length ?? 0)) {
          throw httpError('Select a valid option', 400);
        }
        state.responses[participantId] = option;
        return;
      }
      const text = cleanText(value, state.definition.type === 'word-cloud' ? 40 : 280);
      if (!text) throw httpError('Enter a response', 400);
      if (state.definition.type === 'word-cloud') {
        state.responses[participantId] = text;
        return;
      }
      const priorCount = state.questions.filter((question) => question.participantId === participantId && !question.hidden).length;
      if (priorCount >= 3) throw httpError('You can submit up to three questions', 409);
      state.questions.push({
        id: randomUUID(),
        text,
        participantId,
        createdAt: new Date().toISOString(),
        votes: [participantId],
        answered: false,
        hidden: false,
      });
    });
  }

  async vote(code: string, participantId: string, questionId: string): Promise<void> {
    await this.mutate(code, (session) => {
      const state = this.activeState(session);
      if (state.definition.type !== 'qa' || session.status !== 'open' || !state.open) {
        throw httpError('Voting is closed', 409);
      }
      const question = state.questions.find((candidate) => candidate.id === questionId && !candidate.hidden);
      if (!question) throw httpError('Question not found', 404);
      if (question.votes.includes(participantId)) question.votes = question.votes.filter((id) => id !== participantId);
      else question.votes.push(participantId);
    });
  }

  async control(code: string, token: string, input: unknown): Promise<void> {
    const body = objectValue(input);
    const action = String(body.action ?? '');
    await this.mutate(code, (session) => {
      this.assertPresenter(session, token);
      if (action === 'close-session') {
        session.status = 'closed';
        return;
      }
      const state = this.activeState(session);
      if (action === 'set-open') state.open = body.value === true;
      else if (action === 'show-results') state.showResults = body.value === true;
      else if (action === 'reveal-answer' && state.definition.type === 'quiz') state.revealAnswer = body.value === true;
      else if (action === 'reset') {
        state.responses = {};
        state.questions = [];
        state.revealAnswer = false;
      } else if ((action === 'answer-question' || action === 'hide-question') && state.definition.type === 'qa') {
        const question = state.questions.find((candidate) => candidate.id === String(body.questionId ?? ''));
        if (!question) throw httpError('Question not found', 404);
        if (action === 'answer-question') question.answered = body.value === true;
        else question.hidden = true;
      } else {
        throw httpError('Invalid audience control', 400);
      }
    });
  }

  view(session: AudienceSessionRecord, presenter: boolean, participantCount = 0): AudienceView {
    const state = session.activeInteractionId ? session.interactions[session.activeInteractionId] : undefined;
    return {
      code: session.code,
      deckTitle: session.deckTitle,
      status: session.status,
      activeInteractionId: session.activeInteractionId,
      active: state ? interactionView(state, presenter) : null,
      participantCount,
    };
  }

  private async mutate(code: string, change: (session: AudienceSessionRecord) => void): Promise<void> {
    await withStorageLock(this.lockKey, async () => {
      const store = await this.read();
      const session = store.sessions.find((candidate) => candidate.code === normalizeCode(code));
      if (!session) throw httpError('Audience session not found', 404);
      change(session);
      session.updatedAt = new Date().toISOString();
      await this.write(store);
    });
  }

  private activeState(session: AudienceSessionRecord): AudienceInteractionState {
    const state = session.activeInteractionId ? session.interactions[session.activeInteractionId] : undefined;
    if (!state) throw httpError('No audience interaction is active', 409);
    return state;
  }

  private assertPresenter(session: AudienceSessionRecord, token: string): void {
    if (!this.validPresenterToken(session, token)) throw httpError('Invalid presenter token', 403);
  }

  private validPresenterToken(session: AudienceSessionRecord, token: string): boolean {
    const expected = this.presenterToken(session);
    const supplied = Buffer.from(token || '');
    const expectedBuffer = Buffer.from(expected);
    return supplied.length === expectedBuffer.length && timingSafeEqual(supplied, expectedBuffer);
  }

  private presenterToken(session: AudienceSessionRecord): string {
    return createHmac('sha256', this.config.auth.betterAuthSecret)
      .update(`audience:${session.id}:${session.deckId}`)
      .digest('base64url');
  }

  private access(session: AudienceSessionRecord, origin: string): AudienceSessionAccess {
    const safeOrigin = origin.replace(/\/$/, '');
    return {
      code: session.code,
      joinUrl: `${safeOrigin}/join/${session.code}`,
      qrUrl: `/api/audience/${session.code}/qr.svg`,
      presenterToken: this.presenterToken(session),
    };
  }

  private uniqueCode(sessions: AudienceSessionRecord[]): string {
    const used = new Set(sessions.filter((session) => session.status === 'open').map((session) => session.code));
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const bytes = randomBytes(6);
      let code = '';
      for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      if (!used.has(code)) return code;
    }
    throw new Error('Could not allocate an audience session code');
  }

  private read(): Promise<AudienceStore> {
    return readJson(this.filePath, { sessions: [] });
  }

  private write(store: AudienceStore): Promise<void> {
    const retained = store.sessions
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 200);
    return writeJson(this.filePath, { sessions: retained });
  }
}

function validateDefinition(input: unknown): AudienceInteractionDefinition {
  const body = objectValue(input);
  const id = String(body.id ?? '').trim();
  const type = String(body.type ?? '') as AudienceInteractionType;
  const question = cleanText(body.question, 240);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw httpError('Invalid audience interaction id', 400);
  if (!['poll', 'word-cloud', 'quiz', 'qa'].includes(type)) throw httpError('Invalid audience interaction type', 400);
  if (!question) throw httpError('Audience interaction question is required', 400);
  const definition: AudienceInteractionDefinition = { id, type, question };
  if (type === 'poll' || type === 'quiz') {
    if (!Array.isArray(body.options)) throw httpError('Audience interaction options are required', 400);
    const options = body.options.map((option) => cleanText(option, 120)).filter(Boolean);
    if (options.length < 2 || options.length > 12 || options.length !== body.options.length) {
      throw httpError('Use between 2 and 12 non-empty options', 400);
    }
    definition.options = options;
    if (type === 'quiz') {
      const correctOption = Number(body.correctOption);
      if (!Number.isInteger(correctOption) || correctOption < 0 || correctOption >= options.length) {
        throw httpError('Quiz correctOption must be a valid zero-based option index', 400);
      }
      definition.correctOption = correctOption;
    }
  }
  return definition;
}

function interactionView(state: AudienceInteractionState, presenter: boolean): AudienceInteractionView {
  const definition = { ...state.definition };
  if (!presenter && !state.revealAnswer) delete definition.correctOption;
  const view: AudienceInteractionView = {
    definition,
    open: state.open,
    showResults: state.showResults,
    revealAnswer: state.revealAnswer,
    responseCount: state.definition.type === 'qa' ? state.questions.filter((question) => !question.hidden).length : Object.keys(state.responses).length,
  };
  const canSeeResults = presenter || state.showResults;
  if ((state.definition.type === 'poll' || state.definition.type === 'quiz') && canSeeResults) {
    view.counts = (state.definition.options ?? []).map((_, index) => Object.values(state.responses).filter((value) => value === index).length);
  }
  if (state.definition.type === 'word-cloud' && canSeeResults) {
    const words = new Map<string, { text: string; count: number }>();
    for (const response of Object.values(state.responses)) {
      if (typeof response !== 'string') continue;
      const key = response.toLocaleLowerCase();
      const current = words.get(key);
      if (current) current.count += 1;
      else words.set(key, { text: response, count: 1 });
    }
    view.words = [...words.values()].sort((left, right) => right.count - left.count || left.text.localeCompare(right.text)).slice(0, 100);
  }
  if (state.definition.type === 'qa') {
    view.questions = state.questions
      .filter((question) => !question.hidden)
      .sort((left, right) => right.votes.length - left.votes.length || left.createdAt.localeCompare(right.createdAt))
      .map((question) => ({ id: question.id, text: question.text, votes: question.votes.length, answered: question.answered }));
  }
  return view;
}

function sameDefinition(left: AudienceInteractionDefinition, right: AudienceInteractionDefinition): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function objectValue(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError('Invalid request', 400);
  return input as Record<string, unknown>;
}

function cleanText(value: unknown, max: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || fallback;
}

function normalizeCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

function httpError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}
