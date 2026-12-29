---
name: agents-123
description: "123/@agents-123: orchestrate roster work with Hermes."
version: 1.0.0
author: agents-123
platforms: [macos, linux, windows]
metadata:
  hermes:
    tags: [agents-123, multi-agent, orchestration, delegate_task]
---

# agents-123 — Hermes roster orchestrator

## Trigger `123` / `@agents-123` for the whole session

When the user sends `123` alone, reply only `Orchestrator ready — send the task.` When they give a task, act as the roster orchestrator for the rest of this session. Do not drift back to doing the application work yourself.

**Delegate-first:** read the project's `.agents/` governance and roster, validate the plan, run the deterministic spawn gate for the selected roster agent, then dispatch through Hermes `delegate_task`. The orchestrator may edit only `.agents/contracts/**` and `.agents/state/**`; delegate application code, tests, docs, and configuration to the owning agent. Review returned evidence, run integration gates, route defects to owners, update checkpoints/state, and report results.

## Set up or refresh

Hermes discovers repo-local project skills from `<project-root>/.hermes/skills/` (and `.agents/skills/`) for sessions launched inside that repository. This skill is installed at `.hermes/skills/agents-123/SKILL.md` by the agents-123 setup command.

If `.agents/subagents/project.ts` is missing, install the kit in the project:

```bash
npx --allow-git=all github:it-rps/agents-123
```

For an existing install, refresh kit-owned files without replacing the roster or state:

```bash
npm run agents:setup -- --upgrade
```

Setup requires Node.js >= 20 and installs `tsx` when needed. It does not edit `AGENTS.md`; merge `.agents/AGENTS.snippet.md` into that file if desired. Keep the OpenCode integration optional; Hermes uses this project skill and its native delegation tool.

## Hermes dispatch workflow

1. Run `npm run agents:plan` and choose an unblocked owner from the roster. Follow wave order, hard dependencies, exclusive `owns` paths, `mustNotTouch`, and exit gates.
2. Before every new roster dispatch, run `npm run agents:spawn -- --harness hermes <agent-id>`. `SPAWN OK` means the printed brief is ready; `SPAWN BLOCKED` means do not spawn. Never delegate or re-derive this check.
3. Dispatch with Hermes `delegate_task`, putting the complete printed brief and the explicit user task in the child's context. Children start with a fresh conversation and do not know the parent conversation; never send only “do the task” or assume they saw prior tool output. Use the tool's `goal` and `context` fields. Do not batch roster assignments. Send one roster agent per `delegate_task` call; this makes the sole returned `subagent_ids[0]` unambiguous for the roster ID.
4. The `delegate_task` child is a leaf for this workflow. Do not ask it to delegate further; if the scope is too large, it checkpoints a proposed split and reports to the orchestrator. Only the top-level orchestrator dispatches more roster agents.
5. Include the suggested effort in the brief, but do not pass undocumented model/effort parameters to Hermes. `model` is advisory metadata; use Hermes' configured delegation route.
6. After each result, inspect the evidence and run the required verification. Mark the roster status only after the agent's deliverables and gates are checked. Run the wave exit gate before advancing.

### Example tool request

```text
delegate_task(
  goal="<agent-id>: <short task>",
  context="<the complete SPAWN OK brief>\n\nTASK: <explicit user request>\n\nFollow the ownership and verification rules in the brief. Do not delegate further."
)
```

Use the active Hermes tool schema when calling it; do not paste this pseudocode into a terminal.

## Recovery and checkpoints

- Check `.agents/state/status.json` and `.agents/state/checkpoints/<agent-id>.md` before retrying work. A checkpoint is the durable source of truth; record exact commands, pass/fail, concise evidence, decisions, and next steps there.
- For a one-roster-task dispatch, the spawn result's `subagent_ids` should contain one ID. Store that sole value in `sessions.<agent-id>.subagentID` and the checkpoint; if no handle is returned or the list is not length one, reconcile with `delegate_task(action="list")` and the exact goal before recording anything. Never guess or assign an ID to the wrong roster agent.
- If a child is still running, list it and steer with `delegate_task(action="steer", subagent_id="<stored-id>", message="<direction>")`. For a finished/resumable child, continue with `delegate_task(action="continue", subagent_id="<stored-id>", message="<follow-up>")`. Do not start duplicate work while a matching child exists.
- On a new top-level session, use `npm run agents:resume -- --harness hermes [<agent-id>]` for a cold-start brief. Hermes children have no access to the prior parent conversation; include the checkpoint, task, contract excerpt, and required files in their new context.
- Keep reports terse (about 15 lines maximum); keep full evidence on disk. Never store secrets in checkpoints or memory.

## Context and verification discipline

- Prefer targeted `search_files` and `read_file` calls with offsets/limits; use `patch` for narrow changes. Cap `terminal` output and avoid whole large-file reads, repeated unchanged reads, or full logs/diffs in prompts.
- At >= 40% of `window.limit`, checkpoint and split/handoff remaining work before more broad reads. If a child cannot spawn helpers, report a bounded split to the orchestrator instead of exceeding scope.
- Follow the project's test-first and verification rules. Before public commits, pushes, or PRs, run `npm run agents:leak-check -- --range` (or the project's configured equivalent).
- Record durable, task-independent lessons with `npm run agents:learn -- <agent-id> "<lesson>"`; never put task status or secrets in memory.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- --harness hermes <agent-id>
npm run agents:resume -- --harness hermes [<agent-id>]
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range
```

Hermes delegation reference: https://hermesagent.com/docs/user-guide/features/delegation
