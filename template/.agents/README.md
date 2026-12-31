# `.agents/` — Portable Subagent Orchestration Framework

Roster-as-code orchestration for Codex, ZCode, Claude Code, OpenCode, and Hermes projects: exclusive ownership,
verification-gated waves, cold-start checkpoints, self-learning memory, and a
delegate-first orchestrator (trigger `123` / `@agents-123`). Installed into
**{{PROJECT_NAME}}** by `npm run agents:setup`.

## Layout

```
.agents/
  subagents/{types,orchestrator,index}.ts  generic engine (project-agnostic)
  subagents/setup.mjs                      installer / safe --upgrade
  subagents/project.ts                     project config: roster, waves, paths
  subagents/<agent-id>.ts                  one definition per roster agent
  skills/agents-123/SKILL.md               Codex project orchestration skill
  contracts/        normative contract (default ui-contract.md)
  memory/           project-profile.md + <agent-id>.md lessons (append-only)
  tools/            context-usage.mjs, agents-learn.ts, agents-prune.mjs, agents-leak-check.mjs
  state/            status.json + checkpoints/ + archive/ (git-ignored; README/templates tracked)
  templates/starter/  starter sources for setup
  AGENTS.snippet.md   governance block to paste into AGENTS.md
  reports/            QA reports (logs/ ignored)
.opencode/
  agents/           optional OpenCode agents: hr, research, fetch
  skills/agents-123/SKILL.md  OpenCode whole-session orchestration skill
.hermes/skills/agents-123/SKILL.md  Hermes repo-local project skill (native delegate_task)
.zcode/skills/agents-123/SKILL.md   ZCode repo-local project skill (Agent/SendMessage dispatch)
.claude/skills/agents-123/SKILL.md  Claude Code project skill (Agent/SendMessage dispatch)
```

## Setup & upgrade

```bash
node .agents/subagents/setup.mjs --target ../other --name "My App"
npm run agents:setup -- --target ../other --upgrade   # refresh kit-owned files, keep custom roster/state
```

Flags: `--target <dir>`, `--name "<name>"`, `--force` (overwrite everything),
`--upgrade` (refresh engine/tools/skill/snippet while preserving project-owned
`project.ts`, agent definitions, profile, status and checkpoints), `--dry-run`,
`--skip-install`, `--help`. Setup adds missing package scripts (`agents:plan`,
`agents:resume`, `agents:spawn`, `agents:context`, `agents:learn`, `agents:prune`,
`agents:leak-check`, `agents:setup`) and `.gitignore` entries, scans a starter
`project-profile.md`, and never edits `AGENTS.md` (paste
`.agents/AGENTS.snippet.md` yourself) or installs git hooks.

## Customize `project.ts`

`project.ts` holds `name`, orchestrator meta (`name`, `mission`, `principles`,
`integrationGates`, `escalationRules`), `roster`, `waves`, `contractFile`,
`stateFile`. Each agent uses `defineSubagent({...})` with exclusive `owns` (no
overlap), `mustNotTouch`, `dependsOn` (earlier waves only), `contractDependsOn`
(same wave), `inputs`, `outputs`, `verification`, `handoff`, optional `effort`,
optional advisory `model`. `npm run agents:plan` validates duplicate ids, deps,
wave-plan mismatch and ownership overlap. Starter roster: `lead-writer` (wave 0,
`src/**`, high), `qa-verifier` (wave 1, tests/e2e/reports, medium), `hr` (wave 2,
on-demand, medium).

## Dispatch contract

- The orchestrator never writes app code, docs or config itself and does not
  explore app code directly; direct edits are limited to `.agents/contracts/**`
  and `.agents/state/**`.
- Roster agents are config, not harness agent ids. Hermes uses native `delegate_task`
  with the full printed brief + explicit task in `goal`/`context`; its child starts
  fresh. ZCode dispatches one roster agent per `Agent` tool call (`subagent_type`
  `general-purpose`, or a `.zcode/agents/<id>.md` profile) and follows up with
  `SendMessage`. Claude Code dispatches one roster agent per `Agent` tool call
  (`subagent_type` `general-purpose`, or a `.claude/agents/<id>.md` profile, with
  the brief's suggested `effort`) and follows up with `SendMessage(to: <id>)`. OpenCode dispatches with
  `subagent({ agent: "general", description: "<id>: <task>", prompt: "<brief>\n\nTASK: <request>" })`;
  if `.opencode/agents/<id>.md` exists (e.g. `hr`), use that id instead.
- **Pre-spawn gate:** run `npm run agents:spawn -- <agent-id>` for OpenCode,
  `npm run agents:spawn -- --harness hermes <agent-id>` for Hermes,
  `npm run agents:spawn -- --harness codex <agent-id>` for Codex,
  `npm run agents:spawn -- --harness zcode <agent-id>` for ZCode, or
  `npm run agents:spawn -- --harness claude <agent-id>` for Claude Code. This is a
  deterministic read-only check before every roster dispatch. It validates roster, hard
  dependencies and state; blocks agents already `completed`/`running`/`blocked`
  or with stored `active`/`quota_blocked` sessions (resume via
  `subagent({ sessionID })` instead in OpenCode. Hermes dispatches one roster task
  per call and stores the sole returned `subagent_ids[0]` as `subagentID` under
  `sessions.<id>`; resume with `delegate_task(action="list")`, then steer/continue
  it. Codex uses native `spawn_agent`/`list_agents` tools and stores the returned
  child ID in `sessions.<id>.sessionID`; resume or steer it with `followup_task`
  or `send_message`. ZCode stores the returned `Agent`-tool agent ID in
  `sessions.<id>.sessionID` and continues it with `SendMessage(to: <id>)`. Claude Code
  stores the returned `Agent`-tool agent ID in `sessions.<id>.sessionID` and continues it
  with `SendMessage(to: <id>, message: <follow-up>)`; subagents are leaves here.
  Exit `0` prints `SPAWN OK` + ready brief —
  spawn immediately with that brief, no agent pre-processing and no further
  readiness check; exit `1` prints `SPAWN BLOCKED` with reasons — do not spawn.
  Never delegate this check to an agent or re-derive it.

### Hermes protected instruction files

Hermes gates writes/patch to agent-instruction files (`AGENTS.md`, `CLAUDE.md`, `SOUL.md`, similar
basenames, and `<repo>/.hermes/config.yaml`): every write needs a one-operation user approval, not
covered by `--yolo`/auto-approve settings or a session/always grant. When a roster agent owns
`AGENTS.md`:

- Background `delegate_task` children are auto-denied by default
  (`delegation.subagent_auto_approve: false`); the tool error says "denied by the user" even though
  no prompt was shown. Check with `hermes config get delegation.subagent_auto_approve`.
- Set `hermes config set delegation.subagent_auto_approve true` for the dispatch and keep the
  orchestrator turn open until the user answers the chat approval prompt — the prompt is withdrawn
  if the parent turn ends first ("approval was withdrawn before the user answered"). Revert the
  setting to `false` when the child finishes.
- One approval per `patch` call: batch all `AGENTS.md` edits into the fewest patch calls (combine
  adjacent edits) and wait for each result.
- If a write is denied, the child stops (no terminal/execute_code retry), records ready-to-apply
  snippets in `.agents/state/checkpoints/<id>.md`, and reports BLOCKED. The orchestrator sets
  `agents.<id>` = `blocked` while keeping `sessions.<id>.subagentID`; retry with
  `delegate_task(action="continue", subagent_id="<id>")` once the approval path is ready, or let
  the user apply the snippets.

## Daily workflow

```bash
npm run agents:plan                   # validate + print waves, effort, ownership, status
npm run agents:spawn -- <agent-id>    # OpenCode gate + brief; use --harness hermes for Hermes
npm run agents:spawn -- --harness hermes <id> # Hermes gate + delegate_task-ready brief
npm run agents:spawn -- --harness claude <id> # Claude Code gate + Agent-tool-ready brief
npm run agents:learn -- <id> "<lesson>"
npm run agents:leak-check -- --range  # leak scan before public push/PR
```

Occasional: `agents:prune` (dry-run; `--apply` between waves), `agents:resume`
(cold-start brief; `--full` for longer memory), `agents:context` (`--all`,
`--assets`), `agents:setup` (install/upgrade elsewhere).

1. **Plan** — edit `project.ts`/agent files; `npm run agents:plan` prints `Roster validation: OK`. On resume read `status.json` + `orchestrator.md` first.
2. **Dispatch** — run `agents:spawn -- <id>` (or `--harness <name>`), dispatch via Hermes `delegate_task`, Codex `spawn_agent`, ZCode/Claude Code `Agent`, or OpenCode `subagent` on `SPAWN OK`, record the sole returned `subagent_ids[0]`/`sessionID` in status + checkpoint; on `SPAWN BLOCKED` clear blockers or resume the stored session.
3. **Ownership & helpers** — each path has one writer. OpenCode helpers (`explore` read-only, `general` bounded edits) extend parent ownership; in Hermes, ZCode, and Claude Code, child agents are leaves and report split proposals to the orchestrator instead. Never write the same file concurrently; parent integrates/verifies and records returned handles.
4. **Gates** — run wave exit gates; route failures to the owner and re-run. Cap output and log long runs under `.agents/reports/logs/`.
5. **Learn** — at completion record durable lessons with `npm run agents:learn -- <id> "<lesson>"`; update `project-profile.md` when stack/commands/ports change.
6. **Recover** — after compaction/restart read state + checkpoints + memory; OpenCode resumes `sessionID` with `subagent({ sessionID })`, Hermes uses stored `subagent_id` with `delegate_task` list/steer/continue.

## State, memory & checkpoints

- `.agents/state/status.json` — `{ updatedAt, agents: { <id>: pending|running|completed|blocked }, sessions: { <id>: { sessionID?, subagentID?, state, checkpoint, updatedAt, note } } }`. OpenCode records `sessionID`; Hermes records the returned `subagent_id` as `subagentID`. Missing file defaults to pending.
- `.agents/state/checkpoints/<agent-id>.md` — per-agent source of truth (protocol/template in `checkpoints/README.md`). `orchestrator.md` holds Objective, Current state, Sessions, Gates & evidence, Decisions, Next moves, Blockers, Updated.
- `.agents/memory/project-profile.md` — shared stack/commands/directories/ports/rules. `.agents/memory/<agent-id>.md` — append-only timeless lessons. No secrets, no task status.
- Briefs embed lean memory excerpts by default (20 lines / 2000 chars per file); `agents:resume -- <id> --full` restores 40 lines / 4000 chars.
- **Terse reports, full checkpoint:** write exact commands + pass/fail + short excerpts/hashes to the checkpoint; reply ≤ ~15 lines (files, gates, deviations, blockers). Never store raw logs, large diffs or whole files in checkpoints/prompts; keep checkpoints under 20KB.

## Token & context optimization

- **Read budget:** no `cat`/`sed`/`ls -R`/`grep -R`, whole large files, or full logs/diffs. Use targeted `rg -n`/`rg --files` + `read` offset/limit (≤ 200 lines per read), or Hermes `search_files` + `read_file` with offsets/limits; cap shell output (`head`/`tail`), batch independent calls, and avoid re-reading unchanged files or re-running unchanged gates.
- Delegate broad audits/big-file reads to `explore`/helpers in OpenCode; in Hermes, keep child scopes bounded and ask the top-level orchestrator to dispatch another roster task when needed.
- Write comments/docstrings only for non-obvious intent — no boilerplate headers, narrating comments, speculative docs or unrelated formatting.
- If a task needs a multi-file audit or > ~3 broad reads, use an OpenCode helper or ask the Hermes orchestrator to split the work before reading.
- **Context rule:** check `npm run agents:context` at task start, wave boundaries and before big reads/long gates (not every step). Primary warning is `>= 40%` of `window.limit` for every model size — never a fixed token count (e.g. 1M → 400,000; 512k → 204,800; 256k → 102,400). The `<= 20k` headroom-to-compaction warning is only a late safety net. Compact only at planned wave boundaries, not mid-task from big outputs.
- Audit prompt bloat offline with `npm run agents:context -- --assets` (also warns when root `AGENTS.md` exceeds 32KB; read-only). Keep `AGENTS.md` focused on essential rules, remove repeated feature history, and move detailed references to README/docs with links. Other warnings: contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB; archive totals separate. Prune old completed state between waves with `npm run agents:prune -- --apply`.

## Effort allocation

The orchestrator keeps planning, decisions, contract edits, review and gates and
delegates bounded slices; it chooses/records the effort level in each dispatch
brief (definition `effort` is a suggested default). **low** = read-only
exploration/lookup, mechanical edits, formatting, rote renames with a narrow
brief and strict output format; **medium** = bounded implementation/tests/docs
against the frozen contract; **high** = ambiguous/cross-cutting design,
security/correctness-critical work, tricky debugging, defect triage or
integration review. Escalate when blocked/ambiguous/contradictory; drop to low
for mechanical follow-up; emulate via scope/brief detail/checkpoint depth if the
harness lacks effort control. Never assign high to trivial reads or low to
contract/security decisions.

## Model metadata

**Standard policy: every subagent uses the orchestrator's model — dispatch every
subagent with that same model, or leave `model` unset so it inherits the
orchestrator's model. Subagents differ only by `effort` (low/medium/high), which
is the differentiation lever.** `model` is advisory documentation only and
exists only for an explicit, deliberate override if ever truly needed. The
engine only validates a non-empty string and prints `Model: <model>` or
`Model: unset — inherits orchestrator model` in `agents:plan`/`agents:resume`;
the harness must pass the actual model (the engine never dispatches a model).
For Hermes, `model`/`effort` are advisory: use the configured delegate_task route and
carry the suggested effort in context rather than passing unsupported parameters.
Record any deliberate override and rationale in the dispatch brief.

## Public repo leak check

Run `npm run agents:leak-check` before public commits/pushes/PRs: `--staged`
(default), `--range` (optional `--base <ref>`), or `--all`; flags also include
`--project <dir>`, `--config <path>`, `--json`, `-h/--help`, and opt-in
`--install-hooks`. Local config `.agents/leak-guard.json` is git-ignored (example
`.agents/leak-guard.example.json`; schema `{ terms?: string[], patterns?: string[], allow?: string[] }`).
Built-in rules flag home paths, private-key headers, GitHub/AWS/Slack/JWT/Bearer
tokens, and forbidden files (`.env*` except example/sample/template,
`*.pem`/`*.key`/`*.p12`/`*.pfx`, local guard config, archive/status/lock,
checkpoints/memory except READMEs/templates). Findings are redacted; sorted
deterministically; exit `0` clean / `1` findings / `2` error.

## Pruning

Run between waves when no agents are active: `npm run agents:prune` (dry-run,
default), then `npm run agents:prune -- --apply` (archive old completed state
older than 30d or checkpoints over 1MB into `.agents/state/archive/<UTC>/` with
sha256 manifest + status backup, replacing checkpoints with restore stubs).
Opt-in `--reports`, `--worktrees --base main`, `--restore <archive-id> --apply`,
`--purge-archive --apply --force --older-than <dur>`, `--older-than`, `--json`.
Active/pending/blocked/unknown agents and active-ish/recent sessions refuse exit
`2` (stale records still refuse unless `--force`, never removed). Prune never
touches memory, contracts, roster/subagents, skills, tools, docs, `AGENTS.md`,
source/tests/config, `.env*`, secrets or git history/branches; symlinks skipped.
Full flags: `node .agents/tools/agents-prune.mjs --help`.

## Requirements

- Node.js >= 20 and `tsx` for the TypeScript engine/CLI
- OpenCode is optional for custom harness agents/skills; Hermes uses the repo-local `.hermes/skills/agents-123` skill and native `delegate_task`; ZCode uses the repo-local `.zcode/skills/agents-123` skill and its native `Agent` tool; Claude Code uses the repo-local `.claude/skills/agents-123` skill and its native `Agent` tool
- Works in any stack; commands in `project.ts` are strings
