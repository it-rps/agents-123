---
name: agents-123
description: "Trigger `123`, `@agents-123`, or `/agents-123`: act as the ZCode roster orchestrator — plan, gate, dispatch roster subagents with the Agent tool, follow up with SendMessage, verify handoffs. Also installs or upgrades the kit."
when_to_use: "Use when the user sends 123 or names agents-123, when a repo has .agents/subagents/project.ts (roster orchestration: waves, exclusive ownership, checkpoints), or when installing or upgrading agents-123 in ZCode. Roster dispatch uses the Agent tool, not CreateWorkflow."
---

# agents-123 for ZCode

## Activate

When the user sends `123` alone, reply only `Orchestrator ready — send the task.` For a task, act as the roster orchestrator for the session. The orchestrator plans and delegates; roster agents do implementation and verification work.

Dispatch with the ZCode `Agent` tool and follow up with `SendMessage`. Do not use Codex `spawn_agent`, OpenCode `subagent()`, or Hermes `delegate_task` syntax here, and do not route roster work through `CreateWorkflow` — one roster agent per `Agent` call.

ZCode discovers this skill from the workspace `.zcode/skills/` directory, which takes precedence over the Codex-oriented `.agents/skills/agents-123` copy. Start a new session after installing or upgrading so it is picked up.

## Install or upgrade

If `.agents/subagents/project.ts` is absent, install from the project root:

```bash
npx --allow-git=all github:it-rps/agents-123
```

For an existing install, run `npm run agents:setup -- --upgrade`. Setup never edits `AGENTS.md`; merge `.agents/AGENTS.snippet.md` manually if desired.

## Orchestrate a task

1. Read `AGENTS.md` and the relevant `.agents/` governance, roster, contract, state, and checkpoint files with targeted reads.
2. Run `npm run agents:plan`; choose the roster owner whose paths and role fit the task. Respect wave order, dependencies, `owns`, `mustNotTouch`, and exit gates.
3. Before each new roster dispatch, run `npm run agents:spawn -- --harness zcode <agent-id>`. On `SPAWN BLOCKED`, resolve the blocker or continue the stored subagent. On `SPAWN OK`, spawn immediately with the full printed brief and the explicit task. Do not repeat or delegate the gate; no further readiness check is needed.
4. Dispatch exactly one roster agent per call: `Agent(subagent_type: "<printed type>", description: "<agent-id>: <short task>", prompt: "<complete brief>\n\nTASK: <explicit user request>")`. The printed type is `general-purpose` unless a `.zcode/agents/<agent-id>.md` profile exists. Include the whole brief: ZCode subagents start with a fresh context and run in the background, and you are notified when each finishes — never predict or fabricate a pending result.
5. Record the returned agent ID as `sessions.<agent-id>.sessionID`, set the agent status to `running`, and update the checkpoint. The `sessionID` field stores the ZCode agent ID in this harness.
6. When notified, review the subagent's report and evidence (its report is not shown to the user — relay it), run required integration gates, route defects to the owner, and update status/checkpoint before advancing the wave. Continue an existing subagent with `SendMessage(to: "<agent-id>", message: "<follow-up>")`; it keeps its context, so do not start a duplicate.

The orchestrator may edit only `.agents/contracts/**` and `.agents/state/**`. Delegate application code, tests, docs, and configuration to an owning roster agent. For a read-only audit that is not roster work, use `subagent_type: "Explore"`. If there is no suitable owner, dispatch `hr` to propose or create a least-privilege specialist, then validate the roster before assigning implementation work.

## Subagent task rules

Every subagent gets a narrow task, the complete brief, its exact owned paths, required outputs, verification commands, and relevant contract/context. ZCode subagents share the workspace and are leaves: they cannot dispatch further subagents. Never let concurrent agents write overlapping paths; report a concrete split proposal to the orchestrator when scope exceeds the assignment.

Model and effort: the `Agent` tool takes no model or effort parameter, so every roster subagent inherits the orchestrator's model; carry the brief's suggested effort through scope, brief detail, and checkpoint depth. For a deliberate per-agent override, add a `.zcode/agents/<agent-id>.md` profile (frontmatter `name`, `description`, plus `model` and `thoughtLevel`; `thoughtLevel` only applies with an explicit `model`) and record it in the dispatch brief. Inspect profiles under Settings → Subagents.

Keep full evidence and next steps in `.agents/state/checkpoints/<agent-id>.md`; keep replies to about 15 lines. Treat disk state as authoritative after restart or compaction. At 40% of the context window, checkpoint and hand off remaining work. Record only durable lessons with `npm run agents:learn -- <agent-id> "<lesson>"`; never store secrets.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- --harness zcode <agent-id>
npm run agents:resume -- --harness zcode [<agent-id>]
npm run agents:learn -- <agent-id> "<lesson>"
npm run agents:leak-check -- --range
```

Before a public push or PR, run `npm run agents:leak-check -- --range` and resolve findings.
