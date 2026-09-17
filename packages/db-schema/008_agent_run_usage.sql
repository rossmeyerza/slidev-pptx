alter table agent_run
  add column if not exists actor_user_id text null,
  add column if not exists actor_name text null,
  add column if not exists actor_type text null check (actor_type in ('user', 'share-visitor')),
  add column if not exists usage jsonb null;

create index if not exists agent_run_deck_actor_idx on agent_run(deck_id, actor_user_id);
