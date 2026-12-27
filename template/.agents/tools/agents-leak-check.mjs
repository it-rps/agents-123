#!/usr/bin/env node
/**
 * agents:leak-check — private-project leak guard for public commits/PRs.
 *
 * Portable zero-dependency Node >= 20 ESM tool. Scans staged changes, a commit
 * range, or tracked files for private identifiers, local home paths, secrets,
 * and forbidden sensitive paths. Findings never print matched secret values.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(HERE, "..", "..");
const DEFAULT_CONFIG_REL = ".agents/leak-guard.json";
const HOOK_MARKER = "# agents-123 leak-check";
const LEGACY_HOOK_MARKERS = ["# agents-kit leak-check"];
const MAX_SCAN_BYTES = 1024 * 1024;

const USAGE = `Usage: node .agents/tools/agents-leak-check.mjs [options]

Guard public commits/PRs against private identifiers, local paths, secrets and
sensitive files. Exit 0 clean, 1 findings, 2 usage/config/git error.

Modes (mutually exclusive; default --staged):
  --staged               Scan staged added lines + staged file names
  --range [<rev>]        Scan merge-base(base,HEAD)..HEAD added lines + changed
                         paths (rev defaults to HEAD; also accepts A..B)
  --all                  Scan all tracked text files (git ls-files; skips binary
                         and files > 1MB)
  --base <ref>           Base ref for --range (default: origin/HEAD -> origin/main -> main)
  --project <dir>        Project/repo root (default: framework repo root)
  --config <path>        Local config JSON (default: .agents/leak-guard.json; optional)
  --install-hooks        Install opt-in .git/hooks/pre-commit (--staged) and
                         pre-push (--range) with the agents-123 marker; refuses
                         to overwrite foreign hooks without the marker
  --json                 Machine-readable JSON output
  -h, --help             Show this help

Config schema (.agents/leak-guard.json — git-ignored, never commit it):
  { "terms": ["private-term"], "patterns": ["regex"], "allow": ["glob/prefix"] }
All keys optional arrays of strings. terms are case-insensitive literals;
patterns are case-insensitive RegExp; allow skips matching changed paths
(simple globs *, **, ? or prefix; e.g. "docs/public/**", "tests/fixtures/").
Malformed JSON/schema or invalid regex exits 2. The config path itself is
forbidden in public diffs.

Built-in rules (always on):
  private-path          absolute home paths (macOS/Linux/Windows user homes)
  secret-private-key    BEGIN ... PRIVATE KEY blocks
  secret-token          GitHub/AWS/Slack tokens, generic JWTs, Bearer tokens
  forbidden-file        .env/.env.* (except .env.example/.env.sample/.env.template),
                        *.pem/*.key/*.p12/*.pfx, .agents/leak-guard.json,
                        .agents/state/archive/**, .agents/state/.prune.lock,
                        .agents/state/status.json, .agents/state/checkpoints/**
                        (except README.md/_template.md), .agents/memory/*.md
                        (except README.md/_template.md)
  Allow entries can override any path finding; built-in secret/path findings and
  config term/pattern matches are fully redacted in every report. Findings are
  sorted deterministically by path, line, rule.

Before pushing to a public repo or opening a PR run:
  node .agents/tools/agents-leak-check.mjs --range
or --staged / --all. Never include private project/client names, local paths
or secrets in public branches, commits or PR descriptions.`;

class CliError extends Error {}

function normalizeRel(rel) {
  return rel.split(path.sep).join("/").replace(/^\.\//, "");
}

function runGit(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    error: result.error ?? null,
  };
}

function gitOrThrow(args, cwd, label) {
  const result = runGit(args, cwd);
  if (result.error) throw new CliError(`git executable not available: ${result.error.message}`);
  if (!result.ok) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`;
    throw new CliError(`${label ?? `git ${args.join(" ")}`} failed: ${detail}`);
  }
  return result.stdout;
}

function parseArgs(argv) {
  const opts = {
    modes: [],
    rangeRev: null,
    base: null,
    project: null,
    config: null,
    json: false,
    installHooks: false,
    help: false,
  };
  const needValue = (flag, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) throw new CliError(`${flag} requires a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--staged") opts.modes.push("staged");
    else if (arg === "--all") opts.modes.push("all");
    else if (arg === "--range") {
      opts.modes.push("range");
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        opts.rangeRev = next;
        i += 1;
      }
    } else if (arg.startsWith("--range=")) {
      opts.modes.push("range");
      const value = arg.slice("--range=".length);
      if (value !== "") opts.rangeRev = value;
    } else if (arg === "--base") opts.base = needValue(arg, i++);
    else if (arg.startsWith("--base=")) opts.base = arg.slice("--base=".length);
    else if (arg === "--project") opts.project = needValue(arg, i++);
    else if (arg.startsWith("--project=")) opts.project = arg.slice("--project=".length);
    else if (arg === "--config") opts.config = needValue(arg, i++);
    else if (arg.startsWith("--config=")) opts.config = arg.slice("--config=".length);
    else if (arg === "--json") opts.json = true;
    else if (arg === "--install-hooks") opts.installHooks = true;
    else throw new CliError(`unknown argument: ${arg}`);
  }
  if (opts.help) return { help: true };
  if (opts.modes.length > 1) throw new CliError(`scan modes are mutually exclusive: ${opts.modes.join(", ")}`);
  if (opts.installHooks && opts.modes.length > 0) {
    throw new CliError("--install-hooks cannot be combined with scan modes");
  }
  const mode = opts.modes[0] ?? "staged";
  if (opts.base !== null && mode !== "range") throw new CliError("--base is only valid with --range");
  if (opts.base !== null && opts.rangeRev !== null && opts.rangeRev.includes("..")) {
    throw new CliError("use either --range A..B or --range <rev> --base <ref>, not both");
  }
  if (opts.installHooks && opts.config !== null) throw new CliError("--config is not used with --install-hooks");
  return { ...opts, mode };
}

function resolveProject(projectArg) {
  const raw = projectArg ?? DEFAULT_PROJECT_ROOT;
  const abs = path.resolve(process.cwd(), raw);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new CliError(`project root does not exist: ${abs}`);
  }
  if (!stat.isDirectory()) throw new CliError(`project root is not a directory: ${abs}`);
  return fs.realpathSync(abs);
}

function resolveGitRoot(projectRoot) {
  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    throw new CliError(`not a git repository: ${projectRoot}`);
  }
  const top = gitOrThrow(["rev-parse", "--show-toplevel"], projectRoot, "git rev-parse --show-toplevel").trim();
  return fs.realpathSync(top);
}

function globToRegExp(pattern) {
  let out = "^";
  const normalized = pattern.replace(/\\/g, "/");
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  out += "$";
  return new RegExp(out);
}

function compileAllow(patterns) {
  const matchers = patterns.map((pattern) => {
    const normalized = normalizeRel(pattern);
    if (/[*?]/.test(normalized)) {
      const re = globToRegExp(normalized);
      return (relPath) => re.test(relPath);
    }
    const prefix = normalized.endsWith("/") ? normalized : `${normalized}/`;
    return (relPath) => relPath === normalized || relPath.startsWith(prefix);
  });
  return (relPath) => matchers.some((matcher) => matcher(relPath));
}

function loadConfig(projectRoot, configArg) {
  const result = {
    loaded: false,
    pathAbs: null,
    displayPath: null,
    terms: [],
    patterns: [],
    compiledPatterns: [],
    allow: [],
    isAllowed: () => false,
    forbiddenConfigPaths: new Set([DEFAULT_CONFIG_REL]),
  };
  let candidate;
  let displayPath;
  if (configArg !== null) {
    candidate = path.isAbsolute(configArg) ? configArg : path.resolve(projectRoot, configArg);
    const rel = path.relative(projectRoot, candidate);
    displayPath = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? normalizeRel(rel) : candidate;
  } else {
    candidate = path.join(projectRoot, DEFAULT_CONFIG_REL);
    displayPath = DEFAULT_CONFIG_REL;
  }
  let stat;
  try {
    stat = fs.lstatSync(candidate);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      if (configArg !== null) throw new CliError(`config file not found: ${displayPath}`);
      return result;
    }
    throw new CliError(`cannot read config file: ${error.message}`);
  }
  if (stat.isSymbolicLink()) throw new CliError(`config file must not be a symlink: ${displayPath}`);
  if (!stat.isFile()) throw new CliError(`config path is not a regular file: ${displayPath}`);
  let text;
  try {
    text = fs.readFileSync(candidate, "utf8");
  } catch (error) {
    throw new CliError(`cannot read config file ${displayPath}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CliError(`malformed config JSON (${displayPath}): ${error.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError(`malformed config schema (${displayPath}): expected a JSON object`);
  }
  const allowedKeys = new Set(["terms", "patterns", "allow"]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) throw new CliError(`malformed config schema (${displayPath}): unknown key "${key}"`);
  }
  const readStringArray = (key) => {
    if (parsed[key] === undefined) return [];
    if (!Array.isArray(parsed[key])) throw new CliError(`malformed config schema (${displayPath}): "${key}" must be an array of strings`);
    for (const item of parsed[key]) {
      if (typeof item !== "string" || item.trim() === "") {
        throw new CliError(`malformed config schema (${displayPath}): "${key}" entries must be non-empty strings`);
      }
    }
    return parsed[key];
  };
  const terms = readStringArray("terms");
  const patterns = readStringArray("patterns");
  const allow = readStringArray("allow");
  const compiledPatterns = [];
  for (const pattern of patterns) {
    try {
      compiledPatterns.push(new RegExp(pattern, "i"));
    } catch (error) {
      throw new CliError(`invalid config pattern "${pattern}" in ${displayPath}: ${error.message}`);
    }
  }
  result.loaded = true;
  result.pathAbs = candidate;
  result.displayPath = displayPath;
  result.terms = terms;
  result.patterns = patterns;
  result.compiledPatterns = compiledPatterns;
  result.allow = allow;
  result.isAllowed = compileAllow(allow);
  if (!path.isAbsolute(displayPath) && !displayPath.startsWith("..")) result.forbiddenConfigPaths.add(normalizeRel(displayPath));
  return result;
}

// Built through fragments so this scanner itself stays clean under naive grep guards.
const HOME_MATCHERS = [
  new RegExp("\\/" + "Users" + "\\/[A-Za-z0-9._-]+\\/"),
  new RegExp("\\/" + "home" + "\\/[A-Za-z0-9._-]+\\/"),
  new RegExp("[A-Za-z]:\\\\" + "Users" + "\\\\[^\\\\\\s]+\\\\", "i"),
  new RegExp("[A-Za-z]:\\/" + "Users" + "\\/[^\\/\\s]+\\/", "i"),
];
const PRIVATE_KEY_RE = new RegExp("-----" + "BEGIN [A-Z0-9 ]*" + "PRIVATE KEY" + "(?: BLOCK)?-----", "i");
const TOKEN_MATCHERS = [
  new RegExp("\\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})\\b"),
  new RegExp("\\bAKIA[0-9A-Z]{16,}\\b"),
  new RegExp("\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b"),
  new RegExp("\\beyJ[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]*eyJ[A-Za-z0-9_-]{4,}(?:\\.[A-Za-z0-9_-]+)?\\b"),
  new RegExp("\\bAuthorization\\s*:\\s*Bearer\\s+[A-Za-z0-9._~+/=-]{12,}", "i"),
];
function forbiddenReason(relPath, extraForbidden) {
  const p = normalizeRel(relPath);
  const base = path.posix.basename(p);
  const lower = p.toLowerCase();
  if (p === DEFAULT_CONFIG_REL || extraForbidden.has(p)) return "local leak-guard config";
  if (base === ".env" || (base.startsWith(".env.") && !base.endsWith(".example") && !base.endsWith(".sample") && !base.endsWith(".template"))) {
    if (![".env.example", ".env.sample", ".env.template"].includes(base)) return "env file";
  }
  if (/\.(pem|key|p12|pfx)$/i.test(lower)) return "key/certificate file";
  if (p.startsWith(".agents/state/archive/")) return "local prune archive";
  if (p === ".agents/state/.prune.lock") return "local prune lock";
  if (p === ".agents/state/status.json") return "local orchestration state";
  if (p.startsWith(".agents/state/checkpoints/") && !["README.md", "_template.md"].includes(base)) return "local checkpoint";
  if (/^\.agents\/memory\/[^/]+\.md$/.test(p) && !["README.md", "_template.md"].includes(base)) return "local agent memory";
  return null;
}

function detectLineFindings(line) {
  const findings = [];
  if (HOME_MATCHERS.some((re) => re.test(line))) {
    findings.push({ rule: "private-path", excerpt: "[redacted:private-path]" });
  }
  if (PRIVATE_KEY_RE.test(line)) {
    findings.push({ rule: "secret-private-key", excerpt: "[redacted:secret-private-key]" });
  }
  if (TOKEN_MATCHERS.some((re) => re.test(line))) {
    findings.push({ rule: "secret-token", excerpt: "[redacted:secret-token]" });
  }
  return findings;
}

function decodeGitPath(rawPath) {
  let p = rawPath;
  if (p.startsWith('"') && p.endsWith('"')) {
    try {
      p = JSON.parse(p);
    } catch {
      p = p.slice(1, -1);
    }
  }
  return normalizeRel(p);
}

function parseDiffAddedLines(diffText) {
  const byPath = new Map();
  let currentPath = null;
  let inHunk = false;
  let newLine = 0;
  for (const rawLine of diffText.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (inHunk) {
      if (line.startsWith("@@ ")) {
        const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (match) newLine = Number(match[1]);
        else inHunk = false;
        continue;
      }
      if (line.startsWith("diff --git ")) {
        inHunk = false;
        currentPath = null;
        continue;
      }
      if (!currentPath) continue;
      if (line.startsWith("+")) {
        if (!byPath.has(currentPath)) byPath.set(currentPath, []);
        byPath.get(currentPath).push({ line: newLine, text: line.slice(1) });
        newLine += 1;
      } else if (line.startsWith(" ")) {
        newLine += 1;
      }
      continue;
    }
    if (line.startsWith("diff --git ")) {
      currentPath = null;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const rest = line.slice(4);
      if (rest === "/dev/null") currentPath = null;
      else currentPath = decodeGitPath(rest.startsWith("b/") ? rest.slice(2) : rest);
      continue;
    }
    if (line.startsWith("--- ")) continue;
    if (line.startsWith("@@ ")) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        newLine = Number(match[1]);
        inHunk = true;
      }
    }
  }
  return byPath;
}

function resolveBaseRef(repoRoot, explicitBase) {
  if (explicitBase !== null) {
    const ref = explicitBase;
    const res = runGit(["rev-parse", "--verify", `${ref}^{commit}`], repoRoot);
    if (!res.ok) throw new CliError(`could not resolve --base ref: ${ref}`);
    return ref;
  }
  for (const ref of ["origin/HEAD", "origin/main", "main"]) {
    const res = runGit(["rev-parse", "--verify", `${ref}^{commit}`], repoRoot);
    if (res.ok) return ref;
  }
  throw new CliError("could not resolve range base ref (tried origin/HEAD, origin/main, main); pass --base <ref>");
}

function listZ(output) {
  return output.split("\0").map((entry) => normalizeRel(entry)).filter((entry) => entry !== "");
}

function collectDiffMode(opts, repoRoot) {
  let changedPaths = [];
  let addedByPath = new Map();
  let extraPaths = [];
  let label = opts.mode;

  if (opts.mode === "staged") {
    const names = gitOrThrow(
      ["-c", "core.quotePath=false", "diff", "--cached", "--name-only", "-z", "--diff-filter=ACMRT", "--no-renames"],
      repoRoot,
      "git diff --cached",
    );
    changedPaths = listZ(names);
    const diffText = gitOrThrow(
      ["-c", "core.quotePath=false", "diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff", "--no-renames"],
      repoRoot,
      "git diff --cached",
    );
    addedByPath = parseDiffAddedLines(diffText);
  } else {
    let baseRef;
    let headRef = opts.rangeRev ?? "HEAD";
    if (opts.rangeRev !== null && opts.rangeRev.includes("..")) {
      const parts = opts.rangeRev.split(/\.\.\.?/);
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new CliError(`invalid --range value: ${opts.rangeRev} (expected A..B or a single rev)`);
      }
      baseRef = parts[0];
      headRef = parts[1];
    } else {
      baseRef = resolveBaseRef(repoRoot, opts.base);
    }
    gitOrThrow(["rev-parse", "--verify", `${baseRef}^{commit}`], repoRoot, `resolve base ref ${baseRef}`);
    gitOrThrow(["rev-parse", "--verify", `${headRef}^{commit}`], repoRoot, `resolve range head ${headRef}`);
    const mergeBase = gitOrThrow(["merge-base", baseRef, headRef], repoRoot, `git merge-base ${baseRef} ${headRef}`).trim();
    if (!mergeBase) throw new CliError(`no merge-base for ${baseRef} and ${headRef}`);
    const range = `${mergeBase}..${headRef}`;
    const names = gitOrThrow(
      ["-c", "core.quotePath=false", "diff", "--name-only", "-z", "--diff-filter=ACMRT", "--no-renames", range],
      repoRoot,
      `git diff ${range}`,
    );
    changedPaths = listZ(names);
    const diffText = gitOrThrow(
      ["-c", "core.quotePath=false", "diff", "--unified=0", "--no-color", "--no-ext-diff", "--no-renames", range],
      repoRoot,
      `git diff ${range}`,
    );
    addedByPath = parseDiffAddedLines(diffText);
    // Also scan every path touched by commits in the range (even if later removed).
    const logRes = runGit(["log", "--format=", "--name-only", "-z", "--no-renames", `${mergeBase}..${headRef}`], repoRoot);
    if (logRes.ok) {
      extraPaths = [];
      for (const chunk of logRes.stdout.split(/\0+/)) {
        for (const line of chunk.split(/\r?\n/)) {
          const cleaned = normalizeRel(line.trim());
          if (cleaned !== "") extraPaths.push(cleaned);
        }
      }
    }
    label = "range";
  }

  // Keep only paths that exist in the working tree for line scanning; committed
  // paths still go through forbidden-file checks even if later deleted.
  const allPaths = new Set([...changedPaths, ...addedByPath.keys(), ...extraPaths]);
  return {
    label,
    allPaths: [...allPaths].sort(),
    changedSet: new Set(changedPaths),
    addedByPath,
  };
}

function scanLeak(opts, projectRoot) {
  const config = loadConfig(projectRoot, opts.config);
  const repoRoot = resolveGitRoot(projectRoot);
  const findings = [];
  const scannedPaths = new Set();

  const addFinding = (finding) => findings.push(finding);

  const checkPathRules = (relPath) => {
    if (config.isAllowed(relPath)) return false;
    scannedPaths.add(relPath);
    const reason = forbiddenReason(relPath, config.forbiddenConfigPaths);
    if (reason) {
      addFinding({
        rule: "forbidden-file",
        path: relPath,
        line: 0,
        excerpt: `forbidden file (${reason})`,
      });
    }
    return true;
  };

  const scanLine = (relPath, lineNumber, rawText) => {
    const line = rawText.endsWith("\r") ? rawText.slice(0, -1) : rawText;
    const lineFindings = detectLineFindings(line);
    const lowered = line.toLowerCase();
    for (const term of config.terms) {
      if (lowered.includes(term.toLowerCase())) {
        lineFindings.push({ rule: "config-term", excerpt: "[redacted:config-term]" });
        break;
      }
    }
    for (const pattern of config.compiledPatterns) {
      if (pattern.test(line)) {
        lineFindings.push({ rule: "config-pattern", excerpt: "[redacted:config-pattern]" });
        break;
      }
    }
    for (const finding of lineFindings) {
      addFinding({ rule: finding.rule, path: relPath, line: lineNumber, excerpt: finding.excerpt });
    }
  };

  if (opts.mode === "all") {
    const tracked = listZ(gitOrThrow(["ls-files", "-z"], repoRoot, "git ls-files"));
    for (const relPath of [...new Set(tracked)].sort()) {
      if (config.isAllowed(relPath)) continue;
      checkPathRules(relPath);
      const abs = path.join(repoRoot, relPath);
      let stat;
      try {
        stat = fs.lstatSync(abs);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      if (stat.size > MAX_SCAN_BYTES) continue;
      let buf;
      try {
        buf = fs.readFileSync(abs);
      } catch {
        continue;
      }
      if (buf.includes(0)) continue;
      const text = buf.toString("utf8");
      const lines = text.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      for (let i = 0; i < lines.length; i += 1) scanLine(relPath, i + 1, lines[i]);
    }
  } else {
    const diff = collectDiffMode(opts, repoRoot);
    for (const relPath of diff.allPaths) {
      if (config.isAllowed(relPath)) continue;
      checkPathRules(relPath);
      if (!diff.changedSet.has(relPath) && !diff.addedByPath.has(relPath)) continue;
      const added = diff.addedByPath.get(relPath) ?? [];
      for (const item of added) scanLine(relPath, item.line, item.text);
    }
  }

  // Dedupe + deterministic sort.
  const seen = new Set();
  const sorted = [];
  for (const finding of findings) {
    const key = `${finding.path}\0${finding.line}\0${finding.rule}\0${finding.excerpt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sorted.push(finding);
  }
  sorted.sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
    if (a.excerpt !== b.excerpt) return a.excerpt < b.excerpt ? -1 : 1;
    return 0;
  });
  return {
    ok: sorted.length === 0,
    mode: opts.mode,
    filesScanned: scannedPaths.size,
    findings: sorted,
    ...(config.loaded ? { config: config.displayPath } : {}),
  };
}

function shellSingleQuote(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function installHooks(projectRoot) {
  const repoRoot = resolveGitRoot(projectRoot);
  const hooksRel = gitOrThrow(["rev-parse", "--git-path", "hooks"], repoRoot, "resolve git hooks directory").trim();
  const hooksDir = path.isAbsolute(hooksRel) ? hooksRel : path.resolve(repoRoot, hooksRel);
  const toolAbs = fileURLToPath(import.meta.url);
  const toolRel = path.relative(repoRoot, toolAbs).split(path.sep).join("/");
  const toolRef = toolRel && !toolRel.startsWith("..") && !path.isAbsolute(toolRel) ? toolRel : toolAbs;
  const toolArg = /^[A-Za-z0-9._/-]+$/.test(toolRef) ? toolRef : shellSingleQuote(toolRef);
  const hooks = [
    { name: "pre-commit", mode: "--staged" },
    { name: "pre-push", mode: "--range" },
  ];
  const planned = [];
  for (const hook of hooks) {
    const hookPath = path.join(hooksDir, hook.name);
    let existing = null;
    try {
      existing = fs.lstatSync(hookPath);
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw new CliError(`cannot inspect hook ${hookPath}: ${error.message}`);
    }
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new CliError(`refusing to overwrite non-regular hook: ${hookPath}`);
      }
      let content = "";
      try {
        content = fs.readFileSync(hookPath, "utf8");
      } catch (error) {
        throw new CliError(`cannot read existing hook ${hookPath}: ${error.message}`);
      }
      const hasMarker =
        content.includes(HOOK_MARKER) || LEGACY_HOOK_MARKERS.some((marker) => content.includes(marker));
      if (!hasMarker) {
        throw new CliError(`refusing to overwrite foreign hook without marker "${HOOK_MARKER}": ${hookPath}`);
      }
    }
    const body = [
      "#!/bin/sh",
      `${HOOK_MARKER} — installed by agents-leak-check --install-hooks`,
      `cd ${shellSingleQuote(repoRoot)} || exit 1`,
      `exec node ${toolArg} --project ${shellSingleQuote(repoRoot)} ${hook.mode}`,
      "",
    ].join("\n");
    planned.push({ hookPath, body });
  }
  fs.mkdirSync(hooksDir, { recursive: true });
  for (const hook of planned) {
    fs.writeFileSync(hook.hookPath, hook.body, { mode: 0o755 });
    fs.chmodSync(hook.hookPath, 0o755);
  }
  return planned.map((hook) => hook.hookPath);
}

function formatFinding(finding) {
  return `finding: ${finding.path}:${finding.line} rule=${finding.rule} excerpt="${finding.excerpt.replace(/"/g, '\\"')}"`;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(USAGE);
      return;
    }
    const projectRoot = resolveProject(opts.project);
    if (opts.installHooks) {
      const paths = installHooks(projectRoot);
      if (opts.json) {
        console.log(JSON.stringify({ ok: true, mode: "install-hooks", hooks: paths }, null, 2));
      } else {
        for (const hookPath of paths) console.log(`installed hook: ${hookPath}`);
      }
      return;
    }
    const result = scanLeak(opts, projectRoot);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const configText = result.config ? ` config=${result.config}` : "";
      console.log(
        `agents:leak-check root=${projectRoot} mode=${result.mode} files=${result.filesScanned} findings=${result.findings.length}${configText}`,
      );
      for (const finding of result.findings) console.log(formatFinding(finding));
      console.log(`result: ${result.ok ? "CLEAN" : "FINDINGS"} (exit ${result.ok ? 0 : 1})`);
    }
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`agents-leak-check: ${error.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(`agents-leak-check: unexpected error: ${error && error.stack ? error.stack : String(error)}`);
    process.exitCode = 2;
  }
}

main();
