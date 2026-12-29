import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const SKILL_REL = ".hermes/skills/agents-123/SKILL.md";
const SKILL_PATH = path.join(REPO_ROOT, "template", SKILL_REL);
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

test("Hermes project skill uses native delegation and correct harness-specific gate", () => {
  assert.equal(fs.existsSync(SKILL_PATH), true, "Hermes project skill must exist");
  const content = fs.readFileSync(SKILL_PATH, "utf8");
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(frontmatter, "SKILL.md must have YAML frontmatter");
  assert.match(frontmatter[1], /^name: agents-123$/m);
  assert.match(frontmatter[1], /description:/);
  assert.match(content, /delegate_task\(/);
  assert.match(content, /goal=/);
  assert.match(content, /context=/);
  assert.match(content, /--harness hermes/);
  assert.match(content, /<project-root>\/\.hermes\/skills/);
  assert.doesNotMatch(content, /subagent\(\{/);
  assert.match(content, /Do not ask it to delegate further|do not delegate from a child/i);
});

test("Hermes recovery maps one spawn result to its roster ID and uses lifecycle arguments", () => {
  const content = read("template/.hermes/skills/agents-123/SKILL.md");
  const source = read("subagents/orchestrator.ts");
  assert.match(content, /Do not batch roster assignments/i);
  assert.match(content, /subagent_ids\[0\]/);
  assert.match(content, /delegate_task\(action="steer",\s*subagent_id=/);
  assert.match(content, /delegate_task\(action="continue",\s*subagent_id=/);
  assert.match(content, /message=/);
  assert.match(source, /subagent_ids\[0\]/);
  assert.match(source, /Do not batch Hermes roster dispatches/i);
});

test("Hermes skill, brief and AGENTS snippet cover the protected AGENTS.md approval gate", () => {
  const skill = read("template/.hermes/skills/agents-123/SKILL.md");
  const source = read("subagents/orchestrator.ts");
  const snippet = read("template/.agents/AGENTS.snippet.md");
  assert.match(skill, /Protected agent-instruction files/i);
  assert.match(skill, /delegation\.subagent_auto_approve/);
  assert.match(skill, /one-operation human approval/i);
  assert.match(skill, /approval was withdrawn before the user answered/);
  assert.match(skill, /as few `patch` calls as possible/);
  assert.match(skill, /no retry through `terminal`\/`execute_code`/);
  assert.match(source, /Protected instruction files \(Hermes\)/);
  assert.match(source, /one-operation user approval per patch call/);
  assert.match(snippet, /Protected instruction files \(Hermes\)/);
  assert.match(snippet, /delegation\.subagent_auto_approve/);
});

test("Hermes harness emits native dispatch guidance without OpenCode-only helpers", () => {
  const source = read( "subagents/orchestrator.ts");
  const types = read("subagents/types.ts");
  assert.match(source, /--harness/);
  assert.match(source, /delegate_task\(/);
  assert.match(source, /Hermes/);
  assert.match(types, /HERMES_HELPER_POLICY/);
  assert.match(source, /HERMES_HELPER_POLICY/);
  assert.match(source, /subagentID/);
});

test("setup installs Hermes project skill and preserves it on ordinary installs", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-hermes-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(path.join(target, "package.json"), '{"name":"example-project"}\n');

  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  const installed = path.join(target, SKILL_REL);
  assert.equal(fs.readFileSync(installed, "utf8"), fs.readFileSync(SKILL_PATH, "utf8"));

  fs.writeFileSync(installed, "custom Hermes skill\n");
  const secondInstall = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(secondInstall.status, 0, `${secondInstall.stdout}\n${secondInstall.stderr}`);
  assert.equal(fs.readFileSync(installed, "utf8"), "custom Hermes skill\n");
});
