import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const KIT_TYPES = path.join(REPO_ROOT, "subagents/types.ts");
const TEMPLATE_TYPES = path.join(REPO_ROOT, "template/.agents/subagents/types.ts");
const ORCHESTRATOR = path.join(REPO_ROOT, "subagents/orchestrator.ts");

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

function starterAgents() {
  const dir = path.join(REPO_ROOT, "template/.agents/subagents");
  const names = ["lead-writer", "qa-verifier", "hr"];
  return names.map((name) => {
    const file = path.join(dir, `${name}.ts`);
    const source = fs.readFileSync(file, "utf8");
    const match = /effort:\s*"([^"]+)"/.exec(source);
    assert.ok(match, `${name}.ts must declare effort`);
    return { name, effort: match[1], source };
  });
}

test("types expose EffortLevel, EFFORT_LEVELS and optional effort in both engine and template copies", () => {
  assert.equal(fs.readFileSync(KIT_TYPES, "utf8"), fs.readFileSync(TEMPLATE_TYPES, "utf8"));
  for (const file of [KIT_TYPES, TEMPLATE_TYPES]) {
    const source = fs.readFileSync(file, "utf8");
    assert.match(source, /export type EffortLevel = "low" \| "medium" \| "high";/);
    assert.match(source, /export const EFFORT_LEVELS: readonly EffortLevel\[\] = \["low", "medium", "high"\];/);
    assert.match(source, /readonly effort\?: EffortLevel;/);
    const def = source.slice(source.indexOf("export function defineSubagent"));
    assert.match(def, /definition: T/);
    assert.match(def, /return definition;/);
  }
});

test("starter roster agents carry valid effort metadata", () => {
  const valid = new Set(["low", "medium", "high"]);
  const agents = starterAgents();
  const byName = Object.fromEntries(agents.map((agent) => [agent.name, agent.effort]));
  assert.deepEqual(byName, {
    "lead-writer": "high",
    "qa-verifier": "medium",
    hr: "medium",
  });
  for (const agent of agents) {
    assert.ok(valid.has(agent.effort), `${agent.name} effort must be valid`);
    assert.match(agent.source, /defineSubagent\(/);
  }
  const projectSource = read("template/.agents/subagents/project.ts");
  assert.match(projectSource, /Allocate effort by task difficulty/i);
  assert.match(projectSource, /planning, contract, review and gates/);
  assert.match(projectSource, /low effort for read-only\/mechanical/);
  assert.match(projectSource, /medium for bounded/);
  assert.match(projectSource, /high for ambiguous\/cross-cutting\/critical/);
  assert.match(projectSource, /record the chosen effort in each dispatch brief/);
});

test("orchestrator validates effort and prints it in plan and resume briefs", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /import \{\s*CHECKPOINT_DIR,\s*EFFORT_LEVELS,/s);
  assert.match(source, /agent\.effort !== undefined && !EFFORT_LEVELS\.includes\(agent\.effort\)/);
  assert.match(source, /invalid effort "\$\{String\(agent\.effort\)\}" \(expected one of \$\{EFFORT_LEVELS\.join\(", "\)\}\)/);
  assert.match(source, /effort: \$\{agent\.effort \?\? "unset \(orchestrator chooses low\/medium\/high by task difficulty\)"\}/);
  assert.match(source, /lines\.push\(\s*`Effort:\s+\$\{/);
  assert.match(source, /suggested; orchestrator may raise\/lower low\|medium\|high by task difficulty/);
  assert.match(source, /unset — orchestrator chooses low\/medium\/high by task difficulty/);
});

test("effort allocation guidance is documented in kit docs, template docs and skill", () => {
  const docs = [
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/subagent-orchestrator/SKILL.md",
  ];
  for (const rel of docs) {
    const content = read(rel);
    assert.match(content, /effort/i, `${rel} must mention effort`);
    assert.match(content, /low/i, `${rel} must describe low effort`);
    assert.match(content, /medium/i, `${rel} must describe medium effort`);
    assert.match(content, /high/i, `${rel} must describe high effort`);
    assert.match(
      content,
      /read-only|exploration|mechanical/i,
      `${rel} must describe low-effort work`,
    );
    assert.match(
      content,
      /ambiguous|cross-cutting|security|correctness-critical/i,
      `${rel} must describe high-effort work`,
    );
    assert.match(
      content,
      /(orchestrator.*(raise|adjust|chooses|records))|dispatch brief/i,
      `${rel} must explain orchestrator effort policy`,
    );
    assert.match(content, /bounded implementation|against the frozen contract/i, `${rel} must describe medium-effort work`);
  }
});

test("setup install copies effort metadata, types and guidance into a temp target", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-effort-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: "example-project", version: "1.0.0" }, null, 2)}\n`,
  );
  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

  for (const rel of [
    ".agents/subagents/types.ts",
    ".agents/subagents/orchestrator.ts",
    ".agents/subagents/lead-writer.ts",
    ".agents/subagents/qa-verifier.ts",
    ".agents/subagents/hr.ts",
    ".agents/subagents/project.ts",
    ".agents/README.md",
    ".agents/AGENTS.snippet.md",
    ".opencode/skills/subagent-orchestrator/SKILL.md",
  ]) {
    assert.ok(fs.existsSync(path.join(target, rel)), `${rel} must be installed`);
  }
  const installedTypes = fs.readFileSync(path.join(target, ".agents/subagents/types.ts"), "utf8");
  assert.match(installedTypes, /readonly effort\?: EffortLevel;/);
  assert.match(installedTypes, /export const EFFORT_LEVELS/);
  assert.equal(
    fs.readFileSync(path.join(target, ".agents/subagents/orchestrator.ts"), "utf8"),
    fs.readFileSync(ORCHESTRATOR, "utf8"),
  );
  assert.match(
    fs.readFileSync(path.join(target, ".agents/subagents/lead-writer.ts"), "utf8"),
    /effort: "high"/,
  );
  assert.match(
    fs.readFileSync(path.join(target, ".agents/subagents/project.ts"), "utf8"),
    /Allocate effort by task difficulty/,
  );
  assert.match(
    fs.readFileSync(path.join(target, ".agents/README.md"), "utf8"),
    /Effort allocation/,
  );
});
