#!/usr/bin/env node
/**
 * agents:prune — safe, opt-in maintenance for `.agents/`.
 *
 * Portable zero-dependency Node >= 20 ESM tool. Dry-run by default. Only known
 * roots inside `.agents/state` and (opt-in) `.agents/reports` are ever touched;
 * see `--help` for the full flag, ownership, archive and exit-code contract.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(HERE, "..", "..");

const STATE_DIR_REL = ".agents/state";
const STATUS_REL = ".agents/state/status.json";
const CHECKPOINT_DIR_REL = ".agents/state/checkpoints";
const ARCHIVE_DIR_REL = ".agents/state/archive";
const LOCK_REL = ".agents/state/.prune.lock";
const REPORTS_DIR_REL = ".agents/reports";

const DEFAULT_OLDER_THAN = "30d";
const DEFAULT_OLDER_THAN_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CHECKPOINT_SIZE = "1MB";
const DEFAULT_MAX_CHECKPOINT_SIZE_BYTES = 1024 * 1024;
const LOCK_STALE_MS = 15 * 60 * 1000;
const STUB_MARKER = "agents-prune-stub";
const ARCHIVE_SCHEMA_VERSION = 1;
const SESSION_FINAL_STATES = new Set(["completed", "lost"]);
const ACTIVE_AGENT_STATUSES = new Set(["running", "in_progress", "blocked", "pending"]);

const USAGE = `Usage: node .agents/tools/agents-prune.mjs [options]

Safe, idempotent project pruning for the .agents/ orchestration framework.
Dry-run is the default: it writes nothing and always exits 0 unless args are
invalid (even when apply would refuse — it prints "would refuse (exit 2): ...").

Options:
  --dry-run                      Report only (default; no lock, no writes)
  --apply                        Actually mutate (never prompts)
  --state-only                   State scope only (default; conflicts with --worktrees/--reports)
  --worktrees                    Also prune stale git worktree metadata and remove
                                 old, clean, merged linked worktrees (state scope included)
  --reports                      Also archive old files under .agents/reports/**
                                 (excludes README.md and logs/**)
  --older-than <dur>             Cutoff duration, default 30d (units: s,m,h,d,w)
  --max-checkpoint-size <size>   Archive completed-agent checkpoints larger than
                                 this even when younger, default 1MB (b/B, KB/MB/GB)
  --project <dir>                Project root (default: framework repo root)
  --base <ref>                   Git merge base for worktrees
                                 (default: origin/HEAD -> origin/main -> main)
  --force                        Break a stale lock; bypass a stale-active guard
                                 only for records older than the cutoff; overwrite
                                 conflicting targets on --restore. Never bypasses
                                 denylist, malformed state, active files, dirty or
                                 unmerged worktrees, or a live lock.
  --restore <archive-id>         Restore files/sessions from an archive manifest
                                 (requires --apply; refuses newer/conflicting targets
                                 unless --force)
  --purge-archive                Remove archive dirs older than an explicit
                                 --older-than cutoff (requires --apply --force
                                 --older-than; default archives are kept forever)
  --json                         Machine-readable JSON output
  -h, --help                     Show this help

Scope / never touched:
  In scope: completed/orphan per-agent checkpoints in .agents/state/checkpoints
  (replaced by a compact stub), old completed/lost sessions in status.json
  (atomic rewrite preserving every other field), opt-in reports, and opt-in git
  worktrees. Never touched: .agents/memory/**, .agents/contracts/**,
  .agents/subagents/**, .agents/skills/**, .agents/tools/**, README/template
  files, AGENTS.md, docs/**, wiki/**, source/tests/config, package.json,
  lockfiles, .env*, secrets, git history/branches, the main/current worktree,
  active/pending/blocked/unknown agents, recent sessions, checkpoint
  README.md/_template.md, and .agents/reports/logs/**. Symlinks are skipped.

Safety:
  The guard refuses (exit 2) while any agent is running/in_progress/blocked/
  pending/unknown, any session is active/quota_blocked/unknown or newer than
  the cutoff, a live lock exists, or status.json is malformed. Active-ish
  records older than the cutoff are reported STALE and still refuse unless
  --force. Run pruning between waves when no agents are active.

Archives & restore:
  Archived originals live under .agents/state/archive/<UTC-timestamp>/ with a
  manifest.json (paths, sizes, sha256, reasons, removed sessions, original
  status.json backup). Checkpoints are replaced by a compact stub; archived
  reports get a sibling <file>.archived pointer stub. Restore with:
    node .agents/tools/agents-prune.mjs --project . --restore <id> --apply

Exit codes:
  0  success / dry-run / clean / help
  1  usage/config/parse error, or partial runtime failure (prints manifest path)
  2  safety refusal (active/stale guard, live lock, malformed status.json,
     conflicting restore target, unsafe worktree/state)`;

class UsageError extends Error {}
class RefusalError extends Error {}
class RuntimeFailure extends Error {
  constructor(message, manifestPath) {
    super(message);
    this.manifestPath = manifestPath;
  }
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseDurationMs(text) {
  const match = /^(\d+(?:\.\d+)?)(s|m|h|d|w)$/.exec(String(text).trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const factor = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[match[2]];
  return Math.round(value * factor);
}

function parseSizeBytes(text) {
  const match = /^(\d+)\s*(b|kb|k|mb|m|gb|g)?$/i.exec(String(text).trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = (match[2] ?? "b").toLowerCase();
  const factor = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3 }[unit];
  return value * factor;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  if (ms >= 86_400_000) return `${Math.floor(ms / 86_400_000)}d`;
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)}h`;
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)}m`;
  return `${Math.floor(ms / 1000)}s`;
}

function parseArgs(argv) {
  const opts = {
    apply: false,
    dryRun: false,
    stateOnly: false,
    worktrees: false,
    reports: false,
    olderThan: null,
    maxCheckpointSize: null,
    project: null,
    base: null,
    force: false,
    restore: null,
    purgeArchive: false,
    json: false,
    help: false,
  };
  const needValue = (flag, i) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} requires a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--apply") opts.apply = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--state-only") opts.stateOnly = true;
    else if (arg === "--worktrees") opts.worktrees = true;
    else if (arg === "--reports") opts.reports = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--purge-archive") opts.purgeArchive = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--older-than") opts.olderThan = needValue(arg, i++);
    else if (arg.startsWith("--older-than=")) opts.olderThan = arg.slice("--older-than=".length);
    else if (arg === "--max-checkpoint-size") opts.maxCheckpointSize = needValue(arg, i++);
    else if (arg.startsWith("--max-checkpoint-size=")) opts.maxCheckpointSize = arg.slice("--max-checkpoint-size=".length);
    else if (arg === "--project") opts.project = needValue(arg, i++);
    else if (arg.startsWith("--project=")) opts.project = arg.slice("--project=".length);
    else if (arg === "--base") opts.base = needValue(arg, i++);
    else if (arg.startsWith("--base=")) opts.base = arg.slice("--base=".length);
    else if (arg === "--restore") opts.restore = needValue(arg, i++);
    else if (arg.startsWith("--restore=")) opts.restore = arg.slice("--restore=".length);
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  if (opts.help) return { help: true };

  if (opts.apply && opts.dryRun) throw new UsageError("--apply and --dry-run cannot be combined");
  if (opts.stateOnly && (opts.worktrees || opts.reports)) {
    throw new UsageError("--state-only conflicts with --worktrees/--reports");
  }
  if (opts.restore !== null) {
    if (!opts.restore || !/^[A-Za-z0-9._-]+$/.test(opts.restore) || opts.restore === "." || opts.restore === "..") {
      throw new UsageError(`invalid --restore archive id: ${opts.restore}`);
    }
    if (!opts.apply) throw new UsageError("--restore requires --apply");
    if (opts.purgeArchive) throw new UsageError("--restore and --purge-archive cannot be combined");
  }
  if (opts.purgeArchive) {
    if (!opts.apply) throw new UsageError("--purge-archive requires --apply");
    if (!opts.force) throw new UsageError("--purge-archive requires --force");
    if (opts.olderThan === null) throw new UsageError("--purge-archive requires an explicit --older-than <dur>");
  }
  if (opts.olderThan !== null) {
    const ms = parseDurationMs(opts.olderThan);
    if (ms === null) throw new UsageError(`invalid --older-than duration: ${opts.olderThan} (use s,m,h,d,w e.g. 30d)`);
    opts.olderThanMs = ms;
    opts.olderThanRaw = String(opts.olderThan).trim().toLowerCase();
  } else {
    opts.olderThanMs = DEFAULT_OLDER_THAN_MS;
    opts.olderThanRaw = DEFAULT_OLDER_THAN;
  }
  if (opts.maxCheckpointSize !== null) {
    const bytes = parseSizeBytes(opts.maxCheckpointSize);
    if (bytes === null) throw new UsageError(`invalid --max-checkpoint-size: ${opts.maxCheckpointSize}`);
    opts.maxCheckpointBytes = bytes;
  } else {
    opts.maxCheckpointBytes = DEFAULT_MAX_CHECKPOINT_SIZE_BYTES;
  }
  opts.mode = opts.apply ? "apply" : "dry-run";
  opts.scope = ["state"];
  if (opts.worktrees) opts.scope.push("worktrees");
  if (opts.reports) opts.scope.push("reports");
  return opts;
}

function normalizeRel(rel) {
  return rel.split(path.sep).join("/");
}

function isInside(parentAbs, childAbs) {
  const rel = path.relative(parentAbs, childAbs);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function lstatOrNull(absPath) {
  try {
    return fs.lstatSync(absPath);
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
}

/** Reject symlinks in any existing path component from root to target. */
function assertNoSymlinkComponents(rootAbs, targetAbs) {
  if (!isInside(rootAbs, targetAbs)) throw new RefusalError(`path escapes project root: ${targetAbs}`);
  const rel = path.relative(rootAbs, targetAbs);
  const parts = rel.split(path.sep);
  let current = rootAbs;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = lstatOrNull(current);
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new RefusalError(`refusing symlink path component: ${normalizeRel(path.relative(rootAbs, current))}`);
  }
}

/** Only known, non-protected roots may ever be mutated. */
function assertMutableTarget(rootAbs, relPath) {
  const rel = normalizeRel(relPath);
  const abs = path.resolve(rootAbs, rel);
  assertNoSymlinkComponents(rootAbs, abs);
  const allowed =
    rel === STATUS_REL ||
    /^\.agents\/state\/checkpoints\/[A-Za-z0-9._-]+\.md$/.test(rel) ||
    (rel.startsWith(`${REPORTS_DIR_REL}/`) && !rel.startsWith(`${REPORTS_DIR_REL}/logs/`) && path.posix.basename(rel) !== "README.md") ||
    rel.startsWith(`${ARCHIVE_DIR_REL}/`) ||
    rel === LOCK_REL;
  if (!allowed) throw new RefusalError(`refusing to mutate protected path: ${rel}`);
  const checkpointName = path.posix.basename(rel);
  if (rel.startsWith(`${CHECKPOINT_DIR_REL}/`) && (checkpointName === "README.md" || checkpointName === "_template.md")) {
    throw new RefusalError(`refusing to mutate protected checkpoint file: ${rel}`);
  }
  return abs;
}

function resolveRoot(projectArg) {
  const raw = projectArg ?? DEFAULT_PROJECT_ROOT;
  const abs = path.resolve(process.cwd(), raw);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new UsageError(`project root is not a directory: ${abs}`);
  }
  const rootAbs = fs.realpathSync(abs);
  const agentsStat = lstatOrNull(path.join(rootAbs, ".agents"));
  if (!agentsStat || !agentsStat.isDirectory() || agentsStat.isSymbolicLink()) {
    throw new UsageError(`not an agents project (missing .agents directory): ${rootAbs}`);
  }
  return rootAbs;
}

class StatusError extends Error {}

function loadStatus(rootAbs) {
  const statusAbs = path.join(rootAbs, STATUS_REL);
  const stat = lstatOrNull(statusAbs);
  if (!stat) {
    return {
      exists: false,
      rawText: null,
      mtimeMs: 0,
      data: { updatedAt: null, agents: {}, sessions: {} },
    };
  }
  if (stat.isSymbolicLink()) throw new StatusError("status.json is a symlink");
  if (!stat.isFile()) throw new StatusError("status.json is not a regular file");
  let rawText;
  try {
    rawText = fs.readFileSync(statusAbs, "utf8");
  } catch (error) {
    throw new StatusError(`cannot read status.json: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new StatusError(`status.json is not valid JSON: ${error.message}`);
  }
  if (!isPlainObject(parsed)) throw new StatusError("status.json must be a JSON object");
  const agents = parsed.agents === undefined ? {} : parsed.agents;
  if (!isPlainObject(agents)) throw new StatusError("status.json agents must be an object");
  for (const [id, value] of Object.entries(agents)) {
    if (typeof value !== "string") throw new StatusError(`status.json agents.${id} must be a string`);
  }
  const sessions = parsed.sessions === undefined ? {} : parsed.sessions;
  if (!isPlainObject(sessions)) throw new StatusError("status.json sessions must be an object");
  for (const [id, value] of Object.entries(sessions)) {
    if (!isPlainObject(value)) throw new StatusError(`status.json sessions.${id} must be an object`);
  }
  return {
    exists: true,
    rawText,
    mtimeMs: stat.mtimeMs,
    data: { ...parsed, agents, sessions },
  };
}

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function maxTime(...values) {
  let out = 0;
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value) && value > out) out = value;
  }
  return out;
}

function statusUpdatedMs(status) {
  return parseTimeMs(status.data.updatedAt) ?? 0;
}

function sessionUpdatedMs(status, sessionId) {
  const rec = status.data.sessions?.[sessionId];
  return rec ? parseTimeMs(rec.updatedAt) ?? 0 : 0;
}

function effectiveCheckpointMs(status, agentId, mtimeMs) {
  return maxTime(mtimeMs, status.mtimeMs, statusUpdatedMs(status), sessionUpdatedMs(status, agentId));
}

function effectiveSessionMs(status, sessionId) {
  const rec = status.data.sessions?.[sessionId];
  return maxTime(status.mtimeMs, statusUpdatedMs(status), rec ? parseTimeMs(rec.updatedAt) ?? 0 : 0);
}

function computeGuard(status, cutoffMs, nowMs) {
  const active = [];
  const stale = [];
  for (const [id, state] of Object.entries(status.data.agents)) {
    if (state === "completed") continue;
    const newest = maxTime(status.mtimeMs, statusUpdatedMs(status), sessionUpdatedMs(status, id));
    const label = `${id}=${state}`;
    if (nowMs - newest > cutoffMs) stale.push(label);
    else active.push(label);
  }
  for (const [id, rec] of Object.entries(status.data.sessions)) {
    const state = typeof rec.state === "string" && rec.state !== "" ? rec.state : "unknown";
    if (SESSION_FINAL_STATES.has(state)) continue; // completed/lost sessions are history, not active work
    const newest = effectiveSessionMs(status, id);
    const label = `session:${id}=${state}`;
    if (nowMs - newest > cutoffMs) stale.push(label);
    else active.push(label);
  }
  return { active, stale };
}

function pidAlive(pid) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function inspectLock(rootAbs, nowMs) {
  const lockAbs = path.join(rootAbs, LOCK_REL);
  const stat = lstatOrNull(lockAbs);
  if (!stat) return { exists: false };
  if (stat.isSymbolicLink()) {
    return { exists: true, symlink: true, stale: false, pid: null };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(lockAbs, "utf8"));
  } catch {
    parsed = null;
  }
  const info = isPlainObject(parsed) ? parsed : {};
  const pid = typeof info.pid === "number" ? info.pid : null;
  const host = typeof info.host === "string" ? info.host : null;
  const startedMs = parseTimeMs(info.startedAt) ?? stat.mtimeMs;
  const ageMs = Math.max(0, nowMs - startedMs);
  const sameHost = host !== null && host === os.hostname();
  const deadPid = sameHost && pid !== null && !pidAlive(pid);
  const stale = ageMs > LOCK_STALE_MS || deadPid;
  return { exists: true, symlink: false, stale, pid, host, startedAt: info.startedAt ?? null, ageMs, deadPid };
}

function guardReport(status, statusError, lock, cutoffMs, nowMs) {
  if (lock.exists) {
    const staleText = lock.symlink ? "malformed" : lock.stale ? "stale" : "live";
    return {
      guardLine: `guard: LOCK (pid=${lock.pid ?? "?"}, stale=${lock.stale})`,
      refuse: true,
      refusalReason: lock.symlink
        ? "prune lock is a symlink"
        : lock.stale
          ? `stale prune lock (pid=${lock.pid ?? "?"}, ${staleText}) — rerun with --force to break`
          : `live prune lock held (pid=${lock.pid ?? "?"})`,
      bypassableByForce: Boolean(lock.stale && !lock.symlink),
    };
  }
  if (statusError) {
    return {
      guardLine: "guard: OK",
      refuse: true,
      refusalReason: `malformed status.json: ${statusError.message}`,
      bypassableByForce: false,
    };
  }
  const { active, stale } = computeGuard(status, cutoffMs, nowMs);
  if (active.length > 0) {
    return {
      guardLine: `guard: ACTIVE (${active.join(", ")})`,
      refuse: true,
      refusalReason: `active/incomplete orchestration state: ${active.join(", ")}`,
      bypassableByForce: false,
    };
  }
  if (stale.length > 0) {
    return {
      guardLine: `guard: STALE (${stale.join(", ")})`,
      refuse: true,
      refusalReason: `stale active/incomplete orchestration state older than cutoff: ${stale.join(", ")} (rerun with --force to bypass; records are never removed)`,
      bypassableByForce: true,
    };
  }
  return { guardLine: "guard: OK", refuse: false, refusalReason: null, bypassableByForce: false };
}

function safeReadText(absPath) {
  try {
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function isCheckpointStub(absPath) {
  const text = safeReadText(absPath);
  return typeof text === "string" && text.includes(STUB_MARKER);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isStubForArchive(absPath, archiveId) {
  const text = safeReadText(absPath);
  if (typeof text !== "string") return false;
  if (!text.includes(STUB_MARKER)) return false;
  const marker = new RegExp(`archiveId=${escapeRegExp(archiveId)}(?=\\s|-->)`);
  return marker.test(text);
}

function makeCandidate(action, fields) {
  return {
    action,
    kind: fields.kind,
    path: fields.path,
    agent: fields.agent ?? "-",
    ageMs: fields.ageMs ?? 0,
    size: fields.size ?? 0,
    reason: fields.reason ?? "",
    ...fields,
  };
}

function listDirFiles(rootAbs, relDir) {
  const absDir = path.join(rootAbs, relDir);
  const stat = lstatOrNull(absDir);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return [];
  const out = [];
  const walk = (abs, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childAbs = path.join(abs, entry.name);
      const childRel = `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        out.push({ abs: childAbs, rel: childRel, symlink: true });
      } else if (entry.isDirectory()) {
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        out.push({ abs: childAbs, rel: childRel, symlink: false });
      }
    }
  };
  walk(absDir, relDir);
  return out;
}

function buildPlan(rootAbs, status, opts, nowMs) {
  const entries = [];
  const actions = [];
  const cutoffMs = opts.olderThanMs;

  // --- sessions in status.json -------------------------------------------------
  const sessionIds = Object.keys(status.data.sessions).sort();
  for (const id of sessionIds) {
    const rec = status.data.sessions[id];
    const state = typeof rec.state === "string" && rec.state !== "" ? rec.state : "unknown";
    const effMs = effectiveSessionMs(status, id);
    const ageMs = Math.max(0, nowMs - effMs);
    const size = Buffer.byteLength(JSON.stringify(rec));
    if (!SESSION_FINAL_STATES.has(state)) {
      entries.push(makeCandidate("KEEP", { kind: "session", path: STATUS_REL, agent: id, ageMs, size, reason: `session state ${state} is active/incomplete` }));
      continue;
    }
    if (ageMs <= cutoffMs) {
      entries.push(makeCandidate("KEEP", { kind: "session", path: STATUS_REL, agent: id, ageMs, size, reason: "younger than cutoff" }));
      continue;
    }
    const candidate = makeCandidate("PRUNE", {
      kind: "session",
      path: STATUS_REL,
      agent: id,
      ageMs,
      size,
      reason: `session state ${state} older than cutoff`,
      sessionId: id,
      record: rec,
    });
    entries.push(candidate);
    actions.push({ type: "session-prune", candidate });
  }

  // --- checkpoint files --------------------------------------------------------
  const checkpointFiles = listDirFiles(rootAbs, CHECKPOINT_DIR_REL).filter((file) => file.rel.startsWith(`${CHECKPOINT_DIR_REL}/`) && file.rel.split("/").length === 4);
  for (const file of checkpointFiles) {
    const baseName = path.posix.basename(file.rel);
    if (file.rel.endsWith("/.DS_Store")) continue;
    if (file.symlink) {
      entries.push(makeCandidate("SKIP", { kind: "checkpoint", path: file.rel, agent: "-", reason: "symlink skipped" }));
      continue;
    }
    if (!baseName.endsWith(".md")) continue;
    if (baseName === "README.md" || baseName === "_template.md") continue;
    if (isCheckpointStub(file.abs)) continue; // already archived — idempotent, silent skip
    const stat = fs.statSync(file.abs);
    const id = baseName.slice(0, -3);
    const size = stat.size;
    const agentStatus = status.data.agents[id];

    if (id === "orchestrator") {
      const agentEntries = Object.entries(status.data.agents);
      const allCompleted = agentEntries.length > 0 && agentEntries.every(([, value]) => value === "completed");
      const effMs = effectiveCheckpointMs(status, id, stat.mtimeMs);
      const ageMs = Math.max(0, nowMs - effMs);
      if (!allCompleted) {
        entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: "orchestrator checkpoint kept until all agents are completed" }));
        continue;
      }
      if (ageMs <= cutoffMs) {
        entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: "younger than cutoff" }));
        continue;
      }
      const candidate = makeCandidate("ARCHIVE-STUB", {
        kind: "checkpoint",
        path: file.rel,
        agent: id,
        ageMs,
        size,
        reason: "all agents completed and checkpoint older than cutoff",
        mtimeMs: stat.mtimeMs,
        sha256: sha256Hex(fs.readFileSync(file.abs)),
        sessionID: status.data.sessions[id]?.sessionID ?? null,
        finalStatus: "completed",
      });
      entries.push(candidate);
      actions.push({ type: "checkpoint-archive", candidate });
      continue;
    }

    if (agentStatus === undefined) {
      // orphan checkpoint: only when file mtime itself is older than cutoff
      const ageMs = Math.max(0, nowMs - stat.mtimeMs);
      const session = status.data.sessions[id];
      const sessionActive = Boolean(session && !SESSION_FINAL_STATES.has(session.state ?? ""));
      if (sessionActive) {
        entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: "active/recent session for orphan checkpoint" }));
        continue;
      }
      if (ageMs <= cutoffMs) {
        entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: "orphan checkpoint younger than cutoff" }));
        continue;
      }
      const candidate = makeCandidate("ARCHIVE-STUB", {
        kind: "checkpoint",
        path: file.rel,
        agent: id,
        ageMs,
        size,
        reason: "orphan checkpoint older than cutoff",
        mtimeMs: stat.mtimeMs,
        sha256: sha256Hex(fs.readFileSync(file.abs)),
        sessionID: session?.sessionID ?? null,
        finalStatus: "archived",
      });
      entries.push(candidate);
      actions.push({ type: "checkpoint-archive", candidate });
      continue;
    }

    const effMs = effectiveCheckpointMs(status, id, stat.mtimeMs);
    const ageMs = Math.max(0, nowMs - effMs);
    if (!ACTIVE_AGENT_STATUSES.has(agentStatus) && agentStatus !== "completed") {
      entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: `agent status ${agentStatus} is unknown/active` }));
      continue;
    }
    if (agentStatus !== "completed") {
      entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: `agent status ${agentStatus}` }));
      continue;
    }
    const session = status.data.sessions[id];
    const sessionState = session ? session.state ?? "unknown" : null;
    const sessionActive = Boolean(session && !SESSION_FINAL_STATES.has(sessionState ?? ""));
    if (sessionActive) {
      entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: `active/recent session state ${sessionState}` }));
      continue;
    }
    const older = ageMs > cutoffMs;
    const oversized = size > opts.maxCheckpointBytes;
    if (!older && !oversized) {
      entries.push(makeCandidate("KEEP", { kind: "checkpoint", path: file.rel, agent: id, ageMs, size, reason: "younger than cutoff and under max size" }));
      continue;
    }
    const reason = oversized && !older
      ? `completed checkpoint exceeds max size (${size} > ${opts.maxCheckpointBytes})`
        : oversized
          ? `completed agent, older than cutoff and exceeds max size`
          : `completed agent checkpoint older than cutoff`;
    const candidate = makeCandidate("ARCHIVE-STUB", {
      kind: "checkpoint",
      path: file.rel,
      agent: id,
      ageMs,
      size,
      reason,
      mtimeMs: stat.mtimeMs,
      sha256: sha256Hex(fs.readFileSync(file.abs)),
      sessionID: session?.sessionID ?? null,
      finalStatus: "completed",
    });
    entries.push(candidate);
    actions.push({ type: "checkpoint-archive", candidate });
  }

  // --- opt-in reports ----------------------------------------------------------
  if (opts.reports) {
    const reportsDir = path.join(rootAbs, REPORTS_DIR_REL);
    if (lstatOrNull(reportsDir)?.isDirectory()) {
      const reportFiles = listDirFiles(rootAbs, REPORTS_DIR_REL);
      for (const file of reportFiles) {
        const relInside = file.rel.slice(`${REPORTS_DIR_REL}/`.length);
        if (relInside === "README.md" || relInside.startsWith("logs/") || path.posix.basename(relInside) === "README.md") continue;
        if (file.rel.endsWith(".archived")) continue; // pointer stub — idempotent
        if (file.symlink) {
          entries.push(makeCandidate("SKIP", { kind: "report", path: file.rel, agent: "-", reason: "symlink skipped" }));
          continue;
        }
        const stat = fs.statSync(file.abs);
        const ageMs = Math.max(0, nowMs - stat.mtimeMs);
        if (ageMs <= cutoffMs) {
          entries.push(makeCandidate("KEEP", { kind: "report", path: file.rel, agent: "-", ageMs, size: stat.size, reason: "younger than cutoff" }));
          continue;
        }
        const stubRel = `${file.rel}.archived`;
        if (lstatOrNull(path.join(rootAbs, stubRel))) continue; // existing pointer stub — idempotent
        const candidate = makeCandidate("ARCHIVE-STUB", {
          kind: "report",
          path: file.rel,
          stubPath: stubRel,
          agent: "-",
          ageMs,
          size: stat.size,
          reason: "report file older than cutoff",
          mtimeMs: stat.mtimeMs,
          sha256: sha256Hex(fs.readFileSync(file.abs)),
        });
        entries.push(candidate);
        actions.push({ type: "report-archive", candidate });
      }
    }
  }

  // --- opt-in git worktrees ----------------------------------------------------
  let worktreeContext = null;
  if (opts.worktrees) {
    worktreeContext = scanWorktrees(rootAbs, opts, nowMs, entries, actions);
  }

  return { entries, actions, worktreeContext };
}

function runGit(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    error: result.error ?? null,
  };
}

function resolveBaseRef(rootAbs, opts) {
  const candidates = opts.base ? [opts.base] : ["origin/HEAD", "origin/main", "main"];
  for (const ref of candidates) {
    const res = runGit(["rev-parse", "--verify", `${ref}^{commit}`], rootAbs);
    if (res.ok) return { ref, sha: res.stdout.trim() };
    if (opts.base) throw new UsageError(`could not resolve --base ref: ${opts.base}`);
  }
  throw new UsageError(`could not resolve worktree base ref (tried ${candidates.join(", ")}); pass --base <ref>`);
}

function parseWorktreePorcelain(text) {
  const blocks = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line === "") {
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (!current) current = { path: null, head: null, branch: null, locked: null, prunable: null };
    if (line.startsWith("worktree ")) current.path = line.slice("worktree ".length);
    else if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim();
    else if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).trim();
    else if (line === "locked" || line.startsWith("locked ")) current.locked = line.slice("locked".length).trim() || "locked";
    else if (line === "prunable" || line.startsWith("prunable ")) current.prunable = line.slice("prunable".length).trim() || "prunable";
  }
  if (current) blocks.push(current);
  return blocks.filter((block) => block.path);
}

function scanWorktrees(rootAbs, opts, nowMs, entries, actions) {
  const inside = runGit(["rev-parse", "--is-inside-work-tree"], rootAbs);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    throw new UsageError("--worktrees requires a git repository");
  }
  const topRes = runGit(["rev-parse", "--show-toplevel"], rootAbs);
  if (!topRes.ok) throw new UsageError("--worktrees could not resolve git worktree top level");
  const topLevel = fs.realpathSync(path.resolve(topRes.stdout.trim()));
  const base = resolveBaseRef(rootAbs, opts);

  const listRes = runGit(["worktree", "list", "--porcelain"], topLevel);
  if (!listRes.ok) throw new UsageError(`git worktree list failed: ${listRes.stderr.trim()}`);
  const blocks = parseWorktreePorcelain(listRes.stdout);

  const context = { topLevel, base, metadataCount: 0 };
  const seenMetadata = new Set();

  // Detect prunable metadata that porcelain may omit (e.g. stale Windows paths).
  const pruneDry = runGit(["worktree", "prune", "--dry-run", "--verbose"], topLevel);
  if (pruneDry.ok) {
    for (const line of pruneDry.stdout.split(/\r?\n/)) {
      const match = /^Removing\s+(.+?)(?::.*)?$/.exec(line.trim());
      if (match) {
        const metaPath = match[1];
        if (!seenMetadata.has(metaPath)) {
          seenMetadata.add(metaPath);
          const candidate = makeCandidate("PRUNE", {
            kind: "worktree-metadata",
            path: metaPath,
            agent: "-",
            ageMs: 0,
            size: 0,
            reason: "prunable git worktree metadata",
          });
          entries.push(candidate);
          actions.push({ type: "worktree-metadata", candidate });
          context.metadataCount += 1;
        }
      }
    }
  }

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const isMain = index === 0;
    if (isMain) continue;
    const rawPath = block.path;
    const pathAbs = path.resolve(rawPath);
    const exists = Boolean(lstatOrNull(pathAbs));
    const normPath = normalizeRel(pathAbs);

    if (block.prunable || !exists) {
      if (!seenMetadata.has(rawPath) && !seenMetadata.has(normPath)) {
        seenMetadata.add(rawPath);
        const candidate = makeCandidate("PRUNE", {
          kind: "worktree-metadata",
          path: normPath,
          agent: "-",
          ageMs: 0,
          size: 0,
          reason: block.prunable ? `prunable worktree metadata (${block.prunable})` : "worktree metadata points to missing directory",
        });
        entries.push(candidate);
        actions.push({ type: "worktree-metadata", candidate });
        context.metadataCount += 1;
      }
      continue;
    }

    const stat = lstatOrNull(pathAbs);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs: 0, size: 0, reason: "not a regular worktree directory" }));
      continue;
    }
    const realPath = fs.realpathSync(pathAbs);
    if (realPath === topLevel || pathAbs === topLevel) continue; // main/current worktree
    if (realPath === rootAbs || isInside(realPath, rootAbs)) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs: 0, size: 0, reason: "current project worktree" }));
      continue;
    }
    if (block.locked !== null) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs: 0, size: 0, reason: `locked (${block.locked})` }));
      continue;
    }
    const ageMs = Math.max(0, nowMs - stat.mtimeMs);
    if (ageMs <= opts.olderThanMs) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs, size: 0, reason: "worktree younger than cutoff" }));
      continue;
    }
    const cleanRes = runGit(["status", "--porcelain", "--ignored"], pathAbs);
    if (!cleanRes.ok) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs, size: 0, reason: `git status failed: ${cleanRes.stderr.trim()}` }));
      continue;
    }
    if (cleanRes.stdout.trim() !== "") {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs, size: 0, reason: "dirty (tracked/untracked/ignored changes)" }));
      continue;
    }
    const headRes = runGit(["rev-parse", "HEAD"], pathAbs);
    if (!headRes.ok) {
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs, size: 0, reason: "could not resolve worktree HEAD" }));
      continue;
    }
    const headSha = headRes.stdout.trim();
    const mergedRes = runGit(["merge-base", "--is-ancestor", headSha, base.sha], topLevel);
    if (!mergedRes.ok) {
      const reason = mergedRes.status === 1 ? `not merged into ${base.ref}` : `merge-base check failed: ${mergedRes.stderr.trim()}`;
      entries.push(makeCandidate("KEEP", { kind: "worktree", path: normPath, agent: "-", ageMs, size: 0, reason }));
      continue;
    }
    const candidate = makeCandidate("PRUNE", {
      kind: "worktree",
      path: normPath,
      agent: "-",
      ageMs,
      size: 0,
      reason: `clean, merged into ${base.ref}, older than cutoff`,
    });
    entries.push(candidate);
    actions.push({
      type: "worktree-remove",
      candidate,
      absPath: pathAbs,
      rawPath,
      headSha,
      branch: block.branch ?? "detached",
    });
  }
  return context;
}

function buildCheckpointStub(candidate, archiveId, archiveRel, archivedAt) {
  return [
    `<!-- ${STUB_MARKER} archiveId=${archiveId} agent=${candidate.agent} -->`,
    `# Checkpoint archived (agents:prune)`,
    "",
    `- agent: ${candidate.agent}`,
    `- finalStatus: ${candidate.finalStatus ?? "unknown"}`,
    `- sessionID: ${candidate.sessionID ?? "-"}`,
    `- archiveId: ${archiveId}`,
    `- archivePath: ${ARCHIVE_DIR_REL}/${archiveId}/${archiveRel}`,
    `- sha256: ${candidate.sha256}`,
    `- originalSize: ${candidate.size}`,
    `- archivedAt: ${archivedAt}`,
    `- restore: node .agents/tools/agents-prune.mjs --project . --restore ${archiveId} --apply`,
    "",
  ].join("\n");
}

function buildReportStub(candidate, archiveId, archiveRel, archivedAt) {
  return [
    `<!-- ${STUB_MARKER} archiveId=${archiveId} kind=report path=${candidate.path} -->`,
    `archived: .agents/reports/${archiveRel.replace(/^reports\//, "")}`,
    `archivePath: ${ARCHIVE_DIR_REL}/${archiveId}/${archiveRel}`,
    `archiveId: ${archiveId}`,
    `sha256: ${candidate.sha256}`,
    `size: ${candidate.size}`,
    `archivedAt: ${archivedAt}`,
    `restore: node .agents/tools/agents-prune.mjs --project . --restore ${archiveId} --apply`,
    "",
  ].join("\n");
}

let tmpCounter = 0;

function writeAtomicAbs(rootAbs, absPath, content) {
  assertNoSymlinkComponents(rootAbs, absPath);
  const dirAbs = path.dirname(absPath);
  const dirStat = lstatOrNull(dirAbs);
  if (dirStat && dirStat.isSymbolicLink()) throw new RefusalError(`refusing symlink directory: ${dirAbs}`);
  fs.mkdirSync(dirAbs, { recursive: true });
  tmpCounter += 1;
  const tmpPath = path.join(dirAbs, `.${path.basename(absPath)}.tmp-${process.pid}-${Date.now()}-${tmpCounter}`);
  try {
    fs.writeFileSync(tmpPath, content, { mode: 0o644 });
    fs.renameSync(tmpPath, absPath);
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function writeManifestAtomic(rootAbs, archive) {
  const manifestAbs = path.join(archive.dirAbs, "manifest.json");
  writeAtomicAbs(rootAbs, manifestAbs, `${JSON.stringify(archive.manifest, null, 2)}\n`);
}

function candidateKey(candidate) {
  return `${candidate.kind}|${candidate.path}|${candidate.agent}|${candidate.sessionId ?? ""}`;
}

function verifySourceForArchive(rootAbs, candidate, fail) {
  const abs = path.join(rootAbs, candidate.path);
  const stat = lstatOrNull(abs);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) fail(`source disappeared or changed type: ${candidate.path}`);
  if (stat.mtimeMs !== candidate.mtimeMs || stat.size !== candidate.size) fail(`source mtime/size changed since classification: ${candidate.path}`);
  const buf = fs.readFileSync(abs);
  if (sha256Hex(buf) !== candidate.sha256) fail(`source hash changed since classification: ${candidate.path}`);
  return buf;
}

function executePruneApply(rootAbs, status, plan, opts, nowMs) {
  const completedKeys = new Set();
  const stats = { archived: 0, pruned: 0, removedSessions: 0, bytesArchived: 0 };
  let archive = null;
  let archiveRootCreated = false;
  let manifestPath = null;
  const fail = (message) => {
    throw new RuntimeFailure(message, manifestPath ? normalizeRel(path.relative(rootAbs, manifestPath)) : null);
  };
  const ensureArchive = () => {
    if (archive) return archive;
    const archiveRoot = path.join(rootAbs, ARCHIVE_DIR_REL);
    const rootStat = lstatOrNull(archiveRoot);
    assertNoSymlinkComponents(rootAbs, path.join(archiveRoot, ".probe"));
    if (!rootStat) {
      fs.mkdirSync(archiveRoot, { recursive: true });
      archiveRootCreated = true;
    } else if (!rootStat.isDirectory()) {
      fail(`archive root is not a directory: ${ARCHIVE_DIR_REL}`);
    }
    const baseId = new Date(nowMs).toISOString().replace(/[-:.]/g, "");
    let id = baseId;
    let suffix = 2;
    while (lstatOrNull(path.join(archiveRoot, id))) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const dirAbs = path.join(archiveRoot, id);
    fs.mkdirSync(dirAbs);
    const manifestRel = normalizeRel(path.relative(rootAbs, path.join(dirAbs, "manifest.json")));
    archive = {
      id,
      dirAbs,
      manifestRel,
      manifest: {
        schemaVersion: ARCHIVE_SCHEMA_VERSION,
        archiveId: id,
        createdAt: new Date(nowMs).toISOString(),
        tool: "agents-prune",
        olderThanMs: opts.olderThanMs,
        olderThan: opts.olderThanRaw,
        files: [],
        removedSessions: [],
        statusBackup: null,
        statusSha256: null,
        worktrees: [],
      },
    };
    manifestPath = path.join(dirAbs, "manifest.json");
    return archive;
  };
  const cleanupEmptyArchive = () => {
    if (!archive) return;
    const noWork = stats.archived === 0 && stats.removedSessions === 0 && stats.pruned === 0;
    if (noWork) {
      try {
        fs.rmSync(archive.dirAbs, { recursive: true, force: true });
        if (archiveRootCreated) {
          const archiveRoot = path.join(rootAbs, ARCHIVE_DIR_REL);
          try {
            if (fs.readdirSync(archiveRoot).length === 0) fs.rmdirSync(archiveRoot);
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore cleanup failure
      }
    }
  };

  try {
    // --- session pruning (atomic status rewrite) --------------------------------
    const sessionActions = plan.actions.filter((action) => action.type === "session-prune");
    if (sessionActions.length > 0) {
      let live;
      try {
        live = loadStatus(rootAbs);
      } catch (error) {
        fail(`cannot re-read status.json: ${error.message}`);
      }
      if ((live.rawText ?? null) !== (status.rawText ?? null)) fail("status.json changed since classification");
      const archiveRef = ensureArchive();
      const rawBuf = Buffer.from(live.rawText, "utf8");
      const rawSha = sha256Hex(rawBuf);
      const backupAbs = path.join(archiveRef.dirAbs, "status.json");
      writeAtomicAbs(rootAbs, backupAbs, rawBuf);
      if (sha256Hex(fs.readFileSync(backupAbs)) !== rawSha) fail("archived status.json verification failed");
      archiveRef.manifest.statusBackup = "status.json";
      archiveRef.manifest.statusSha256 = rawSha;
      for (const action of sessionActions) {
        archiveRef.manifest.removedSessions.push({
          id: action.candidate.sessionId,
          path: STATUS_REL,
          record: action.candidate.record,
        });
      }
      writeManifestAtomic(rootAbs, archiveRef);
      const next = JSON.parse(JSON.stringify(live.data));
      for (const action of sessionActions) delete next.sessions[action.candidate.sessionId];
      const statusAbs = path.join(rootAbs, STATUS_REL);
      assertMutableTarget(rootAbs, STATUS_REL);
      const curStat = lstatOrNull(statusAbs);
      if (!curStat || curStat.isSymbolicLink() || !curStat.isFile()) fail("status.json disappeared or changed type");
      if (fs.readFileSync(statusAbs, "utf8") !== live.rawText) fail("status.json changed before atomic rewrite");
      writeAtomicAbs(rootAbs, statusAbs, `${JSON.stringify(next, null, 2)}\n`);
      for (const action of sessionActions) {
        completedKeys.add(candidateKey(action.candidate));
        stats.removedSessions += 1;
      }
    }

    // --- checkpoint + report archiving ------------------------------------------
    const fileActions = plan.actions.filter((action) => action.type === "checkpoint-archive" || action.type === "report-archive");
    for (const action of fileActions) {
      const candidate = action.candidate;
      assertMutableTarget(rootAbs, candidate.path);
      let buf = verifySourceForArchive(rootAbs, candidate, fail);
      const archiveRef = ensureArchive();
      const archiveRel = action.type === "checkpoint-archive"
        ? `checkpoints/${candidate.agent}.md`
        : `reports/${candidate.path.slice(`${REPORTS_DIR_REL}/`.length)}`;
      const archiveAbs = path.join(archiveRef.dirAbs, archiveRel);
      writeAtomicAbs(rootAbs, archiveAbs, buf);
      const archivedBuf = fs.readFileSync(archiveAbs);
      if (archivedBuf.length !== candidate.size || sha256Hex(archivedBuf) !== candidate.sha256) {
        fail(`archive verification failed for ${candidate.path}`);
      }
      const fileEntry = {
        kind: candidate.kind,
        agent: candidate.agent,
        path: candidate.path,
        archivePath: archiveRel,
        sha256: candidate.sha256,
        size: candidate.size,
        mtimeMs: candidate.mtimeMs,
        reason: candidate.reason,
        archivedAt: archiveRef.manifest.createdAt,
      };
      if (candidate.kind === "checkpoint") {
        fileEntry.finalStatus = candidate.finalStatus ?? "unknown";
        fileEntry.sessionID = candidate.sessionID ?? null;
      }
      if (candidate.kind === "report") fileEntry.stubPath = candidate.stubPath;
      archiveRef.manifest.files.push(fileEntry);
      writeManifestAtomic(rootAbs, archiveRef);
      buf = verifySourceForArchive(rootAbs, candidate, fail);
      if (candidate.kind === "checkpoint") {
        const stub = buildCheckpointStub(candidate, archiveRef.id, archiveRel, archiveRef.manifest.createdAt);
        const sourceAbs = path.join(rootAbs, candidate.path);
        writeAtomicAbs(rootAbs, sourceAbs, stub);
      } else {
        const stubAbs = path.join(rootAbs, candidate.stubPath);
        assertMutableTarget(rootAbs, candidate.stubPath);
        writeAtomicAbs(rootAbs, stubAbs, buildReportStub(candidate, archiveRef.id, archiveRel, archiveRef.manifest.createdAt));
        verifySourceForArchive(rootAbs, candidate, fail);
        fs.unlinkSync(path.join(rootAbs, candidate.path));
      }
      completedKeys.add(candidateKey(candidate));
      stats.archived += 1;
      stats.bytesArchived += candidate.size;
    }

    // --- opt-in git worktrees ---------------------------------------------------
    if (opts.worktrees && plan.worktreeContext) {
      const metaActions = plan.actions.filter((action) => action.type === "worktree-metadata");
      const removeActions = plan.actions.filter((action) => action.type === "worktree-remove");
      if (metaActions.length > 0) {
        const pruneRes = runGit(["worktree", "prune"], rootAbs);
        if (!pruneRes.ok) fail(`git worktree prune failed: ${pruneRes.stderr.trim()}`);
        for (const action of metaActions) {
          completedKeys.add(candidateKey(action.candidate));
          stats.pruned += 1;
          if (archive) {
            archive.manifest.worktrees.push({ path: action.candidate.path, action: "pruned-metadata" });
            writeManifestAtomic(rootAbs, archive);
          }
        }
      }
      for (const action of removeActions) {
        const candidate = action.candidate;
        const stat = lstatOrNull(action.absPath);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) fail(`worktree changed or disappeared: ${candidate.path}`);
        const cleanRes = runGit(["status", "--porcelain", "--ignored"], action.absPath);
        if (!cleanRes.ok || cleanRes.stdout.trim() !== "") fail(`worktree no longer clean: ${candidate.path}`);
        const mergedRes = runGit(["merge-base", "--is-ancestor", action.headSha, plan.worktreeContext.base.sha], plan.worktreeContext.topLevel);
        if (!mergedRes.ok) fail(`worktree no longer merged into ${plan.worktreeContext.base.ref}: ${candidate.path}`);
        const removeRes = runGit(["worktree", "remove", action.rawPath], rootAbs);
        if (!removeRes.ok) fail(`git worktree remove failed for ${candidate.path}: ${removeRes.stderr.trim()}`);
        completedKeys.add(candidateKey(candidate));
        stats.pruned += 1;
        if (archive) {
          archive.manifest.worktrees.push({ path: candidate.path, branch: action.branch, headSha: action.headSha, action: "removed" });
          writeManifestAtomic(rootAbs, archive);
        }
      }
    }
  } catch (error) {
    if (error instanceof RuntimeFailure) {
      cleanupEmptyArchive();
      error.completedKeys = completedKeys;
      error.stats = stats;
      error.archiveId = archive ? archive.id : null;
      error.manifestPath = manifestPath ? normalizeRel(path.relative(rootAbs, manifestPath)) : null;
    }
    throw error;
  }

  return {
    completedKeys,
    stats,
    archiveId: archive ? archive.id : null,
    manifestPath: manifestPath ? normalizeRel(path.relative(rootAbs, manifestPath)) : null,
  };
}

function loadManifest(rootAbs, archiveId) {
  const archiveRoot = path.join(rootAbs, ARCHIVE_DIR_REL);
  const dirAbs = path.join(archiveRoot, archiveId);
  assertNoSymlinkComponents(rootAbs, path.join(dirAbs, "manifest.json"));
  const stat = lstatOrNull(dirAbs);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw new UsageError(`archive not found: ${archiveId}`);
  const manifestAbs = path.join(dirAbs, "manifest.json");
  const mstat = lstatOrNull(manifestAbs);
  if (!mstat || mstat.isSymbolicLink() || !mstat.isFile()) throw new RuntimeFailure(`archive manifest missing or unsafe: ${archiveId}`, normalizeRel(path.relative(rootAbs, manifestAbs)));
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestAbs, "utf8"));
  } catch (error) {
    throw new RuntimeFailure(`archive manifest is not valid JSON: ${error.message}`, normalizeRel(path.relative(rootAbs, manifestAbs)));
  }
  if (!isPlainObject(manifest)) throw new RuntimeFailure("archive manifest must be an object", normalizeRel(path.relative(rootAbs, manifestAbs)));
  if (!Array.isArray(manifest.files)) manifest.files = [];
  if (!Array.isArray(manifest.removedSessions)) manifest.removedSessions = [];
  return { dirAbs, manifestAbs, manifestRel: normalizeRel(path.relative(rootAbs, manifestAbs)), manifest };
}

function runPruneMode(rootAbs, opts, nowMs) {
  printHeader(rootAbs, opts);
  let status = null;
  let statusError = null;
  try {
    status = loadStatus(rootAbs);
  } catch (error) {
    if (error instanceof StatusError) statusError = error;
    else throw error;
  }
  const lock = inspectLock(rootAbs, nowMs);
  const guard = guardReport(status, statusError, lock, opts.olderThanMs, nowMs);
  console.log(guard.guardLine);
  const needsRefuse = guard.refuse && !(guard.bypassableByForce && opts.force);

  if (opts.mode === "dry-run") {
    if (needsRefuse && statusError) {
      console.log(`would refuse (exit 2): ${guard.refusalReason}`);
      const summary = { candidates: 0, eligible: 0, archived: 0, pruned: 0, removedSessions: 0, bytesArchived: 0, archiveId: "-" };
      console.log(formatSummary(summary));
      console.log("next: nothing to do");
      if (opts.json) console.log(JSON.stringify(buildJsonResult(rootAbs, opts, guard, [], summary, { refusal: { exitCode: 2, reason: guard.refusalReason } }), null, 2));
      return;
    }
    if (needsRefuse) console.log(`would refuse (exit 2): ${guard.refusalReason}`);
    const plan = buildPlan(rootAbs, status, opts, nowMs);
    for (const entry of plan.entries) console.log(formatCandidate(entry));
    const eligibleEntries = plan.entries.filter((entry) => entry.action !== "KEEP" && entry.action !== "SKIP");
    const summary = {
      candidates: plan.entries.length,
      eligible: eligibleEntries.length,
      archived: eligibleEntries.filter((e) => e.action === "ARCHIVE" || e.action === "ARCHIVE-STUB").length,
      pruned: eligibleEntries.filter((e) => e.action === "PRUNE" && e.kind !== "session").length,
      removedSessions: eligibleEntries.filter((e) => e.action === "PRUNE" && e.kind === "session").length,
      bytesArchived: eligibleEntries.filter((e) => e.action === "ARCHIVE" || e.action === "ARCHIVE-STUB").reduce((sum, e) => sum + (e.size ?? 0), 0),
      archiveId: "-",
    };
    console.log(formatSummary(summary));
    const next = needsRefuse ? "nothing to do" : eligibleEntries.length > 0 ? applyCommand(rootAbs, opts) : "nothing to do";
    console.log(`next: ${next}`);
    if (opts.json) console.log(JSON.stringify(buildJsonResult(rootAbs, opts, guard, plan.entries, summary, { next, refusal: needsRefuse ? { exitCode: 2, reason: guard.refusalReason } : null }), null, 2));
    return;
  }

  // apply
  if (needsRefuse) {
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, refusal: { exitCode: 2, reason: guard.refusalReason } }, null, 2));
    console.error(`refused (exit 2): ${guard.refusalReason}`);
    process.exitCode = 2;
    return;
  }
  const entered = acquireLockAndRecheck(rootAbs, opts, nowMs, guard);
  if (!entered.ok) {
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, refusal: { exitCode: 2, reason: entered.reason } }, null, 2));
    console.error(`refused (exit 2): ${entered.reason}`);
    process.exitCode = 2;
    return;
  }
  let plan = null;
  try {
    plan = buildPlan(rootAbs, entered.status, opts, nowMs);
    let result;
    try {
      result = executePruneApply(rootAbs, entered.status, plan, opts, nowMs);
    } catch (error) {
      if (!(error instanceof RuntimeFailure)) throw error;
      const completed = error.completedKeys ?? new Set();
      for (const entry of plan.entries) {
        if (entry.action === "KEEP" || entry.action === "SKIP" || completed.has(candidateKey(entry))) console.log(formatCandidate(entry));
      }
      const stats = error.stats ?? { archived: 0, pruned: 0, removedSessions: 0, bytesArchived: 0 };
      const summary = {
        candidates: plan.entries.length,
        eligible: completed.size,
        archived: stats.archived,
        pruned: stats.pruned,
        removedSessions: stats.removedSessions,
        bytesArchived: stats.bytesArchived,
        archiveId: error.archiveId ?? "-",
      };
      console.log(formatSummary(summary));
      console.log(`next: ${applyCommand(rootAbs, opts)}`);
      if (error.manifestPath) console.error(`manifest: ${error.manifestPath}`);
      console.error(`agents-prune: partial failure: ${error.message}`);
      if (opts.json) console.log(JSON.stringify(buildJsonResult(rootAbs, opts, guard, plan.entries, summary, { error: error.message, manifestPath: error.manifestPath, archiveId: summary.archiveId }), null, 2));
      process.exitCode = 1;
      return;
    }
    for (const entry of plan.entries) {
      if (entry.action === "KEEP" || entry.action === "SKIP" || result.completedKeys.has(candidateKey(entry))) console.log(formatCandidate(entry));
    }
    const eligibleEntries = plan.entries.filter((entry) => entry.action !== "KEEP" && entry.action !== "SKIP");
    const summary = {
      candidates: plan.entries.length,
      eligible: eligibleEntries.length,
      archived: result.stats.archived,
      pruned: result.stats.pruned,
      removedSessions: result.stats.removedSessions,
      bytesArchived: result.stats.bytesArchived,
      archiveId: result.archiveId ?? "-",
    };
    console.log(formatSummary(summary));
    console.log("next: nothing to do");
    if (opts.json) console.log(JSON.stringify(buildJsonResult(rootAbs, opts, guard, plan.entries, summary, { archiveId: summary.archiveId, manifestPath: result.manifestPath, completedKeys: [...result.completedKeys] }), null, 2));
  } finally {
    entered.release();
  }
}

function runRestoreMode(rootAbs, opts, nowMs) {
  printHeader(rootAbs, opts);
  const { guard, refusal } = precheckGuard(rootAbs, opts, nowMs);
  console.log(guard.guardLine);
  if (refusal) {
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, restore: opts.restore, refusal: { exitCode: 2, reason: refusal } }, null, 2));
    console.error(`refused (exit 2): ${refusal}`);
    process.exitCode = 2;
    return;
  }
  const entered = acquireLockAndRecheck(rootAbs, opts, nowMs, guard);
  if (!entered.ok) {
    console.error(`refused (exit 2): ${entered.reason}`);
    process.exitCode = 2;
    return;
  }
  try {
    const archive = loadManifest(rootAbs, opts.restore);
    const manifestPath = archive.manifestRel;
    const conflict = (message) => {
      throw new RefusalError(message);
    };
    const fail = (message) => {
      throw new RuntimeFailure(message, manifestPath);
    };
    const filePlan = [];
    for (const fileEntry of archive.manifest.files) {
      if (!isPlainObject(fileEntry) || typeof fileEntry.path !== "string" || typeof fileEntry.archivePath !== "string") {
        fail("manifest file entry is malformed");
      }
      if (fileEntry.archivePath.startsWith("/") || fileEntry.archivePath.split("/").includes("..")) fail(`unsafe archivePath in manifest: ${fileEntry.archivePath}`);
      assertMutableTarget(rootAbs, fileEntry.path);
      const archiveAbs = path.join(archive.dirAbs, fileEntry.archivePath);
      assertNoSymlinkComponents(rootAbs, archiveAbs);
      const archiveStat = lstatOrNull(archiveAbs);
      if (!archiveStat || archiveStat.isSymbolicLink() || !archiveStat.isFile()) fail(`archived file missing: ${fileEntry.archivePath}`);
      const buf = fs.readFileSync(archiveAbs);
      if (buf.length !== fileEntry.size || sha256Hex(buf) !== fileEntry.sha256) fail(`archived file hash/size mismatch: ${fileEntry.archivePath}`);
      const targetAbs = path.join(rootAbs, fileEntry.path);
      const current = lstatOrNull(targetAbs);
      if (current && current.isSymbolicLink()) conflict(`restore target is a symlink: ${fileEntry.path}`);
      let action = "RESTORE";
      let reason = "target missing";
      if (current && current.isFile()) {
        const currentHash = sha256Hex(fs.readFileSync(targetAbs));
        if (currentHash === fileEntry.sha256) {
          action = "SKIP";
          reason = "target already matches archived content";
        } else if (fileEntry.kind === "checkpoint" && isStubForArchive(targetAbs, opts.restore)) {
          reason = "replace archive stub";
        } else {
          if (!opts.force) conflict(`conflicting restore target: ${fileEntry.path} (use --force to overwrite)`);
          reason = "overwrite conflicting target (--force)";
        }
      }
      let stubAbs = null;
      let stubExists = false;
      if (typeof fileEntry.stubPath === "string") {
        assertMutableTarget(rootAbs, fileEntry.stubPath);
        stubAbs = path.join(rootAbs, fileEntry.stubPath);
        const stubStat = lstatOrNull(stubAbs);
        if (stubStat && stubStat.isSymbolicLink()) conflict(`restore stub target is a symlink: ${fileEntry.stubPath}`);
        if (stubStat && stubStat.isFile()) {
          stubExists = true;
          if (!isStubForArchive(stubAbs, opts.restore) && !opts.force) {
            conflict(`conflicting restore stub target: ${fileEntry.stubPath} (use --force to overwrite)`);
          }
          if (action === "SKIP") {
            action = "RESTORE";
            reason = "remove stale archive pointer stub";
          }
        }
      }
      filePlan.push({ entry: fileEntry, buf, targetAbs, stubAbs, stubExists, action, reason });
    }
    const sessionPlan = [];
    const liveStatus = loadStatus(rootAbs);
    for (const item of archive.manifest.removedSessions) {
      if (!isPlainObject(item) || typeof item.id !== "string" || !isPlainObject(item.record)) fail("manifest removedSessions entry is malformed");
      const existing = liveStatus.data.sessions[item.id];
      let action = "RESTORE";
      let reason = "reinsert recorded session";
      if (existing !== undefined) {
        if (isDeepStrictEqual(existing, item.record)) {
          action = "SKIP";
          reason = "session already present with identical record";
        } else if (!opts.force) {
          conflict(`conflicting restore session: ${item.id} (use --force to overwrite)`);
        } else {
          reason = "overwrite conflicting session (--force)";
        }
      }
      sessionPlan.push({ id: item.id, record: item.record, action, reason });
    }

    const completedKeys = new Set();
    const entries = [];
    let archivedCount = 0;
    let sessionsRestored = 0;
    for (const item of filePlan) {
      const key = `restore-file|${item.entry.path}`;
      const entry = makeCandidate(item.action, {
        kind: item.entry.kind,
        path: item.entry.path,
        agent: item.entry.agent ?? "-",
        ageMs: 0,
        size: item.entry.size ?? 0,
        reason: item.reason,
      });
      entries.push({ entry, key });
    }
    for (const item of sessionPlan) {
      const key = `restore-session|${item.id}`;
      const entry = makeCandidate(item.action, {
        kind: "session",
        path: STATUS_REL,
        agent: item.id,
        ageMs: 0,
        size: Buffer.byteLength(JSON.stringify(item.record)),
        reason: item.reason,
      });
      entries.push({ entry, key });
    }
    try {
      for (const item of filePlan) {
        if (item.action !== "RESTORE") continue;
        writeAtomicAbs(rootAbs, item.targetAbs, item.buf);
        if (typeof item.entry.mtimeMs === "number" && Number.isFinite(item.entry.mtimeMs)) {
          fs.utimesSync(item.targetAbs, item.entry.mtimeMs / 1000, item.entry.mtimeMs / 1000);
        }
        if (item.stubAbs && lstatOrNull(item.stubAbs)) {
          const sstat = lstatOrNull(item.stubAbs);
          if (sstat && sstat.isFile()) fs.unlinkSync(item.stubAbs);
        }
        completedKeys.add(`restore-file|${item.entry.path}`);
        archivedCount += 1;
      }
      const toAdd = sessionPlan.filter((item) => item.action === "RESTORE");
      if (toAdd.length > 0) {
        const curText = liveStatus.exists ? fs.readFileSync(path.join(rootAbs, STATUS_REL), "utf8") : null;
        if (liveStatus.exists && curText !== liveStatus.rawText) fail("status.json changed during restore");
        const next = liveStatus.exists
          ? JSON.parse(JSON.stringify(liveStatus.data))
          : { updatedAt: new Date(nowMs).toISOString(), agents: {}, sessions: {} };
        for (const item of toAdd) {
          next.sessions[item.id] = JSON.parse(JSON.stringify(item.record));
          completedKeys.add(`restore-session|${item.id}`);
          sessionsRestored += 1;
        }
        assertMutableTarget(rootAbs, STATUS_REL);
        writeAtomicAbs(rootAbs, path.join(rootAbs, STATUS_REL), `${JSON.stringify(next, null, 2)}\n`);
      }
    } catch (error) {
      if (error instanceof RuntimeFailure) {
        for (const { entry, key } of entries) {
          if (entry.action === "SKIP" || completedKeys.has(key)) console.log(formatCandidate(entry));
        }
        const summary = {
          candidates: entries.length,
          eligible: entries.filter(({ entry }) => entry.action !== "KEEP" && entry.action !== "SKIP").length,
          archived: archivedCount,
          pruned: 0,
          removedSessions: sessionsRestored,
          bytesArchived: 0,
          archiveId: opts.restore,
        };
        console.log(formatSummary(summary));
        if (manifestPath) console.error(`manifest: ${manifestPath}`);
        console.error(`agents-prune: restore partial failure: ${error.message}`);
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    for (const { entry } of entries) console.log(formatCandidate(entry));
    const summary = {
      candidates: entries.length,
      eligible: entries.filter(({ entry }) => entry.action !== "KEEP" && entry.action !== "SKIP").length,
      archived: archivedCount,
      pruned: 0,
      removedSessions: sessionsRestored,
      bytesArchived: 0,
      archiveId: opts.restore,
    };
    console.log(formatSummary(summary));
    console.log("next: nothing to do");
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, restore: opts.restore, entries: entries.map(({ entry }) => serializeCandidate(entry)), summary }, null, 2));
  } catch (error) {
    if (error instanceof RefusalError) {
      console.error(`refused (exit 2): ${error.message}`);
      process.exitCode = 2;
      return;
    }
    if (error instanceof RuntimeFailure) {
      if (error.manifestPath) console.error(`manifest: ${error.manifestPath}`);
      console.error(`agents-prune: restore failed: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  } finally {
    entered.release();
  }
}

function runPurgeMode(rootAbs, opts, nowMs) {
  printHeader(rootAbs, opts);
  const { guard, refusal } = precheckGuard(rootAbs, opts, nowMs);
  console.log(guard.guardLine);
  if (refusal) {
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, purgeArchive: true, refusal: { exitCode: 2, reason: refusal } }, null, 2));
    console.error(`refused (exit 2): ${refusal}`);
    process.exitCode = 2;
    return;
  }
  const entered = acquireLockAndRecheck(rootAbs, opts, nowMs, guard);
  if (!entered.ok) {
    console.error(`refused (exit 2): ${entered.reason}`);
    process.exitCode = 2;
    return;
  }
  try {
    const archiveRoot = path.join(rootAbs, ARCHIVE_DIR_REL);
    const entries = [];
    const rootStat = lstatOrNull(archiveRoot);
    if (rootStat && rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
      const names = fs.readdirSync(archiveRoot).sort();
      for (const name of names) {
        const abs = path.join(archiveRoot, name);
        const stat = lstatOrNull(abs);
        if (!stat) continue;
        if (stat.isSymbolicLink()) {
          entries.push(makeCandidate("SKIP", { kind: "archive", path: `${ARCHIVE_DIR_REL}/${name}`, agent: "-", ageMs: 0, size: 0, reason: "symlink skipped" }));
          continue;
        }
        if (!stat.isDirectory()) continue;
        const ageMs = Math.max(0, nowMs - stat.mtimeMs);
        if (ageMs > opts.olderThanMs) {
          entries.push(makeCandidate("PRUNE", { kind: "archive", path: `${ARCHIVE_DIR_REL}/${name}`, agent: "-", ageMs, size: 0, reason: "archive older than explicit cutoff" }));
        } else {
          entries.push(makeCandidate("KEEP", { kind: "archive", path: `${ARCHIVE_DIR_REL}/${name}`, agent: "-", ageMs, size: 0, reason: "archive younger than cutoff" }));
        }
      }
    }
    const completedKeys = new Set();
    let pruned = 0;
    try {
      for (const entry of entries) {
        if (entry.action !== "PRUNE") continue;
        const abs = path.join(rootAbs, entry.path);
        assertMutableTarget(rootAbs, entry.path);
        const stat = lstatOrNull(abs);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw new RuntimeFailure(`archive changed or unsafe: ${entry.path}`, null);
        fs.rmSync(abs, { recursive: true });
        completedKeys.add(candidateKey(entry));
        pruned += 1;
      }
    } catch (error) {
      if (error instanceof RuntimeFailure) {
        for (const entry of entries) {
          if (entry.action !== "PRUNE" || completedKeys.has(candidateKey(entry))) console.log(formatCandidate(entry));
        }
        console.log(formatSummary({ candidates: entries.length, eligible: entries.filter((e) => e.action === "PRUNE").length, archived: 0, pruned, removedSessions: 0, bytesArchived: 0, archiveId: "-" }));
        console.error(`agents-prune: purge partial failure: ${error.message}`);
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    for (const entry of entries) {
      if (entry.action !== "PRUNE" || completedKeys.has(candidateKey(entry))) console.log(formatCandidate(entry));
    }
    const eligibleEntries = entries.filter((entry) => entry.action === "PRUNE");
    const summary = { candidates: entries.length, eligible: eligibleEntries.length, archived: 0, pruned, removedSessions: 0, bytesArchived: 0, archiveId: "-" };
    console.log(formatSummary(summary));
    console.log("next: nothing to do");
    if (opts.json) console.log(JSON.stringify({ command: "agents:prune", mode: opts.mode, purgeArchive: true, entries: entries.map(serializeCandidate), summary }, null, 2));
  } finally {
    entered.release();
  }
}

function precheckGuard(rootAbs, opts, nowMs) {
  let status = null;
  let statusError = null;
  try {
    status = loadStatus(rootAbs);
  } catch (error) {
    if (error instanceof StatusError) statusError = error;
    else throw error;
  }
  const lock = inspectLock(rootAbs, nowMs);
  const guard = guardReport(status, statusError, lock, opts.olderThanMs, nowMs);
  const refusal = guard.refuse && !(guard.bypassableByForce && opts.force) ? guard.refusalReason : null;
  return { guard, refusal };
}

function releaseLock(rootAbs, token) {
  const lockAbs = path.join(rootAbs, LOCK_REL);
  try {
    const parsed = JSON.parse(fs.readFileSync(lockAbs, "utf8"));
    if (parsed && parsed.pid === token.pid && parsed.startedAt === token.startedAt) fs.unlinkSync(lockAbs);
  } catch {
    // lock already gone or unreadable — leave it
  }
}

function acquireLockAndRecheck(rootAbs, opts, nowMs, guard) {
  if (guard && guard.bypassableByForce && opts.force) {
    const lockAbs = path.join(rootAbs, LOCK_REL);
    assertMutableTarget(rootAbs, LOCK_REL);
    const stat = lstatOrNull(lockAbs);
    if (stat && !stat.isSymbolicLink() && stat.isFile()) fs.unlinkSync(lockAbs);
  }
  const lockAbs = path.join(rootAbs, LOCK_REL);
  assertNoSymlinkComponents(rootAbs, lockAbs);
  fs.mkdirSync(path.dirname(lockAbs), { recursive: true });
  const token = { pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), argv: process.argv.slice(2) };
  try {
    fs.writeFileSync(lockAbs, `${JSON.stringify(token, null, 2)}\n`, { flag: "wx", mode: 0o644 });
  } catch (error) {
    if (error && error.code === "EEXIST") {
      const current = inspectLock(rootAbs, nowMs);
      return { ok: false, reason: `prune lock exists (pid=${current.pid ?? "?"}, stale=${Boolean(current.stale)})` };
    }
    throw error;
  }
  let status = null;
  let statusError = null;
  try {
    status = loadStatus(rootAbs);
  } catch (error) {
    if (error instanceof StatusError) statusError = error;
    else {
      releaseLock(rootAbs, token);
      throw error;
    }
  }
  const guard2 = guardReport(status, statusError, { exists: false }, opts.olderThanMs, nowMs);
  const refuse2 = guard2.refuse && !(guard2.bypassableByForce && opts.force);
  if (refuse2) {
    releaseLock(rootAbs, token);
    return { ok: false, reason: guard2.refusalReason };
  }
  return { ok: true, status, guard: guard2, release: () => releaseLock(rootAbs, token) };
}

function printHeader(rootAbs, opts) {
  const projectDisplay = opts.project ?? rootAbs;
  console.log(`agents:prune ${projectDisplay} root=${rootAbs} mode=${opts.mode} scope=${opts.scope.join(",")} older-than=${opts.olderThanRaw}`);
}

function escapeReason(reason) {
  return String(reason ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function formatCandidate(candidate) {
  return `candidate: ${candidate.action} kind=${candidate.kind} path=${candidate.path} agent=${candidate.agent ?? "-"} age=${formatDuration(candidate.ageMs ?? 0)} size=${candidate.size ?? 0} reason="${escapeReason(candidate.reason)}"`;
}

function formatSummary(summary) {
  return `summary: candidates=${summary.candidates} eligible=${summary.eligible} archived=${summary.archived} pruned=${summary.pruned} removedSessions=${summary.removedSessions} bytesArchived=${summary.bytesArchived} archiveId=${summary.archiveId}`;
}

function applyCommand(rootAbs, opts) {
  const parts = ["node", ".agents/tools/agents-prune.mjs", "--project", `"${rootAbs}"`, "--apply", "--older-than", opts.olderThanRaw];
  if (opts.worktrees) parts.push("--worktrees");
  if (opts.reports) parts.push("--reports");
  if (opts.force) parts.push("--force");
  return parts.join(" ");
}

function serializeCandidate(candidate) {
  return {
    action: candidate.action,
    kind: candidate.kind,
    path: candidate.path,
    agent: candidate.agent ?? "-",
    age: formatDuration(candidate.ageMs ?? 0),
    ageMs: candidate.ageMs ?? 0,
    size: candidate.size ?? 0,
    reason: candidate.reason ?? "",
  };
}

function buildJsonResult(rootAbs, opts, guard, entries, summary, extra = {}) {
  return {
    command: "agents:prune",
    project: opts.project ?? rootAbs,
    root: rootAbs,
    mode: opts.mode,
    scope: opts.scope,
    olderThan: { raw: opts.olderThanRaw, ms: opts.olderThanMs },
    maxCheckpointSize: opts.maxCheckpointBytes,
    guard: guard.guardLine.replace(/^guard: /, ""),
    candidates: entries.map(serializeCandidate),
    summary,
    refusal: extra.refusal ?? null,
    archiveId: extra.archiveId ?? null,
    manifestPath: extra.manifestPath ?? null,
    error: extra.error ?? null,
    next: extra.next ?? "nothing to do",
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`agents-prune: ${error.message}\n\n${USAGE}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (opts.json) {
    // Human-readable progress lines are suppressed so stdout is a single JSON document.
    console.log = (...args) => {
      const text = args.map(String).join(" ");
      if (text.startsWith("{") || text.startsWith("[")) process.stdout.write(`${text}\n`);
    };
  }
  try {
    const rootAbs = resolveRoot(opts.project);
    const nowMs = Date.now();
    if (opts.purgeArchive) runPurgeMode(rootAbs, opts, nowMs);
    else if (opts.restore !== null) runRestoreMode(rootAbs, opts, nowMs);
    else runPruneMode(rootAbs, opts, nowMs);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`agents-prune: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    if (error instanceof RefusalError) {
      console.error(`refused (exit 2): ${error.message}`);
      process.exitCode = 2;
      return;
    }
    if (error instanceof RuntimeFailure) {
      if (error.manifestPath) console.error(`manifest: ${error.manifestPath}`);
      console.error(`agents-prune: failure: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    console.error(`agents-prune: unexpected error: ${error && error.stack ? error.stack : String(error)}`);
    process.exitCode = 1;
  }
}

main();
