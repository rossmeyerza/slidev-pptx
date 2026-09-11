# Agent Memory: JSONL Transcript and Compaction

How the deck agent remembers across instructions.

## Visible conversation

The workbench displays the full saved conversation, independently of the
compacted model input. Compaction does not hide earlier user or agent messages.
Structured edit replies display their summary and changed files. Intermediate
assistant text and tool inputs/results remain available after reload. Tool calls
use Halfmoon accordions that start collapsed. Saved thinking is also collapsible.

Failed and canceled runs retain their available transcript as `failed-message`
records, followed by a failure notice. These records are displayed but are not
replayed as model state, because their tool edits can have been rolled back.
Older failed runs that were never saved cannot be recovered from this change.

## The problem

LLMs are stateless: "memory" is always a transcript replayed on every call.
Deckhand uses `@earendil-works/pi-agent-core` for the agent loop. The loop is
created for each instruction, and Deckhand supplies the effective transcript
from that deck's JSONL session.

The session now stores the complete Pi message transcript in one JSONL file per
deck. The agent reads current files through its workspace tools, so the
conversation does not contain stale copies of the deck.

## The design: prune the bulky-and-stale, keep the small-and-meaningful

```mermaid
flowchart TD
    subgraph turn["One agent run (instruction N)"]
        I["User instruction N"] --> BUILD["Build state.messages"]

        subgraph replay["Replayed from the deck JSONL session"]
            H1["user messages"]
            H2["assistant messages"]
            H3["tool calls + results"]
        end

        subgraph brief["Current workspace"]
            F1["read_file / grep"]
            F2["current deck files"]
            F3["instruction N"]
        end

        replay --> BUILD
        brief --> BUILD

        BUILD --> AGENT["pi-agent-core loop"]
        AGENT <-->|"read_file / write_file / edit_file"| DISK[("deck folder =
        the real state")]
        AGENT --> OUT["summary + changed files"]
        OUT --> CHAT[("one JSONL file
        per deck")]
        CHAT -.->|"becomes the replay
        for instruction N+1"| replay
    end

    subgraph dropped["Replaced by compaction when needed"]
        X1["older transcript prefix"]
        X2["compaction summary"]
    end
    dropped -.-x BUILD
```

Key properties:

- The deck folder is the real state; the agent reads files when needed.
- The JSONL session preserves the complete conversational layer and tool
  history, so references like "do the same to the closing slide" resolve.
- Compaction replaces only the old effective prefix. The JSONL file remains
  append-only.

## Why not "just enable a checkpointer"

```mermaid
flowchart LR
    subgraph fw["Pi agent state (per run)"]
        M["Agent transcript —
        in memory"]
        P["Deckhand JSONL session —
        one file per deck"]
        C["Fresh deck files —
        read from disk"]
    end
    fw ---|"replay the effective transcript
    and read current files"| WARN["✓"]

    OURS["Our JSONL session replay
    (full transcript + compaction)"] ---|"one file per deck"| OK["✓"]
```

The JSONL session remains the durable record. Pi agent-core owns the in-memory
transcript and tool loop. XState owns the server-side run lifecycle. Deckhand
owns persistence, compaction, and the workspace tools.

The run machine exposes these states: `preparing`, `compacting`, `running`,
`retrying`, `responding`, `applying`, `succeeded`, `canceled`, and `failure`.
The agent can complete a run in `responding` without changing files. The existing
`agent_run` record keeps its stable `running`, `done`, `canceled`, and `error`
values for database and API compatibility. SSE status events also include the
current XState state.

## Configuration

`AGENT_COMPACTION_THRESHOLD_CHARS` (default 120000) controls when older turns
are summarized. Each deck has one append-only JSONL transcript under
`DECKHAND_DATA_DIR/deck-sessions`. Pi messages, tool calls, and tool results
are replayed until a compaction marker replaces the older prefix with a
summary. The current deck files remain authoritative.

## Cost note: provider caching through WPP

Through the WPP gateway, GPT and Vertex/Gemini models get prompt caching;
Claude models do not. In tool-heavy agent loops the transcript-so-far is
re-sent on every internal tool round-trip, so caching compounds: a cached
model's effective input cost for the repeated prefix drops to the cacheRead
rate (e.g. gpt-5.6-terra: $0.25/M cached vs $2.50/M fresh). Catalog prices at
time of writing (per 1M tokens, input/output/cacheRead):

| model           | input | output | cacheRead | notes                       |
|-----------------|------:|-------:|----------:|-----------------------------|
| claude-sonnet-5 |  3.00 |  15.00 |    (0.30) | cache not honored via WPP   |
| gpt-5.6-sol     |  5.00 |  30.00 |      0.50 | premium tier                |
| gpt-5.6-terra   |  2.50 |  15.00 |      0.25 | sonnet-price + working cache|
| gpt-5.6-luna    |  1.00 |   6.00 |      0.10 | budget tier                 |

## Benchmark

Method: scripted 3-turn conversation per configuration on a fresh
commercial-html deck; measured task success (file-level checks), wall time,
and true cost from the proxy's usage ledger (`~/.wpp-agent/usage.db`, WPP's
own cost figures).

Turns: (1) "Add an agenda slide after the cover…", (2) "Do the same to the
closing slide" (anaphoric — tests memory), (3) "Change the agenda slide's
heading to exactly…" (checkable string).

### Results (2026-07-11, one run per arm — directional, not statistical)

| arm                | T1 agenda | T2 anaphoric | T3 memory ref | requests | prompt tok | completion tok | cache reads | cost (ledger) | wall total |
|--------------------|:---:|:---:|:---:|---:|---:|---:|---:|---:|---:|
| sonnet-5 + memory  | ✓ | **✓** | ✗ (502 flake ×2) | 23 | 380k | 7.6k | 0 | $1.25 | 2m 12s |
| sonnet-5 no memory | ✓ | **✗** | ✓* | 18 | 222k | 4.4k | 0 | $0.73 | 1m 23s |
| gpt-5.6-terra + memory | ✓ | ✗ | ✓ | 17 | 174k | 5.1k | 0 | $0.51 | 3m 28s |
| gpt-5.6-luna + memory  | ✗ (502 ×2) | ✗ | ✓** | 18 | 242k | 17.5k | 0 | $0.35 | 7m 13s |

\* likely file-state leakage: the agenda slide existed on disk, so "the slide
you added" was inferrable without conversational memory.
\** spurious: T1 had failed, so the model renamed the wrong slide's heading and
the position-based check matched it.

### Reading

- **Memory works where it must.** Only the memory arm passed the pure
  anaphoric turn ("do the same to the closing slide"). The no-memory arm's T3
  "pass" rode on file-state leakage. Replay overhead itself is small
  (~4k prompt tokens per request); the +memory arm's higher bill came mostly
  from the T3 flake retries, not the replay.
- **Cache reads were zero everywhere — and that was the truth** (verified
  with the proxy maintainers, 2026-07-11): (a) WPP **never discounts the
  user-facing bill for caching** — its cost calculator prices full
  promptTokens at full input rates; the vendor-side cache discount accrues to
  WPP's own cloud invoice. Through WPP, caching buys latency, not chargeback
  savings. (b) The gpt-5.6 family currently gets **no cache credit at all**
  (new-model serving; gpt-5.4-mini shows ~95% cached on identical probes —
  presumably temporary). (c) Claude models are **structurally uncacheable
  via WPP**: Bedrock caching needs `cache_control` breakpoints WPP never
  sends. The proxy also had a capture bug (WPP's `cached_tokens` field was
  dropped before the DB write) — fixed in proxy v1.5.2, which adds a
  `cost_cache_adjusted_usd` column: `total_cost_usd` stays the chargeback
  truth, the new column shows vendor economics. When 5.6 caching switches on,
  agent loops' warm prefixes should show 80–90% cached there.
- **Model verdicts (one-run caution applies):** sonnet-5 is the
  quality/latency choice; terra did the same workload at ~40–70% of sonnet's
  ledger cost with one instruction-following miss and ~1.6x wall time; luna
  flailed (reasoning-heavy, slow, failed the core edit) — not fit for deck
  editing.
- **Decision for now:** full transcript replay stays on, with compaction at
  `AGENT_COMPACTION_THRESHOLD_CHARS=120000`;
  default model stays claude-sonnet-5. gpt-5.6-terra's ~2.4x chargeback
  advantage is real as measured (caching adds nothing to anyone's bill via
  WPP), so it remains the cost candidate pending a multi-run quality re-test;
  re-probe terra's `cost_cache_adjusted_usd` periodically to see when 5.6
  cache-serving switches on (vendor-economics only).
