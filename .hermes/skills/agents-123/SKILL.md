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

Hermes loads a repo-local skill only after the project is trusted: run `hermes skills trust <project-root>` once (nearest `.git` ancestor; an untrusted repo loads nothing, silently). For machine-wide availability in every Hermes session, copy the skill to `~/.hermes/skills/agents-123/SKILL.md`; a project-tier skill overrides the same-named profile skill.

### Syncing the starter mirror when updating the kit

A repo that vendors the kit keeps `.agents/templates/starter/` as a byte-identical mirror of the standalone kit's `template/` directory (`.agents/**`, `.opencode/**`, `.hermes/skills/agents-123/SKILL.md`), and the setup tests assert equality of both file lists and contents. Updating engine files alone leaves that one equality test red even though the engine itself matches — sync the mirror too, then re-run the unit suite:

```bash
rsync -a <kit-dir>/template/ .agents/templates/starter/
diff -rq <kit-dir>/template .agents/templates/starter   # must print nothing
npm test
```

Verify with `npm run typecheck`, `npm run lint`, and `npm run agents:plan` before committing. Commit only the framework paths (`.agents/**` plus the repo-local `.hermes/skills/agents-123/SKILL.md`); leave unrelated tool artifact directories untracked unless the user asks otherwise.

### Keep the three skill copies in sync

The same SKILL.md lives in three places: this global Hermes copy, the repo-local `.hermes/skills/agents-123/SKILL.md`, and the standalone kit's `template/.hermes/skills/agents-123/SKILL.md`. Lessons recorded into the global copy silently drift from the other two — and the repo's setup test asserts the starter mirror equals the kit template, so a stale repo-local copy fails it. After editing this skill (or the kit), copy the file to the other two locations and run `npm test` in the repo; check with `diff -rq <kit-dir>/template <repo>/.agents/templates/starter`.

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

## Protected agent-instruction files (`AGENTS.md`) in Hermes

Hermes gates writes/patch to protected agent-instruction files (`AGENTS.md`, `CLAUDE.md`, `SOUL.md` and similar basenames; also `<repo>/.hermes/config.yaml`). Every write needs a **one-operation human approval** — not covered by `--yolo`, `approvals.mode: off`, auto-approve settings, or any session/always grant. A roster agent that owns `AGENTS.md` will hit this, so plan for it instead of discovering it mid-task.

- **Default is auto-deny, with misleading wording.** Background `delegate_task` children run with `delegation.subagent_auto_approve: false` (Hermes default): Hermes auto-denies the child's write instantly and the tool error says “denied by the user” even though no prompt was ever shown (Hermes log: `Subagent auto-denied dangerous command: <write to AGENTS.md>`). Check the current value with `hermes config get delegation.subagent_auto_approve`.
- **To let a child write `AGENTS.md`:** set `hermes config set delegation.subagent_auto_approve true` for the dispatch, then **keep the orchestrator turn open** (e.g. a foreground `sleep`/wait) while the child works. The approval prompt is sent to the chat, but it is withdrawn if the parent turn ends before the user answers — the child then sees `BLOCKED: ... approval was withdrawn before the user answered (the turn ended before the prompt was answered)`. Revert the setting to `false` after the child finishes.
- **One approval per patch call.** Each `patch` to `AGENTS.md` prompts separately (approval is once-only, no session/always tier). Batch every `AGENTS.md` edit into as few `patch` calls as possible — one patch per contiguous region, combine adjacent edits into a single patch — and wait for each tool result before issuing the next.
- **Never bypass.** After a denial the child stops — no retry through `terminal`/`execute_code`. It records the exact ready-to-apply snippets in `.agents/state/checkpoints/<agent-id>.md`, reports BLOCKED; the orchestrator sets `agents.<id>` = `blocked` while keeping `sessions.<id>.subagentID`. Retry later with `delegate_task(action="continue", subagent_id="<stored-id>")` once the approval path is ready, or have the user apply the checkpoint snippets manually.

## Recovery and checkpoints

- Check `.agents/state/status.json` and `.agents/state/checkpoints/<agent-id>.md` before retrying work. A checkpoint is the durable source of truth; record exact commands, pass/fail, concise evidence, decisions, and next steps there.
- For a one-roster-task dispatch, the spawn result's `subagent_ids` should contain one ID. Store that sole value in `sessions.<agent-id>.subagentID` and the checkpoint; if no handle is returned or the list is not length one, reconcile with `delegate_task(action="list")` and the exact goal before recording anything. Never guess or assign an ID to the wrong roster agent.
- If a child is still running, list it and steer with `delegate_task(action="steer", subagent_id="<stored-id>", message="<direction>")`. For a finished/resumable child, continue with `delegate_task(action="continue", subagent_id="<stored-id>", message="<follow-up>")`. Do not start duplicate work while a matching child exists.
- On a new top-level session, use `npm run agents:resume -- --harness hermes [<agent-id>]` for a cold-start brief. Hermes children have no access to the prior parent conversation; include the checkpoint, task, contract excerpt, and required files in their new context.
- Keep reports terse (about 15 lines maximum); keep full evidence on disk. Never store secrets in checkpoints or memory.

## Verifying the Hermes adapter ("does 123 work on Hermes?")

Probe with real runs, no state left behind:

1. `npm run agents:plan` — validates roster/ownership.
2. `npm run agents:resume -- --harness hermes hr` — brief must show the `Stored Hermes subagent_id:` field.
3. `npm run agents:spawn -- --harness hermes <id>` prints `SPAWN BLOCKED` for a `completed` agent (expected; proves the gate runs). To exercise the `SPAWN OK` path, copy `.agents/state/status.json` to a temp file, flip one completed agent to `pending` with python, run the spawn gate, then restore the backup and confirm the agent is `completed` again. Never leave status.json edited — it is local-only but drives every future gate.
4. `npm test` covers the roster/setup/Hermes suites.
5. Live `delegate_task` round trip (the only proof of the real flow): back up `.agents/state/status.json`, flip one completed agent to `pending`, run `npm run agents:spawn -- --harness hermes <id>` for `SPAWN OK`, then dispatch with `delegate_task` (complete printed brief + explicit TASK). The response returns `subagent_ids`; store `subagent_ids[0]` as `sessions.<id>.subagentID` and set `agents.<id>` = `running`. The child starts before the parent's dispatch call returns, so a child that reads its own brief/state sees `none recorded` — expected, not a failure. When the result arrives, verify the child's evidence and gates, set the final status, and restore any temporary probe state.

Things only a live dispatch reveals:
- A child that tries to edit a protected instruction file (`AGENTS.md` and similar) is stopped by the approval gate — see "Protected agent-instruction files" above for the auto-deny default, the keep-turn-open approval flow, and the blocked-task handling. For a pure adapter probe, pick a task whose deliverable is a normal project file or have the child save proposed snippets in its checkpoint.
- Flip status to `pending` only for genuinely new work (a real task, or a deliberate probe whose state you restore); never leave a completed agent flipped.

## Pruning state and checkpoints

Prune is orchestrator state work (allowed direct edit of `.agents/state/**`) — run it yourself when the user says `123 prune`; do not dispatch a roster agent. Run the dry-run first (`node .agents/tools/agents-prune.mjs`) and read its summary line and guard line before applying:

- Default cutoff is 30d; a young repo reports `eligible=0` → `next: nothing to do`. Do not `--apply` for zero eligible; report that instead.
- `guard: ACTIVE (session:<id>=quota_blocked|active, ...)` means stale non-completed session records in `status.json` will make `--apply` refuse (exit 2). Dry-run still prints `eligible=N` — that is hypothetical, not a green light. `--force` does not silence the dry-run refusal.
- To prune with a shorter `--older-than` across stale active/quota_blocked session records, get the user's choice first (offer the concrete option: close the stale sessions then archive old checkpoints, vs. wait for the default window), then:
  1. back up `.agents/state/status.json` (scratch dir);
  2. set each stale session's `state` to `"completed"` (append a short note such as `[closed as stale before prune]`) and re-run the dry-run — expect `guard: OK`;
  3. `node .agents/tools/agents-prune.mjs --project "$PWD" --apply --older-than 1d` — record the printed `archiveId`; archived checkpoints become stubs pointing at `.agents/state/archive/<id>/checkpoints/<agent>.md`, restore via `--restore <id> --apply`;
  4. verify `npm run agents:plan` and `npm test` stay green, and append a short entry to `.agents/state/checkpoints/orchestrator.md`. `removedSessions=0` is normal when session ages key off the status file timestamp.
- `status.json`, `state/archive/**` and `checkpoints/*.md` are gitignored, so a prune leaves no git diff on its own — commit only if tracked memory/contract files also changed.
- `npm run agents:learn -- <agent-id>` accepts roster agent ids only; an orchestrator lesson is rejected with `Unknown agent id "orchestrator"`. Record orchestrator-level lessons by appending a bullet to `.agents/memory/project-profile.md` and commit it.

## Context and verification discipline

- Prefer targeted `search_files` and `read_file` calls with offsets/limits; use `patch` for narrow changes. Cap `terminal` output and avoid whole large-file reads, repeated unchanged reads, or full logs/diffs in prompts.
- At >= 40% of `window.limit`, checkpoint and split/handoff remaining work before more broad reads. If a child cannot spawn helpers, report a bounded split to the orchestrator instead of exceeding scope.
- Follow the project's test-first and verification rules. Run `npm run agents:leak-check` (staged default) before every commit, and `npm run agents:leak-check -- --range` before pushing or opening a PR; fix findings before committing.
- Record durable, task-independent lessons with `npm run agents:learn -- <agent-id> "<lesson>"`; never put task status or secrets in memory.

## Reporting project status ("where are we" questions)

Read the durable records in this order instead of scanning source: (1) the top `Current state` bullet of `AGENTS.md` (latest feature, QA verdict, gate counts), (2) the last numbered section of `.agents/reports/qa-report.md`, (3) `.agents/state/status.json` agents/sessions, (4) `git log --oneline -10` and `git status --short` for what is committed vs dirty. Then run the project's own unit gate (`npm test`) to confirm the working tree is actually green — status records only describe the last committed state and cannot reveal a test made red by uncommitted edits. Report as one compact list: done + committed (commit hash + gate numbers), uncommitted/dirty work, red gates with the exact failing test, plans not yet started. Scan repo-root `plan*.md` headers for anything still marked awaiting approval / open decisions and list those as not started; include the canonical seed counts (see AGENTS.md) and suite/spec totals from the last verified gates so the numbers are quotable.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- --harness hermes <agent-id>
npm run agents:resume -- --harness hermes [<agent-id>]
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range
```

Hermes delegation reference: https://hermesagent.com/docs/user-guide/features/delegation
