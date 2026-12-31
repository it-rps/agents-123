#!/usr/bin/env node
// Agent orchestration — session context usage helper (plain Node ESM, zero npm deps).
//
// Reads context-window usage from the local OpenCode background service via:
//   opencode api get "/api/experimental/session/<sessionID>/context/usage"
// The endpoint is experimental and may change across OpenCode versions; this
// tool degrades gracefully when the CLI or session is unavailable.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(HERE, "..", "..");
const ASSET_TOP_N = 10;
const ASSET_TOKEN_DIVISOR = 4;
const ASSET_WARN_BYTES = {
  instructions: 32 * 1024,
  contract: 40 * 1024,
  checkpoint: 20 * 1024,
  memory: 8 * 1024,
  report: 50 * 1024,
  state: 32 * 1024,
};
const ASSET_KIND_RULES = [
  {
    kind: "instructions",
    exact: "AGENTS.md",
    threshold: ASSET_WARN_BYTES.instructions,
    suggestion:
      "keep AGENTS.md focused on essential project rules; remove repeated history and move detailed references to README/docs, then link them",
  },
  {
    kind: "contract",
    prefix: ".agents/contracts/",
    threshold: ASSET_WARN_BYTES.contract,
    suggestion:
      "reference only the needed contract section in briefs; split or trim the contract",
  },
  {
    kind: "checkpoint",
    prefix: ".agents/state/checkpoints/",
    threshold: ASSET_WARN_BYTES.checkpoint,
    suggestion:
      "after a wave completes run `npm run agents:prune -- --apply`; keep checkpoints terse (paths, commands, decisions, next steps)",
  },
  {
    kind: "memory",
    prefix: ".agents/memory/",
    threshold: ASSET_WARN_BYTES.memory,
    suggestion:
      "trim memory to timeless bullets (briefs inject lean excerpts; move task state to checkpoints)",
  },
  {
    kind: "report",
    prefix: ".agents/reports/",
    threshold: ASSET_WARN_BYTES.report,
    suggestion:
      "archive old reports with `npm run agents:prune -- --reports --apply`; keep raw logs under .agents/reports/logs/",
  },
  {
    kind: "state",
    exact: ".agents/state/status.json",
    threshold: ASSET_WARN_BYTES.state,
    suggestion:
      "prune old completed/lost sessions with `npm run agents:prune -- --apply`",
  },
];

const CURRENT_LABEL = "orchestrator (current)";
const DEFAULT_LABEL = "current";
const WARN_PERCENT = 40;
const WARN_HEADROOM = 20_000;
const WARN_TEXT = `⚠ context ≥${WARN_PERCENT}% ของ window: เขียน checkpoint ทันที แล้วแบ่งงานให้ helper / ตัดงานต่อ`;
const TIMEOUT_MS = 15_000;

const USAGE = `Usage: node .agents/tools/context-usage.mjs [mode] [options] [sessionID]
       npm run agents:context -- [mode] [options] [sessionID]

Show context-window usage for an OpenCode session or scan local context assets.

Query mode (default; reads the local OpenCode experimental API):
  /api/experimental/session/<sessionID>/context/usage

Targets:
  (no args)          Current session from $OPENCODE_SESSION_ID
  <sessionID>        A specific session, e.g. ses_d5d8113e9ffe2d83bt2fIG4gpb
  --all, --roster    Every sessionID in .agents/state/status.json (sessions.*)
                     plus the current $OPENCODE_SESSION_ID (deduped, labeled
                     "${CURRENT_LABEL}")

Offline asset mode (no OpenCode API needed):
  --assets           Scan .agents/** context assets for prompt bloat and report
                     the largest files with bytes + estimated tokens
                     (bytes/${ASSET_TOKEN_DIVISOR}, rounded). Warnings when a
                     prompt-relevant file exceeds its budget:
                       instructions > ${ASSET_WARN_BYTES.instructions / 1024}KB (AGENTS.md)
                       contract   > ${ASSET_WARN_BYTES.contract / 1024}KB  (.agents/contracts/**)
                       checkpoint > ${ASSET_WARN_BYTES.checkpoint / 1024}KB  (.agents/state/checkpoints/**)
                       memory     > ${ASSET_WARN_BYTES.memory / 1024}KB   (.agents/memory/**)
                       report     > ${ASSET_WARN_BYTES.report / 1024}KB  (.agents/reports/**, excludes logs/)
                       status     > ${ASSET_WARN_BYTES.state / 1024}KB  (.agents/state/status.json)
                     .agents/state/archive/** is excluded from assets and
                     reported as separate archive totals. Symlinks are skipped.
                     Warnings include targeted suggestions; exit stays 0.

Options:
  --json             Print machine-readable JSON (query: array; assets: object)
  --project <dir>    Project root for --assets and status.json lookup
                     (default: repo root derived from this tool's location)
  -h, --help         Show this help

Examples:
  npm run agents:context
  npm run agents:context -- ses_d5d8113e9ffe2d83bt2fIG4gpb
  npm run agents:context -- --all
  npm run agents:context -- --all --json
  npm run agents:context -- --json
  npm run agents:context -- --assets
  npm run agents:context -- --assets --json
  npm run agents:context -- --assets --project ../other

How to read the query numbers:
  estimatedTotal        Estimated tokens currently in the session context
  window.limit          Model context window size
  window.compactionTrigger  estimatedTotal near this value triggers compaction
                        (default ~85% of limit, reserving ~15% buffer)
  window.reserve        Tokens reserved as compaction headroom
  headroom              compactionTrigger - estimatedTotal
  compactionCount       How many times this session has been auto-compacted
  percent               estimatedTotal / window.limit * 100 (1 decimal)

Warning threshold (query mode): the PRIMARY rule is >= ${WARN_PERCENT}% of window.limit for EVERY model
size — never a fixed token count. Examples at ${WARN_PERCENT}%:
  1M window   -> warn at 400,000 tokens
  512k window -> warn at 204,800 tokens
  256k window -> warn at 102,400 tokens
A late headroom guard (<= ${WARN_HEADROOM.toLocaleString("en-US")} tokens to compactionTrigger) is kept only as an
additional late safety net; it never replaces the ${WARN_PERCENT}% rule. On either warning:
write/update your checkpoint and split remaining work to helpers or a fresh
session. Warnings are informational; exit code stays 0.

Token-saving guidance:
  Run agents:context at task start, wave boundaries and before big reads or
  long gates (not every step). At >= ${WARN_PERCENT}% of window.limit (all model sizes): update the
  checkpoint, then split/handoff remaining work. Compact only at planned wave
  boundaries — not mid-task after loading big outputs. Keep context assets lean:
  prune completed state, trim memory and checkpoints, summarize reports, and
  reference files/sections by path instead of pasting them into prompts (prefer
  targeted rg + read offset/limit; cap command output with head/tail).

Exit codes: 0 when at least one query succeeded or --assets scanned cleanly
(warnings are not errors); 1 on usage error or when every queried session
failed.`;

function parseArgs(argv) {
  const opts = {
    all: false,
    assets: false,
    json: false,
    help: false,
    project: null,
    sessionID: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--all" || arg === "--roster") opts.all = true;
    else if (arg === "--assets") opts.assets = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--project") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) return { error: "--project requires a directory" };
      opts.project = value;
      i += 1;
    } else if (arg.startsWith("--project=")) {
      const value = arg.slice("--project=".length);
      if (!value) return { error: "--project requires a directory" };
      opts.project = value;
    } else if (arg.startsWith("-")) return { error: `Unknown option: ${arg}` };
    else if (opts.sessionID !== undefined) return { error: `Unexpected extra argument: ${arg}` };
    else opts.sessionID = arg;
  }
  if (opts.all && opts.sessionID !== undefined) {
    return { error: "Cannot combine --all/--roster with a positional sessionID." };
  }
  if (opts.assets && (opts.all || opts.sessionID !== undefined)) {
    return { error: "Cannot combine --assets with --all/--roster or a sessionID." };
  }
  return opts;
}

function resolveProjectRoot(projectArg) {
  const raw = projectArg ?? DEFAULT_PROJECT_ROOT;
  const abs = path.resolve(process.cwd(), raw);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`project root does not exist: ${abs}`);
  }
  if (!stat.isDirectory()) throw new Error(`project root is not a directory: ${abs}`);
  return fs.realpathSync(abs);
}

function asFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function parseJsonLoose(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

function normalizeUsage(data, fallbackSessionID) {
  const record = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const win =
    record.window && typeof record.window === "object" && !Array.isArray(record.window)
      ? record.window
      : {};
  const modelRaw =
    win.model && typeof win.model === "object" && !Array.isArray(win.model) ? win.model : {};

  const providerID = asString(modelRaw.providerID);
  const modelID = asString(modelRaw.id);
  const variant = asString(modelRaw.variant);
  let model = null;
  if (providerID && modelID) model = `${providerID}/${modelID}${variant ? `#${variant}` : ""}`;
  else if (modelID) model = `${modelID}${variant ? `#${variant}` : ""}`;

  const estimatedTotal = asFiniteNumber(record.estimatedTotal);
  const measured = asFiniteNumber(win.measured);
  const limit = asFiniteNumber(win.limit);
  const compactionTrigger = asFiniteNumber(win.compactionTrigger);
  const reserve = asFiniteNumber(win.reserve);
  const compactionCount = asFiniteNumber(record.compactionCount) ?? 0;
  const compacted = typeof record.compacted === "boolean" ? record.compacted : null;
  const percent =
    estimatedTotal !== null && limit !== null && limit > 0
      ? Math.round((estimatedTotal / limit) * 1000) / 10
      : null;
  const headroomToTrigger =
    estimatedTotal !== null && compactionTrigger !== null
      ? compactionTrigger - estimatedTotal
      : null;

  return {
    sessionID: asString(record.sessionID) ?? fallbackSessionID,
    estimatedTotal,
    measured,
    limit,
    compactionTrigger,
    reserve,
    percent,
    headroomToTrigger,
    compactionCount,
    compacted,
    model,
  };
}

function querySession(sessionID) {
  const endpoint = `/api/experimental/session/${encodeURIComponent(sessionID)}/context/usage`;
  const result = spawnSync("opencode", ["api", "get", endpoint], {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.error) {
    const code = result.error.code;
    if (code === "ENOENT") return { ok: false, error: "`opencode` CLI not found in PATH" };
    if (code === "ETIMEDOUT") return { ok: false, error: `timed out after ${TIMEOUT_MS}ms` };
    return { ok: false, error: result.error.message || String(code || "spawn failed") };
  }

  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  const parsed = parseJsonLoose(stdout);

  if (result.status !== 0) {
    let detail = "";
    if (parsed && typeof parsed === "object") {
      const payload =
        parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
          ? parsed.data
          : parsed;
      detail = asString(payload.message) ?? asString(payload._tag) ?? "";
    }
    if (!detail) detail = asString(stdout.slice(0, 200)) ?? asString(stderr.slice(0, 200)) ?? "";
    return { ok: false, error: detail || `opencode exited with status ${result.status ?? "?"}` };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "unexpected response from opencode (not JSON)" };
  }
  const data =
    parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
      ? parsed.data
      : parsed;
  return { ok: true, usage: normalizeUsage(data, sessionID) };
}

function readRosterSessions(projectRoot) {
  const statusFile = path.join(projectRoot, ".agents", "state", "status.json");
  const entries = [];
  if (!fs.existsSync(statusFile)) {
    return {
      entries,
      warnings: [`status file not found: ${path.relative(projectRoot, statusFile)}`],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statusFile, "utf8"));
    const sessions =
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw.sessions : undefined;
    if (sessions && typeof sessions === "object" && !Array.isArray(sessions)) {
      for (const [agentId, record] of Object.entries(sessions)) {
        if (!record || typeof record !== "object" || Array.isArray(record)) continue;
        const sessionID = asString(record.sessionID);
        if (sessionID) entries.push({ label: agentId, agent: agentId, sessionID });
      }
    }
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return {
      entries,
      warnings: [`could not read ${path.relative(projectRoot, statusFile)}: ${message}`],
    };
  }
  return { entries, warnings: [] };
}

function buildEntry(target, result) {
  const base = { agent: target.label, label: target.label, sessionID: target.sessionID };
  if (!result.ok) return { ...base, ok: false, error: result.error };
  const usage = result.usage;
  const warning =
    (usage.percent !== null && usage.percent >= WARN_PERCENT) ||
    (usage.headroomToTrigger !== null && usage.headroomToTrigger <= WARN_HEADROOM);
  return {
    ...base,
    ok: true,
    estimatedTotal: usage.estimatedTotal,
    measured: usage.measured,
    limit: usage.limit,
    compactionTrigger: usage.compactionTrigger,
    reserve: usage.reserve,
    percent: usage.percent,
    headroomToTrigger: usage.headroomToTrigger,
    compactionCount: usage.compactionCount,
    compacted: usage.compacted,
    model: usage.model,
    warning,
  };
}

function fmtInt(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(value).toLocaleString("en-US")
    : "-";
}

function fmtPercent(value, withSuffix = true) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "-";
  return `${value.toFixed(1)}${withSuffix ? "%" : ""}`;
}

function shortenSessionID(sessionID) {
  return sessionID.length <= 16
    ? sessionID
    : `${sessionID.slice(0, 6)}…${sessionID.slice(-8)}`;
}

function renderDetailLine(entry) {
  if (!entry.ok) {
    return `ctx ${entry.label} (${entry.sessionID}): unavailable — ${entry.error}`;
  }
  return [
    `ctx ${entry.label} (${entry.sessionID}):`,
    `${fmtInt(entry.estimatedTotal)}/${fmtInt(entry.limit)} tokens (${fmtPercent(entry.percent)})`,
    `· trigger ${fmtInt(entry.compactionTrigger)}`,
    `· headroom ${fmtInt(entry.headroomToTrigger)}`,
    `· compactions ${fmtInt(entry.compactionCount)}`,
    `· model ${entry.model ?? "-"}`,
  ].join(" ");
}

function renderTable(entries) {
  const header = ["SESSION", "ID", "TOKENS/LIMIT", "%", "HEADROOM", "COMPACT", "STATUS"];
  const rows = entries.map((entry) => {
    const shortId = shortenSessionID(entry.sessionID);
    if (!entry.ok) {
      return [entry.label, shortId, "-", "-", "-", "-", `✗ unreachable: ${entry.error}`];
    }
    return [
      entry.label,
      shortId,
      `${fmtInt(entry.estimatedTotal)}/${fmtInt(entry.limit)}`,
      fmtPercent(entry.percent, false),
      fmtInt(entry.headroomToTrigger),
      fmtInt(entry.compactionCount),
      entry.warning ? "warn" : "ok",
    ];
  });
  const widths = header.map((title, index) =>
    Math.max(title.length, ...rows.map((row) => row[index].length)),
  );
  const formatRow = (row) =>
    row
      .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index])))
      .join("  ");
  const lines = [formatRow(header), ...rows.map(formatRow)];
  const warned = entries.filter((entry) => entry.ok && entry.warning);
  if (warned.length > 0) {
    lines.push("");
    for (const entry of warned) {
      lines.push(WARN_TEXT);
      lines.push(
        `  → ${entry.label} (${entry.sessionID}) ${fmtPercent(entry.percent)} · headroom ${fmtInt(entry.headroomToTrigger)}`,
      );
    }
  }
  return lines.join("\n");
}

function assetMeta(relPath) {
  for (const rule of ASSET_KIND_RULES) {
    if (rule.exact ? relPath === rule.exact : relPath.startsWith(rule.prefix)) {
      return { kind: rule.kind, threshold: rule.threshold, suggestion: rule.suggestion };
    }
  }
  return { kind: "other", threshold: null, suggestion: null };
}

function estimateTokens(bytes) {
  return Math.round(bytes / ASSET_TOKEN_DIVISOR);
}

function scanContextAssets(projectRoot) {
  const agentsDir = path.join(projectRoot, ".agents");
  let rootStat;
  try {
    rootStat = fs.lstatSync(agentsDir);
  } catch {
    throw new Error(`no .agents directory under project root: ${projectRoot}`);
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`.agents is not a directory: ${agentsDir}`);
  }

  const assets = [];
  const archive = { files: 0, bytes: 0, estimatedTokens: 0 };
  const stack = [""];
  while (stack.length > 0) {
    const relDir = stack.pop();
    const absDir = relDir ? path.join(agentsDir, ...relDir.split("/")) : agentsDir;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = path.join(absDir, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        stack.push(rel);
        continue;
      }
      if (!stat.isFile()) continue;
      const fullRel = `.agents/${rel}`;
      if (fullRel.startsWith(".agents/state/archive/")) {
        archive.files += 1;
        archive.bytes += stat.size;
        continue;
      }
      if (fullRel.startsWith(".agents/reports/logs/")) continue;
      const meta = assetMeta(fullRel);
      const bytes = stat.size;
      const estimatedTokens = estimateTokens(bytes);
      const warning = meta.threshold !== null && bytes > meta.threshold;
      const item = {
        path: fullRel,
        kind: meta.kind,
        bytes,
        estimatedTokens,
      };
      if (warning) {
        item.warning = true;
        item.thresholdBytes = meta.threshold;
        item.suggestion = meta.suggestion;
      }
      assets.push(item);
    }
  }
  const instructionPath = path.join(projectRoot, "AGENTS.md");
  try {
    const instructionStat = fs.lstatSync(instructionPath);
    if (instructionStat.isFile() && !instructionStat.isSymbolicLink()) {
      const meta = assetMeta("AGENTS.md");
      const bytes = instructionStat.size;
      const item = {
        path: "AGENTS.md",
        kind: meta.kind,
        bytes,
        estimatedTokens: estimateTokens(bytes),
      };
      if (meta.threshold !== null && bytes > meta.threshold) {
        item.warning = true;
        item.thresholdBytes = meta.threshold;
        item.suggestion = meta.suggestion;
      }
      assets.push(item);
    }
  } catch {
    // A project-level AGENTS.md is optional.
  }
  archive.estimatedTokens = estimateTokens(archive.bytes);

  const totals = {
    files: assets.length,
    bytes: assets.reduce((sum, item) => sum + item.bytes, 0),
    estimatedTokens: assets.reduce((sum, item) => sum + item.estimatedTokens, 0),
  };
  const largest = [...assets]
    .sort((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, ASSET_TOP_N);
  const warnings = assets
    .filter((item) => item.warning === true)
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((item) => ({
      path: item.path,
      kind: item.kind,
      bytes: item.bytes,
      estimatedTokens: item.estimatedTokens,
      thresholdBytes: item.thresholdBytes,
      suggestion: item.suggestion,
    }));

  return {
    ok: true,
    mode: "assets",
    root: projectRoot,
    totals,
    archive,
    largest,
    warnings,
  };
}

function renderAssets(result) {
  const lines = [];
  lines.push(
    `agents:context assets root=${result.root} files=${result.totals.files} bytes=${result.totals.bytes} estTokens=${result.totals.estimatedTokens} warnings=${result.warnings.length} archiveFiles=${result.archive.files} archiveBytes=${result.archive.bytes} archiveEstTokens=${result.archive.estimatedTokens}`,
  );
  lines.push("largest assets:");
  if (result.largest.length === 0) {
    lines.push("  (none)");
  } else {
    for (const item of result.largest) {
      const warn = item.warning ? "  WARN" : "";
      lines.push(
        `  ${String(item.bytes).padStart(9)}B  ~${String(item.estimatedTokens).padStart(8)} tok  ${item.kind.padEnd(10)}  ${item.path}${warn}`,
      );
    }
  }
  if (result.warnings.length === 0) {
    lines.push("warnings: none");
  } else {
    lines.push("warnings:");
    for (const warning of result.warnings) {
      lines.push(
        `  WARN ${warning.path} (${warning.kind}) ${warning.bytes}B > ${warning.thresholdBytes}B (~${warning.estimatedTokens} tok) — ${warning.suggestion}`,
      );
    }
  }
  lines.push(
    "tip: keep AGENTS.md under 32KB with essential rules only; remove repeated feature history, move detail to README/docs and link it. For other context assets, prune old state (`npm run agents:prune -- --apply`), trim memory/checkpoints, and reference contract sections by path.",
  );
  return lines.join("\n");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if ("error" in opts) {
    console.error(`context-usage: ${opts.error}\n`);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  const projectRoot = resolveProjectRoot(opts.project);
  if (opts.assets) {
    const result = scanContextAssets(projectRoot);
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else console.log(renderAssets(result));
    return;
  }

  const currentSessionID = asString(process.env.OPENCODE_SESSION_ID);
  let targets = [];
  let statusWarnings = [];

  if (opts.all) {
    const roster = readRosterSessions(projectRoot);
    statusWarnings = roster.warnings;
    const seen = new Set();
    for (const entry of roster.entries) {
      if (seen.has(entry.sessionID)) continue;
      seen.add(entry.sessionID);
      targets.push({ label: entry.label, sessionID: entry.sessionID });
    }
    if (currentSessionID && !seen.has(currentSessionID)) {
      seen.add(currentSessionID);
      targets.push({ label: CURRENT_LABEL, sessionID: currentSessionID });
    }
  } else if (opts.sessionID) {
    const { entries } = readRosterSessions(projectRoot);
    const match = entries.find((entry) => entry.sessionID === opts.sessionID);
    targets = [{ label: match ? match.agent : "session", sessionID: opts.sessionID }];
  } else if (currentSessionID) {
    targets = [{ label: DEFAULT_LABEL, sessionID: currentSessionID }];
  } else {
    console.error("context-usage: OPENCODE_SESSION_ID is not set in this environment.\n");
    console.error("Pass a sessionID explicitly or use --all to read sessions from status.json.\n");
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  if (targets.length === 0) {
    const statusRel = path.relative(
      projectRoot,
      path.join(projectRoot, ".agents", "state", "status.json"),
    );
    console.error(
      `context-usage: no sessionID found in ${statusRel} (sessions.*) and OPENCODE_SESSION_ID is not set.`,
    );
    process.exitCode = 1;
    return;
  }

  for (const warning of statusWarnings) {
    console.error(`context-usage: warning: ${warning}`);
  }

  const entries = targets.map((target) => buildEntry(target, querySession(target.sessionID)));
  const succeeded = entries.filter((entry) => entry.ok).length;

  if (opts.json) {
    console.log(JSON.stringify(entries, null, 2));
  } else if (opts.all) {
    console.log(renderTable(entries));
  } else {
    for (const entry of entries) {
      console.log(renderDetailLine(entry));
      if (entry.ok && entry.warning) console.log(WARN_TEXT);
    }
  }

  if (succeeded === 0) {
    console.error(
      `context-usage: all ${entries.length} session ${entries.length === 1 ? "query" : "queries"} failed.`,
    );
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

try {
  main();
} catch (error) {
  const message = error && error.message ? error.message : String(error);
  console.error(`context-usage: ${message}`);
  process.exitCode = 1;
}
