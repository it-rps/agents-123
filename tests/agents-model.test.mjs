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

test("SubagentDefinition exposes optional advisory model in both engine and template types", () => {
  assert.equal(fs.readFileSync(KIT_TYPES, "utf8"), fs.readFileSync(TEMPLATE_TYPES, "utf8"));
  for (const file of [KIT_TYPES, TEMPLATE_TYPES]) {
    const source = fs.readFileSync(file, "utf8");
    const iface = source.slice(source.indexOf("export interface SubagentDefinition"), source.indexOf("export interface WavePlan"));
    assert.match(iface, /readonly model\?: string;/);
    assert.match(source, /Advisory model metadata for dispatch/);
    assert.match(source, /Standard policy: every subagent uses/);
    assert.match(source, /vary only/);
    assert.match(source, /The engine only documents it; the harness must pass the actual/);
    assert.match(source, /Omitted inherits the orchestrator model/);
    assert.doesNotMatch(iface, /readonly model: string;/);
  }
});

test("starter agents leave model unset (inherit orchestrator) and vary only effort", () => {
  for (const name of ["lead-writer", "qa-verifier", "hr"]) {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, "template/.agents/subagents", `${name}.ts`),
      "utf8",
    );
    assert.match(source, /defineSubagent\(/);
    assert.doesNotMatch(source, /\bmodel\s*:/, `${name} must not set a differing model`);
    assert.match(source, /effort:\s*"(low|medium|high)"/);
  }
});

test("orchestrator validates non-empty model and prints it in plan and resume brief", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /if \(agent\.model !== undefined\) \{/);
  assert.match(source, /typeof agent\.model !== "string" \|\| agent\.model\.trim\(\)\.length === 0/);
  assert.match(source, /`\$\{agent\.id\}: model must be a non-empty string when set`/);
  assert.match(source, /model: \$\{agent\.model \?\? "unset — inherits orchestrator model"\}/);
  assert.match(source, /effort: .*— differentiation lever/);
  assert.match(source, /lines\.push\(\s*`Model:\s+\$\{/);
  assert.match(source, /"unset — inherits orchestrator model \(standard: every subagent shares the orchestrator model; effort is the differentiation lever\)"/);
  assert.match(source, /explicit override \(standard: use the orchestrator's model for all subagents\)/);
  // Metadata only: the engine must not dispatch or mutate models at runtime.
  assert.doesNotMatch(source, /model:\s*agent\.model\s*[,)]/);
});

test("model metadata guidance documents same-model-different-effort policy", () => {
  const docs = [
    "README.md",
    "template/.agents/README.md",
    "template/.agents/AGENTS.snippet.md",
    "template/.opencode/skills/subagent-orchestrator/SKILL.md",
  ];
  for (const rel of docs) {
    const content = read(rel);
    assert.match(content, /model/i, `${rel} must mention model metadata`);
    assert.match(content, /advisory/i, `${rel} must explain model is advisory`);
    assert.match(content, /(harness must pass|never (changes|dispatches)|engine (only|never))/i, `${rel} must clarify the engine does not dispatch a model`);
    assert.match(content, /unset — inherits orchestrator model/i, `${rel} must document unset inherits the orchestrator model`);
    assert.match(content, /same model as the orchestrator|every subagent (uses|shares) the orchestrator's model/i, `${rel} must state all subagents use the orchestrator's model`);
    assert.match(content, /differ(?:s| only)? by .?effort|vary only .?effort|effort is the differentiation lever/i, `${rel} must state effort is the differentiation lever`);
    assert.match(content, /explicit,? deliberate override/i, `${rel} must say model exists only for deliberate overrides`);
    assert.match(content, /dispatch brief/i, `${rel} must mention recording an override in the dispatch brief`);
  }
});

test("setup install copies model-aware types, orchestrator and model docs to a temp target", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-model-setup-"));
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

  const installedTypes = fs.readFileSync(path.join(target, ".agents/subagents/types.ts"), "utf8");
  assert.match(installedTypes, /readonly model\?: string;/);
  assert.equal(
    fs.readFileSync(path.join(target, ".agents/subagents/orchestrator.ts"), "utf8"),
    fs.readFileSync(ORCHESTRATOR, "utf8"),
  );
  assert.match(
    fs.readFileSync(path.join(target, ".agents/README.md"), "utf8"),
    /## Model metadata/,
  );
  assert.match(
    fs.readFileSync(path.join(target, ".agents/AGENTS.snippet.md"), "utf8"),
    /Model metadata/,
  );
  assert.match(
    fs.readFileSync(path.join(target, ".opencode/skills/subagent-orchestrator/SKILL.md"), "utf8"),
    /## Model metadata/,
  );
});
