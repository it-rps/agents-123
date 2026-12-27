import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(REPO_ROOT, "template/.agents/tools/context-usage.mjs");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");

function runTool(args = [], options = {}) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: "utf8",
    cwd: options.cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    timeout: options.timeout ?? 30_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function makeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-context-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (rel, size, fill = "x") => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, fill.repeat(size));
  };
  write(".agents/contracts/ui-contract.md", 45 * 1024);
  write(".agents/state/checkpoints/agent-a.md", 25 * 1024);
  write(".agents/state/checkpoints/README.md", 512);
  write(".agents/memory/project-profile.md", 10 * 1024);
  write(".agents/memory/README.md", 256);
  write(".agents/reports/qa-report.md", 60 * 1024);
  write(".agents/state/status.json", 40 * 1024);
  write(".agents/state/archive/old/checkpoint.md", 90 * 1024);
  write(".agents/reports/logs/run.log", 200 * 1024);
  write(".agents/tools/small.txt", 128);
  write(".agents/other/tiny.md", 64);
  return dir;
}

function listTree(dir) {
  const out = [];
  const walk = (current, rel) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        out.push(`${childRel}/`);
        walk(childAbs, childRel);
      } else {
        out.push(childRel);
      }
    }
  };
  walk(dir, "");
  return out;
}

test("context-usage --help documents the 40% primary rule, window examples and no stale threshold", () => {
  const help = runTool(["--help"]);
  assert.equal(help.code, 0, help.out);
  assert.match(help.stdout, /Usage: node \.agents\/tools\/context-usage\.mjs/);
  assert.match(help.stdout, /PRIMARY rule is >= 40% of window\.limit for EVERY model/);
  assert.match(help.stdout, /never a fixed token count/);
  assert.match(help.stdout, /1M window\s+-> warn at 400,000 tokens/);
  assert.match(help.stdout, /512k window\s+-> warn at 204,800 tokens/);
  assert.match(help.stdout, /256k window\s*-> warn at 102,400 tokens/);
  assert.match(help.stdout, /<= 20,000 tokens to compactionTrigger/);
  assert.match(help.stdout, /late safety net; it never replaces the 40% rule/);
  assert.match(help.stdout, /--assets/);
  assert.match(help.stdout, /--project <dir>/);
  assert.match(help.stdout, /--json/);
  assert.doesNotMatch(help.stdout, new RegExp("\\b70\\s*%"));

  const source = fs.readFileSync(TOOL, "utf8");
  assert.match(source, /const WARN_PERCENT = 40;/);
  assert.doesNotMatch(source, new RegExp("\\b70\\s*%"));
  assert.doesNotMatch(source, /const WARN_PERCENT = 70;/);
});

test("context-usage --assets reports largest assets, warns over budgets and never mutates files", (t) => {
  const dir = makeFixture(t);
  const before = listTree(dir);

  const human = runTool(["--assets", "--project", dir]);
  assert.equal(human.code, 0, human.out);
  assert.match(human.stdout, /^agents:context assets root=.* files=9 bytes=185280 estTokens=46320 warnings=5 archiveFiles=1 archiveBytes=92160 archiveEstTokens=23040$/m);
  assert.match(human.stdout, /^largest assets:$/m);
  assert.match(human.stdout, /\.agents\/reports\/qa-report\.md  WARN/);
  assert.match(human.stdout, /WARN \.agents\/contracts\/ui-contract\.md \(contract\) 46080B > 40960B/);
  assert.match(human.stdout, /WARN \.agents\/state\/checkpoints\/agent-a\.md \(checkpoint\) 25600B > 20480B/);
  assert.match(human.stdout, /WARN \.agents\/memory\/project-profile\.md \(memory\) 10240B > 8192B/);
  assert.match(human.stdout, /WARN \.agents\/reports\/qa-report\.md \(report\) 61440B > 51200B/);
  assert.match(human.stdout, /WARN \.agents\/state\/status\.json \(state\) 40960B > 32768B/);
  assert.match(human.stdout, /suggestion|prune|trim|reference/i);
  assert.doesNotMatch(human.stdout, /\.agents\/state\/archive\/old\/checkpoint\.md/);
  assert.doesNotMatch(human.stdout, /\.agents\/reports\/logs\/run\.log/);
  assert.match(human.stdout, /archiveFiles=1 archiveBytes=92160/);
  assert.deepEqual(listTree(dir), before, "--assets must not mutate any file");

  const jsonRun = runTool(["--assets", "--json", "--project", dir]);
  assert.equal(jsonRun.code, 0, jsonRun.out);
  const data = JSON.parse(jsonRun.stdout);
  assert.equal(data.ok, true);
  assert.equal(data.mode, "assets");
  assert.equal(data.root, fs.realpathSync(dir));
  assert.deepEqual(data.totals, {
    files: 9,
    bytes: 185280,
    estimatedTokens: 46320,
  });
  assert.deepEqual(data.archive, {
    files: 1,
    bytes: 92160,
    estimatedTokens: 23040,
  });
  assert.equal(data.largest.length, 9);
  assert.equal(data.largest[0].path, ".agents/reports/qa-report.md");
  assert.equal(data.largest[0].bytes, 61440);
  assert.equal(data.largest[0].estimatedTokens, 15360);
  assert.equal(data.largest[0].warning, true);
  assert.equal(data.largest[0].thresholdBytes, 51200);
  assert.ok(data.largest.some((item) => item.path === ".agents/state/archive/old/checkpoint.md") === false);

  const warnings = data.warnings.map((warning) => `${warning.path}:${warning.kind}:${warning.bytes}:${warning.thresholdBytes}`);
  assert.deepEqual(warnings.sort(), [
    ".agents/contracts/ui-contract.md:contract:46080:40960",
    ".agents/memory/project-profile.md:memory:10240:8192",
    ".agents/reports/qa-report.md:report:61440:51200",
    ".agents/state/checkpoints/agent-a.md:checkpoint:25600:20480",
    ".agents/state/status.json:state:40960:32768",
  ]);
  for (const warning of data.warnings) {
    assert.equal(typeof warning.estimatedTokens, "number");
    assert.match(warning.suggestion, /prune|trim|reference|archive/);
  }
  assert.deepEqual(listTree(dir), before, "--assets --json must not mutate any file");
});

test("context-usage --assets handles small/clean fixtures and usage errors", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-context-clean-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".agents", "contracts"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".agents", "contracts", "small.md"), "tiny\n");

  const clean = runTool(["--assets", "--json", "--project", dir]);
  assert.equal(clean.code, 0, clean.out);
  const data = JSON.parse(clean.stdout);
  assert.equal(data.warnings.length, 0);
  assert.equal(data.totals.files, 1);
  assert.equal(data.largest[0].warning, undefined);
  assert.deepEqual(data.archive, { files: 0, bytes: 0, estimatedTokens: 0 });

  const missingDir = path.join(dir, "does-not-exist");
  const missing = runTool(["--assets", "--project", missingDir]);
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.stderr, /project root does not exist/);

  const noAgents = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-context-no-agents-"));
  t.after(() => fs.rmSync(noAgents, { recursive: true, force: true }));
  const empty = runTool(["--assets", "--project", noAgents]);
  assert.equal(empty.code, 1, empty.out);
  assert.match(empty.stderr, /no \.agents directory/);

  const conflict = runTool(["--assets", "--project", dir, "ses_example"]);
  assert.equal(conflict.code, 1, conflict.out);
  assert.match(conflict.stderr, /Cannot combine --assets/);

  const badOption = runTool(["--assets", "--unknown"]);
  assert.equal(badOption.code, 1, badOption.out);
  assert.match(badOption.stderr, /Unknown option/);
});

test("docs and engine use the 40% primary rule for all model sizes and contain no stale threshold", () => {
  const files = [
    "subagents/orchestrator.ts",
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/subagent-orchestrator/SKILL.md",
    "template/.agents/state/checkpoints/README.md",
    "template/.agents/state/checkpoints/_template.md",
    "template/.agents/memory/README.md",
    "template/.agents/tools/context-usage.mjs",
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.doesNotMatch(content, new RegExp("\\b70\\s*%"), `${rel} still mentions a stale threshold`);
  }

  const ruleFiles = [
    "subagents/orchestrator.ts",
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/subagent-orchestrator/SKILL.md",
  ];
  for (const rel of ruleFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.match(content, /40%/, `${rel} must state the 40% context threshold`);
    assert.match(content, /never (a fixed token count|use a fixed token threshold|replaces)/, `${rel} must state percentage-of-window basis`);
  }
  for (const rel of [
    "subagents/orchestrator.ts",
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/subagent-orchestrator/SKILL.md",
  ]) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    assert.match(content, /1M/, `${rel} must give the 1M example`);
    assert.match(content, /512k/, `${rel} must give the 512k example`);
    assert.match(content, /256k/, `${rel} must give the 256k example`);
  }
});

test("orchestrator keeps lean/full resume memory caps and context guidance", () => {
  const source = fs.readFileSync(path.join(REPO_ROOT, "subagents/orchestrator.ts"), "utf8");
  assert.match(source, /const MEMORY_LEAN_MAX_LINES = 20;/);
  assert.match(source, /const MEMORY_LEAN_MAX_CHARS = 2000;/);
  assert.match(source, /const MEMORY_FULL_MAX_LINES = 40;/);
  assert.match(source, /const MEMORY_FULL_MAX_CHARS = 4000;/);
  assert.match(source, /--full/);
  assert.match(source, /run \\`npm run agents:context\\` at task start, wave boundaries/);
  assert.match(source, /At >= 40% of window\.limit for every model size/);
  assert.match(source, /Token discipline:/);

  const checkpointTemplate = fs.readFileSync(
    path.join(REPO_ROOT, "template/.agents/state/checkpoints/_template.md"),
    "utf8",
  );
  assert.match(checkpointTemplate, /Terse external memory/);
  assert.match(checkpointTemplate, /≤ 15 lines/);
  const checkpointReadme = fs.readFileSync(
    path.join(REPO_ROOT, "template/.agents/state/checkpoints/README.md"),
    "utf8",
  );
  assert.match(checkpointReadme, /Terse external memory/);
  assert.match(checkpointReadme, /20KB/);
  const memoryReadme = fs.readFileSync(path.join(REPO_ROOT, "template/.agents/memory/README.md"), "utf8");
  assert.match(memoryReadme, /20 lines \/ 2000 chars/);
  assert.match(memoryReadme, /--full/);
});

test("setup installs context-usage with --assets and 40% help; installed tool works", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-context-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: "example-project", version: "1.0.0" }, null, 2)}\n`,
  );
  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

  const installedTool = path.join(target, ".agents", "tools", "context-usage.mjs");
  assert.ok(fs.existsSync(installedTool), "context tool must be copied");
  assert.equal(fs.readFileSync(installedTool, "utf8"), fs.readFileSync(TOOL, "utf8"));
  const help = spawnSync(process.execPath, [installedTool, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /PRIMARY rule is >= 40% of window\.limit/);

  const installedAssets = spawnSync(process.execPath, [installedTool, "--assets", "--json"], {
    encoding: "utf8",
    cwd: target,
  });
  assert.equal(installedAssets.status, 0, installedAssets.stderr);
  const data = JSON.parse(installedAssets.stdout);
  assert.equal(data.ok, true);
  assert.equal(data.mode, "assets");
  assert.ok(data.totals.files > 0);
});
