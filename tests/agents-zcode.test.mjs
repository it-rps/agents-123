import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const SKILL_REL = ".zcode/skills/agents-123/SKILL.md";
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

test("ZCode project skill exists with trigger frontmatter and native Agent dispatch", () => {
  assert.equal(fs.existsSync(SKILL_PATH), true, "ZCode project skill must exist");
  const content = fs.readFileSync(SKILL_PATH, "utf8");
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(frontmatter, "SKILL.md must have YAML frontmatter");
  assert.match(frontmatter[1], /^name: agents-123$/m);
  const description = /^description: (.+)$/m.exec(frontmatter[1]);
  assert.ok(description, "description must be present");
  assert.match(description[1], /^"Trigger `123`/, "description must front-load the trigger");
  assert.ok(description[1].length <= 1024, "description must stay under the ZCode frontmatter limit");
  assert.match(frontmatter[1], /^when_to_use: /m, "ZCode reads when_to_use for triggering");
  assert.match(content, /Agent\(subagent_type/);
  assert.match(content, /SendMessage/);
  assert.match(content, /--harness zcode/);
  assert.match(content, /\.zcode\/skills/);
  assert.match(content, /SPAWN OK/);
  assert.match(content, /SPAWN BLOCKED/);
  assert.match(content, /spawn immediately/i);
  assert.match(content, /Do not repeat or delegate the gate/);
  assert.match(content, /fresh context/);
  assert.match(content, /cannot dispatch further subagents|are leaves/);
  assert.doesNotMatch(content, /delegate_task\(/);
  assert.doesNotMatch(content, /subagent\(\{/);
  assert.doesNotMatch(content, /spawn_agent\(/);
});

test("orchestrator supports --harness zcode with Agent dispatch and SendMessage recovery", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /type Harness = "opencode" \| "hermes" \| "codex" \| "zcode" \| "claude";/);
  assert.match(source, /--harness must be opencode, hermes, codex, zcode, or claude/);
  assert.match(source, /export function zcodeDispatchType\(/);
  assert.match(source, /"\.zcode", "agents"/);
  assert.match(source, /Dispatch now: Agent\(subagent_type: "\$\{agentType\}"/);
  assert.match(source, /Follow up with SendMessage\(to: <agent-id>\)/);
  assert.match(source, /Stored ZCode agent_id/);
  assert.match(source, /continue the stored subagent with SendMessage/);
  assert.match(source, /ZCODE_HELPER_POLICY/);
  assert.match(source, /ZCode subagents start with a fresh context and run in the background/);
});

test("types expose ZCODE_HELPER_POLICY in identical engine and template copies", () => {
  assert.equal(read("subagents/types.ts"), read("template/.agents/subagents/types.ts"));
  for (const rel of ["subagents/types.ts", "template/.agents/subagents/types.ts"]) {
    const source = read(rel);
    assert.match(source, /export const ZCODE_HELPER_POLICY/);
    assert.match(source, /Do not spawn descendants from this ZCode subagent/);
  }
});

test("setup installs and upgrades the ZCode project skill", (t) => {
  const help = spawnSync(process.execPath, [SETUP, "--help"], { encoding: "utf8", env: GIT_ENV });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /ZCode \(`\.zcode\/skills\/agents-123\/SKILL\.md`\)/);

  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-zcode-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(path.join(target, "package.json"), '{"name":"example-project"}\n');
  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  const installed = path.join(target, SKILL_REL);
  assert.ok(fs.existsSync(installed), "ZCode project skill must be installed");
  assert.equal(fs.readFileSync(installed, "utf8"), fs.readFileSync(SKILL_PATH, "utf8"));

  fs.writeFileSync(installed, "custom ZCode skill\n");
  const upgrade = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--upgrade", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(upgrade.status, 0, `${upgrade.stdout}\n${upgrade.stderr}`);
  assert.equal(
    fs.readFileSync(installed, "utf8"),
    fs.readFileSync(SKILL_PATH, "utf8"),
    "--upgrade must refresh the kit-owned ZCode skill",
  );
});
