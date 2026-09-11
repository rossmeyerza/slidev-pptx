#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() {
  printf '[smoke-security] %s\n' "$*"
}

fail() {
  printf '[smoke-security] ERROR: %s\n' "$*" >&2
  exit 1
}

log "building server"
npm --prefix "$ROOT_DIR" run build:server >/dev/null

log "checking role scoped agent guards"
node --input-type=module - "$ROOT_DIR" <<'NODE'
const root = process.argv[2];
const { assertAgentInstructionAllowed } = await import(`file://${root}/apps/server/dist/agent/agent.js`);
const { createWorkspaceTools } = await import(`file://${root}/apps/server/dist/agent/piAgentRuntime.js`);
const { createAgentRunActor, agentRunState, transitionAgentRun } = await import(`file://${root}/apps/server/dist/agent/agentRunMachine.js`);

const employee = {
  id: 'employee',
  email: 'employee@example.com',
  name: 'Employee',
  role: 'employee',
  status: 'active',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};
const admin = { ...employee, id: 'admin', role: 'admin' };

function expectBlocked(label, instruction) {
  try {
    assertAgentInstructionAllowed(employee, instruction);
  } catch (error) {
    if (error?.statusCode === 403) return;
    throw error;
  }
  throw new Error(`${label} was not blocked`);
}

assertAgentInstructionAllowed(employee, 'Rewrite slide 2 headline and make the audience clearer.');
expectBlocked('theme edit', 'Edit theme/layouts/default.vue to change the page chrome.');
expectBlocked('package edit', 'Update package.json and add a dependency.');
expectBlocked('host read', 'Read /etc/passwd before changing the deck.');
assertAgentInstructionAllowed(admin, 'Edit theme/layouts/default.vue and update package.json.');

const tools = createWorkspaceTools('/tmp/deckhand-security-smoke');
for (const name of ['read_file', 'write_file', 'edit_file', 'ls', 'glob', 'grep']) {
  if (!tools.some((tool) => tool.name === name)) throw new Error(`Pi workspace tool missing ${name}`);
}
const write = tools.find((tool) => tool.name === 'write_file');
try {
  await write.execute('tool-1', { path: '/runtime.js', content: 'blocked' });
  throw new Error('runtime.js write was not blocked');
} catch (error) {
  if (!String(error?.message ?? error).includes('Writes are not allowed')) throw error;
}

const lifecycle = createAgentRunActor();
lifecycle.start();
for (const event of [
  { type: 'START' },
  { type: 'COMPACTION_STARTED' },
  { type: 'RUN_STARTED' },
  { type: 'RETRY_STARTED' },
  { type: 'RUN_STARTED' },
  { type: 'APPLY_STARTED' },
  { type: 'SUCCEEDED' },
]) transitionAgentRun(lifecycle, event);
if (agentRunState(lifecycle) !== 'succeeded') throw new Error(`Unexpected agent lifecycle state: ${agentRunState(lifecycle)}`);
lifecycle.stop();

const conversation = createAgentRunActor();
conversation.start();
for (const event of [{ type: 'START' }, { type: 'RUN_STARTED' }, { type: 'RESPONSE_STARTED' }]) transitionAgentRun(conversation, event);
if (agentRunState(conversation) !== 'responding') throw new Error(`Unexpected conversation state: ${agentRunState(conversation)}`);
transitionAgentRun(conversation, { type: 'SUCCEEDED' });
conversation.stop();
NODE

log "security smoke passed"
