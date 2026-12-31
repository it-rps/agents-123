---
name: agents-123
description: "Use the agents-123 roster-as-code workflow in Codex: install or upgrade the kit, plan work, enforce exclusive ownership and wave gates, dispatch Codex subagents, resume from checkpoints, and verify handoffs. Trigger for 123, @agents-123, $agents-123, or explicit requests to use this workflow."
---

# agents-123 for Codex

## Activate

When the user sends `123` alone, reply only `Orchestrator ready — send the task.` For a task, act as the roster orchestrator for the session. The orchestrator plans and delegates; roster agents do implementation and verification work.

Use Codex native subagent tools (`spawn_agent`, `list_agents`, `send_message`, `followup_task`, and `wait_agent`) for dispatch and recovery. Do not use OpenCode `subagent()` or Hermes `delegate_task` syntax in Codex.

## Install or upgrade

If `.agents/subagents/project.ts` is absent, install from the project root:

```bash
npx --allow-git=all github:it-rps/agents-123
```

For an existing install, run `npm run agents:setup -- --upgrade`. The installer places this skill at `.agents/skills/agents-123/SKILL.md`, which Codex discovers as a project skill (ZCode instead loads its own copy from `.zcode/skills/agents-123/SKILL.md`). Start a new Codex session after installation or upgrade so it can discover the skill. Setup never edits `AGENTS.md`; merge `.agents/AGENTS.snippet.md` manually if desired.

## Orchestrate a task

1. Read `AGENTS.md` and the relevant `.agents/` governance, roster, contract, state, and checkpoint files with targeted reads.
2. Run `npm run agents:plan`; choose the roster owner whose paths and role fit the task. Respect wave order, dependencies, `owns`, `mustNotTouch`, and exit gates.
3. Before each new roster dispatch, run `npm run agents:spawn -- --harness codex <agent-id>`. On `SPAWN BLOCKED`, resolve the blocker or recover the existing child. On `SPAWN OK`, dispatch immediately with the full printed brief and the explicit task. Do not repeat or delegate the gate.
4. Check `list_agents` before dispatching to avoid duplicate work. Call `spawn_agent` for exactly one roster agent per dispatch. Include the whole brief because the child may not have the parent conversation.
5. Record the returned Codex agent ID as `sessions.<agent-id>.sessionID`, set the agent status to `running`, and update the checkpoint. The `sessionID` field stores the Codex child ID in this harness.
6. Review the child’s report and evidence, run required integration gates, route defects to the owner, and update status/checkpoint before advancing the wave. Resume or steer an existing child with `followup_task` or `send_message`; do not start a duplicate.

The orchestrator may edit only `.agents/contracts/**` and `.agents/state/**`. Delegate application code, tests, docs, and configuration to an owning roster agent. If there is no suitable owner, dispatch `hr` to propose or create a least-privilege specialist, then validate the roster before assigning implementation work.

## Child task rules

Every child gets a narrow task, the complete spawn brief, its exact owned paths, required outputs, verification commands, and relevant contract/context. Codex children share the workspace: never let concurrent agents write overlapping paths. Roster children do not dispatch more roster work; report a concrete split proposal to the orchestrator when scope exceeds the assignment.

Keep full evidence and next steps in `.agents/state/checkpoints/<agent-id>.md`; keep replies to about 15 lines. Treat disk state as authoritative after restart or compaction. At 40% of the context window, checkpoint and hand off remaining work. Record only durable lessons with `npm run agents:learn -- <agent-id> "<lesson>"`; never store secrets.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- --harness codex <agent-id>
npm run agents:resume -- --harness codex [<agent-id>]
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range
```

Before a public push or PR, run `npm run agents:leak-check -- --range` and resolve findings.
