<p align="center">
  <img src="docs/icons/codex.png" width="52" height="52" alt="Codex">
  <img src="docs/icons/zcode.png" width="52" height="52" alt="ZCode">
  <img src="docs/icons/hermes.png" width="52" height="52" alt="Hermes">
  <img src="docs/icons/opencode.png" width="52" height="52" alt="OpenCode">
  <img src="docs/icons/claude.png" width="52" height="52" alt="Claude Code">
</p>

<h1 align="center">agents-123</h1>

Portable, zero-dependency subagent orchestration kit for Codex, ZCode, Claude Code, OpenCode, and Hermes projects.
Drop it into any repo to get:

- **Roster as code** — `.agents/subagents/project.ts` + one `defineSubagent` file per agent, validated by `npm run agents:plan`.
- **Waves + ownership** — exclusive write paths, dependencies, and exit gates between waves.
- **Pre-spawn gate** — `npm run agents:spawn -- <id>` checks the orchestrator roster/deps/state and prints `SPAWN OK` + the brief (or `SPAWN BLOCKED`); pass `--harness codex`, `--harness zcode`, `--harness claude`, or `--harness hermes` for those dispatch formats; on `SPAWN OK`, spawn immediately via the active harness.
- **Harnesses** — Codex uses native subagent tools; ZCode and Claude Code use their `Agent` tool (follow-up via `SendMessage`); OpenCode and Hermes use their native dispatch tools. Each harness shares the roster, ownership checks, checkpoints, and waves.
- **Checkpoints + resume** — durable progress in `.agents/state/`, cold-start briefs via `npm run agents:resume [-- <id>]`.
- **Self-learning memory** — shared profile + append-only per-agent lessons via `npm run agents:learn -- <id> "<lesson>"`.
- **Project pruning** — `npm run agents:prune` (dry-run default; `--apply` archives old completed state).
- **Leak guard** — `npm run agents:leak-check` for staged/range/all scans before public commits and PRs.
- **Effort & context** — optional `effort` metadata, same model for all subagents, and context warnings at 40% of the window.

## Requirements

- Node.js **>= 20**
- `tsx` in the target project (setup installs it automatically; skip with `--skip-install`)
- Codex uses native subagent tools and discovers the installed project skill. ZCode, Claude Code, OpenCode, and Hermes are optional harnesses.

## Quickstart

Run inside the target project:

```bash
# npm <= 11
npx github:it-rps/agents-123

# npm >= 12 blocks git dependencies by default
npx --allow-git=all github:it-rps/agents-123

# target another directory / choose a project name
npx --allow-git=all github:it-rps/agents-123 --target ../my-app --name "My App"
```

From a local clone: `node subagents/setup.mjs --target ../my-app --name "My App"`.
Global command after `npm link`: `agents-123-setup --target ../my-app`.

Setup copies `.agents/` (including the Codex project skill), `.zcode/skills/agents-123/`, `.claude/skills/agents-123/`, the optional `.opencode/` integration, and `.hermes/skills/agents-123/`; adds `package.json` scripts and `.gitignore` entries; installs `tsx`; and runs `agents:plan`. It never edits your `AGENTS.md` — paste `.agents/AGENTS.snippet.md` yourself. To refresh an existing install without overwriting your custom roster/state, run `--upgrade`.

Options: `--target <dir>`, `--name "<name>"`, `--force`, `--upgrade`, `--dry-run`, `--skip-install`, `--help`.

After setup:

1. Paste `.agents/AGENTS.snippet.md` into `AGENTS.md`.
2. Edit `.agents/subagents/project.ts` and `.agents/memory/project-profile.md`.
3. Run `npm run agents:plan` → `Roster validation: OK`.
4. In Codex, start a new session in the target project and invoke `$agents-123` (or send `123` / `@agents-123`); Codex discovers `.agents/skills/agents-123/SKILL.md`. In ZCode, start a new session in the target project and send `123` (or `/agents-123`); ZCode loads `.zcode/skills/agents-123/SKILL.md`. In Claude Code, start a new session in the target project and invoke `/agents-123` (or send `123`); Claude Code loads `.claude/skills/agents-123/SKILL.md`.

## Daily commands

```bash
npm run agents:plan                    # validate roster + print waves/ownership/status
npm run agents:spawn -- <agent-id>     # pre-spawn gate: SPAWN OK → spawn with brief
npm run agents:learn -- <id> "<lesson>" # append a timeless lesson
npm run agents:leak-check -- --range   # leak scan before public push/PR
```

Occasional: `agents:prune` (`-- --apply` archives old state), `agents:resume` (cold-start brief), `agents:context` (token usage, `--assets` audit), `agents:setup` (install elsewhere). Details below / `--help`.

## Effort, model & context

- **Effort allocation:** set optional `effort: "low" | "medium" | "high"` per agent. **low** = read-only exploration, mechanical edits, formatting; **medium** = bounded implementation/tests/docs against the frozen contract; **high** = ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging or integration review. The orchestrator may adjust effort per task and records it in each dispatch brief (`agents:plan` / `agents:resume` show the suggested default).
- **Model metadata:** standard policy is that every subagent shares the same model as the orchestrator — leave optional `model` unset so it inherits the orchestrator model (`Model: unset — inherits orchestrator model`); vary only `effort` because effort is the differentiation lever. `model` is advisory documentation only: the engine never dispatches a model, the harness must pass the actual model. Set `model` only for an explicit, deliberate override and record it in the dispatch brief. Hermes uses its configured delegation route; do not pass model/effort parameters the native tool does not expose.
- **Helpers:** OpenCode roster agents may spawn bounded helper subagents (`agent: "general"`) when it keeps their context lean; helpers never spawn further subagents, never edit the same file concurrently, and extend the parent's exclusive ownership. In Hermes, ZCode, and Claude Code, child agents are leaves and report splits to the top-level orchestrator. Resume briefs inject the harness-specific policy.
- **Context & tokens:** check `npm run agents:context` at task start, wave boundaries, and before big reads/gates. Warn at **>= 40% of `window.limit` for every model size** (1M → 400k, 512k → 204.8k, 256k → 102.4k), never a fixed token count; the `<= 20k` headroom check is only a late safety net. On warning: update the checkpoint, split or hand off work. Keep briefs narrow, cap shell output, prefer targeted reads, and keep checkpoints as external memory.
- Resume briefs embed lean memory excerpts by default (20 lines / 2000 chars); add `--full` for 40 lines / 4000 chars.
- Offline audit: `npm run agents:context -- --assets` (also checks root `AGENTS.md` against a 32KB budget). Keep that file focused on essential rules; remove repeated history, move detailed references to README/docs, and link them. The checker is read-only.

## Prune & leak check

```bash
npm run agents:prune -- --apply                 # archive old completed state
npm run agents:leak-check                       # staged scan
npm run agents:leak-check -- --range            # branch scan before public push/PR
```

- **Prune** is dry-run by default and only between waves. `--apply` writes a manifest + sha256 archive under `.agents/state/archive/` and replaces checkpoints with restore stubs. Advanced flags: `--reports`, `--worktrees --base main`, `--restore <archive-id> --apply`, `--purge-archive --apply --force --older-than 90d`. Active/unknown state refuses with exit `2`. Memory, contracts, roster, skills, tools, docs, and git history are never touched. `--restore` refuses conflicting files/sessions unless `--force`.
- **Leak check** scans for private terms, home paths, secrets/tokens, and sensitive files. Local config: `.agents/leak-guard.json` (git-ignored; example in `.agents/leak-guard.example.json`). Findings are redacted; exit `0` clean / `1` findings / `2` error. `--install-hooks` is opt-in (`pre-commit` + `pre-push`).
- When running tools from this kit repo itself before installation, pass `--project .` (e.g. `node template/.agents/tools/agents-leak-check.mjs --project .`).

## Codex, ZCode, Claude Code, Hermes, and OpenCode integrations

- <img src="docs/icons/codex.png" width="20" alt="Codex"> **Codex:** `.agents/skills/agents-123/SKILL.md` is installed as a project skill and dispatches through Codex native subagent tools. Use `npm run agents:spawn -- --harness codex <id>` before each new roster dispatch; record the returned child ID in `sessions.<id>.sessionID` and recover it with `list_agents`, `send_message`, or `followup_task`.
- <img src="docs/icons/zcode.png" width="20" alt="ZCode"> **ZCode:** `.zcode/skills/agents-123/SKILL.md` is a workspace skill (ZCode scans `.zcode/skills` before `.agents/skills`, so it shadows the Codex-oriented copy inside ZCode only). Trigger `123` or `/agents-123`; run `npm run agents:spawn -- --harness zcode <id>` before each dispatch, then call the `Agent` tool once per roster agent with the printed brief (`subagent_type` is `general-purpose`, or a `.zcode/agents/<id>.md` profile). Record the returned agent ID in `sessions.<id>.sessionID`; follow up with `SendMessage`. Subagents run in the background with a fresh context and cannot dispatch further subagents.

- <img src="docs/icons/hermes.png" width="20" alt="Hermes"> **Hermes:** `.hermes/skills/agents-123/SKILL.md` is a repo-local project skill and is discovered when Hermes starts inside the project. Trigger `123` or `@agents-123` to activate the orchestrator. It runs `agents:plan` → `agents:spawn -- --harness hermes <id>`, then dispatches the printed brief through Hermes' native `delegate_task` tool. Children get a fresh context, so pass the complete brief and explicit task; dispatch one roster agent per call and store its sole returned `subagent_ids[0]` as `subagentID` for recovery. No OpenCode install is required.
- <img src="docs/icons/claude.png" width="20" alt="Claude Code"> **Claude Code:** `.claude/skills/agents-123/SKILL.md` is a project skill discovered when Claude Code starts in the project (also at `~/.claude/skills/agents-123/SKILL.md` for every project). Trigger `/agents-123` or `123`; run `npm run agents:spawn -- --harness claude <id>` before each dispatch, then call the `Agent` tool once per roster agent with the printed brief (`subagent_type` is `general-purpose`, or a `.claude/agents/<id>.md` profile), passing `effort` when the brief suggests it. Record the returned agent ID in `sessions.<id>.sessionID`; follow up with `SendMessage(to: <id>, message: <follow-up>)`. Subagents run in the background with a fresh context and are leaves in this workflow.
- <img src="docs/icons/opencode.png" width="20" alt="OpenCode"> **OpenCode:** `.opencode/skills/agents-123/SKILL.md` and `.opencode/agents/{hr,research,fetch}.md` remain available. Its dispatch uses `subagent({ agent: "general", ... })` (or a matching OpenCode agent profile).
- **Hermes protected files:** Hermes treats agent-instruction files (`AGENTS.md` and similar) as protected — every write needs a one-operation user approval. Background children are auto-denied by default (`delegation.subagent_auto_approve: false`, worded "denied by the user" without any prompt); set it `true` for the dispatch, keep the orchestrator turn open so the user can answer the prompt, batch `AGENTS.md` edits into as few `patch` calls as possible, revert the setting afterward, and never retry a denied write through `terminal`/`execute_code`. See the skill and `.agents/README.md` for the full flow.
- All five harnesses share the `.agents/` roster, waves, ownership checks, checkpoints, state, and CLI tools. OpenCode remains the default for `agents:spawn`; pass `--harness codex`, `--harness zcode`, `--harness claude`, or `--harness hermes` for their dispatch briefs.
- Upgrading an older install: `node .agents/subagents/setup.mjs --target . --upgrade` adds missing scripts and refreshes the engine/tools/skills while preserving custom roster/state.
- More details: `.agents/README.md` (installed framework guide).
