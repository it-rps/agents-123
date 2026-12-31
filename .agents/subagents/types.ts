/**
 * Shared types for the portable `.agents` subagent orchestration layer.
 *
 * The engine is project-agnostic: the roster, waves and paths live in
 * `project.ts` (via `defineProject`), while ownership, dependencies and
 * verification gates are checked by `.agents/subagents/orchestrator.ts`.
 */

export type SubagentId = string;

export type AgentId = "orchestrator" | string;

export type AgentStatus = "pending" | "running" | "completed" | "blocked";

/** Operational state and child-run handles for one roster subagent. */
export type AgentSessionState = "active" | "quota_blocked" | "completed" | "lost";

/**
 * Persisted handles and checkpoint for one roster subagent. OpenCode uses
 * `sessionID` (also used for the Codex child ID, the ZCode agent ID, and the Claude Code agent ID); Hermes uses its `subagentID`. All fields stay optional so older
 * hand-written records in `.agents/state/status.json` remain valid.
 */
export interface AgentSessionRecord {
  readonly sessionID?: string;
  readonly subagentID?: string;
  readonly state?: AgentSessionState;
  readonly checkpoint?: string;
  readonly updatedAt?: string;
  readonly note?: string;
}

/** Directory (relative to repo root) holding one checkpoint file per subagent. */
export const CHECKPOINT_DIR = ".agents/state/checkpoints";

/** Directory (relative to repo root) holding per-agent timeless lessons. */
export const MEMORY_DIR = ".agents/memory";

/** Conventional checkpoint path for a subagent: `.agents/state/checkpoints/<id>.md`. */
export function checkpointFileFor(id: string): string {
  return `${CHECKPOINT_DIR}/${id}.md`;
}

/** Conventional memory file for a subagent: `.agents/memory/<id>.md`. */
export function memoryFileFor(id: string): string {
  return `${MEMORY_DIR}/${id}.md`;
}

/** Shared cross-agent project profile inside the memory directory. */
export const PROJECT_PROFILE_FILE = `${MEMORY_DIR}/project-profile.md`;

/** Helper-spawning + compact-context policy injected into every subagent brief. */
export const HELPER_POLICY = [
  'Any subagent (roster specialist or lead writer) MAY spawn bounded helpers via subagent ("explore" for read-only audits, "general" for edits) when it keeps the parent context lean; helpers MUST NOT spawn further subagents.',
  'Every helper brief states narrow scope (read vs edit paths), exact deliverable, report format, do-not-touch paths, and "no subagents". Helper edits extend the parent\'s exclusive ownership with no overlap; never two helpers on one file concurrently; the parent integrates, verifies and records helper sessionIDs/notes in its checkpoint/report. Skip helpers for one-line edits.',
  'Read budget: no cat/sed/ls -R/grep -R or whole large files; use targeted rg + read offset/limit (<= 200 lines/read), cap command output, batch independent calls, stop reading once you can act. If a task needs > ~3 broad reads or a multi-file audit, delegate to a helper first; write comments only for non-obvious intent.',
  'Compactness: full evidence goes to the checkpoint, replies stay terse (<= 15 lines); checkpoint before long gates and at context thresholds (>= 40% of window.limit for every model size or <= 20k headroom; never a fixed token count). At >= 40% checkpoint and split/handoff; never allow repeated compactions in one task.',
] as const;

/** Hermes child runs are leaf tasks in this adapter; only the parent dispatches. */
export const HERMES_HELPER_POLICY = [
  'Do not spawn descendants from this Hermes child; delegate_task may be disabled for leaf children and this workflow keeps dispatch ownership with the top-level orchestrator.',
  'If the assignment is too broad, checkpoint completed work and report a narrow split proposal to the orchestrator; do not widen ownership or start another child.',
] as const;

/** ZCode subagents cannot dispatch in this workflow; only the parent dispatches and follows up. */
export const ZCODE_HELPER_POLICY = [
  'Do not spawn descendants from this ZCode subagent: subagents cannot dispatch in this workflow and dispatch ownership stays with the top-level orchestrator.',
  'If the assignment is too broad, checkpoint completed work and report a narrow split proposal to the orchestrator; do not widen ownership or start another subagent.',
] as const;

/** Claude Code roster subagents are leaves in this workflow; only the parent dispatches and follows up. */
export const CLAUDE_HELPER_POLICY = [
  'Do not spawn descendants from this Claude Code subagent: keep dispatch ownership with the top-level orchestrator even though the Agent tool technically permits nesting.',
  'If the assignment is too broad, checkpoint completed work and report a narrow split proposal to the orchestrator; do not widen ownership or start another subagent.',
] as const;

export function isAgentSessionState(value: unknown): value is AgentSessionState {
  return (
    value === "active" ||
    value === "quota_blocked" ||
    value === "completed" ||
    value === "lost"
  );
}

/** Suggested reasoning effort for a subagent's tasks (orchestrator may adjust per task). */
export type EffortLevel = "low" | "medium" | "high";

export const EFFORT_LEVELS: readonly EffortLevel[] = ["low", "medium", "high"];

/** Dispatch wave number. Lower waves run first; gaps are allowed. */
export type Wave = number;

export interface SubagentDefinition {
  readonly id: SubagentId;
  readonly name: string;
  readonly wave: Wave;
  /** Suggested effort level; omitted means the orchestrator chooses by task difficulty. */
  readonly effort?: EffortLevel;
  /**
   * Advisory model metadata for dispatch. Standard policy: every subagent uses
   * the orchestrator's model, so leave this unset to inherit it; vary only
   * `effort` by task difficulty. Set this only for an explicit, deliberate
   * override. The engine only documents it; the harness must pass the actual
   * model. Omitted inherits the orchestrator model.
   */
  readonly model?: string;
  readonly summary: string;
  /** Glob-like paths this agent is the ONLY writer of. */
  readonly owns: readonly string[];
  /** Paths the agent must never modify. */
  readonly mustNotTouch: readonly string[];
  /** Hard prerequisites that must be completed before dispatch (strictly earlier wave). */
  readonly dependsOn: readonly AgentId[];
  /** Same-wave interface dependencies implemented against the frozen contract. */
  readonly contractDependsOn: readonly AgentId[];
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly verification: readonly string[];
  readonly handoff: string;
}

export interface WavePlan {
  readonly wave: Wave;
  readonly title: string;
  readonly goal: string;
  readonly agents: readonly SubagentId[];
  readonly exitGate: string;
}

export interface OrchestratorDefinition {
  readonly id: "orchestrator";
  readonly name: string;
  readonly mission: string;
  readonly principles: readonly string[];
  readonly roster: readonly SubagentDefinition[];
  readonly waves: readonly WavePlan[];
  readonly integrationGates: readonly string[];
  readonly escalationRules: readonly string[];
}

/** Project-specific configuration consumed by the generic engine. */
export interface ProjectConfig {
  /** Human-readable project name used in plan/resume headers. */
  readonly name: string;
  readonly orchestrator: OrchestratorDefinition;
  /** Path (relative to the repo root) of the normative contract document. */
  readonly contractFile: string;
  /** Path (relative to the repo root) of the orchestration state JSON. */
  readonly stateFile: string;
}

export interface OrchestrationState {
  readonly updatedAt: string;
  readonly agents: Readonly<Record<SubagentId, AgentStatus>>;
  /** Optional so state files written before session tracking still parse. */
  readonly sessions?: Readonly<Record<SubagentId, AgentSessionRecord>>;
}

export function defineSubagent<const T extends SubagentDefinition>(
  definition: T,
): T {
  return definition;
}

export function defineProject<const T extends ProjectConfig>(project: T): T {
  return project;
}
