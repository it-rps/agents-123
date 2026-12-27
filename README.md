# agents-kit — portable subagent orchestration framework

A standalone, zero-dependency installer + template for the `.agents/` subagent
orchestration framework used by production projects. Drop it into **any** project
(Node/TypeScript, Python, Go, docs-only…) to get:

- **Roster as code** — `.agents/subagents/project.ts` (`defineProject`) + one `defineSubagent` file per agent, validated by `npm run agents:plan` (duplicate ids, bad deps, ownership overlap, wave mismatch).
- **Waves + exclusive ownership** — one writer per path pattern, hard/contract dependencies, exit gates between waves, lead-writer + helpers hierarchy.
- **Checkpoints + state** — `.agents/state/status.json` and per-agent checkpoints so work survives compaction, rate limits and restarts.
- **Self-learning memory** — `.agents/memory/project-profile.md` + append-only `.agents/memory/<agent-id>.md`; `npm run agents:learn -- <id> "<lesson>"`; resume briefs embed memory excerpts.
- **Cold-start resume** — `npm run agents:resume [-- <id>]` prints everything a fresh session needs.
- **HR / QA loop** — `hr` agent sources the leanest least-privilege specialist when no owner fits; `qa-verifier` owns tests, gates and the QA report. Sanitized `.opencode/agents/{hr,research,fetch}.md` + the `agents-123` OpenCode skill (send `123` or `@agents-123` to act as orchestrator for the whole session) are included.
- **Project pruning** — `npm run agents:prune` (dry-run by default) archives old completed-agent checkpoints + old completed/lost sessions under `.agents/state/archive/<timestamp>/` with sha256 manifest, replaces checkpoints with compact restore stubs, and optionally archives old reports or removes old clean merged git worktrees. Active/pending/blocked/unknown state always refuses (exit 2); never touches memory, contracts, roster, skills, tools or git history.
- **Public-repo leak guard** — `npm run agents:leak-check` scans staged diffs (`--staged`, default), branch ranges (`--range [<rev>] [--base <ref>]`) or all tracked files (`--all`) for private terms, local home paths, secrets/tokens and forbidden sensitive files before public commits/PRs; optional local config + opt-in git hooks (`--install-hooks`).
- **Effort allocation & token optimization** — optional `effort: "low" | "medium" | "high"` on agent definitions (starter: lead-writer high, qa-verifier medium, hr medium); all subagents share the orchestrator's model (leave optional `model` unset to inherit; vary only effort); lean resume briefs by default (20 lines / 2000 chars per memory file; `--full` restores 40 / 4000); offline `agents:context -- --assets` inventory with size budgets; context warnings at **>= 40% of `window.limit`** for every model size (never a fixed token count).

## Requirements

- Node.js **>= 20** (for `subagents/setup.mjs` and `agents-learn.ts`)
- `tsx` in the target project to run the TypeScript engine/CLI — setup installs it as a devDependency automatically when missing (skip with `--skip-install`)
- Optional: OpenCode (for `.opencode/agents/*` harness agents and the skill)

## Quickstart — one command

Run this **inside the target project** (its current directory becomes the target):

```bash
# npm <= 11
npx github:it-rps/agents-kit

# npm >= 12 blocks git dependencies by default — allow this one explicitly:
npx --allow-git=all github:it-rps/agents-kit
```

It copies the framework into `.agents/` + `.opencode/`, patches `package.json`
scripts and `.gitignore`, installs `tsx` as a devDependency with the
lockfile-detected package manager (`npm`/`pnpm`/`yarn`/`bun`), and runs
`agents:plan` — all in one go. No `package.json` in the target (e.g. Python,
Go, docs-only) is fine: `tsx` installation and script patching are skipped
with a warning.

To target a different directory (or name the project):

```bash
npx --allow-git=all github:it-rps/agents-kit --target ../my-app --name "My App"
```

From a local clone of this kit:

```bash
node subagents/setup.mjs --target ../my-app --name "My App"
```

Flags:

| Flag | Meaning |
|---|---|
| `--target <dir>` | Target project directory (default: current directory; created if missing) |
| `--name "<name>"` | Project name in headers/plan (default: target folder basename) |
| `--force` | Overwrite existing framework files (package.json scripts are only added when missing; `.gitignore` only appends missing entries) |
| `--dry-run` | List what would be created/overwritten/patched/installed without writing or installing anything |
| `--skip-install` | Do not install `tsx` as a devDependency |
| `--help` | Show usage |

If you prefer a global command, link the bin (`npm link` in this folder) and run:

```bash
agents-kit-setup --target ../my-app
```

### What setup writes

```
<target>/
  .agents/
    README.md               framework guide
    AGENTS.snippet.md       copy-paste governance block for your AGENTS.md (setup never edits AGENTS.md)
    subagents/
      types.ts orchestrator.ts index.ts setup.mjs    generic engine
      project.ts            starter project config ({{PROJECT_NAME}} filled in)
      lead-writer.ts qa-verifier.ts hr.ts            minimal generic roster
    tools/context-usage.mjs agents-learn.ts agents-prune.mjs agents-leak-check.mjs
    leak-guard.example.json  copy to git-ignored leak-guard.json for local rules
    memory/README.md _template.md project-profile.md (generated from a scan of the target)
    state/status.json checkpoints/{README.md,_template.md}
    state/archive/ (created only by agents:prune --apply)
  .opencode/
    agents/{hr,research,fetch}.md
    skills/agents-123/SKILL.md   OpenCode skill (trigger `123` / `@agents-123` = orchestrator whole session)
```

It also patches (idempotently) `package.json` scripts — `agents:plan`,
`agents:resume`, `agents:context`, `agents:learn`, `agents:prune`,
`agents:leak-check`, `agents:setup` — appends
missing local-only `.gitignore` entries (logs, `status.json`, per-agent
checkpoints, `state/archive/`, `.prune.lock`, `.agents/leak-guard.json`), scans `package.json` + common folders for the starter
`project-profile.md`, and runs `agents:plan` when `node_modules/.bin/tsx`
exists (otherwise prints next steps). Re-running skips existing files unless
`--force`.

Then:

1. Paste `.agents/AGENTS.snippet.md` into your `AGENTS.md`.
2. Edit `.agents/subagents/project.ts` and `.agents/memory/project-profile.md`.
3. Run `npm run agents:plan` → `Roster validation: OK`.

## Customize `project.ts`

All project-specific configuration lives in `.agents/subagents/project.ts`:

- `name`, `orchestrator.name`, `mission`, `principles`, `integrationGates`, `escalationRules`
- `roster` — import each `.agents/subagents/<id>.ts`
- `waves` — every agent in exactly one wave (`agent.wave` must equal the plan wave)
- `contractFile` (normative contract, default `.agents/contracts/ui-contract.md`) and `stateFile` (`.agents/state/status.json`)

Agent definition (`defineSubagent`): `id`, `name`, `wave`, optional `effort`
(`"low" | "medium" | "high"`), optional advisory `model` override (standard: leave unset so
every subagent inherits the orchestrator's model), `summary`, `owns` (exclusive, no overlap),
`mustNotTouch`, `dependsOn` (earlier waves only), `contractDependsOn` (same
wave only), `inputs`, `outputs`, `verification`, `handoff`. The starter roster
has `lead-writer` (wave 0, `src/**`, `effort: "high"`), `qa-verifier` (wave 1,
`tests/**` + `e2e/**` + `.agents/reports/**`, `effort: "medium"`) and `hr`
(wave 2, on-demand support, `effort: "medium"`). Split `src/**` into
non-overlapping specialists as the project grows.

## Daily workflow

```bash
npm run agents:plan                      # validate roster + print waves, ownership map, live status
npm run agents:resume                    # cold-start briefs for every agent (lean memory excerpts)
npm run agents:resume -- qa-verifier     # one agent's brief (add --full for 40 lines / 4000 chars)
npm run agents:learn -- qa-verifier "Run db:reset before e2e."
npm run agents:context -- --all          # optional: OpenCode context-window usage (warn >= 40% of window)
npm run agents:context -- --assets       # offline scan: largest context assets + size warnings
npm run agents:prune                     # dry-run: list prune candidates (writes nothing)
npm run agents:prune -- --apply          # archive completed checkpoints/sessions after inactivity
npm run agents:leak-check                # staged private-term/path/secret/file scan (exit 1 on findings)
npm run agents:leak-check -- --range     # scan branch vs base before public push/PR
npm run agents:setup -- --target ../other --name "Other"
```

1. **Plan** — edit `project.ts` + agent files; `npm run agents:plan` must print `Roster validation: OK`.
2. **Dispatch** — run waves in order; the orchestrator never writes code/docs/config itself (assign, review evidence, run gates, route defects, update `status.json`). Record `sessionID`s in `status.json` + `.agents/state/checkpoints/orchestrator.md`; resume stored sessions first after rate limits/restarts.
3. **Verify** — wave exit gates must be green before the next wave; defects go back to the owning agent.
4. **Learn** — at task completion record durable, timeless lessons with `npm run agents:learn -- <id> "<lesson>"`; update `project-profile.md` when stack/commands/ports change. No secrets, no task status.

## Project pruning (`agents:prune`)

Run pruning **between waves** when no agents are active. Standalone invocation works in any
project (no `package.json` required):

```bash
node .agents/tools/agents-prune.mjs                   # dry-run (default), no lock/writes
node .agents/tools/agents-prune.mjs --apply           # archive old completed state
node .agents/tools/agents-prune.mjs --reports --apply # opt-in: also archive old .agents/reports/**
node .agents/tools/agents-prune.mjs --worktrees --apply --base main   # opt-in: stale/old merged worktrees
node .agents/tools/agents-prune.mjs --restore <archive-id> --apply    # restore files + removed sessions
node .agents/tools/agents-prune.mjs --purge-archive --apply --force --older-than 90d
```

When running the template copy from the `agents-kit` repo itself (before installing), pass
`--project .` so the repo root is used instead of the tool's `template/` parent, e.g.
`node template/.agents/tools/agents-prune.mjs --project .` (same for `agents-leak-check.mjs` and
`context-usage.mjs`).

Key flags: `--dry-run` (default), `--apply`, `--state-only` (conflicts with `--worktrees`/`--reports`),
`--worktrees`, `--reports`, `--older-than <dur>` (default `30d`; `s,m,h,d,w`), `--max-checkpoint-size <size>`
(default `1MB`), `--project <dir>`, `--base <ref>` (default `origin/HEAD` → `origin/main` → `main`),
`--force`, `--restore <archive-id>`, `--purge-archive`, `--json`, `-h/--help`.

What it archives/prunes:

- **Checkpoints:** completed-agent `<id>.md` files (and orphan checkpoints older than cutoff) older
  than cutoff or larger than `--max-checkpoint-size` are copied into
  `.agents/state/archive/<UTC-timestamp>/` and atomically replaced by a compact stub with agent,
  final status, sessionID, archive path, sha256, original size and restore command. `orchestrator.md`
  is archived only when all agents are completed and it is older than cutoff. Active/pending/blocked/
  unknown agents are always kept.
- **Sessions:** only `status.json` entries with state `completed`/`lost` older than cutoff are removed;
  every other field/session is preserved verbatim and the rewrite is atomic. The original
  `status.json` is backed up in the archive manifest.
- **Reports (opt-in `--reports`):** old files under `.agents/reports/**` (excluding `README.md` and
  `logs/**`) are archived and replaced by a `<file>.archived` pointer stub.
- **Worktrees (opt-in `--worktrees`):** runs `git worktree prune` only when stale metadata candidates
  were planned, and removes old, clean, merged linked worktrees with `git worktree remove` (no `--force`);
  locked, dirty, unmerged, recent or main/current worktrees are kept and branch refs are never deleted.

Safety: a lock file `.agents/state/.prune.lock` is created exclusively on `--apply` and removed in
`finally` (stale after 15 min or dead same-host pid; break only with `--force`). Apply refuses with
exit `2` while any agent is `running`/`in_progress`/`blocked`/`pending`/unknown, any session state is
active-ish/recent, a live lock exists, `status.json` is malformed, or a restore target conflicts.
Active-ish records older than cutoff are reported `STALE` and still refuse unless `--force`; those
records are never removed and `--force` never bypasses a live lock, active files, dirty/unmerged
worktrees or the denylist. Memory, contracts, roster/subagent definitions, skills, tools, docs,
README/template files, `.agents/reports/logs/**` and git history/branches are never touched; symlinks
are skipped. Archives are kept forever unless explicitly purged with `--purge-archive --apply --force
--older-than <dur>`. Exit codes: `0` success/dry-run/clean/help; `1` usage/config error or partial
failure (manifest path printed); `2` safety refusal. A second dry-run after pruning reports zero
candidates. During `--restore`, sessions already present with an identical record are skipped;
conflicting sessions are refused unless `--force` is passed.

## Memory / self-learning

- `.agents/memory/project-profile.md` — shared project facts (stack, commands, structure, ports, non-secret test accounts, domain rules).
- `.agents/memory/<agent-id>.md` — append-only timestamped lessons (`- YYYY-MM-DD: lesson`).
- `npm run agents:learn -- <agent-id> "<lesson>"` validates the id against the roster, creates the file with a short header if missing, appends the bullet and prints the path.
- Resume briefs embed the last 20 lines / 2000 chars per file by default (lean); `agents:resume -- <id> --full` restores 40 lines / 4000 chars. `agents:plan` shows `Memory: .agents/memory (N files, project-profile present|missing)`.

## Public repo leak guard (`agents:leak-check`)

Use before pushing to a public repo or opening a PR (also when a public contributor commits): run `npm run agents:leak-check -- --range` (or `--staged` / `--all`). Never include private project names, client names, local home paths, secrets or internal file contents in public branches, commits or PR descriptions; the orchestrator verifies a clean scan before any public push/PR and reports findings to the owning agent. Setup does **not** install git hooks automatically — hooks are opt-in.

```bash
node .agents/tools/agents-leak-check.mjs                # default --staged scan (added lines + staged paths)
node .agents/tools/agents-leak-check.mjs --range        # merge-base(base,HEAD)..HEAD added lines + committed paths
node .agents/tools/agents-leak-check.mjs --range HEAD --base main
node .agents/tools/agents-leak-check.mjs --all          # tracked text files (skips binary and >1MB)
node .agents/tools/agents-leak-check.mjs --json         # { ok, mode, filesScanned, findings: [{rule,path,line,excerpt}], config? }
node .agents/tools/agents-leak-check.mjs --install-hooks  # opt-in pre-commit (--staged) + pre-push (--range)
```

Flags: `--staged` (default), `--range [<rev>]` (rev defaults to `HEAD`; accepts `A..B`), `--base <ref>` (range only; default resolution `origin/HEAD` → `origin/main` → `main`), `--all`, `--project <dir>` (default tool's repo root; must be a git repo), `--config <path>` (default `.agents/leak-guard.json`, optional), `--json`, `--install-hooks`, `-h/--help`. Modes are mutually exclusive; scan modes are rejected with `--install-hooks`.

Local config (`.agents/leak-guard.json`, git-ignored; example at `.agents/leak-guard.example.json`; the config path itself is forbidden in public diffs):

```json
{ "terms": ["private-term"], "patterns": ["internal-[0-9]+"], "allow": ["docs/public/**", "tests/fixtures/"] }
```

All keys are optional string arrays: `terms` are case-insensitive literals, `patterns` are case-insensitive RegExp (invalid regex exits 2), `allow` skips matching changed paths (simple globs `*`, `**`, `?` or path prefixes) and can override forbidden-file matches. Malformed config JSON/schema exits 2.

Built-in rules (always on, findings sorted deterministically by path/line/rule):
- `private-path` — absolute user home paths (macOS/Linux home directories, Windows user-profile directories).
- `secret-private-key` — `-----BEGIN … PRIVATE KEY-----` blocks.
- `secret-token` — GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), AWS `AKIA…` keys, Slack `xox[baprs]-…`, generic JWTs (`eyJ….eyJ…`), `Authorization: Bearer <token>`.
- `forbidden-file` — `.env` / `.env.*` EXCEPT `.env.example`, `.env.sample`, `.env.template`; `*.pem`, `*.key`, `*.p12`, `*.pfx`; `.agents/leak-guard.json`; `.agents/state/archive/**`; `.agents/state/.prune.lock`; `.agents/state/status.json`; `.agents/state/checkpoints/**` EXCEPT `README.md`/`_template.md`; `.agents/memory/*.md` EXCEPT `README.md`/`_template.md`.

Built-in secret/path findings are always redacted in reports, and `config-term`/`config-pattern` findings use fully redacted excerpts (`[redacted:config-term]` / `[redacted:config-pattern]`) so matched values are never printed. Exit codes: `0` clean; `1` findings; `2` usage/config/git error.

`--install-hooks` writes executable `.git/hooks/pre-commit` (`--staged`) and `.git/hooks/pre-push` (`--range`) that `cd` to the repo root and invoke the tool by its path relative to that repo (or an absolute path when the tool lives outside it) with an explicit `--project <repo-root>`; idempotent when the `# agents-kit leak-check` marker is present, refuses (exit 2) to overwrite foreign hooks. Hooks are optional and never installed by `agents:setup`. When running from the kit layout, pass `--project .` to scan the repo root rather than `template/`.

## Effort allocation

The orchestrator is the most capable/broadest agent: it keeps planning, decisions, contract edits, review and gates itself and delegates bounded slices, splitting subagent effort by task difficulty. Agent definitions may declare an optional `effort: "low" | "medium" | "high"` showing the suggested default in `agents:resume` briefs and `agents:plan` (the orchestrator may raise or lower it per task and records the chosen effort in each dispatch brief).

- **low** — read-only exploration/lookup, mechanical edits, formatting, rote renames; use a narrow brief with a strict output format.
- **medium** — bounded implementation/tests/docs slice against the frozen contract.
- **high** — ambiguous/cross-cutting design, security/correctness-critical work, tricky debugging, defect triage or integration review.
- Escalate when blocked/ambiguous/contradictory; drop to low for mechanical follow-up. If the harness lacks effort control, emulate it via scope, brief detail and checkpoint depth. Never assign high effort to trivial reads; never use low for contract/security decisions.

## Model metadata

**Standard policy: every subagent uses the orchestrator's model — dispatch every subagent with that same model, or leave `model` unset so it inherits the orchestrator's model. Subagents differ only by `effort` (low/medium/high), which is the differentiation lever.** `model` metadata exists only for an explicit, deliberate override if ever truly needed. Optional `SubagentDefinition.model` is advisory documentation for dispatch: the engine validates only that it is a non-empty string when set and shows it in `agents:plan` / `agents:resume` (`Model: unset — inherits orchestrator model` when omitted); it never changes runtime dispatch behavior — the harness must pass the actual model. If a deliberate override is chosen, record it and the rationale in the dispatch brief.

## Token & context optimization

- Delegate broad reads/searches to `explore` helpers and request exact `file:line` plus short excerpts/conclusions; keep searches out of the main context.
- Use narrow briefs with only the needed contract section, ownership boundaries, inputs and gates; don't paste whole files or logs into prompts/briefs.
- Shorter resume briefs are the default: memory excerpts are capped at 20 lines / 2000 chars per file; use `agents:resume -- <id> --full` only when the 40 lines / 4000 chars tail is truly needed (disk files remain authoritative).
- Cap shell output (`head`/`tail`), use targeted reads (`rg`, `read` offset/limit), batch independent tool calls, and avoid re-reading unchanged files or re-running unchanged gates.
- Keep checkpoints as external memory: paths, exact commands, pass/fail + hashes/short excerpts — never paste raw logs, large diffs or whole files; return terse final replies (≤ 15 lines) with full evidence on disk.
- Prune old completed state between waves (`npm run agents:prune -- --apply`); inspect prompt assets offline with `npm run agents:context -- --assets` (warns when contract > 40KB, checkpoint > 20KB, memory > 8KB, report > 50KB, status > 32KB; archive totals reported separately).
- Check `agents:context` at task start, wave boundaries and before big reads/long gates (not every step). **Primary warning rule: `>= 40%` of `window.limit` for every model size — never a fixed token count** (e.g. 1M window warns at 400k, 512k at 204.8k, 256k at 102.4k). The `<= 20k` headroom-to-compaction check is only an additional late safety net, never a replacement. When warned (or when the orchestrator decides context is expensive), update the checkpoint and split/handoff remaining work; compact only at planned wave boundaries — not mid-task after loading big outputs.

## OpenCode skill & harness agents

- Skill: `.opencode/skills/agents-123/SKILL.md` — send `123` or mention `@agents-123` in the main session to load it and act as orchestrator for the whole session; it also tells OpenCode when/how to install the kit and run the plan/resume/learn workflow.
- Harness agents: `.opencode/agents/hr.md` (agent recruiter, least-privilege specialist creation), `research.md` (read-only web research), `fetch.md` (read-only explicit URL fetching). `research`/`fetch` are harness-only, not roster entries.
- Verify discovery from the target repo root: `opencode api get /api/agent -H "x-opencode-directory: $(pwd)"`.

## How it relates to an existing project

This kit is extracted from the orchestration framework in an existing production
repo (`.agents/subagents/**`, `.agents/tools/**`, `.agents/memory/**`,
`.opencode/agents/**`, `.opencode/skills/**`). That repo keeps the same engine
with its own `project.ts` and `.agents/templates/starter/**` as the template
source; `setup.mjs` detects its layout automatically (`../templates/starter`
in-repo, `../template` in the kit). Project-specific content (roster, stack
details, demo accounts, domain rules) is not part of the generic starter — only
the engine, sanitized harness agents, and generic guides.
