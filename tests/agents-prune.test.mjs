import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(REPO_ROOT, "template/.agents/tools/agents-prune.mjs");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const OLD = new Date("2020-01-01T00:00:00.000Z");
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

function sha256(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function makeProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-prune-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, ".agents", "state", "checkpoints"), { recursive: true });
  return dir;
}

function writeFile(file, content, mtime = OLD) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

function writeStatus(project, status, mtime = OLD) {
  writeFile(path.join(project, ".agents", "state", "status.json"), `${JSON.stringify(status, null, 2)}\n`, mtime);
}

function statusFixture(overrides = {}) {
  return { updatedAt: OLD.toISOString(), agents: {}, sessions: {}, ...overrides };
}

function runToolWith(toolPath, project, args = [], options = {}) {
  const argv = [toolPath];
  if (project) argv.push("--project", project);
  argv.push(...args);
  const result = spawnSync(process.execPath, argv, {
    encoding: "utf8",
    env: { ...GIT_ENV, ...(options.env ?? {}) },
    cwd: options.cwd,
    timeout: options.timeout ?? 30_000,
  });
  return {
    code: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function runTool(project, args = [], options = {}) {
  return runToolWith(TOOL, project, args, options);
}

function parseSummary(stdout) {
  const match = /summary: candidates=(\d+) eligible=(\d+) archived=(\d+) pruned=(\d+) removedSessions=(\d+) bytesArchived=(\d+) archiveId=(\S+)/.exec(stdout);
  assert.ok(match, `summary line missing in output:\n${stdout}`);
  return {
    candidates: Number(match[1]),
    eligible: Number(match[2]),
    archived: Number(match[3]),
    pruned: Number(match[4]),
    removedSessions: Number(match[5]),
    bytesArchived: Number(match[6]),
    archiveId: match[7],
  };
}

function listTree(dir) {
  const out = [];
  const walk = (current, rel) => {
    if (!fs.existsSync(current)) return;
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

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function setupGitProject(t) {
  const dir = makeProject(t);
  git(["init", "-q", "-b", "main"], dir);
  git(["config", "user.name", "Test User"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  writeFile(path.join(dir, "README.md"), "# Example\n", null);
  git(["add", "README.md"], dir);
  git(["commit", "-q", "-m", "init"], dir);
  return dir;
}

function addCleanMergedWorktree(dir, branch, name, mtime = OLD) {
  const wtPath = path.join(path.dirname(dir), `${path.basename(dir)}-${name}`);
  fs.rmSync(wtPath, { recursive: true, force: true });
  git(["worktree", "add", "-q", "-b", branch, wtPath, "main"], dir);
  writeFile(path.join(wtPath, `${name}.txt`), `work for ${name}\n`, null);
  git(["add", `${name}.txt`], wtPath);
  git(["commit", "-q", "-m", `add ${name}`], wtPath);
  git(["merge", "-q", "--ff-only", branch], dir);
  if (mtime) fs.utimesSync(wtPath, mtime, mtime);
  return wtPath;
}

// ---------------------------------------------------------------------------
// CLI basics, dry-run safety, classification
// ---------------------------------------------------------------------------

test("help, argument errors, dry-run contract and JSON output", (t) => {
  const help = runToolWith(TOOL, null, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: node \.agents\/tools\/agents-prune\.mjs/);
  assert.match(help.stdout, /Exit codes:/);
  assert.match(help.stdout, /--restore <archive-id>/);

  const unknown = runToolWith(TOOL, null, ["--bogus"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /unknown argument/);

  const conflict = runToolWith(TOOL, null, ["--state-only", "--reports"]);
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, /--state-only conflicts/);

  const project = makeProject(t);
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# old checkpoint\n");
  const before = listTree(project);

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^agents:prune .* mode=dry-run scope=state older-than=30d$/m);
  assert.match(dry.stdout, /^guard: OK$/m);
  assert.match(dry.stdout, /^candidate: PRUNE kind=session .*agent=agent-a /m);
  assert.match(dry.stdout, /^candidate: ARCHIVE-STUB kind=checkpoint .*path=\.agents\/state\/checkpoints\/agent-a\.md /m);
  assert.match(dry.stdout, /^next: node \.agents\/tools\/agents-prune\.mjs .*--apply/m);
  const drySummary = parseSummary(dry.stdout);
  assert.equal(drySummary.archived, 1);
  assert.equal(drySummary.removedSessions, 1);
  assert.equal(drySummary.archiveId, "-");
  assert.deepEqual(listTree(project), before, "dry-run must not write anything");
  assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);

  const jsonRun = runTool(project, ["--json"]);
  assert.equal(jsonRun.code, 0, jsonRun.out);
  const json = JSON.parse(jsonRun.stdout);
  assert.equal(json.mode, "dry-run");
  assert.deepEqual(json.scope, ["state"]);
  assert.equal(json.guard, "OK");
  assert.equal(json.candidates.length, 2);
  assert.equal(json.summary.eligible, 2);
  assert.equal(json.archiveId, null);
  assert.deepEqual(listTree(project), before);

  const applyConflict = runTool(project, ["--apply", "--dry-run"]);
  assert.equal(applyConflict.code, 1);
  assert.match(applyConflict.stderr, /cannot be combined/);
});

test("missing .agents directory is a usage error and non-dir target rejected", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-empty-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = runTool(dir);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /not an agents project/);

  const missing = runTool(path.join(dir, "does-not-exist"));
  assert.equal(missing.code, 1);
});

test("guard refuses live active-like agent states and never force-bypasses them", (t) => {
  for (const state of ["running", "in_progress", "blocked", "pending", "mystery"]) {
    const project = makeProject(t);
    writeStatus(project, statusFixture({ agents: { "agent-a": state } }), null);
    writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# active\n");
    const dry = runTool(project);
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.stdout, /^guard: ACTIVE \(agent-a=/m);
    assert.match(dry.stdout, /^would refuse \(exit 2\):/m);
    assert.match(dry.stdout, /candidate: KEEP kind=checkpoint .*agent=agent-a .*reason="agent status /m);
    const apply = runTool(project, ["--apply"]);
    assert.equal(apply.code, 2, apply.out);
    assert.match(apply.stderr, /refused \(exit 2\):/);
    const forced = runTool(project, ["--apply", "--force"]);
    assert.equal(forced.code, 2, forced.out);
    assert.match(forced.stderr, /refused \(exit 2\):/);
    assert.equal(fs.existsSync(path.join(project, ".agents/state/archive")), false);
    assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);
    assert.match(fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-a.md"), "utf8"), /# active/);
  }
});

test("stale active/incomplete records guard apply unless --force and are never removed", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({
    agents: { "agent-a": "running", "agent-b": "completed" },
    sessions: { "agent-b": { sessionID: "ses_b", state: "active", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# active old\n");
  writeFile(path.join(project, ".agents/state/checkpoints/agent-b.md"), "# done old\n");

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: STALE \(agent-a=running, session:agent-b=active\)/m);
  assert.match(dry.stdout, /would refuse \(exit 2\):/);
  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint .*agent-a .*reason="agent status running"/);
  assert.match(dry.stdout, /candidate: KEEP kind=session .*agent=agent-b .*reason="session state active/);

  const refused = runTool(project, ["--apply"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /stale active\/incomplete/);

  const forced = runTool(project, ["--apply", "--force"]);
  assert.equal(forced.code, 0, forced.out);
  assert.match(forced.stdout, /candidate: KEEP kind=checkpoint .*agent-a /);
  assert.match(forced.stdout, /candidate: KEEP kind=checkpoint .*agent-b /);
  assert.match(forced.stdout, /candidate: KEEP kind=session .*agent=agent-b /);
  const summary = parseSummary(forced.stdout);
  assert.equal(summary.archived, 0);
  assert.equal(summary.removedSessions, 0);
  assert.match(fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-a.md"), "utf8"), /# active old/);
  assert.match(fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-b.md"), "utf8"), /# done old/);
  const status = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.equal(status.agents["agent-a"], "running");
  assert.ok(status.sessions["agent-b"]);
});

test("malformed status.json is a safety refusal (apply exit 2, dry-run exits 0)", (t) => {
  const project = makeProject(t);
  const statusPath = path.join(project, ".agents/state/status.json");
  writeFile(statusPath, "{ not json");
  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^would refuse \(exit 2\): malformed status\.json/m);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 2, apply.out);
  assert.match(apply.stderr, /malformed status\.json/);
  assert.equal(fs.readFileSync(statusPath, "utf8"), "{ not json");
  assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);

  writeFile(statusPath, JSON.stringify({ agents: [] }));
  const apply2 = runTool(project, ["--apply"]);
  assert.equal(apply2.code, 2);
  assert.match(apply2.stderr, /malformed status\.json/);
});

// ---------------------------------------------------------------------------
// Checkpoints, sessions, reports
// ---------------------------------------------------------------------------

test("checkpoint classification: completed/orphan archive; active/unknown/orchestrator kept", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed", "agent-b": "pending", "agent-c": "weird" },
  }));
  const ck = path.join(project, ".agents/state/checkpoints");
  writeFile(path.join(ck, "agent-a.md"), "# done\n");
  writeFile(path.join(ck, "agent-b.md"), "# pending\n");
  writeFile(path.join(ck, "agent-c.md"), "# unknown\n");
  writeFile(path.join(ck, "agent-orphan.md"), "# orphan old\n");
  writeFile(path.join(ck, "orchestrator.md"), "# narrative\n");
  writeFile(path.join(ck, "README.md"), "# readme\n");
  writeFile(path.join(ck, "_template.md"), "# template\n");
  writeFile(path.join(ck, "notes.txt"), "not a checkpoint\n");

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: STALE \(agent-b=pending, agent-c=weird\)/m);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=checkpoint path=\.agents\/state\/checkpoints\/agent-a\.md agent=agent-a/);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=checkpoint path=\.agents\/state\/checkpoints\/agent-orphan\.md agent=agent-orphan .*reason="orphan checkpoint older than cutoff"/);
  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint path=\.agents\/state\/checkpoints\/agent-b\.md agent=agent-b .*reason="agent status pending"/);
  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint path=\.agents\/state\/checkpoints\/agent-c\.md agent=agent-c .*reason="agent status weird is unknown\/active"/);
  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint path=\.agents\/state\/checkpoints\/orchestrator\.md agent=orchestrator .*reason="orchestrator checkpoint kept until all agents are completed"/);
  assert.doesNotMatch(dry.stdout, /path=\.agents\/state\/checkpoints\/README\.md/);
  assert.doesNotMatch(dry.stdout, /_template\.md/);
  assert.doesNotMatch(dry.stdout, /notes\.txt/);

  const apply = runTool(project, ["--apply", "--force"]);
  assert.equal(apply.code, 0, apply.out);
  const summary = parseSummary(apply.stdout);
  assert.equal(summary.archived, 2);
  const stub = fs.readFileSync(path.join(ck, "agent-a.md"), "utf8");
  assert.match(stub, /agents-prune-stub/);
  assert.match(stub, /archiveId=/);
  assert.match(stub, /restore: node \.agents\/tools\/agents-prune\.mjs/);
  assert.match(fs.readFileSync(path.join(ck, "agent-orphan.md"), "utf8"), /agents-prune-stub/);
  assert.equal(fs.readFileSync(path.join(ck, "agent-b.md"), "utf8"), "# pending\n");
  assert.equal(fs.readFileSync(path.join(ck, "agent-c.md"), "utf8"), "# unknown\n");
  assert.equal(fs.readFileSync(path.join(ck, "orchestrator.md"), "utf8"), "# narrative\n");
  assert.equal(fs.readFileSync(path.join(ck, "README.md"), "utf8"), "# readme\n");
  assert.equal(fs.readFileSync(path.join(ck, "_template.md"), "utf8"), "# template\n");

  // Active/unknown status records remain intact after forced stale bypass.
  const status = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.equal(status.agents["agent-b"], "pending");
  assert.equal(status.agents["agent-c"], "weird");
});

test("orchestrator checkpoint archives only when all agents completed and old", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({ agents: { "agent-a": "completed" } }));
  const ck = path.join(project, ".agents/state/checkpoints");
  writeFile(path.join(ck, "agent-a.md"), "# done\n");
  writeFile(path.join(ck, "orchestrator.md"), "# narrative\n");

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: OK$/m);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=checkpoint path=\.agents\/state\/checkpoints\/orchestrator\.md agent=orchestrator /);

  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  assert.match(fs.readFileSync(path.join(ck, "orchestrator.md"), "utf8"), /agents-prune-stub/);
  assert.equal(parseSummary(apply.stdout).archived, 2);

  const again = runTool(project);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.stdout, /^candidate:/m);
  const summaryAgain = parseSummary(again.stdout);
  assert.equal(summaryAgain.candidates, 0);
  assert.equal(summaryAgain.eligible, 0);

  // Young orchestrator is kept even when completed.
  const young = makeProject(t);
  writeStatus(young, statusFixture({ agents: { "agent-a": "completed" } }), null);
  writeFile(path.join(young, ".agents/state/checkpoints/agent-a.md"), "# done\n", null);
  writeFile(path.join(young, ".agents/state/checkpoints/orchestrator.md"), "# narrative\n", null);
  const youngDry = runTool(young);
  assert.equal(youngDry.code, 0, youngDry.out);
  assert.match(youngDry.stdout, /candidate: KEEP kind=checkpoint .*agent=orchestrator .*reason="younger than cutoff"/);
});

test("checkpoint size cutoff archives oversized completed-agent checkpoints even when young", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({ agents: { "agent-a": "completed", "agent-b": "completed" } }), null);
  const ck = path.join(project, ".agents/state/checkpoints");
  const big = `# big\n${"x".repeat(200)}\n`;
  writeFile(path.join(ck, "agent-a.md"), big, null);
  writeFile(path.join(ck, "agent-b.md"), "# small\n", null);

  const dry = runTool(project, ["--max-checkpoint-size", "100"]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: OK$/m);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=checkpoint .*agent=agent-a .*reason="completed checkpoint exceeds max size/);
  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint .*agent=agent-b .*reason="younger than cutoff and under max size"/);

  const apply = runTool(project, ["--apply", "--max-checkpoint-size", "100B"]);
  assert.equal(apply.code, 0, apply.out);
  assert.equal(parseSummary(apply.stdout).archived, 1);
  assert.match(fs.readFileSync(path.join(ck, "agent-a.md"), "utf8"), /agents-prune-stub/);
  assert.equal(fs.readFileSync(path.join(ck, "agent-b.md"), "utf8"), "# small\n");

  // A young orphan is never archived by size / age.
  const orphanProject = makeProject(t);
  writeStatus(orphanProject, statusFixture({}), null);
  writeFile(path.join(orphanProject, ".agents/state/checkpoints/ghost.md"), big, null);
  const orphanDry = runTool(orphanProject, ["--max-checkpoint-size", "10"]);
  assert.match(orphanDry.stdout, /candidate: KEEP kind=checkpoint .*agent=ghost .*reason="orphan checkpoint younger than cutoff"/);
});

test("session pruning removes only old completed/lost sessions and preserves fields verbatim", (t) => {
  const project = makeProject(t);
  const recentIso = new Date().toISOString();
  const original = {
    updatedAt: OLD.toISOString(),
    task: "Alpha",
    custom: { nested: [1, 2, 3], keep: true },
    agents: { "agent-a": "completed", "agent-b": "completed", "agent-c": "completed" },
    sessions: {
      "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString(), note: "old done" },
      "agent-b": { sessionID: "ses_b", state: "lost", updatedAt: OLD.toISOString(), extra: 7 },
      "agent-c": { sessionID: "ses_c", state: "completed", updatedAt: recentIso, note: "recent done" },
      "agent-z": { sessionID: "ses_z", state: "completed", updatedAt: recentIso },
    },
  };
  writeStatus(project, original);
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# done a\n");
  writeFile(path.join(project, ".agents/state/checkpoints/agent-b.md"), "# done b\n");
  writeFile(path.join(project, ".agents/state/checkpoints/agent-c.md"), "# done c\n");

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: OK$/m);
  assert.match(dry.stdout, /candidate: PRUNE kind=session .*agent=agent-a .*reason="session state completed older than cutoff"/);
  assert.match(dry.stdout, /candidate: PRUNE kind=session .*agent=agent-b .*reason="session state lost older than cutoff"/);
  assert.match(dry.stdout, /candidate: KEEP kind=session .*agent=agent-c .*reason="younger than cutoff"/);
  assert.match(dry.stdout, /candidate: KEEP kind=session .*agent=agent-z .*reason="younger than cutoff"/);

  assert.match(dry.stdout, /candidate: KEEP kind=checkpoint .*agent=agent-c .*reason="younger than cutoff and under max size"/);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const summary = parseSummary(apply.stdout);
  assert.equal(summary.archived, 2);
  assert.equal(summary.removedSessions, 2);
  assert.notEqual(summary.archiveId, "-");
  assert.equal(fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-c.md"), "utf8"), "# done c\n");

  const next = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.deepEqual(next.task, "Alpha");
  assert.deepEqual(next.custom, original.custom);
  assert.deepEqual(next.agents, original.agents);
  assert.equal(next.updatedAt, original.updatedAt);
  assert.equal(next.sessions["agent-a"], undefined);
  assert.equal(next.sessions["agent-b"], undefined);
  assert.deepEqual(next.sessions["agent-c"], original.sessions["agent-c"]);
  assert.deepEqual(next.sessions["agent-z"], original.sessions["agent-z"]);

  const archiveDir = path.join(project, ".agents/state/archive", summary.archiveId);
  const manifest = JSON.parse(fs.readFileSync(path.join(archiveDir, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.removedSessions.map((item) => item.id).sort(), ["agent-a", "agent-b"]);
  assert.deepEqual(manifest.removedSessions.find((item) => item.id === "agent-b").record, original.sessions["agent-b"]);
  const backup = fs.readFileSync(path.join(archiveDir, "status.json"), "utf8");
  assert.deepEqual(JSON.parse(backup), original);
  assert.equal(manifest.statusBackup, "status.json");
  assert.equal(manifest.statusSha256, sha256(backup));
});

test("archive manifest records hashes/sizes/reasons and verify archive copies", (t) => {
  const project = makeProject(t);
  const content = "# checkpoint evidence\nline two\n";
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), content);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const summary = parseSummary(apply.stdout);
  const archiveDir = path.join(project, ".agents/state/archive", summary.archiveId);
  const manifest = JSON.parse(fs.readFileSync(path.join(archiveDir, "manifest.json"), "utf8"));
  assert.equal(manifest.archiveId, summary.archiveId);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.files.length, 1);
  const entry = manifest.files[0];
  assert.equal(entry.kind, "checkpoint");
  assert.equal(entry.agent, "agent-a");
  assert.equal(entry.path, ".agents/state/checkpoints/agent-a.md");
  assert.equal(entry.archivePath, "checkpoints/agent-a.md");
  assert.equal(entry.size, Buffer.byteLength(content));
  assert.equal(entry.sha256, sha256(content));
  assert.ok(entry.reason.length > 0);
  assert.equal(fs.readFileSync(path.join(archiveDir, "checkpoints/agent-a.md"), "utf8"), content);
  assert.equal(summary.bytesArchived, Buffer.byteLength(content));
  const stub = fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-a.md"), "utf8");
  assert.match(stub, new RegExp(entry.sha256));
  assert.match(stub, new RegExp(`originalSize: ${entry.size}`));
  assert.match(stub, /finalStatus: completed/);
  assert.match(stub, /sessionID: ses_a/);
  assert.ok(stub.length < content.length + 900);
  const status = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.equal(status.sessions["agent-a"], undefined);
  assert.equal(status.agents["agent-a"], "completed");
  assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);
});

test("reports are opt-in, exclude README/logs, archive with .archived pointer stub and restore", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({}));
  const reports = path.join(project, ".agents/reports");
  const reportContent = "# QA report\nold evidence\n";
  writeFile(path.join(reports, "README.md"), "# reports readme\n");
  writeFile(path.join(reports, "logs", "run.log"), "old log\n");
  writeFile(path.join(reports, "qa-report.md"), reportContent);
  writeFile(path.join(reports, "nested", "metrics.json"), "{\"old\":true}\n");

  const noReports = runTool(project, ["--apply"]);
  assert.equal(noReports.code, 0, noReports.out);
  assert.doesNotMatch(noReports.stdout, /kind=report/);
  assert.equal(fs.existsSync(path.join(project, ".agents/state/archive")), false);
  assert.ok(fs.existsSync(path.join(reports, "qa-report.md")));

  const dry = runTool(project, ["--reports"]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^agents:prune .* scope=state,reports older-than=30d$/m);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=report path=\.agents\/reports\/qa-report\.md /);
  assert.match(dry.stdout, /candidate: ARCHIVE-STUB kind=report path=\.agents\/reports\/nested\/metrics\.json /);
  assert.doesNotMatch(dry.stdout, /reports\/README\.md/);
  assert.doesNotMatch(dry.stdout, /reports\/logs\//);

  const apply = runTool(project, ["--reports", "--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const summary = parseSummary(apply.stdout);
  assert.equal(summary.archived, 2);
  assert.equal(summary.bytesArchived, Buffer.byteLength(reportContent) + Buffer.byteLength("{\"old\":true}\n"));
  assert.equal(fs.existsSync(path.join(reports, "qa-report.md")), false);
  const stub = fs.readFileSync(path.join(reports, "qa-report.md.archived"), "utf8");
  assert.match(stub, /agents-prune-stub/);
  assert.match(stub, new RegExp(sha256(reportContent)));
  assert.match(stub, new RegExp(`/${summary.archiveId}/reports/qa-report.md`));
  assert.equal(fs.readFileSync(path.join(reports, "README.md"), "utf8"), "# reports readme\n");
  assert.equal(fs.readFileSync(path.join(reports, "logs", "run.log"), "utf8"), "old log\n");
  assert.equal(fs.existsSync(path.join(project, ".agents/state/archive", summary.archiveId, "reports/qa-report.md")), true);
  assert.equal(fs.existsSync(path.join(project, ".agents/state/archive", summary.archiveId, "reports/logs/run.log")), false);

  const again = runTool(project, ["--reports"]);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.stdout, /candidate: ARCHIVE-STUB kind=report/);
  assert.equal(parseSummary(again.stdout).archived, 0);

  const restore = runTool(project, ["--restore", summary.archiveId, "--apply"]);
  assert.equal(restore.code, 0, restore.out);
  assert.equal(fs.readFileSync(path.join(reports, "qa-report.md"), "utf8"), reportContent);
  assert.equal(fs.readFileSync(path.join(reports, "nested", "metrics.json"), "utf8"), "{\"old\":true}\n");
  assert.equal(fs.existsSync(path.join(reports, "qa-report.md.archived")), false);
  assert.equal(fs.existsSync(path.join(reports, "nested", "metrics.json.archived")), false);
});

// ---------------------------------------------------------------------------
// Restore, conflicts, idempotency, locks, purge
// ---------------------------------------------------------------------------

test("restore replaces archive stubs and reinserts removed sessions only when absent", (t) => {
  const project = makeProject(t);
  const checkpoint = "# original checkpoint\nverified\n";
  const originalStatus = statusFixture({
    agents: { "agent-a": "completed" },
    sessions: {
      "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString(), note: "keep" },
      "agent-b": { sessionID: "ses_b", state: "lost", updatedAt: OLD.toISOString() },
    },
    task: "Alpha",
  });
  writeStatus(project, originalStatus);
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), checkpoint);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const archiveId = parseSummary(apply.stdout).archiveId;
  assert.notEqual(archiveId, "-");

  const noApply = runTool(project, ["--restore", archiveId]);
  assert.equal(noApply.code, 1);
  assert.match(noApply.stderr, /--restore requires --apply/);

  const restore = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(restore.code, 0, restore.out);
  assert.match(restore.stdout, /^candidate: RESTORE kind=checkpoint path=\.agents\/state\/checkpoints\/agent-a\.md /m);
  assert.match(restore.stdout, /^candidate: RESTORE kind=session path=\.agents\/state\/status\.json agent=agent-a /m);
  assert.equal(fs.readFileSync(path.join(project, ".agents/state/checkpoints/agent-a.md"), "utf8"), checkpoint);
  const restoredStatus = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.deepEqual(restoredStatus.sessions, {
    "agent-a": originalStatus.sessions["agent-a"],
    "agent-b": originalStatus.sessions["agent-b"],
  });
  assert.deepEqual(restoredStatus.agents, originalStatus.agents);
  assert.equal(restoredStatus.task, "Alpha");

  // Second restore skips already-restored content/sessions.
  const second = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(second.code, 0, second.out);
  assert.match(second.stdout, /^candidate: SKIP kind=checkpoint /m);
  assert.match(second.stdout, /^candidate: SKIP kind=session /m);
});

test("restore refuses conflicting or newer targets unless --force", (t) => {
  const project = makeProject(t);
  const checkpoint = "# original\n";
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), checkpoint);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const archiveId = parseSummary(apply.stdout).archiveId;

  const target = path.join(project, ".agents/state/checkpoints/agent-a.md");
  fs.writeFileSync(target, "# newer conflicting content\n");
  fs.utimesSync(target, new Date(), new Date());
  const statusBefore = fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8");

  const refused = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /refused \(exit 2\):.*conflicting restore target/);
  assert.equal(fs.readFileSync(target, "utf8"), "# newer conflicting content\n");
  assert.equal(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"), statusBefore);

  const forced = runTool(project, ["--restore", archiveId, "--apply", "--force"]);
  assert.equal(forced.code, 0, forced.out);
  assert.equal(fs.readFileSync(target, "utf8"), checkpoint);
  const status = JSON.parse(fs.readFileSync(path.join(project, ".agents/state/status.json"), "utf8"));
  assert.deepEqual(status.sessions["agent-a"], { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() });

  // Tampered archive content fails hash verification with exit 1.
  const archivedFile = path.join(project, ".agents/state/archive", archiveId, "checkpoints/agent-a.md");
  fs.writeFileSync(archivedFile, "# tampered\n");
  const corrupt = runTool(project, ["--restore", archiveId, "--apply", "--force"]);
  assert.equal(corrupt.code, 1, corrupt.out);
  assert.match(corrupt.stderr, /hash\/size mismatch/);
});

test("idempotent rerun: second dry-run has zero candidates; no archive dir for no-op apply", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# done\n");

  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const first = parseSummary(apply.stdout);
  assert.equal(first.archived, 1);
  assert.equal(first.removedSessions, 1);
  const archives = fs.readdirSync(path.join(project, ".agents/state/archive"));
  assert.deepEqual(archives, [first.archiveId]);

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.doesNotMatch(dry.stdout, /^candidate:/m);
  const summary = parseSummary(dry.stdout);
  assert.equal(summary.candidates, 0);
  assert.equal(summary.eligible, 0);
  assert.match(dry.stdout, /^next: nothing to do$/m);

  const applyAgain = runTool(project, ["--apply"]);
  assert.equal(applyAgain.code, 0, applyAgain.out);
  assert.equal(parseSummary(applyAgain.stdout).archived, 0);
  assert.deepEqual(fs.readdirSync(path.join(project, ".agents/state/archive")), [first.archiveId]);

  const clean = makeProject(t);
  writeStatus(clean, statusFixture({}));
  const noop = runTool(clean, ["--apply"]);
  assert.equal(noop.code, 0, noop.out);
  assert.equal(fs.existsSync(path.join(clean, ".agents/state/archive")), false);
  assert.equal(parseSummary(noop.stdout).archiveId, "-");
});

test("lock: live lock refuses apply, stale lock requires --force to break, lock removed afterwards", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({ agents: { "agent-a": "completed" } }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), "# done\n");
  const lockPath = path.join(project, ".agents/state/.prune.lock");

  const liveLock = {
    pid: process.pid,
    host: os.hostname(),
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(lockPath, JSON.stringify(liveLock));
  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: LOCK \(pid=/m);
  assert.match(dry.stdout, /would refuse \(exit 2\):/);
  const refused = runTool(project, ["--apply"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /live prune lock/);
  const refusedForce = runTool(project, ["--apply", "--force"]);
  assert.equal(refusedForce.code, 2, refusedForce.out);
  assert.match(refusedForce.stderr, /live prune lock/);
  assert.ok(fs.existsSync(lockPath));

  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, host: os.hostname(), startedAt: OLD.toISOString() }));
  fs.utimesSync(lockPath, OLD, OLD);
  const staleRefused = runTool(project, ["--apply"]);
  assert.equal(staleRefused.code, 2, staleRefused.out);
  assert.match(staleRefused.stderr, /stale prune lock/);

  const broken = runTool(project, ["--apply", "--force"]);
  assert.equal(broken.code, 0, broken.out);
  assert.equal(parseSummary(broken.stdout).archived, 1);
  assert.equal(fs.existsSync(lockPath), false);
});

test("source change between classification and swap aborts the action (hash/mtime invalidation)", async (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({}));
  const ck = path.join(project, ".agents/state/checkpoints");
  writeFile(path.join(ck, "a-00.md"), "# target\n");
  const filler = "z".repeat(1024 * 1024);
  for (let i = 1; i <= 48; i += 1) {
    const name = `a-${String(i).padStart(2, "0")}.md`;
    writeFile(path.join(ck, name), filler);
  }
  const target = path.join(ck, "a-00.md");
  const lockPath = path.join(project, ".agents/state/.prune.lock");
  const watcherScript = `
    const fs = require("node:fs");
    const root = process.argv[1];
    const lock = root + "/.agents/state/.prune.lock";
    const target = root + "/.agents/state/checkpoints/a-00.md";
    const started = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(lock)) {
        clearInterval(timer);
        setTimeout(() => {
          try { fs.appendFileSync(target, "\\nchanged after classification\\n"); } catch {}
          process.exit(0);
        }, 20);
      } else if (Date.now() - started > 15000) {
        clearInterval(timer);
        process.exit(2);
      }
    }, 1);
  `;
  const { spawn } = await import("node:child_process");
  const watcher = spawn(process.execPath, ["-e", watcherScript, project], { stdio: "ignore", env: GIT_ENV });
  const watcherDone = new Promise((resolve) => watcher.on("exit", resolve));
  const result = runTool(project, ["--apply"], { timeout: 60_000 });
  const watcherCode = await watcherDone;
  assert.equal(watcherCode, 0, "watcher did not observe the lock");
  assert.equal(result.code, 1, result.out);
  assert.match(result.stderr, /partial failure: source (mtime\/size|hash) changed/);
  assert.match(fs.readFileSync(target, "utf8"), /changed after classification/);
  assert.doesNotMatch(fs.readFileSync(target, "utf8"), /agents-prune-stub/);
  assert.equal(fs.existsSync(lockPath), false);
  const archiveRoot = path.join(project, ".agents/state/archive");
  assert.equal(fs.existsSync(archiveRoot) ? fs.readdirSync(archiveRoot).length : 0, 0);
});

test("purge-archive requires --apply --force --older-than and keeps recent archives", (t) => {
  const project = makeProject(t);
  writeStatus(project, statusFixture({}));
  const archiveRoot = path.join(project, ".agents/state/archive");
  const oldArchive = path.join(archiveRoot, "old-archive");
  const recentArchive = path.join(archiveRoot, "recent-archive");
  writeFile(path.join(oldArchive, "manifest.json"), "{\"archiveId\":\"old-archive\"}\n", null);
  writeFile(path.join(recentArchive, "manifest.json"), "{\"archiveId\":\"recent-archive\"}\n", null);
  fs.utimesSync(oldArchive, OLD, OLD);
  fs.utimesSync(recentArchive, new Date(), new Date());

  for (const args of [
    ["--purge-archive", "--dry-run"],
    ["--purge-archive", "--apply"],
    ["--purge-archive", "--apply", "--force"],
    ["--purge-archive", "--dry-run", "--force", "--older-than", "1d"],
  ]) {
    const result = runTool(project, args);
    assert.equal(result.code, 1, `${args.join(" ")}\n${result.out}`);
    assert.match(result.stderr, /--purge-archive requires/);
  }
  const restoreConflict = runTool(project, ["--purge-archive", "--apply", "--force", "--older-than", "1d", "--restore", "old-archive"]);
  assert.equal(restoreConflict.code, 1);

  const apply = runTool(project, ["--purge-archive", "--apply", "--force", "--older-than", "1d"]);
  assert.equal(apply.code, 0, apply.out);
  assert.match(apply.stdout, /^candidate: PRUNE kind=archive path=\.agents\/state\/archive\/old-archive /m);
  assert.match(apply.stdout, /^candidate: KEEP kind=archive path=\.agents\/state\/archive\/recent-archive /m);
  assert.equal(parseSummary(apply.stdout).pruned, 1);
  assert.equal(fs.existsSync(oldArchive), false);
  assert.equal(fs.existsSync(recentArchive), true);
  assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);
});

// ---------------------------------------------------------------------------
// Worktrees (opt-in)
// ---------------------------------------------------------------------------

test("worktrees require a git repo and dry-run never removes anything", (t) => {
  const nonGit = makeProject(t);
  writeStatus(nonGit, statusFixture({}));
  const result = runTool(nonGit, ["--worktrees"]);
  assert.equal(result.code, 1, result.out);
  assert.match(result.stderr, /--worktrees requires a git repository/);

  const repo = setupGitProject(t);
  writeStatus(repo, statusFixture({}));
  const clean = addCleanMergedWorktree(repo, "feature-old", "clean-old");
  const dry = runTool(repo, ["--worktrees", "--base", "main"]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /scope=state,worktrees/);
  assert.match(dry.stdout, new RegExp(`candidate: PRUNE kind=worktree path=.*clean-old .*reason="clean, merged into main, older than cutoff"`));
  assert.equal(fs.existsSync(clean), true);
  assert.equal(fs.existsSync(path.join(repo, ".agents/state/archive")), false);
});

test("worktrees: prunes metadata and removes old clean merged worktrees, preserving branches and unsafe worktrees", (t) => {
  const repo = setupGitProject(t);
  writeStatus(repo, statusFixture({}));
  const cleanOld = addCleanMergedWorktree(repo, "feature-old", "clean-old", OLD);

  // Recent clean merged worktree -> kept (younger than cutoff)
  const recent = path.join(path.dirname(repo), `${path.basename(repo)}-recent`);
  fs.rmSync(recent, { recursive: true, force: true });
  t.after(() => fs.rmSync(recent, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-recent", recent, "main"], repo);

  // Dirty tracked worktree -> kept
  const dirty = path.join(path.dirname(repo), `${path.basename(repo)}-dirty`);
  fs.rmSync(dirty, { recursive: true, force: true });
  t.after(() => fs.rmSync(dirty, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-dirty", dirty, "main"], repo);
  fs.appendFileSync(path.join(dirty, "README.md"), "dirty tracked change\n");
  fs.utimesSync(dirty, OLD, OLD);

  // Dirty untracked worktree -> kept
  const untracked = path.join(path.dirname(repo), `${path.basename(repo)}-untracked`);
  fs.rmSync(untracked, { recursive: true, force: true });
  t.after(() => fs.rmSync(untracked, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-untracked", untracked, "main"], repo);
  fs.writeFileSync(path.join(untracked, "new-file.txt"), "untracked\n");
  fs.utimesSync(untracked, OLD, OLD);

  // Unmerged clean worktree -> kept
  const unmerged = path.join(path.dirname(repo), `${path.basename(repo)}-unmerged`);
  fs.rmSync(unmerged, { recursive: true, force: true });
  t.after(() => fs.rmSync(unmerged, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-unmerged", unmerged, "main"], repo);
  writeFile(path.join(unmerged, "unmerged.txt"), "not merged\n", null);
  git(["add", "unmerged.txt"], unmerged);
  git(["commit", "-q", "-m", "unmerged work"], unmerged);
  fs.utimesSync(unmerged, OLD, OLD);

  // Locked clean worktree -> kept
  const locked = path.join(path.dirname(repo), `${path.basename(repo)}-locked`);
  fs.rmSync(locked, { recursive: true, force: true });
  t.after(() => fs.rmSync(locked, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-locked", locked, "main"], repo);
  git(["worktree", "lock", "--reason", "hold", locked], repo);
  fs.utimesSync(locked, OLD, OLD);

  // Prunable metadata: worktree directory removed manually
  const gone = path.join(path.dirname(repo), `${path.basename(repo)}-gone`);
  fs.rmSync(gone, { recursive: true, force: true });
  t.after(() => fs.rmSync(gone, { recursive: true, force: true }));
  git(["worktree", "add", "-q", "-b", "feature-gone", gone, "main"], repo);
  fs.rmSync(gone, { recursive: true, force: true });

  const dry = runTool(repo, ["--worktrees", "--base", "main"]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /candidate: PRUNE kind=worktree-metadata /);
  assert.match(dry.stdout, /candidate: KEEP kind=worktree .*reason="dirty \(tracked\/untracked\/ignored changes\)"/);
  assert.match(dry.stdout, /candidate: KEEP kind=worktree .*reason="not merged into main"/);
  assert.match(dry.stdout, /candidate: KEEP kind=worktree .*reason="locked \(hold\)"/);
  assert.match(dry.stdout, /candidate: KEEP kind=worktree .*reason="worktree younger than cutoff"/);
  assert.equal(fs.existsSync(cleanOld), true);

  const apply = runTool(repo, ["--worktrees", "--base", "main", "--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const summary = parseSummary(apply.stdout);
  assert.ok(summary.pruned >= 2, apply.stdout);
  assert.equal(fs.existsSync(cleanOld), false, "old clean merged worktree should be removed");
  assert.equal(fs.existsSync(dirty), true);
  assert.equal(fs.existsSync(untracked), true);
  assert.equal(fs.existsSync(unmerged), true);
  assert.equal(fs.existsSync(locked), true);
  assert.equal(fs.existsSync(recent), true);
  assert.equal(fs.existsSync(path.join(repo, "README.md")), true, "main worktree untouched");
  for (const branch of ["feature-old", "feature-gone", "feature-dirty", "feature-untracked", "feature-unmerged", "feature-locked", "feature-recent"]) {
    assert.ok(git(["show-ref", "--verify", `refs/heads/${branch}`], repo).length > 0, `branch ref ${branch} must be preserved`);
  }
  const listed = git(["worktree", "list", "--porcelain"], repo);
  assert.doesNotMatch(listed, /clean-old|-[a-z]+-gone/);
  const admin = path.join(repo, ".git", "worktrees");
  if (fs.existsSync(admin)) {
    assert.doesNotMatch(fs.readdirSync(admin).join(","), /gone/);
  }
  assert.equal(fs.existsSync(path.join(repo, ".agents/state/.prune.lock")), false);
});

// ---------------------------------------------------------------------------
// Regressions: missing state dir, stub id boundary, session restore conflicts
// ---------------------------------------------------------------------------

test("apply creates a missing .agents/state directory instead of crashing", (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-prune-nostate-"));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.mkdirSync(path.join(project, ".agents"));

  const dry = runTool(project);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.stdout, /^guard: OK$/m);

  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  assert.doesNotMatch(apply.stderr, /unexpected error/);
  assert.equal(fs.existsSync(path.join(project, ".agents/state/.prune.lock")), false);
  const summary = parseSummary(apply.stdout);
  assert.equal(summary.archived, 0);
  assert.equal(summary.removedSessions, 0);
});

test("restore refuses a stub whose archiveId only has the requested id as a prefix", (t) => {
  const project = makeProject(t);
  const original = "# original checkpoint\n";
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(project, ".agents/state/checkpoints/agent-a.md"), original);
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const archiveId = parseSummary(apply.stdout).archiveId;
  const target = path.join(project, ".agents/state/checkpoints/agent-a.md");
  const stub = fs.readFileSync(target, "utf8");
  assert.match(stub, new RegExp(`archiveId=${archiveId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `));
  fs.writeFileSync(target, stub.replace(`archiveId=${archiveId} `, `archiveId=${archiveId}-2 `));

  const refused = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /conflicting restore target/);
  assert.match(fs.readFileSync(target, "utf8"), new RegExp(`archiveId=${archiveId}-2 `));

  const forced = runTool(project, ["--restore", archiveId, "--apply", "--force"]);
  assert.equal(forced.code, 0, forced.out);
  assert.equal(fs.readFileSync(target, "utf8"), original);
});

test("restore skips identical sessions, refuses conflicting sessions unless --force", (t) => {
  const project = makeProject(t);
  const originalRecord = { sessionID: "ses_old", state: "completed", updatedAt: OLD.toISOString() };
  writeStatus(project, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": originalRecord },
  }));
  const apply = runTool(project, ["--apply"]);
  assert.equal(apply.code, 0, apply.out);
  const archiveId = parseSummary(apply.stdout).archiveId;

  const statusPath = path.join(project, ".agents/state/status.json");
  const status = JSON.parse(fs.readFileSync(statusPath, "utf8"));
  status.sessions["agent-a"] = { sessionID: "ses_new", state: "completed", updatedAt: new Date().toISOString() };
  fs.writeFileSync(statusPath, `${JSON.stringify(status, null, 2)}\n`);
  const before = fs.readFileSync(statusPath, "utf8");

  const refused = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /conflicting restore session: agent-a/);
  assert.equal(fs.readFileSync(statusPath, "utf8"), before);

  const forced = runTool(project, ["--restore", archiveId, "--apply", "--force"]);
  assert.equal(forced.code, 0, forced.out);
  const restored = JSON.parse(fs.readFileSync(statusPath, "utf8"));
  assert.deepEqual(restored.sessions["agent-a"], originalRecord);

  const again = runTool(project, ["--restore", archiveId, "--apply"]);
  assert.equal(again.code, 0, again.out);
  assert.match(again.stdout, /^candidate: SKIP kind=session /m);
});

// ---------------------------------------------------------------------------
// Installer integration
// ---------------------------------------------------------------------------

test("setup --dry-run and install copy prune tool, patch script, and extend .gitignore", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const existingScripts = { lint: "echo lint" };
  fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: "example-project", version: "1.0.0", scripts: existingScripts }, null, 2));
  fs.writeFileSync(path.join(target, ".gitignore"), "node_modules/\n");

  const dry = spawnSync(process.execPath, [SETUP, "--target", target, "--name", "Example Project", "--dry-run", "--skip-install"], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
  assert.match(dry.stdout, /\[dry-run\] would create \.agents\/tools\/agents-prune\.mjs/);
  assert.equal(fs.existsSync(path.join(target, ".agents", "tools", "agents-prune.mjs")), false);
  const pkgAfterDry = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
  assert.deepEqual(pkgAfterDry.scripts, existingScripts);
  assert.equal(fs.readFileSync(path.join(target, ".gitignore"), "utf8"), "node_modules/\n");

  const install = spawnSync(process.execPath, [SETUP, "--target", target, "--name", "Example Project", "--skip-install"], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  const installedTool = path.join(target, ".agents", "tools", "agents-prune.mjs");
  assert.ok(fs.existsSync(installedTool), "tool must be copied");
  assert.equal(
    fs.readFileSync(installedTool, "utf8"),
    fs.readFileSync(TOOL, "utf8"),
    "installed tool should match the template tool",
  );
  const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
  assert.equal(pkg.scripts.lint, "echo lint");
  assert.equal(pkg.scripts["agents:prune"], "node .agents/tools/agents-prune.mjs");
  assert.equal(pkg.scripts["agents:plan"], "tsx .agents/subagents/orchestrator.ts");
  const ignore = fs.readFileSync(path.join(target, ".gitignore"), "utf8");
  assert.match(ignore, /^node_modules\/$/m);
  assert.match(ignore, /^\.agents\/state\/archive\/$/m);
  assert.match(ignore, /^\.agents\/state\/\.prune\.lock$/m);

  const help = runToolWith(installedTool, null, ["--help"]);
  assert.equal(help.code, 0, help.out);
  assert.match(help.stdout, /Usage: node \.agents\/tools\/agents-prune\.mjs/);

  // Installed project defaults --project to the framework root and dry-run works.
  writeStatus(target, statusFixture({
    agents: { "agent-a": "completed" },
    sessions: { "agent-a": { sessionID: "ses_a", state: "completed", updatedAt: OLD.toISOString() } },
  }));
  writeFile(path.join(target, ".agents/state/checkpoints/agent-a.md"), "# old\n");
  const dryRun = runToolWith(installedTool, null, [], { cwd: target });
  assert.equal(dryRun.code, 0, dryRun.out);
  assert.match(dryRun.stdout, new RegExp(`root=${fs.realpathSync(target)}`));
  assert.match(dryRun.stdout, /candidate: ARCHIVE-STUB kind=checkpoint/);
  assert.equal(fs.existsSync(path.join(target, ".agents/state/archive")), false);

  // Standalone non-Node target (no package.json) still receives the tool and works.
  const standalone = fs.mkdtempSync(path.join(os.tmpdir(), "agents-kit-standalone-"));
  t.after(() => fs.rmSync(standalone, { recursive: true, force: true }));
  const standaloneInstall = spawnSync(process.execPath, [SETUP, "--target", standalone, "--name", "Docs Only", "--skip-install"], {
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(standaloneInstall.status, 0, `${standaloneInstall.stdout}\n${standaloneInstall.stderr}`);
  assert.ok(fs.existsSync(path.join(standalone, ".agents/tools/agents-prune.mjs")));
  assert.equal(fs.existsSync(path.join(standalone, "package.json")), false);
  const standaloneHelp = runToolWith(path.join(standalone, ".agents/tools/agents-prune.mjs"), null, ["--help"]);
  assert.equal(standaloneHelp.code, 0, standaloneHelp.out);
});
