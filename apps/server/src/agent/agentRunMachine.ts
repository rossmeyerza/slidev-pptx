import { assign, createActor, setup, type ActorRefFrom } from 'xstate';

export type AgentRunMachineState =
  | 'idle'
  | 'preparing'
  | 'compacting'
  | 'running'
  | 'retrying'
  | 'responding'
  | 'applying'
  | 'succeeded'
  | 'canceled'
  | 'failure';

export type AgentRunMachineEvent =
  | { type: 'START' }
  | { type: 'COMPACTION_STARTED' }
  | { type: 'RUN_STARTED' }
  | { type: 'RETRY_STARTED' }
  | { type: 'RESPONSE_STARTED' }
  | { type: 'APPLY_STARTED' }
  | { type: 'SUCCEEDED' }
  | { type: 'CANCELED' }
  | { type: 'FAILED'; error: string };

export const agentRunMachine = setup({
  types: {
    context: {} as { error?: string },
    events: {} as AgentRunMachineEvent,
  },
}).createMachine({
  id: 'deck-agent-run',
  initial: 'idle',
  context: {},
  states: {
    idle: {
      on: { START: 'preparing' },
    },
    preparing: {
      on: {
        COMPACTION_STARTED: 'compacting',
        RUN_STARTED: 'running',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    compacting: {
      on: {
        RUN_STARTED: 'running',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    running: {
      on: {
        RETRY_STARTED: 'retrying',
        RESPONSE_STARTED: 'responding',
        APPLY_STARTED: 'applying',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    retrying: {
      on: {
        RUN_STARTED: 'running',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    responding: {
      on: {
        SUCCEEDED: 'succeeded',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    applying: {
      on: {
        SUCCEEDED: 'succeeded',
        CANCELED: 'canceled',
        FAILED: { target: 'failure', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    succeeded: { type: 'final' },
    canceled: { type: 'final' },
    failure: { type: 'final' },
  },
});

export type AgentRunActor = ActorRefFrom<typeof agentRunMachine>;

export function createAgentRunActor(): AgentRunActor {
  return createActor(agentRunMachine);
}

export function transitionAgentRun(actor: AgentRunActor, event: AgentRunMachineEvent): AgentRunMachineState {
  if (actor.getSnapshot().can(event)) actor.send(event);
  return agentRunState(actor);
}

export function agentRunState(actor: AgentRunActor): AgentRunMachineState {
  return actor.getSnapshot().value as AgentRunMachineState;
}
