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

test("skill enforces delegate-first behavior and explicit roster-to-subagent dispatch mapping", () => {
  const skill = read("template/.opencode/skills/agents-123/SKILL.md");
  assert.match(skill, /Orchestrator ready — send the task\./);
  assert.match(skill, /Do not list, read, grep or explore the repo/);
  assert.match(skill, /Roster agents are config.*not OpenCode agent ids/s);
  assert.match(skill, /subagent\(\{ agent: "general", description: "<id>: <short task>", prompt: "<printed brief>/);
  assert.match(skill, /when it prints `SPAWN OK`/);
  assert.match(skill, /before `edit`\/`write`\/`patch` elsewhere, STOP and delegate/);
  assert.match(skill, /Direct edits are limited to `\.agents\/state\/\*\*`.*`\.agents\/contracts\/\*\*`/s);
  assert.match(skill, /never inspects app code directly|Do not inspect app code directly/);
  assert.match(skill, /Every status update names (?:the )?delegated agent\(s\) and sessionID\(s\)/);
  assert.match(skill, /never use `cat`, `sed`, `ls -R`, `grep -R`/);
  assert.match(skill, /≤ 200 lines per read/);
  assert.match(skill, /no boilerplate headers, narrating comments/i);
  assert.match(skill, /never accept 2–3 compactions in one task/i);
});

test("AGENTS snippet mirrors the delegation, dispatch mapping and token discipline", () => {
  const agents = read("template/.agents/AGENTS.snippet.md");
  assert.match(agents, /Delegate-first hard gate/);
  assert.match(agents, /Orchestrator ready — send the task\./);
  assert.match(agents, /Roster agents are config, not (?:OpenCode )?harness agent ids/);
  assert.match(agents, /subagent\(\{ agent: "general", description: "<id>: <short task>"/);
  assert.match(agents, /Direct edits are limited to `\.agents\/contracts\/\*\*` and `\.agents\/state\/\*\*`/);
  assert.match(agents, /If you are about to read\/edit app code yourself, STOP and delegate/);
  assert.match(agents, /never use `cat`\/`sed`\/`ls -R`\/`grep -R`/);
  assert.match(agents, /≤ 200 lines per read/);
  assert.match(agents, /Write comments\/docstrings only for non-obvious intent/);
  assert.match(agents, /never accept multiple compactions in one task/i);
});

test("orchestrator prints the ready-to-call subagent dispatch recipe and read budget", () => {
  const source = fs.readFileSync(ORCHESTRATOR, "utf8");
  assert.match(source, /export function dispatchAgentId\(/);
  assert.match(source, /const profile = path\.join\(REPO_ROOT, "\.opencode", "agents", `\$\{agent\.id\}\.md`\);/);
  assert.match(source, /return agent\.id === "hr" \|\| fs\.existsSync\(profile\) \? agent\.id : "general";/);
  assert.match(source, /Dispatch now: subagent\(\{ agent: "\$\{dispatchAgent\}", description: "\$\{requested\}: <short task>"/);
  assert.match(source, /Never do the roster work yourself and never delegate this check\. No further readiness check is needed\./);
  assert.match(source, /Role:\s+You are the \$\{agent\.name\} \(\$\{agent\.id\}\) roster subagent/);
  assert.match(source, /Hard read budget:/);
  assert.match(source, /never allow repeated compactions in one task/);
  assert.match(source, /Write code comments\/docstrings only when they explain non-obvious intent/);
  assert.match(source, /never use `cat`|never \\`cat\\`\/\\`sed\\`\/\\`ls -R\\`\/\\`grep -R\\`/);
  assert.match(source, /HELPER_POLICY/);
});

test("helper policy and HR agent include read budgets without ls/cat habits", () => {
  const types = read("template/.agents/subagents/types.ts");
  const kitTypes = read("subagents/types.ts");
  assert.equal(types, kitTypes, "engine and template types copies must stay identical");
  assert.match(types, /Read budget: no cat\/sed\/ls -R\/grep -R/);
  assert.match(types, /never allow repeated compactions in one task/);
  assert.match(types, /write comments only for non-obvious intent/);

  const hr = read("template/.opencode/agents/hr.md");
  assert.match(hr, /rg --files \.opencode\/agents/);
  assert.doesNotMatch(hr, /`ls \.opencode\/agents\/`/);
  assert.doesNotMatch(hr, /`ls`\/`cat`/);
  assert.match(hr, /never read the whole engine/);
  assert.match(hr, /No unnecessary comments\/docs/);
  assert.match(hr, /40% or you need a broad audit/);
});

test("installed skill and AGENTS snippet stay within compact token budgets", () => {
  const skill = read("template/.opencode/skills/agents-123/SKILL.md");
  const agents = read("template/.agents/AGENTS.snippet.md");
  assert.ok(Buffer.byteLength(skill) <= 14_000, `SKILL.md grew to ${Buffer.byteLength(skill)} bytes`);
  assert.ok(Buffer.byteLength(agents) <= 11_000, `AGENTS snippet grew to ${Buffer.byteLength(agents)} bytes`);
});

test("setup --upgrade refreshes kit-owned files and missing scripts without clobbering project-owned files", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-upgrade-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(target, "package.json"),
    `${JSON.stringify({ name: "example-project", version: "1.0.0" }, null, 2)}\n`,
  );

  const install = spawnSync(process.execPath, [SETUP, "--target", target, "--name", "Example Project", "--skip-install"], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

  const projectFile = ".agents/subagents/project.ts";
  const agentFile = ".agents/subagents/lead-writer.ts";
  const missingStarter = ".agents/subagents/qa-verifier.ts";
  const stateFile = ".agents/state/status.json";
  const customAgent = ".agents/subagents/custom-writer.ts";
  const skillRel = ".opencode/skills/agents-123/SKILL.md";
  const orchestratorRel = ".agents/subagents/orchestrator.ts";

  fs.appendFileSync(path.join(target, projectFile), "\n// CUSTOM_PROJECT_MARKER\n");
  fs.appendFileSync(path.join(target, agentFile), "\n// CUSTOM_AGENT_MARKER\n");
  fs.rmSync(path.join(target, missingStarter));
  fs.writeFileSync(path.join(target, stateFile), '{"updatedAt":"CUSTOM_STATE","agents":{},"sessions":{}}\n');
  fs.writeFileSync(path.join(target, customAgent), "export const custom = true;\n");
  fs.writeFileSync(path.join(target, skillRel), "old skill\n");
  fs.writeFileSync(path.join(target, orchestratorRel), "old engine\n");
  fs.writeFileSync(path.join(target, ".opencode/agents/hr.md"), "# CUSTOM_HR_PROFILE\n");
  const pkgPath = path.join(target, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  delete pkg.scripts["agents:spawn"];
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  const upgrade = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--upgrade", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(upgrade.status, 0, `${upgrade.stdout}\n${upgrade.stderr}`);
  assert.match(upgrade.stdout, /\(upgrade\)/);

  assert.match(fs.readFileSync(path.join(target, projectFile), "utf8"), /CUSTOM_PROJECT_MARKER/);
  assert.equal(fs.readFileSync(path.join(target, ".opencode/agents/hr.md"), "utf8"), "# CUSTOM_HR_PROFILE\n", "existing harness profile is preserved by --upgrade");
  assert.match(fs.readFileSync(path.join(target, agentFile), "utf8"), /CUSTOM_AGENT_MARKER/);
  assert.equal(fs.existsSync(path.join(target, missingStarter)), false, "missing starter agent must not be recreated by --upgrade");
  assert.match(fs.readFileSync(path.join(target, stateFile), "utf8"), /CUSTOM_STATE/);
  assert.equal(fs.readFileSync(path.join(target, customAgent), "utf8"), "export const custom = true;\n");
  assert.equal(fs.readFileSync(path.join(target, skillRel), "utf8"), read("template/.opencode/skills/agents-123/SKILL.md"));
  assert.equal(fs.readFileSync(path.join(target, orchestratorRel), "utf8"), fs.readFileSync(ORCHESTRATOR, "utf8"));
  const upgradedPkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  assert.equal(upgradedPkg.scripts["agents:spawn"], "tsx .agents/subagents/orchestrator.ts --spawn");
});

test("setup --upgrade without mutating files reports refresh actions in dry-run", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-upgrade-dry-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  fs.writeFileSync(path.join(target, "package.json"), '{"name":"example-project","version":"1.0.0"}\n');
  fs.mkdirSync(path.join(target, ".opencode/skills/agents-123"), { recursive: true });
  fs.writeFileSync(path.join(target, ".opencode/skills/agents-123/SKILL.md"), "old skill\n");

  const dry = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--upgrade", "--dry-run", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
  assert.match(dry.stdout, /\[dry-run\] would overwrite \.opencode\/skills\/agents-123\/SKILL\.md/);
  assert.equal(fs.readFileSync(path.join(target, ".opencode/skills/agents-123/SKILL.md"), "utf8"), "old skill\n");
  assert.match(dry.stdout, /Dry run — nothing was written\./);
});
