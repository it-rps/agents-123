---
name: agents-123
description: "Use when the user sends `123`, mentions `@agents-123`, or asks to plan and coordinate work through the agents-123 roster in a Codex project. Installs and operates the shared .agents roster, wave, ownership, checkpoint, and verification workflow using Codex's native subagent tools."
---

# agents-123 for Codex

Use this skill as the orchestration guide for the current task. `123` alone means reply `Orchestrator ready — send the task.` and stop. When the user provides a task, coordinate the work through the project's `.agents/` roster and Codex's native `spawn_agent` tool.

## Set up or refresh

If `.agents/subagents/project.ts` is missing, install the kit in the target project:

```bash
npx --allow-git=all github:it-rps/agents-123
```

For an existing install, refresh kit-owned files without replacing the roster or state:

```bash
npm run agents:setup -- --upgrade
```

Setup requires Node.js >= 20 and installs `tsx` when needed. It writes this skill to `.agents/skills/agents-123/SKILL.md`. It does not edit `AGENTS.md`; merge `.agents/AGENTS.snippet.md` into it if desired.

## Orchestrator workflow

1. Read `AGENTS.md` and the relevant `.agents/` instructions, then run `npm run agents:plan`. Follow wave order, dependencies, exclusive `owns` paths, `mustNotTouch`, and exit gates.
2. Choose an unblocked roster owner. Before each new roster dispatch, run `npm run agents:spawn -- <agent-id>` yourself. `SPAWN OK` means dispatch the printed brief immediately. `SPAWN BLOCKED` means do not start that agent; resolve the blocker or resume its recorded session.
3. Use Codex's native `spawn_agent` tool to dispatch one roster agent at a time. Include the complete printed brief and the explicit user task. Do not use a generic helper without a roster brief. Keep the returned agent ID in `.agents/state/status.json` and the orchestrator checkpoint so work can resume.
4. Only the roster owner edits its `owns` paths. The orchestrator plans, dispatches, reviews evidence, updates `.agents/state/**`, and runs integration gates. Delegate application code, docs, tests, and config to their roster owners.
5. Wait for dispatched agents with the native agent wait/collection tools. Review their changed files and exact verification evidence before marking work complete. Send defects back to the owner, then re-run the affected gate.
6. Checkpoint decisions, commands, results, and next steps in `.agents/state/checkpoints/orchestrator.md`. Keep agent reports concise and evidence on disk. Resume from `status.json` and checkpoints after a restart.
7. Run `npm run agents:leak-check` before a public commit or PR, and `npm run agents:leak-check -- --range` before pushing or opening a PR.

If the Codex session does not expose native subagent tools, report that dispatch is unavailable and provide the ready-to-run roster brief. Do not claim an agent was started.

## Effort and context

- **low**: read-only lookup, exploration, mechanical edits, formatting.
- **medium**: bounded implementation, tests, or docs against the agreed task.
- **high**: ambiguous or cross-cutting design, security or correctness work, tricky debugging, integration review.

Keep the same model for all subagents unless the user explicitly asks for an override. Use effort and scope to distinguish tasks. Run `npm run agents:context` at task start, wave boundaries, and before large reads or long gates. At 40% of the model's context window, checkpoint and split or hand off remaining work.

## Useful commands

```bash
npm run agents:plan
npm run agents:spawn -- <agent-id>
npm run agents:resume -- [<agent-id>]
npm run agents:context
npm run agents:learn -- <agent-id> "<durable lesson>"
npm run agents:leak-check -- --range
```
