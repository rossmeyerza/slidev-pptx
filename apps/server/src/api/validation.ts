import type { AgentThinkingLevel, ExportFormat, ExportJob, UserRecord, UserRole } from "../core/types.js";
import { DeckStore } from "../decks/decks.js";
import { type JsonRequest } from "../core/http.js";
import { AuthService } from "../auth/auth.js";

export function asObject(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw Object.assign(new Error('Expected JSON object body'), { statusCode: 400 });
}

export function asOptionalObject(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw Object.assign(new Error('Expected JSON object value'), { statusCode: 400 });
}

export async function validateScaffoldSettings(decks: DeckStore, value: Record<string, unknown> | undefined): Promise<void> {
  if (!value) return;
  const scaffolds = await decks.listScaffolds({ includeInactive: true, userRole: 'admin' });
  const keys = new Set(scaffolds.map((item) => item.key));
  const defaultKey = optionalString(value.defaultKey);
  if (defaultKey && !keys.has(defaultKey)) {
    throw Object.assign(new Error(`Scaffold not found: ${defaultKey}`), { statusCode: 404 });
  }
  const items = asOptionalObject(value.items);
  for (const key of Object.keys(items ?? {})) {
    if (!keys.has(key)) throw Object.assign(new Error(`Scaffold not found: ${key}`), { statusCode: 404 });
  }
}

export async function resolveCollaboratorUser(auth: AuthService, body: Record<string, unknown>): Promise<UserRecord> {
  const users = await auth.listUsers();
  const userId = optionalString(body.userId);
  const email = optionalString(body.email)?.trim().toLowerCase();
  const user = userId
    ? users.find((candidate) => candidate.id === userId)
    : users.find((candidate) => candidate.email.toLowerCase() === email);
  if (!user || user.status === 'disabled') {
    throw Object.assign(new Error('Active user not found for collaborator'), { statusCode: 404 });
  }
  return user;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function parseAgentThinkingLevel(value: unknown): AgentThinkingLevel {
  const level = optionalString(value)?.trim().toLowerCase() || 'low';
  const levels: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  if (levels.includes(level as AgentThinkingLevel)) return level as AgentThinkingLevel;
  throw Object.assign(new Error(`Unsupported thinking level: ${level}`), { statusCode: 400 });
}

export function requestIp(req: JsonRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return value?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
}

export function optionalPositiveInt(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  throw Object.assign(new Error(`${label} must be a positive integer`), { statusCode: 400 });
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value === 'string' && value.trim()) return value;
  throw Object.assign(new Error(`${label} is required`), { statusCode: 400 });
}

export function optionalRole(value: unknown): UserRole | undefined {
  if (value === undefined) return undefined;
  if (value === 'admin' || value === 'employee') return value;
  throw Object.assign(new Error('Unsupported role'), { statusCode: 400 });
}

export function optionalUserStatus(value: unknown): UserRecord['status'] | undefined {
  if (value === undefined) return undefined;
  if (value === 'invited' || value === 'active' || value === 'disabled') return value;
  throw Object.assign(new Error('Unsupported user status'), { statusCode: 400 });
}

export function optionalExportFormat(value: unknown): ExportFormat | undefined {
  if (value === undefined) return undefined;
  if (value === 'pptx' || value === 'pdf' || value === 'markdown' || value === 'pptx-native') return value;
  throw Object.assign(new Error('Unsupported export format'), { statusCode: 400 });
}

export function assertDownloadable(job: ExportJob): asserts job is ExportJob & { outputPath: string } {
  if (job.status !== 'succeeded' || !job.outputPath) {
    throw Object.assign(new Error('Export is not ready for download'), { statusCode: 409 });
  }
}
