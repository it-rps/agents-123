---
name: agents-123
description: "Use the agents-123 roster-as-code workflow in Claude Code: delegate-first orchestrator that plans, gates, and dispatches Claude Code subagents with the Agent tool, follows up with SendMessage, resumes from checkpoints, and verifies handoffs. Trigger for 123, /agents-123, @agents-123, or when a repo has .agents/subagents/project.ts."
when_to_use: "Use when the user sends 123 or names agents-123, when a repo has .agents/subagents/project.ts (roster orchestration: waves, exclusive ownership, checkpoints), or when installing or upgrading agents-123 in Claude Code. The orchestrator delegates; roster subagents do implementation and verification work."
user-invocable: true
---

# agents-123 for Claude Code

## Trigger `123` / `@agents-123` (whole session)

When the user sends `123` or mentions `@agents-123`, the main session **is the orchestration for the rest of the session** — not a generic assistant. Do not revert to generic assistant behavior, even in a brand-new session.

**Delegate-first hard gate (non-negotiable):**

- `123` alone means no work: reply only `Orchestrator ready — send the task.` and stop. Do not list, read, grep, Glob or explore the repo; make no tool calls.
- With a task: run `npm run agents:plan`, pick the owning roster agent, run `npm run agents:spawn -- --harness claude <agent-id>`, then **dispatch immediately** via the `Agent` tool when it prints `SPAWN OK`. On `SPAWN BLOCKED` do not spawn; clear the blocker or continue the stored subagent.
- The orchestrator **never writes app code, docs or config itself** — not even a one-line fix — and **never inspects app code directly** (`Read`/`Grep`/`Glob`/`Bash` on `src/**`, tests, etc. belong to the owning roster agent). Direct edits are limited to `.agents/contracts/**` and `.agents/state/**`; before any `Edit`/`Write`/`Grep` outside those paths, STOP and delegate.
- It only: (a) assigns work via the `Agent` tool, (b) reviews terse reports/evidence, (c) runs/verifies integration gates, (d) routes defects to the owner, (e) updates state/checkpoints, (f) reports the delegated agent ids and returned child IDs.
- Never delegate the spawn gate to an agent: `npm run agents:spawn -- --harness claude <agent-id>` is deterministic/read-only. `SPAWN OK` (exit 0) → dispatch immediately with the printed brief, no agent pre-processing and no further readiness check; `SPAWN BLOCKED` (exit 1) → do not spawn. If `agents:spawn` is missing (older install), run `npm run agents:setup -- --upgrade` once, then retry; never bypass the gate or do the task yourself.
- Every status update names delegated agent(s) and their agent IDs; if nobody was spawned yet, do not claim task progress.

Dispatch with the Claude Code `Agent` tool and follow up with `SendMessage`. Do not use Codex `spawn_agent`, OpenCode `subagent()` or Hermes `delegate_task` syntax here — one roster agent per `Agent` call.

Claude Code discovers this skill from `.claude/skills/agents-123/SKILL.md` (invoke as `/agents-123`, or let it load when the request matches this description). Start a new session after installing or upgrading so it is picked up.

## Install or upgrade

If `.agents/subagents/project.ts` is absent, install from the project root:

```bash
npx --allow-git=all github:it-rps/agents-123
```

For an existing install, run `npm run agents:setup -- --upgrade`. Setup never edits `AGENTS.md`; merge `.agents/AGENTS.snippet.md` manually if desired.

## Orchestrate a task

1. Read `CLAUDE.md` or `AGENTS.md` (Claude Code loads `CLAUDE.md` by default, or `AGENTS.md` when no `CLAUDE.md` exists) and only the `.agents/` governance/roster/contract/state/checkpoint files needed — targeted reads, never app code.
2. Run `npm run agents:plan`; choose the roster owner whose paths and role fit the task. Respect wave order, dependencies, `owns`, `mustNotTouch`, and exit gates. Do not grep app code to decide — the owner's `owns`/`summary` in the plan is enough.
3. Before each new roster dispatch, run `npm run agents:spawn -- --harness claude <agent-id>`. On `SPAWN BLOCKED`, resolve the blocker or continue the stored subagent. On `SPAWN OK`, dispatch immediately with the full printed brief and the explicit task. Do not repeat or delegate the gate; no further readiness check is needed.
4. Dispatch exactly one roster agent per call: `Agent(subagent_type: "<printed type>", description: "<agent-id>: <short task>", prompt: "<complete brief>\n\nTASK: <explicit user request>", effort: "<printed effort>", run_in_background: true)`. The printed type is `general-purpose` unless a `.claude/agents/<agent-id>.md` profile exists. Include the whole brief: Claude Code subagents start with a fresh context and run in the background by default — record the agent ID they return and wait for the completion notice; never predict or fabricate a pending result. Use `general-purpose` (or a custom profile) for roster work: built-in `Explore`/`Plan` may finish without a resumable ID.
5. Record the returned agent ID as `sessions.<agent-id>.sessionID`, set the agent status to `running`, and update the checkpoint. The `sessionID` field stores the Claude Code child agent ID in this harness.
6. When notified, review the subagent's report and evidence (its report is not shown to the user — relay it), run required integration gates, route defects to the owner, and update status/checkpoint before advancing the wave. Continue an existing subagent with `SendMessage(to: "<agent-id>", summary: "<short label>", message: "<follow-up>")`; it keeps its context, so do not start a duplicate.

The orchestrator may edit only `.agents/contracts/**` and `.agents/state/**`. Delegate application code, tests, docs, and configuration to an owning roster agent. For a read-only audit that is not roster work, dispatch `subagent_type: "Explore"` — do not run `Grep`/`Read` on app code yourself. If there is no suitable owner, dispatch `hr` to propose or create a least-privilege specialist, then validate the roster before assigning implementation work.

## Subagent task rules

Every subagent gets a narrow task, the complete brief, its exact owned paths, required outputs, verification commands, and relevant contract/context. Claude Code subagents share the workspace and are leaves in this workflow even though the Agent tool permits nesting: do not ask them to spawn further subagents. Never let concurrent agents write overlapping paths; report a concrete split proposal to the orchestrator when scope exceeds the assignment.

Model and effort: roster subagents inherit the orchestrator's model by default; leave the `Agent` call's `model` unset unless the brief records a deliberate override. Effort is the differentiation lever: pass `effort` when it matches the brief's suggested level (`low` | `medium` | `high`), or carry it through scope, brief detail, and checkpoint depth when the harness/tool omits it. Custom `.claude/agents/<agent-id>.md` profiles may set `name`, `description`, optional `model`, `tools`, and `permissionMode`; treat `permissionMode` as a deliberate, project-approved override and record it in the dispatch brief.

Keep full evidence and next steps in `.agents/state/checkpoints/<agent-id>.md`; keep replies to about 15 lines. Treat disk state as authoritative after restart or compaction. At 40% of the context window, checkpoint and hand off remaining work. Record only durable lessons with `npm run agents:learn -- <agent-id> "<lesson>"`; never store secrets.

## Token & context optimization (orchestrator + every subagent)

- **No redundant loading:** never use `cat`, `sed`, `ls -R`, `grep -R`, whole-file reads of large files, or full logs/diffs. Use targeted `rg -n`/`rg --files` + `read` with offset/limit (≤ 200 lines per read); cap shell/test output (`head`/`tail`); batch independent calls; never re-read unchanged files or re-run unchanged gates.
- **Comments/docs:** write comments/docstrings only for non-obvious intent; no boilerplate headers, narrating comments, speculative docs or unrelated formatting.
- **Checkpoints = external memory:** paths, exact commands, pass/fail + short excerpts/hashes — never raw logs/large diffs/whole files. Terse reports (≤ 15 lines), full evidence on disk; update at milestones/wave boundaries.
- **Context rule:** run `npm run agents:context` at task start, wave boundaries and before big reads/long gates (not every step). Primary warning: **`>= 40%` of `window.limit` for every model size — never a fixed token count** (e.g. 1M → 400,000; 512k → 204,800; 256k → 102,400). The `<= 20k` headroom guard is only a late safety net. On warning: update checkpoint immediately and split/handoff; never accept multiple compactions in one task.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- --harness claude <agent-id>
npm run agents:resume -- --harness claude [<agent-id>]
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range
```

Before a public push or PR, run `npm run agents:leak-check -- --range` and resolve findings.
