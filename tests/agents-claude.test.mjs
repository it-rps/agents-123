import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const SKILL_REL = ".claude/skills/agents-123/SKILL.md";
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

test("Claude Code project skill exists with valid frontmatter and Agent/SendMessage dispatch", () => {
  assert.equal(fs.existsSync(SKILL_PATH), true, "Claude Code project skill must exist");
  const content = fs.readFileSync(SKILL_PATH, "utf8");
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(frontmatter, "SKILL.md must have YAML frontmatter");
  assert.match(frontmatter[1], /^name: agents-123$/m);
  const description = /^description: (.+)$/m.exec(frontmatter[1]);
  assert.ok(description, "description must be present");
  assert.match(description[1], /\/agents-123/);
  assert.match(description[1], /\b123\b/);
  assert.match(description[1], /@agents-123/);
  assert.match(frontmatter[1], /^when_to_use: /m, "when_to_use is a valid Claude Code skill frontmatter field");
  assert.match(frontmatter[1], /^user-invocable: true$/m);
  assert.match(content, /Agent\(subagent_type/);
  assert.match(content, /SendMessage/);
  assert.match(content, /--harness claude/);
  assert.match(content, /\.claude\/skills/);
  assert.match(content, /SPAWN OK/);
  assert.match(content, /SPAWN BLOCKED/);
  assert.match(content, /spawn immediately|dispatch immediately/i);
  assert.match(content, /Do not repeat or delegate the gate/);
  assert.match(content, /fresh context/);
  assert.match(content, /are leaves/);
  assert.match(content, /Delegate-first hard gate/);
  assert.match(content, /Do not list, read, grep, Glob or explore the repo/);
  assert.match(content, /never writes app code, docs or config itself/);
  assert.match(content, /never inspects app code directly/);
  assert.match(content, /Direct edits are limited to `\.agents\/contracts\/\*\*` and `\.agents\/state\/\*\*`/);
  assert.match(content, /before any `Edit`\/`Write`\/`Grep` outside those paths, STOP and delegate/);
  assert.match(content, /Do not grep app code to decide/);
  assert.match(content, /dispatch `subagent_type: "Explore"` — do not run `Grep`\/`Read` on app code yourself/);
  assert.match(content, /Every status update names delegated agent\(s\)/);
  assert.doesNotMatch(content, /delegate_task\(/);
  assert.doesNotMatch(content, /subagent\(\{/);
  assert.doesNotMatch(content, /spawn_agent\(/);
});

test("orchestrator supports --harness claude with Agent dispatch and SendMessage recovery", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /type Harness = "opencode" \| "hermes" \| "codex" \| "zcode" \| "claude";/);
  assert.match(source, /--harness must be opencode, hermes, codex, zcode, or claude/);
  assert.match(source, /export function claudeDispatchType\(/);
  assert.match(source, /"\.claude", "agents"/);
  assert.match(source, /Dispatch now: Agent\(subagent_type: "\$\{agentType\}"/);
  assert.match(source, /Stored Claude agent_id/);
  assert.match(source, /continue the stored subagent with SendMessage/);
  assert.match(source, /CLAUDE_HELPER_POLICY/);
  assert.match(source, /Claude Code subagents start with a fresh context/);
  assert.match(source, /The orchestrator never writes or inspects app code itself \(no Grep\/Read\/Edit outside \.agents\/contracts and \.agents\/state\)/);
});

test("types expose CLAUDE_HELPER_POLICY in identical engine and template copies", () => {
  assert.equal(read("subagents/types.ts"), read("template/.agents/subagents/types.ts"));
  for (const rel of ["subagents/types.ts", "template/.agents/subagents/types.ts"]) {
    const source = read(rel);
    assert.match(source, /export const CLAUDE_HELPER_POLICY/);
    assert.match(source, /Do not spawn descendants from this Claude Code subagent/);
  }
});

test("setup installs and upgrades the Claude Code project skill", (t) => {
  const help = spawnSync(process.execPath, [SETUP, "--help"], { encoding: "utf8", env: GIT_ENV });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Claude Code \(`\.claude\/skills\/agents-123\/SKILL\.md`\)/);

  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-claude-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(path.join(target, "package.json"), '{"name":"example-project"}\n');
  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  const installed = path.join(target, SKILL_REL);
  assert.ok(fs.existsSync(installed), "Claude Code project skill must be installed");
  assert.equal(fs.readFileSync(installed, "utf8"), fs.readFileSync(SKILL_PATH, "utf8"));

  fs.writeFileSync(installed, "custom Claude Code skill\n");
  const upgrade = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--upgrade", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(upgrade.status, 0, `${upgrade.stdout}\n${upgrade.stderr}`);
  assert.equal(
    fs.readFileSync(installed, "utf8"),
    fs.readFileSync(SKILL_PATH, "utf8"),
    "--upgrade must refresh the kit-owned Claude Code skill",
  );
});
