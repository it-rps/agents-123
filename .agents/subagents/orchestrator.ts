import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { project } from "./project";
import {
  CHECKPOINT_DIR,
  EFFORT_LEVELS,
  CLAUDE_HELPER_POLICY,
  HELPER_POLICY,
  HERMES_HELPER_POLICY,
  ZCODE_HELPER_POLICY,
  MEMORY_DIR,
  PROJECT_PROFILE_FILE,
  checkpointFileFor,
  isAgentSessionState,
  memoryFileFor,
  type AgentId,
  type AgentSessionRecord,
  type AgentStatus,
  type OrchestrationState,
  type SubagentDefinition,
  type SubagentId,
  type Wave,
  type WavePlan,
} from "./types";

export { CHECKPOINT_DIR, checkpointFileFor };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");
export const CONTRACT_FILE = project.contractFile;
export const STATE_FILE = project.stateFile;

const ROSTER: readonly SubagentDefinition[] = project.orchestrator.roster;
const WAVES: readonly WavePlan[] = project.orchestrator.waves;

const MEMORY_LEAN_MAX_LINES = 20;
const MEMORY_LEAN_MAX_CHARS = 2000;
const MEMORY_FULL_MAX_LINES = 40;
const MEMORY_FULL_MAX_CHARS = 4000;
type Harness = "opencode" | "hermes" | "codex" | "zcode" | "claude";

const USAGE = `Usage: tsx .agents/subagents/orchestrator.ts [--resume [agentId] | --spawn <agentId>] [--harness opencode|hermes|codex|zcode|claude] [--full]

Commands:
  (no args)             Validate roster + print plan, waves, ownership map, status
  --resume [agentId]    Cold-start brief(s) with checkpoint + memory excerpts
                        (lean default caps: ${MEMORY_LEAN_MAX_LINES} lines / ${MEMORY_LEAN_MAX_CHARS} chars per memory file)
  --spawn <agentId>     Read-only pre-spawn gate: validate roster + dependencies + state,
                        then print SPAWN OK + the ready brief (SPAWN BLOCKED exits 1)
  --harness <name>      Dispatch instructions for opencode (default), hermes, codex, zcode, or claude
  --full                With --resume/--spawn: use full memory caps (${MEMORY_FULL_MAX_LINES} lines / ${MEMORY_FULL_MAX_CHARS} chars)
  -h, --help            Show this help

--spawn is deterministic and script-only: run it before every roster subagent spawn.
With the default OpenCode harness, SPAWN OK means spawn immediately via subagent().
With --harness hermes, use delegate_task with the complete printed brief in context.
With --harness codex, use Codex native spawn_agent with the complete printed brief.
With --harness zcode, use the ZCode Agent tool with the complete printed brief; follow up with SendMessage.
With --harness claude, use Claude Code's Agent tool with the complete printed brief; follow up with SendMessage.
Never delegate or repeat the readiness check, and never do the work yourself.
Non-zero SPAWN BLOCKED means do not spawn; inspect the stored child/session handle,
then resume or steer it using the selected harness before starting duplicate work.
Memory excerpts are lean by default to save tokens; disk files stay authoritative.
Use --full only when an agent needs the longer memory tail. Token discipline:
never use cat/sed/ls -R/grep -R or whole-file reads; prefer targeted rg + read
offset/limit (<= 200 lines), cap long command output, batch independent calls,
write comments only for non-obvious intent, keep checkpoints terse, compact only
at planned wave boundaries, and prune old completed state with agents:prune --apply.
Context threshold: warn at >= 40% of window.limit for every model size (e.g.
400k on 1M, 204.8k on 512k, 102.4k on 256k); the <= 20k headroom guard is only
a late safety net. Never use a fixed token threshold instead of the percentage.`;

export function getSubagent(id: SubagentId): SubagentDefinition {
  const found = ROSTER.find((agent) => agent.id === id);
  if (!found) throw new Error(`Unknown subagent: ${id}`);
  return found;
}

export function getWave(wave: Wave): WavePlan {
  const found = WAVES.find((plan) => plan.wave === wave);
  if (!found) throw new Error(`Unknown wave: ${wave}`);
  return found;
}

export function getAgentsInWave(wave: Wave): readonly SubagentDefinition[] {
  return ROSTER.filter((agent) => agent.wave === wave);
}

export function normalizeOwnershipPattern(pattern: string): string {
  return pattern.replace(/\/\*\*$/, "").replace(/\/$/, "");
}

export function patternsOverlap(a: string, b: string): boolean {
  const left = normalizeOwnershipPattern(a);
  const right = normalizeOwnershipPattern(b);
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/** Returns human-readable issues; an empty array means the roster is valid. */
export function validateRoster(
  roster: readonly SubagentDefinition[] = ROSTER,
  waves: readonly WavePlan[] = WAVES,
): string[] {
  const issues: string[] = [];
  const ids = new Set<SubagentId>();
  const byId = new Map<SubagentId, SubagentDefinition>();

  for (const agent of roster) {
    if (ids.has(agent.id)) issues.push(`Duplicate subagent id: ${agent.id}`);
    ids.add(agent.id);
    byId.set(agent.id, agent);
    if (agent.owns.length === 0) issues.push(`${agent.id}: owns must not be empty`);
    if (agent.outputs.length === 0) issues.push(`${agent.id}: outputs must not be empty`);
    if (agent.verification.length === 0) issues.push(`${agent.id}: verification must not be empty`);
    if (agent.handoff.trim().length === 0) issues.push(`${agent.id}: handoff must not be empty`);
    if (agent.effort !== undefined && !EFFORT_LEVELS.includes(agent.effort)) {
      issues.push(
        `${agent.id}: invalid effort "${String(agent.effort)}" (expected one of ${EFFORT_LEVELS.join(", ")})`,
      );
    }
    if (agent.model !== undefined) {
      if (typeof agent.model !== "string" || agent.model.trim().length === 0) {
        issues.push(`${agent.id}: model must be a non-empty string when set`);
      }
    }
  }

  for (const agent of roster) {
    for (const depId of agent.dependsOn) {
      const dep = byId.get(depId as SubagentId);
      if (!dep) {
        if (depId !== "orchestrator") issues.push(`${agent.id}: unknown dependency ${depId}`);
        continue;
      }
      if (depId === agent.id) issues.push(`${agent.id}: cannot depend on itself`);
      if (dep.wave >= agent.wave) {
        issues.push(`${agent.id}: hard dependency ${depId} must be in an earlier wave`);
      }
    }
    for (const depId of agent.contractDependsOn) {
      const dep = byId.get(depId as SubagentId);
      if (!dep) {
        issues.push(`${agent.id}: unknown contract dependency ${depId}`);
        continue;
      }
      if (depId === agent.id) issues.push(`${agent.id}: cannot contract-depend on itself`);
      if (dep.wave !== agent.wave) {
        issues.push(`${agent.id}: contract dependency ${depId} must share the same wave`);
      }
    }
  }

  for (let i = 0; i < roster.length; i += 1) {
    for (let j = i + 1; j < roster.length; j += 1) {
      const first = roster[i];
      const second = roster[j];
      if (!first || !second) continue;
      for (const firstPattern of first.owns) {
        for (const secondPattern of second.owns) {
          if (patternsOverlap(firstPattern, secondPattern)) {
            issues.push(
              `Ownership overlap: ${first.id} (${firstPattern}) <-> ${second.id} (${secondPattern})`,
            );
          }
        }
      }
    }
  }

  const planned = new Map<SubagentId, Wave>();
  for (const plan of waves) {
    for (const agentId of plan.agents) {
      if (planned.has(agentId)) issues.push(`Agent ${agentId} is planned in more than one wave`);
      planned.set(agentId, plan.wave);
      const agent = byId.get(agentId);
      if (!agent) issues.push(`Wave ${plan.wave} references unknown agent ${agentId}`);
      else if (agent.wave !== plan.wave) {
        issues.push(`Wave plan mismatch for ${agentId}: plan ${plan.wave}, definition ${agent.wave}`);
      }
    }
  }
  for (const agent of roster) {
    if (!planned.has(agent.id)) issues.push(`${agent.id} is not assigned to a wave plan`);
  }

  return issues;
}

export function defaultState(): OrchestrationState {
  const agents = Object.fromEntries(
    ROSTER.map((agent) => [agent.id, "pending" satisfies AgentStatus]),
  ) as Record<SubagentId, AgentStatus>;
  return { updatedAt: new Date(0).toISOString(), agents, sessions: {} };
}

/** Shallowly validate one `sessions.<id>` entry; returns undefined if invalid. */
function parseSessionRecord(value: unknown): AgentSessionRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const { sessionID, subagentID, state, checkpoint, updatedAt, note } = raw;
  if (sessionID !== undefined && typeof sessionID !== "string") return undefined;
  if (subagentID !== undefined && typeof subagentID !== "string") return undefined;
  if (state !== undefined && !isAgentSessionState(state)) return undefined;
  if (checkpoint !== undefined && typeof checkpoint !== "string") return undefined;
  if (updatedAt !== undefined && typeof updatedAt !== "string") return undefined;
  if (note !== undefined && typeof note !== "string") return undefined;

  const record: {
    sessionID?: string;
    subagentID?: string;
    state?: AgentSessionRecord["state"];
    checkpoint?: string;
    updatedAt?: string;
    note?: string;
  } = {};
  if (sessionID !== undefined) record.sessionID = sessionID;
  if (subagentID !== undefined) record.subagentID = subagentID;
  if (state !== undefined) record.state = state;
  if (checkpoint !== undefined) record.checkpoint = checkpoint;
  if (updatedAt !== undefined) record.updatedAt = updatedAt;
  if (note !== undefined) record.note = note;
  return Object.keys(record).length > 0 ? record : undefined;
}

export function loadState(root: string = REPO_ROOT): OrchestrationState {
  const statePath = path.join(root, project.stateFile);
  const base = defaultState();
  if (!fs.existsSync(statePath)) return base;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<OrchestrationState>;
    const agents = { ...base.agents };
    for (const agent of ROSTER) {
      const value = parsed.agents?.[agent.id];
      if (value === "pending" || value === "running" || value === "completed" || value === "blocked") {
        agents[agent.id] = value;
      }
    }
    const sessions: Record<SubagentId, AgentSessionRecord> = {};
    const rawSessions: unknown = parsed.sessions;
    if (typeof rawSessions === "object" && rawSessions !== null && !Array.isArray(rawSessions)) {
      const entries = rawSessions as Record<string, unknown>;
      for (const agent of ROSTER) {
        const record = parseSessionRecord(entries[agent.id]);
        if (record) sessions[agent.id] = record;
      }
    }
    return { updatedAt: parsed.updatedAt ?? base.updatedAt, agents, sessions };
  } catch {
    return base;
  }
}

/** Subagents that are ready to dispatch given the set of completed agent ids. */
export function runnableSubagents(
  completed: ReadonlySet<AgentId>,
): readonly SubagentDefinition[] {
  return ROSTER.filter(
    (agent) =>
      !completed.has(agent.id) &&
      agent.dependsOn.every((dep) => completed.has(dep)),
  );
}

/**
 * Deterministic pre-spawn gate for one roster agent. Empty array means the
 * orchestrator state allows a fresh spawn right now; any entry blocks it.
 */
export function spawnIssues(
  agent: SubagentDefinition,
  state: OrchestrationState,
  harness: Harness = "opencode",
): string[] {
  const issues: string[] = [];
  const status = state.agents[agent.id] ?? "pending";
  const session = state.sessions?.[agent.id];
  const handleHint = harness === "hermes"
    ? session?.subagentID ? ` (subagent_id ${session.subagentID})` : ""
    : session?.sessionID
      ? ` (${harness === "codex" || harness === "zcode" || harness === "claude" ? "agent_id" : "sessionID"} ${session.sessionID})`
      : "";
  const resumeGuidance = harness === "hermes"
    ? "inspect delegate_task(action=\"list\"), then steer a running child or continue a finished/resumable child instead of duplicating it"
    : harness === "codex"
      ? "inspect the stored child with list_agents, then use send_message or followup_task instead of duplicating it"
      : harness === "zcode"
        ? "continue the stored subagent with SendMessage(to: <agent_id>) instead of spawning a new one; a new Agent call starts fresh"
        : harness === "claude"
          ? "continue the stored subagent with SendMessage(to: <agent_id>, message: <follow-up>) instead of spawning a new one; a new Agent call starts fresh"
          : "resume the stored session via subagent({ sessionID }) instead of spawning a new one";

  if (status === "completed") {
    issues.push(
      `${agent.id} is already completed${handleHint} — do not spawn again; reset status to pending only for explicitly new work`,
    );
  } else if (status === "running") {
    issues.push(`${agent.id} is already running${handleHint} — ${resumeGuidance}`);
  } else if (status === "blocked") {
    issues.push(
      `${agent.id} is blocked${handleHint} — ${resumeGuidance}, or reset status to pending before spawning`,
    );
  } else if (session?.state === "active" || session?.state === "quota_blocked") {
    issues.push(
      `${agent.id} has a stored child in state ${session.state}${handleHint} — ${resumeGuidance}`,
    );
  }

  for (const dep of agent.dependsOn) {
    if (dep === "orchestrator") continue;
    const depStatus = state.agents[dep] ?? "pending";
    if (depStatus !== "completed") {
      issues.push(
        `dependency ${dep} is ${depStatus} (must be completed before spawning ${agent.id})`,
      );
    }
  }
  return issues;
}

/** Read the tail of a memory file (line- and char-capped), or null if absent. */
function readMemoryExcerpt(
  root: string,
  relativePath: string,
  caps: { readonly maxLines: number; readonly maxChars: number } = {
    maxLines: MEMORY_LEAN_MAX_LINES,
    maxChars: MEMORY_LEAN_MAX_CHARS,
  },
): string | null {
  const fullPath = path.join(root, relativePath);
  if (!fs.existsSync(fullPath)) return null;
  try {
    const raw = fs.readFileSync(fullPath, "utf8").replace(/\r\n/g, "\n").trimEnd();
    const lineClipped = raw.split("\n").slice(-caps.maxLines).join("\n");
    const clipped =
      lineClipped.length > caps.maxChars
        ? lineClipped.slice(-caps.maxChars)
        : lineClipped;
    const trimmed = clipped.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function renderMemoryStats(root: string = REPO_ROOT): string {
  const dir = path.join(root, MEMORY_DIR);
  const profilePresent = fs.existsSync(path.join(root, PROJECT_PROFILE_FILE));
  let count = 0;
  if (fs.existsSync(dir)) {
    count = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".md") && name !== "README.md" && name !== "_template.md")
      .length;
  }
  return `${MEMORY_DIR} (${count} file${count === 1 ? "" : "s"}, project-profile ${
    profilePresent ? "present" : "missing"
  })`;
}

export function renderPlan(state: OrchestrationState = loadState()): string {
  const statusIcon: Record<AgentStatus, string> = {
    pending: "[ ]",
    running: "[~]",
    completed: "[x]",
    blocked: "[!]",
  };
  const lines: string[] = [];
  lines.push(`${project.name} — ${project.orchestrator.name}`);
  lines.push(`Contract: ${project.contractFile}`);
  lines.push(`State:    ${project.stateFile} (updated ${state.updatedAt})`);
  lines.push(`Memory:   ${renderMemoryStats()}`);
  lines.push("");

  for (const plan of WAVES) {
    lines.push(`Wave ${plan.wave} — ${plan.title}`);
    lines.push(`  Goal: ${plan.goal}`);
    for (const agent of getAgentsInWave(plan.wave)) {
      lines.push(`  ${statusIcon[state.agents[agent.id] ?? "pending"]} ${agent.id} — ${agent.name}`);
      lines.push(`      owns: ${agent.owns.join(", ")}`);
      const hard = agent.dependsOn.length > 0 ? agent.dependsOn.join(", ") : "none";
      const contract =
        agent.contractDependsOn.length > 0 ? agent.contractDependsOn.join(", ") : "none";
      lines.push(`      depends on: ${hard} | contract: ${contract}`);
      lines.push(
        `      effort: ${agent.effort ?? "unset (orchestrator chooses low/medium/high by task difficulty)"} — differentiation lever`,
      );
      lines.push(
        `      model: ${agent.model ?? "unset — inherits orchestrator model"} (standard: same model as orchestrator; only effort varies)`,
      );
      const session = state.sessions?.[agent.id];
      const sessionID = session?.sessionID ?? "-";
      const subagentID = session?.subagentID ?? "-";
      const sessionState = session?.state ? ` [${session.state}]` : "";
      const checkpoint = session?.checkpoint ?? checkpointFileFor(agent.id);
      lines.push(`      memory: sessionID ${sessionID}${sessionState} | Hermes subagent_id ${subagentID} | checkpoint ${checkpoint}`);
    }
    lines.push(`  Exit gate: ${plan.exitGate}`);
    lines.push("");
  }

  lines.push("Integration gates:");
  for (const gate of project.orchestrator.integrationGates) lines.push(`  - ${gate}`);
  lines.push("");
  lines.push("Escalation rules:");
  for (const rule of project.orchestrator.escalationRules) lines.push(`  - ${rule}`);
  lines.push("");
  lines.push("Ownership map:");
  for (const agent of ROSTER) {
    for (const owned of agent.owns) lines.push(`  ${owned}  ->  ${agent.id}`);
  }
  return lines.join("\n");
}

/** OpenCode agent id to pass to subagent() for a roster agent. */
export function dispatchAgentId(agent: SubagentDefinition): string {
  const profile = path.join(REPO_ROOT, ".opencode", "agents", `${agent.id}.md`);
  return agent.id === "hr" || fs.existsSync(profile) ? agent.id : "general";
}

/** ZCode `subagent_type` to pass to the Agent tool: a `.zcode/agents/<id>.md` profile or the built-in general-purpose. */
export function zcodeDispatchType(agent: SubagentDefinition): string {
  const profile = path.join(REPO_ROOT, ".zcode", "agents", `${agent.id}.md`);
  return fs.existsSync(profile) ? agent.id : "general-purpose";
}

/** Claude Code `subagent_type` to pass to the Agent tool: a `.claude/agents/<id>.md` profile or the built-in general-purpose. */
export function claudeDispatchType(agent: SubagentDefinition): string {
  const profile = path.join(REPO_ROOT, ".claude", "agents", `${agent.id}.md`);
  return fs.existsSync(profile) ? agent.id : "general-purpose";
}

function renderAgentBrief(
  agent: SubagentDefinition,
  state: OrchestrationState,
  options: { readonly full?: boolean; readonly harness?: Harness } = {},
): string {
  const full = options.full === true;
  const harness = options.harness ?? "opencode";
  const memoryCaps = full
    ? { maxLines: MEMORY_FULL_MAX_LINES, maxChars: MEMORY_FULL_MAX_CHARS }
    : { maxLines: MEMORY_LEAN_MAX_LINES, maxChars: MEMORY_LEAN_MAX_CHARS };
  const session = state.sessions?.[agent.id];
  const status = state.agents[agent.id] ?? "pending";
  const checkpoint = session?.checkpoint ?? checkpointFileFor(agent.id);
  const sessionID = session?.sessionID;
  const subagentID = session?.subagentID;
  const sessionState = session?.state ? ` [${session.state}]` : "";
  const sessionLine = harness === "hermes"
    ? subagentID ? `${subagentID}${sessionState}` : `none recorded${sessionState}`
    : sessionID ? `${sessionID}${sessionState}` : `none recorded${sessionState}`;

  const lines: string[] = [];
  lines.push(`=== Resume brief: ${agent.id} ===`);
  lines.push(
    `Role:           You are the ${agent.name} (${agent.id}) roster subagent for ${project.name}. Execute only this scope, follow the hard rules below, and reply terse (<= 15 lines).`,
  );
  lines.push(`Agent:          ${agent.name} (${agent.id})`);
  lines.push(`Wave:           ${agent.wave}`);
  lines.push(`Status:         ${status}`);
  lines.push(
    `Effort:         ${
      agent.effort
        ? `${agent.effort} — suggested; orchestrator may raise/lower low|medium|high by task difficulty`
        : "unset — orchestrator chooses low/medium/high by task difficulty"
    }`,
  );
  lines.push(
    `Model:          ${
      harness === "hermes"
        ? `${agent.model ?? "unset"} — advisory only; Hermes uses its configured delegation route`
        : harness === "zcode"
          ? `${agent.model ?? "unset"} — advisory only; the ZCode Agent tool has no model parameter, so effort is carried in this brief`
          : harness === "claude"
            ? `${agent.model ?? "unset"} — advisory only; the Claude Code Agent tool defaults to the orchestrator model; omit model unless deliberately overriding`
            : agent.model
              ? `${agent.model} — explicit override (standard: use the orchestrator's model for all subagents)`
              : "unset — inherits orchestrator model (standard: every subagent shares the orchestrator model; effort is the differentiation lever)"
    }`,
  );
  lines.push(harness === "hermes"
    ? `Stored Hermes subagent_id: ${sessionLine}`
    : harness === "codex" ? `Stored Codex agent_id: ${sessionLine}`
    : harness === "zcode" ? `Stored ZCode agent_id: ${sessionLine}`
    : harness === "claude" ? `Stored Claude agent_id: ${sessionLine}` : `Stored session: ${sessionLine}`);
  lines.push(`Checkpoint:     ${checkpoint}`);
  if (session?.updatedAt) lines.push(`Session update: ${session.updatedAt}`);
  if (session?.note) lines.push(`Session note:   ${session.note}`);
  lines.push(`Summary:        ${agent.summary}`);
  lines.push(`Owns:           ${agent.owns.join(", ")}`);
  lines.push(`Must not touch: ${agent.mustNotTouch.join(", ")}`);
  const hardDeps = agent.dependsOn.length > 0 ? agent.dependsOn.join(", ") : "none";
  const contractDeps =
    agent.contractDependsOn.length > 0 ? agent.contractDependsOn.join(", ") : "none";
  lines.push(`Depends on:     ${hardDeps}`);
  lines.push(`Contract deps:  ${contractDeps}`);
  lines.push(`Inputs:         ${agent.inputs.join(", ")}`);
  lines.push(`Outputs:        ${agent.outputs.join(", ")}`);
  lines.push("Verification:");
  for (const command of agent.verification) lines.push(`  - ${command}`);
  lines.push(`Handoff:        ${agent.handoff}`);

  const projectProfile = readMemoryExcerpt(REPO_ROOT, PROJECT_PROFILE_FILE, memoryCaps);
  const agentMemoryPath = memoryFileFor(agent.id);
  const agentMemory = readMemoryExcerpt(REPO_ROOT, agentMemoryPath, memoryCaps);
  lines.push("");
  lines.push(
    `Memory (self-learning excerpts — timeless lessons; disk is authoritative; ${
      full ? "full" : "lean"
    } caps ${memoryCaps.maxLines} lines / ${memoryCaps.maxChars} chars; use --full for ${MEMORY_FULL_MAX_LINES}/${MEMORY_FULL_MAX_CHARS}):`,
  );
  if (projectProfile) {
    lines.push(`  Project profile (${PROJECT_PROFILE_FILE}):`);
    for (const line of projectProfile.split("\n")) lines.push(`    | ${line}`);
  } else {
    lines.push(`  Project profile: none yet (${PROJECT_PROFILE_FILE})`);
  }
  if (agentMemory) {
    lines.push(`  Agent memory (${agentMemoryPath}):`);
    for (const line of agentMemory.split("\n")) lines.push(`    | ${line}`);
  } else {
    lines.push(`  Agent memory: none yet (${agentMemoryPath})`);
  }

  lines.push("");
  lines.push("Resume instructions:");
  if (harness === "hermes") {
    if (subagentID) {
      lines.push(`  a. Existing child: inspect delegate_task(action="list") for ${subagentID}; steer it if running or continue it if finished/resumable. Do not duplicate its ownership with a fresh child.`);
    } else {
      lines.push(`  a. No Hermes subagent_id is stored for ${agent.id}; check delegate_task(action="list") for an existing child before deciding whether a fresh gated dispatch is needed.`);
    }
    lines.push(
      `  b. New child context: Hermes children start fresh. Include this complete brief, the explicit user task, the relevant contract section, and any needed evidence in delegate_task's context; do not rely on parent history.`,
    );
    lines.push(
      `  c. Read AGENTS.md, only the needed section of ${project.contractFile}, your definition .agents/subagents/${agent.id}.ts, ${project.stateFile}, checkpoint ${checkpoint}, and memory ${agentMemoryPath}; use targeted search_files + read_file with offset/limit (<= 200 lines per read), never whole large files; inspect existing files before editing. If no owner/capability fits, report the gap to the orchestrator; never edit roster/config yourself.`,
    );
    lines.push(`  d. Continue from the checkpoint's Next steps and update ${checkpoint} after milestones, before long gates, and when blocked.`);
    lines.push(`  e. Before acting after a restart/compaction, re-read ${project.stateFile} and ${checkpoint}; disk state is authoritative.`);
    lines.push("  f. Hermes helper policy (applies to this child):");
    for (const policyLine of HERMES_HELPER_POLICY) lines.push(`     - ${policyLine}`);
    lines.push(
      `  g. Write full evidence and next steps to your checkpoint; return a terse final reply (files, gates, deviations, blockers <= 15 lines). Record durable lessons with \`npm run agents:learn -- ${agent.id} "<lesson>"\` only when appropriate; no secrets.`,
    );
    lines.push(
      `  h. At >= 40% of window.limit, checkpoint immediately and report a split/handoff to the orchestrator instead of delegating further. Run \`npm run agents:context\` only where the project environment supports it.`,
    );
    lines.push(
      "  i. Token discipline: use search_files + read_file, cap terminal output, avoid repeated reads, and put concise evidence in checkpoints rather than large prompts/logs.",
    );
    lines.push(
      "  j. Do not spawn another child. If the assigned scope exceeds this roster slice, finish safe bounded work, checkpoint, and return a specific split proposal to the orchestrator.",
    );
    lines.push(
      "  k. Protected instruction files (Hermes): writing agent-instruction files such as AGENTS.md needs a one-operation user approval per patch call (not bypassed by auto-approve or --yolo). Batch such edits into the fewest patch calls, wait for each tool result before the next, and stop if denied — never retry via terminal/execute_code. On a denial, save the ready-to-apply snippets in your checkpoint and report BLOCKED.",
    );
    return lines.join("\n");
  }
  if (harness === "zcode") {
    const agentType = zcodeDispatchType(agent);
    lines.push(sessionID
      ? `  a. Existing ZCode subagent: continue ${sessionID} with SendMessage(to: "${sessionID}", message: "<follow-up>") — it keeps its context. Do not duplicate its ownership with a new Agent call.`
      : `  a. No ZCode agent ID is stored for ${agent.id}; ZCode has no built-in subagent listing, so rely on ${project.stateFile} and the orchestrator checkpoint before deciding whether a fresh gated dispatch is needed.`);
    lines.push(
      `  b. New subagent: the orchestrator calls Agent with subagent_type "${agentType}", description "${agent.id}: <short task>", and prompt = this complete brief + the explicit task. ZCode subagents start with a fresh context and run in the background.`,
    );
    lines.push(`  c. Read AGENTS.md, the needed section of ${project.contractFile}, your definition .agents/subagents/${agent.id}.ts, ${project.stateFile}, checkpoint ${checkpoint}, and memory ${agentMemoryPath}; use targeted rg and bounded reads.`);
    lines.push(`  d. Continue from the checkpoint's Next steps, update ${checkpoint} after milestones and before long gates, and return a terse handoff (<= 15 lines); the orchestrator relays it to the user.`);
    lines.push(`  e. After the Agent call returns, the orchestrator records its agent ID as sessions.${agent.id}.sessionID and sets agents.${agent.id} to running. After review, update status and session state.`);
    lines.push("  f. ZCode subagent policy (applies to this subagent):");
    for (const policyLine of ZCODE_HELPER_POLICY) lines.push(`     - ${policyLine}`);
    lines.push(`  g. At >= 40% of window.limit, checkpoint and report a split/handoff; only the top-level orchestrator dispatches roster work.`);
    lines.push(`  h. Record durable lessons with npm run agents:learn -- ${agent.id} "<lesson>" only when appropriate; never store secrets.`);
    return lines.join("\n");
  }
  if (harness === "codex") {
    lines.push(sessionID
      ? `  a. Existing Codex agent: inspect ${sessionID} with list_agents and resume or steer it if active; do not duplicate its ownership.`
      : `  a. Before a new dispatch, use list_agents to check for an existing Codex subagent assigned to ${agent.id}; reuse it if found.`);
    lines.push(`  b. New child: call spawn_agent with this complete brief and the explicit user task. Codex children share the workspace; enforce owns and mustNotTouch exactly.`);
    lines.push(`  c. Read AGENTS.md, the needed section of ${project.contractFile}, your definition .agents/subagents/${agent.id}.ts, ${project.stateFile}, checkpoint ${checkpoint}, and memory ${agentMemoryPath}; use targeted rg and bounded reads.`);
    lines.push(`  d. Continue from the checkpoint's Next steps, update ${checkpoint} after milestones and before long gates, and return a terse handoff (<= 15 lines).`);
    lines.push(`  e. After spawn_agent returns, record its agent ID as sessions.${agent.id}.sessionID and set agents.${agent.id} to running. After review, update status and session state.`);
    lines.push(`  f. At >= 40% of window.limit, checkpoint and report a split/handoff; only the top-level orchestrator dispatches roster work.`);
    lines.push(`  g. Record durable lessons with npm run agents:learn -- ${agent.id} "<lesson>" only when appropriate; never store secrets.`);
    return lines.join("\n");
  }
  if (harness === "claude") {
    const agentType = claudeDispatchType(agent);
    const effortArg = agent.effort ? `, effort: "${agent.effort}"` : "";
    lines.push(sessionID
      ? `  a. Existing Claude Code subagent: continue ${sessionID} with SendMessage(to: "${sessionID}", message: "<follow-up>") — it keeps its context. Do not duplicate its ownership with a new Agent call.`
      : `  a. No Claude Code agent ID is stored for ${agent.id}; Claude Code has no guaranteed subagent listing, so rely on ${project.stateFile} and the orchestrator checkpoint before deciding whether a fresh gated dispatch is needed.`);
    lines.push(
      `  b. New subagent: the orchestrator calls Agent with subagent_type "${agentType}", description "${agent.id}: <short task>"${effortArg}, and prompt = this complete brief + the explicit task. Claude Code subagents start with a fresh context; background subagents return their agent ID and notify on completion.`,
    );
    lines.push(`  c. Read CLAUDE.md or AGENTS.md, the needed section of ${project.contractFile}, your definition .agents/subagents/${agent.id}.ts, ${project.stateFile}, checkpoint ${checkpoint}, and memory ${agentMemoryPath}; use targeted rg and bounded reads.`);
    lines.push(`  d. Continue from the checkpoint's Next steps, update ${checkpoint} after milestones and before long gates, and return a terse handoff (<= 15 lines); the orchestrator relays it to the user.`);
    lines.push(`  e. After the Agent call returns, the orchestrator records its agent ID as sessions.${agent.id}.sessionID and sets agents.${agent.id} to running. After review, update status and session state.`);
    lines.push("  f. Claude Code subagent policy (applies to this subagent):");
    for (const policyLine of CLAUDE_HELPER_POLICY) lines.push(`     - ${policyLine}`);
    lines.push(`  g. At >= 40% of window.limit, checkpoint and report a split/handoff; only the top-level orchestrator dispatches roster work.`);
    lines.push(`  h. Record durable lessons with npm run agents:learn -- ${agent.id} "<lesson>" only when appropriate; never store secrets.`);
    return lines.join("\n");
  }
  if (sessionID) {
    lines.push(
      `  a. Resume first: stored sessionID "${sessionID}" — reuse it via subagent({ sessionID }) if that session still exists (keeps context; cheapest). Start a new session only if resume fails.`,
    );
  } else {
    lines.push(
      `  a. Resume first: no sessionID is stored for ${agent.id} in ${project.stateFile}; if a live sessionID for this agent exists elsewhere, resume it via subagent({ sessionID }) instead of starting fresh (keeps context; cheapest).`,
    );
  }
  lines.push(
    `  b. New session: read AGENTS.md, only the needed section of ${project.contractFile}, your definition .agents/subagents/${agent.id}.ts, ${project.stateFile}, your checkpoint ${checkpoint}, and your memory ${agentMemoryPath}; use targeted \`rg\` + \`read\` with offset/limit (<= 200 lines per read), never \`cat\`/\`sed\`/\`ls -R\`/\`grep -R\` or whole large files; inspect existing files before editing. If a needed capability has no suitable agent/owner, report the gap to the orchestrator — the hr agent (.opencode/agents/hr.md) sources/creates it; never edit agent definitions or config yourself.`,
  );
  lines.push(
    "  c. Continue from the checkpoint's Next steps; do not redo work already verified in the checkpoint.",
  );
  lines.push(
    `  d. Append/update your checkpoint (${checkpoint}) after each milestone, before long gates, and when blocked.`,
  );
  lines.push(
    `  e. Before acting (especially after compaction/restart): re-read ${project.stateFile} and your checkpoint ${checkpoint}; disk state is authoritative, not memory.`,
  );
  lines.push("  f. Helper policy (applies to EVERY subagent):");
  for (const policyLine of HELPER_POLICY) lines.push(`     - ${policyLine}`);
  lines.push(
    `  g. Write full evidence (exact commands + results) and next steps to your checkpoint; return a terse final reply (files, gates, deviations, blockers <= 15 lines). Write code comments/docstrings only when they explain non-obvious intent — no boilerplate headers, narrating comments or unrelated reformatting. At task completion, record durable timeless lessons with \`npm run agents:learn -- ${agent.id} "<lesson>"\` (append-only, no secrets).`,
  );
  lines.push(
    `  h. Context check: run \`npm run agents:context\` at task start, wave boundaries, and before big reads/long gates (not every step). At >= 40% of window.limit for every model size (e.g. 400k on 1M, 204.8k on 512k, 102.4k on 256k): update your checkpoint (${checkpoint}) immediately and delegate/split remaining work to helpers or a fresh session. A <= 20k headroom-to-compaction warning is only a late safety net and never replaces the 40% rule. Compact only at planned wave boundaries — not mid-task from loading big outputs.`,
  );
  lines.push(
    "  i. Token discipline: prefer targeted search (`rg`) + `read` with offset/limit over whole files; pipe long command/test output through `head`/`tail` and log long output under .agents/reports/logs/; batch independent tool calls; never paste large files/logs/diffs into prompts or briefs — record facts by path/hash/exact command plus a short excerpt; treat checkpoints as external memory; do not re-read unchanged files or re-run unchanged gates.",
  );
  lines.push(
    "  j. Hard read budget: do not explore speculatively; stop reading once you can act. If a task needs a multi-file audit or more than ~3 broad reads, spawn an explore/general helper with a narrow brief first. If the next read could cross 40% context, checkpoint and hand off/split instead of loading it; never allow repeated compactions in one task.",
  );
  return lines.join("\n");
}

/**
 * Cold-start bootstrap brief for one subagent or all of them. A fresh
 * orchestrator session can hand this straight to a new subagent without
 * relying on the original conversation.
 */
export function renderResumeBrief(
  state: OrchestrationState = loadState(),
  agentId?: SubagentId,
  options: { readonly full?: boolean; readonly harness?: Harness } = {},
): string {
  if (agentId) return renderAgentBrief(getSubagent(agentId), state, options);
  const caps = options.full
    ? `${MEMORY_FULL_MAX_LINES} lines / ${MEMORY_FULL_MAX_CHARS} chars (--full)`
    : `${MEMORY_LEAN_MAX_LINES} lines / ${MEMORY_LEAN_MAX_CHARS} chars (lean default; add --full for ${MEMORY_FULL_MAX_LINES}/${MEMORY_FULL_MAX_CHARS})`;
  const header = [
    `${project.name} — Resume Briefs (${ROSTER.length} agents)`,
    `State: ${project.stateFile} (updated ${state.updatedAt})`,
    `Checkpoints: ${CHECKPOINT_DIR}/<agent-id>.md | orchestrator: ${CHECKPOINT_DIR}/orchestrator.md (protocol: ${CHECKPOINT_DIR}/README.md)`,
    `Memory: ${renderMemoryStats()} | excerpts capped at ${caps}`,
  ].join("\n");
  return [header, ...ROSTER.map((agent) => renderAgentBrief(agent, state, options))].join("\n\n");
}

function isSubagentId(value: string): value is SubagentId {
  return ROSTER.some((agent) => agent.id === value);
}

function main(): void {
  const rawArgs = process.argv.slice(2).filter((arg) => arg !== "--");
  const full = rawArgs.includes("--full");
  const args: string[] = [];
  let harness: Harness = "opencode";
  let sawHarness = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === "--full") continue;
    if (arg === "--harness" || arg?.startsWith("--harness=")) {
      if (sawHarness) {
        console.error("--harness may be specified only once");
        process.exitCode = 1;
        return;
      }
      sawHarness = true;
      const value = arg === "--harness" ? rawArgs[index + 1] : arg.slice("--harness=".length);
      if (arg === "--harness") index += 1;
      if (value !== "opencode" && value !== "hermes" && value !== "codex" && value !== "zcode" && value !== "claude") {
        console.error("--harness must be opencode, hermes, codex, zcode, or claude");
        process.exitCode = 1;
        return;
      }
      harness = value;
      continue;
    }
    if (arg !== undefined) args.push(arg);
  }

  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const issues = validateRoster();

  if (args.includes("--resume") && args.includes("--spawn")) {
    console.error("Usage: orchestrator.ts [--resume [agentId] | --spawn <agentId>] [--harness opencode|hermes|codex|zcode|claude] [--full]");
    process.exitCode = 1;
    return;
  }

  if (args.includes("--resume")) {
    if (issues.length > 0) {
      console.error("Roster validation failed:");
      for (const issue of issues) console.error(`  - ${issue}`);
      process.exitCode = 1;
      return;
    }
    const rest = args.filter((arg) => arg !== "--resume");
    if (rest.length > 1 || (rest.length === 1 && rest[0]?.startsWith("--"))) {
      console.error("Usage: orchestrator.ts [--resume [agentId]] [--full]");
      process.exitCode = 1;
      return;
    }
    const requested = rest[0];
    if (requested !== undefined && !isSubagentId(requested)) {
      console.error(`Unknown subagent: ${requested}`);
      console.error(`Known subagents: ${ROSTER.map((agent) => agent.id).join(", ")}`);
      process.exitCode = 1;
      return;
    }
    const state = loadState();
    console.log(renderResumeBrief(state, requested, { full, harness }));
    return;
  }

  if (args.includes("--spawn")) {
    if (issues.length > 0) {
      console.error("SPAWN BLOCKED — roster validation failed:");
      for (const issue of issues) console.error(`  - ${issue}`);
      process.exitCode = 1;
      return;
    }
    const rest = args.filter((arg) => arg !== "--spawn");
    if (rest.length !== 1 || rest[0]?.startsWith("--")) {
      console.error("SPAWN BLOCKED — --spawn requires exactly one <agentId>");
      console.error("Usage: orchestrator.ts [--resume [agentId] | --spawn <agentId>] [--harness opencode|hermes|codex|zcode|claude] [--full]");
      process.exitCode = 1;
      return;
    }
    const requested = rest[0];
    if (requested === undefined || !isSubagentId(requested)) {
      console.error(`SPAWN BLOCKED — unknown subagent: ${requested ?? ""}`);
      console.error(`Known subagents: ${ROSTER.map((agent) => agent.id).join(", ")}`);
      process.exitCode = 1;
      return;
    }
    const state = loadState();
    const agent = getSubagent(requested);
    const blockers = spawnIssues(agent, state, harness);
    if (blockers.length > 0) {
      console.error(`SPAWN BLOCKED — ${requested}`);
      for (const blocker of blockers) console.error(`  - ${blocker}`);
      process.exitCode = 1;
      return;
    }
    console.log(`SPAWN OK — ${requested} (wave ${agent.wave})`);
    if (harness === "hermes") {
      console.log(
        `Dispatch now: delegate_task(goal: "${requested}: <short task>", context: "<complete brief below>\\n\\nTASK: <explicit user request>")`,
      );
      console.log(
        "Dispatch with one Hermes delegate_task roster assignment. Include the full brief because the child starts fresh. If the spawn result has exactly one ID, store subagent_ids[0] as sessions.<agent-id>.subagentID; do not batch Hermes roster dispatches or guess the handle. No further readiness check is needed.",
      );
    } else if (harness === "codex") {
      console.log(`Dispatch now: spawn_agent(task: "${requested}: <short task>\\n\\nTASK: <explicit user request>\\n\\n<complete brief below>")`);
      console.log("Use Codex native subagent tools. Check list_agents first, dispatch one roster task, then record the returned agent ID as sessionID. No further readiness check is needed.");
    } else if (harness === "zcode") {
      const agentType = zcodeDispatchType(agent);
      console.log(`Dispatch now: Agent(subagent_type: "${agentType}", description: "${requested}: <short task>", prompt: "<complete brief below>\\n\\nTASK: <explicit user request>")`);
      console.log("Use the ZCode Agent tool for exactly one roster agent. Subagents start with a fresh context and run in the background: record the returned agent ID as sessionID, wait for the completion notice, and relay the report. Follow up with SendMessage(to: <agent-id>). No further readiness check is needed.");
    } else if (harness === "claude") {
      const agentType = claudeDispatchType(agent);
      const effortArg = agent.effort ? `, effort: "${agent.effort}"` : "";
      console.log(`Dispatch now: Agent(subagent_type: "${agentType}", description: "${requested}: <short task>", prompt: "<complete brief below>\\n\\nTASK: <explicit user request>"${effortArg}, run_in_background: true)`);
      console.log("Use the Claude Code Agent tool for exactly one roster agent. Subagents start with a fresh context; they run in the background by default and notify on completion: record the returned agent ID as sessionID, wait for the completion notice, and relay the report. Follow up with SendMessage(to: <agent-id>, message: <follow-up>). Never pass model unless the brief records a deliberate override. The orchestrator never writes or inspects app code itself (no Grep/Read/Edit outside .agents/contracts and .agents/state) — delegate and dispatch immediately. No further readiness check is needed.");
    } else {
      const dispatchAgent = dispatchAgentId(agent);
      console.log(
        `Dispatch now: subagent({ agent: "${dispatchAgent}", description: "${requested}: <short task>", prompt: "<brief below>\\n\\nTASK: <user request>" })`,
      );
      console.log(
        "Spawn immediately with the brief below (use the orchestrator's model; record the sessionID in state and your checkpoint). Never do the roster work yourself and never delegate this check. No further readiness check is needed.",
      );
    }
    console.log("");
    console.log(renderAgentBrief(agent, state, { full, harness }));
    return;
  }

  if (full) {
    console.error("--full is only valid with --resume or --spawn");
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  if (args.length > 0) {
    console.error(`Unknown argument${args.length > 1 ? "s" : ""}: ${args.join(" ")}`);
    console.error("Usage: orchestrator.ts [--resume [agentId] | --spawn <agentId>] [--harness opencode|hermes|codex|zcode|claude] [--full]");
    process.exitCode = 1;
    return;
  }

  const state = loadState();
  console.log(renderPlan(state));
  if (issues.length > 0) {
    console.error("\nRoster validation failed:");
    for (const issue of issues) console.error(`  - ${issue}`);
    process.exitCode = 1;
    return;
  }
  console.log("\nRoster validation: OK");
  const completed = new Set<AgentId>(
    ROSTER.filter((agent) => state.agents[agent.id] === "completed").map((agent) => agent.id),
  );
  const runnable = runnableSubagents(completed).map((agent) => agent.id);
  console.log(`Runnable now: ${runnable.length > 0 ? runnable.join(", ") : "none (waiting on dependencies)"}`);
}

const entry = process.argv[1];
if (entry) {
  try {
    if (import.meta.url === pathToFileURL(fs.realpathSync(entry)).href) {
      main();
    }
  } catch {
    // Running from a virtual/embedded loader; do nothing.
  }
}
