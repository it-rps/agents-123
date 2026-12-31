# Checkpoint — `<agent-id>`

- Agent: `<agent-id>` (`<name>`)
- Updated: `<ISO timestamp>`
- Source of truth: `.agents/state/checkpoints/<agent-id>.md`

> Terse external memory: record paths, exact commands, pass/fail + short excerpts or hashes — never paste raw logs, large diffs or whole files. Update after each milestone, at wave boundaries and before long gates. Final reply to the orchestrator ≤ 15 lines (files, gates, deviations, blockers); full evidence stays on disk here.

## Objective
<What remains of this task, 1–2 lines>

## Status
`in-progress` | `blocked` | `completed`

## Files created/changed
- `<path>` — <one-line what changed; hash/diffstat if useful>

## Verification run
- `<exact command>` → `<pass/fail + short evidence or hash; keep full logs on disk>`

## Decisions / notes
- <agreements, contract details, constraints, gotchas — reference sections/paths>

## Next steps
1. <immediately actionable next step with path>
2. <remaining work>

## Blockers
- <none | e.g. "rate limit reached" | waiting on another agent | defect>

## Session notes
- sessionID: `<ses_... | unknown>`
- Resume: reuse the same session first (`subagent({ sessionID })`); otherwise cold-start from this file
- Context usage (last checked): <estimatedTotal>/<limit> (<pct>%) · compactions <n>
