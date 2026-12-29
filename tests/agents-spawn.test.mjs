import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const ORCHESTRATOR = path.join(REPO_ROOT, "subagents/orchestrator.ts");
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

test("orchestrator exposes a deterministic --spawn gate with OK/BLOCKED markers", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /--spawn <agentId>/);
  assert.match(source, /export function spawnIssues\(/);
  assert.match(source, /SPAWN OK — \$\{requested\} \(wave \$\{agent\.wave\}\)/);
  assert.match(source, /SPAWN BLOCKED — \$\{requested\}/);
  assert.match(source, /SPAWN BLOCKED — roster validation failed:/);
  assert.match(source, /SPAWN BLOCKED — unknown subagent/);
  assert.match(source, /SPAWN BLOCKED — --spawn requires exactly one <agentId>/);
  assert.match(source, /status === "completed"/);
  assert.match(source, /status === "running"/);
  assert.match(source, /status === "blocked"/);
  assert.match(source, /session\?\.state === "active" \|\| session\?\.state === "quota_blocked"/);
  assert.match(source, /depStatus !== "completed"/);
  assert.match(source, /must be completed before spawning/);
  assert.match(source, /renderAgentBrief\(agent, state, \{ full, harness \}\)/);
  assert.match(source, /No further readiness check is needed\./);
  assert.match(source, /--full is only valid with --resume or --spawn/);
});

test("setup adds the agents:spawn script and installs the spawn gate + docs", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-spawn-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: "example-project", version: "1.0.0", scripts: { lint: "echo lint" } }, null, 2)}\n`,
  );
  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
  assert.equal(pkg.scripts.lint, "echo lint");
  assert.equal(pkg.scripts["agents:spawn"], "tsx .agents/subagents/orchestrator.ts --spawn");
  assert.equal(
    fs.readFileSync(path.join(target, ".agents/subagents/orchestrator.ts"), "utf8"),
    fs.readFileSync(ORCHESTRATOR, "utf8"),
  );

  for (const rel of [
    ".agents/README.md",
    ".agents/AGENTS.snippet.md",
    ".opencode/skills/agents-123/SKILL.md",
  ]) {
    const content = fs.readFileSync(path.join(target, rel), "utf8");
    assert.match(content, /agents:spawn/, `${rel} must document agents:spawn`);
    assert.match(content, /SPAWN OK/, `${rel} must document the OK marker`);
    assert.match(content, /SPAWN BLOCKED/, `${rel} must document the BLOCKED marker`);
  }

  const help = spawnSync(process.execPath, [SETUP, "--help"], { encoding: "utf8", env: GIT_ENV });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /agents:spawn/);
});

test("docs and skill require the script gate before every roster spawn (no agent pre-check)", () => {
  const docs = [
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/agents-123/SKILL.md",
  ];
  for (const rel of docs) {
    const content = read(rel);
    assert.match(content, /agents:spawn/, `${rel} must document agents:spawn`);
    assert.match(content, /SPAWN OK/, `${rel} must document SPAWN OK`);
    assert.match(content, /SPAWN BLOCKED/, `${rel} must document SPAWN BLOCKED`);
    assert.match(content, /spawn immediately/i, `${rel} must say to spawn immediately on OK`);
  }

  for (const rel of [
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/agents-123/SKILL.md",
  ]) {
    const content = read(rel);
    assert.match(content, /(never|do not) delegate/i, `${rel} must forbid delegating the check to an agent`);
    assert.match(
      content,
      /(no (further readiness check|extra agent processing|agent or LLM pre-processing|agent pre-processing)|never re-derive)/i,
      `${rel} must state that SPAWN OK needs no agent pre-processing`,
    );
  }
});
