import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const SKILL_REL = ".opencode/skills/agents-123/SKILL.md";
const SKILL_PATH = path.join(REPO_ROOT, "template", SKILL_REL);
const HERMES_SKILL_REL = ".hermes/skills/agents-123/SKILL.md";
const HERMES_SKILL_PATH = path.join(REPO_ROOT, "template", HERMES_SKILL_REL);
const CODEX_SKILL_REL = ".agents/skills/agents-123/SKILL.md";
const CODEX_SKILL_PATH = path.join(REPO_ROOT, "template", CODEX_SKILL_REL);
const OLD_SKILL_DIR = path.join(
  REPO_ROOT,
  "template/.opencode/skills",
  ["subagent", "orchestrator"].join("-"),
);

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

test("agents-123 skill exists at the renamed path with trigger frontmatter and old path is gone", () => {
  assert.equal(fs.existsSync(OLD_SKILL_DIR), false, "old skill directory must be removed");
  assert.equal(fs.existsSync(SKILL_PATH), true, "renamed skill must exist");
  const content = fs.readFileSync(SKILL_PATH, "utf8");
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(frontmatter, "SKILL.md must have YAML frontmatter");
  assert.match(frontmatter[1], /^name: agents-123$/m);
  const description = /^description: (.+)$/m.exec(frontmatter[1]);
  assert.ok(description, "description must be present");
  assert.match(description[1], /`123`/);
  assert.match(description[1], /@agents-123/);
  assert.match(description[1], /legacy `@subagent-orchestrator` alias/);
  assert.match(description[1], /ENTIRE session/i);
  assert.match(description[1], /install|set up/i);
  assert.match(description[1], /run the portable roster-as-code agents-123/i);
});

test("agents-123 skill has the top whole-session trigger section with orchestrator rules", () => {
  const content = fs.readFileSync(SKILL_PATH, "utf8");
  const triggerHeading = "## Trigger `123` / `@agents-123` (whole session)";
  const triggerIndex = content.indexOf(triggerHeading);
  assert.ok(triggerIndex > 0, "trigger section must exist");
  assert.ok(
    triggerIndex < content.indexOf("## When to use"),
    "trigger section must be at the top, before When to use",
  );
  const section = content.slice(triggerIndex, content.indexOf("## When to use"));

  assert.match(section, /receives `123`|sends `123`/);
  assert.match(section, /@agents-123/);
  assert.match(section, /orchestrator for the rest of the session/i);
  assert.match(section, /must not revert to generic assistant behavior/i);
  assert.match(section, /brand-new session|new session/i);

  assert.match(section, /plan(?:s|ning)? and resume|planning\/resume/i);
  assert.match(section, /dispatches agents wave by wave|dispatch/i);
  assert.match(section, /exclusive (?:file )?ownership/i);
  assert.match(section, /never writes app code, docs or config itself/i);
  assert.match(section, /keeps integration gates green/i);
  assert.match(section, /every subagent with the orchestrator's model/i);
  assert.match(section, /same model for all subagents/i);
  assert.match(section, /differentiate only by `effort` low\/medium\/high/i);
  assert.match(section, /checkpoints as external memory/i);
  assert.match(section, /terse reports/i);
  assert.match(section, /leak-check.*before any public push\/PR/i);
});

test("docs and setup mention agents-123 skill name and 123 trigger; no stale skill path refs", () => {
  for (const rel of ["subagents/setup.mjs", "README.md", "template/.agents/README.md"]) {
    const content = read(rel);
    assert.match(content, /agents-123/, `${rel} must mention agents-123`);
  }
  for (const rel of ["README.md", "template/.agents/README.md"]) {
    const content = read(rel);
    assert.match(content, /trigger `123`|send `123`/i, `${rel} must mention the 123 trigger`);
  }
  const help = spawnSync(process.execPath, [SETUP, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /`agents-123` skill/);
  assert.match(help.stdout, /trigger `123` \/ `@agents-123`/);

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else files.push(abs);
    }
  };
  walk(REPO_ROOT);
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).split(path.sep).join("/");
    const content = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      content,
      /skills\/subagent-orchestrator/,
      `${rel} must not reference the old skill path`,
    );
  }
});

test("setup removes a recognized legacy orchestrator skill dir on upgrade, leaves unrecognized dirs", (t) => {
  const makeTarget = (legacyContent) => {
    const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-skill-upgrade-"));
    t.after(() => fs.rmSync(target, { recursive: true, force: true }));
    fs.writeFileSync(path.join(target, "package.json"), '{"name":"example-project","version":"1.0.0"}\n');
    if (legacyContent !== null) {
      const legacyFile = path.join(
        target,
        ".opencode",
        "skills",
        ["subagent", "orchestrator"].join("-"),
        "SKILL.md",
      );
      fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
      fs.writeFileSync(legacyFile, legacyContent);
    }
    return target;
  };
  const legacyDirFor = (target) =>
    path.join(target, ".opencode", "skills", ["subagent", "orchestrator"].join("-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };

  const target = makeTarget("---\nname: subagent-orchestrator\n---\n# old skill\n");
  const dry = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--dry-run", "--skip-install"],
    { encoding: "utf8", env },
  );
  assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
  assert.match(dry.stdout, /would remove legacy skill/);
  assert.equal(fs.existsSync(legacyDirFor(target)), true, "dry-run must not remove the legacy skill");

  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  assert.equal(fs.existsSync(legacyDirFor(target)), false, "legacy skill dir must be removed");
  assert.equal(fs.existsSync(path.join(target, SKILL_REL)), true);
  assert.match(install.stdout, /remove .*legacy skill/);

  const custom = makeTarget("---\nname: custom-user-skill\n---\n# custom\n");
  const kept = spawnSync(
    process.execPath,
    [SETUP, "--target", custom, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env },
  );
  assert.equal(kept.status, 0, `${kept.stdout}\n${kept.stderr}`);
  assert.equal(fs.existsSync(legacyDirFor(custom)), true, "unrecognized user skill dir must be preserved");
  assert.match(kept.stdout, /not recognized .* left untouched/);
});

test("Codex skill uses native subagents and is installed with the harness skills", (t) => {
  const content = fs.readFileSync(CODEX_SKILL_PATH, "utf8");
  assert.match(content, /^---\n[\s\S]*?^name: agents-123$/m);
  assert.match(content, /Codex's native `spawn_agent` tool/);
  assert.match(content, /SPAWN OK/);
  assert.match(content, /SPAWN BLOCKED/);
});

test("setup help and temp-target install expose Codex, OpenCode, and Hermes skills", (t) => {
  const help = spawnSync(process.execPath, [SETUP, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /`agents-123` skill/);
  assert.match(help.stdout, /trigger `123` \/ `@agents-123`/);

  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-123-skill-setup-"));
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

  const installedSkill = path.join(target, SKILL_REL);
  assert.ok(fs.existsSync(installedSkill), "OpenCode skill must be installed");
  assert.equal(fs.readFileSync(installedSkill, "utf8"), fs.readFileSync(SKILL_PATH, "utf8"));
  const installedHermesSkill = path.join(target, HERMES_SKILL_REL);
  assert.ok(fs.existsSync(installedHermesSkill), "Hermes project skill must be installed");
  assert.equal(fs.readFileSync(installedHermesSkill, "utf8"), fs.readFileSync(HERMES_SKILL_PATH, "utf8"));
  const installedCodexSkill = path.join(target, CODEX_SKILL_REL);
  assert.ok(fs.existsSync(installedCodexSkill), "Codex project skill must be installed");
  assert.equal(fs.readFileSync(installedCodexSkill, "utf8"), fs.readFileSync(CODEX_SKILL_PATH, "utf8"));
  assert.equal(
    fs.existsSync(
      path.join(target, ".opencode/skills", ["subagent", "orchestrator"].join("-")),
    ),
    false,
    "old skill directory must not be installed",
  );
});
