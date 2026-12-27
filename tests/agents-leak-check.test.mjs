import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(REPO_ROOT, "template/.agents/tools/agents-leak-check.mjs");
const SETUP = path.join(REPO_ROOT, "subagents/setup.mjs");
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

function runGit(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: GIT_ENV });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function setupRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-leak-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "Test User"], dir);
  runGit(["config", "user.email", "test@example.com"], dir);
  writeFile(path.join(dir, "README.md"), "# Example\n");
  runGit(["add", "README.md"], dir);
  runGit(["commit", "-q", "-m", "init"], dir);
  return dir;
}

function makeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-leak-check-dir-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function commit(repo, message) {
  runGit(["commit", "-q", "-m", message], repo);
}

function runToolRaw(args, options = {}) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...(options.env ?? {}) },
    cwd: options.cwd,
    timeout: options.timeout ?? 30_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function runTool(project, args = [], options = {}) {
  return runToolRaw(["--project", project, ...args], options);
}

function runInstalled(toolPath, args = [], options = {}) {
  const result = spawnSync(process.execPath, [toolPath, ...args], {
    encoding: "utf8",
    env: { ...GIT_ENV, ...(options.env ?? {}) },
    cwd: options.cwd,
    timeout: options.timeout ?? 30_000,
  });
  return {
    code: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    out: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

// Synthetic test secrets, built at runtime so no literal tokens live in this file.
const synth = {
  githubClassic: () => "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2",
  githubPat: () => "github" + "_pat_" + "A1b2C3d4E5f6_7890abcd",
  awsKey: () => "AK" + "IA" + "0123456789ABCDEFGHIJ",
  slackToken: () => "xo" + "xb-" + "1234567890-abcdef",
  jwt: () =>
    "ey" +
    "JhbGciOiJIUzI1NiJ9." +
    "ey" +
    "JzdWIiOiIxMjM0NTY3ODkwIn0." +
    "c2lnbmF0dXJlRmFrZQ",
  bearerHeader: () => "Authorization: Bearer " + "AbCdEfGhIjKlMnOpQrStUv",
  pemLine: () => "-----BE" + "GIN RSA PRIVATE KEY-----",
  macPath: () => "/" + "Users/" + "fixture-user/" + "app",
  linuxPath: () => "/" + "home/" + "fixture-user/" + "work",
  winBackslashPath: () => "C:" + "\\" + "Users" + "\\" + "FixtureUser" + "\\" + "project",
  winSlashPath: () => "C:" + "/" + "Users" + "/" + "FixtureUser" + "/" + "project",
};

test("help, argument errors and non-git refusal exit 2", (t) => {
  const help = runToolRaw(["--help"]);
  assert.equal(help.code, 0, help.out);
  assert.match(help.stdout, /Usage: node \.agents\/tools\/agents-leak-check\.mjs/);
  assert.match(help.stdout, /--staged/);
  assert.match(help.stdout, /--range \[<rev>\]/);
  assert.match(help.stdout, /--all/);
  assert.match(help.stdout, /--install-hooks/);
  assert.match(help.stdout, /--config <path>/);
  assert.match(help.stdout, /Exit 0 clean, 1 findings, 2 usage\/config\/git error/);

  const unknown = runToolRaw(["--bogus"]);
  assert.equal(unknown.code, 2, unknown.out);
  assert.match(unknown.stderr, /unknown argument/);

  const modes = runToolRaw(["--staged", "--all"]);
  assert.equal(modes.code, 2, modes.out);
  assert.match(modes.stderr, /mutually exclusive/);

  const baseOnly = runToolRaw(["--base", "main"]);
  assert.equal(baseOnly.code, 2, baseOnly.out);
  assert.match(baseOnly.stderr, /--base is only valid with --range/);

  const rangeAndBase = runToolRaw(["--range", "main..HEAD", "--base", "main"]);
  assert.equal(rangeAndBase.code, 2, rangeAndBase.out);
  assert.match(rangeAndBase.stderr, /use either --range A\.\.B or --range <rev> --base/);

  const hookMode = runToolRaw(["--install-hooks", "--staged"]);
  assert.equal(hookMode.code, 2, hookMode.out);
  assert.match(hookMode.stderr, /--install-hooks cannot be combined/);

  const nonGit = makeDir(t);
  const scan = runTool(nonGit, []);
  assert.equal(scan.code, 2, scan.out);
  assert.match(scan.stderr, /not a git repository/);

  const hookNonGit = runTool(nonGit, ["--install-hooks"]);
  assert.equal(hookNonGit.code, 2, hookNonGit.out);
  assert.match(hookNonGit.stderr, /not a git repository/);

  const missing = runToolRaw(["--project", path.join(nonGit, "missing")]);
  assert.equal(missing.code, 2, missing.out);
  assert.match(missing.stderr, /project root does not exist/);

  const repo = setupRepo(t);
  const missingConfig = runTool(repo, ["--config", "does-not-exist.json"]);
  assert.equal(missingConfig.code, 2, missingConfig.out);
  assert.match(missingConfig.stderr, /config file not found/);
});

test("clean staged diff exits 0 with human summary and JSON shape", (t) => {
  const repo = setupRepo(t);
  writeFile(path.join(repo, "src", "app.js"), "export const answer = 42;\n");
  runGit(["add", "src/app.js"], repo);

  const human = runTool(repo, ["--staged"]);
  assert.equal(human.code, 0, human.out);
  assert.match(human.stdout, /^agents:leak-check .*mode=staged files=1 findings=0$/m);
  assert.match(human.stdout, /^result: CLEAN \(exit 0\)$/m);
  assert.doesNotMatch(human.stdout, /^finding:/m);

  const jsonRes = runTool(repo, ["--staged", "--json"]);
  assert.equal(jsonRes.code, 0, jsonRes.out);
  const data = JSON.parse(jsonRes.stdout);
  assert.deepEqual(data, {
    ok: true,
    mode: "staged",
    filesScanned: 1,
    findings: [],
  });

  const defaultMode = runTool(repo, ["--json"]);
  assert.equal(defaultMode.code, 0, defaultMode.out);
  assert.equal(JSON.parse(defaultMode.stdout).mode, "staged");
});

test("terms, patterns, private paths and synthetic secrets are found and redacted", (t) => {
  const repo = setupRepo(t);
  const github = synth.githubClassic();
  const githubPat = synth.githubPat();
  const aws = synth.awsKey();
  const slack = synth.slackToken();
  const jwt = synth.jwt();
  const bearer = synth.bearerHeader();
  const pem = synth.pemLine();
  const macPath = synth.macPath();

  const lines = [
    "first line clean",
    "mentions ExampleForbiddenTerm here",
    "internal-build-42 artifact",
    `path ${macPath}`,
    pem,
    `github ${github} and ${githubPat}`,
    `aws ${aws}`,
    `slack ${slack}`,
    `jwt ${jwt}`,
    bearer,
    "++ ExampleForbiddenTerm plus-leading content",
  ];
  writeFile(path.join(repo, "docs", "leak.md"), `${lines.join("\n")}\n`);
  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify(
      { terms: ["ExampleForbiddenTerm"], patterns: ["internal-build-[0-9]+"] },
      null,
      2,
    )}\n`,
  );
  runGit(["add", "docs/leak.md"], repo);

  const jsonRes = runTool(repo, ["--staged", "--json"]);
  assert.equal(jsonRes.code, 1, jsonRes.out);
  const data = JSON.parse(jsonRes.stdout);
  assert.equal(data.ok, false);
  assert.equal(data.mode, "staged");
  assert.equal(data.config, ".agents/leak-guard.json");
  assert.equal(data.filesScanned, 1);

  const keys = data.findings.map((f) => `${f.path}:${f.line}:${f.rule}`);
  assert.deepEqual(keys, [
    "docs/leak.md:2:config-term",
    "docs/leak.md:3:config-pattern",
    "docs/leak.md:4:private-path",
    "docs/leak.md:5:secret-private-key",
    "docs/leak.md:6:secret-token",
    "docs/leak.md:7:secret-token",
    "docs/leak.md:8:secret-token",
    "docs/leak.md:9:secret-token",
    "docs/leak.md:10:secret-token",
    "docs/leak.md:11:config-term",
  ]);
  for (const finding of data.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ["excerpt", "line", "path", "rule"]);
  }
  for (const finding of data.findings.filter((f) => f.rule === "config-term" || f.rule === "config-pattern")) {
    assert.match(finding.excerpt, /^\[redacted:config-(term|pattern)\]$/);
  }
  assert.equal(jsonRes.stdout.includes("ExampleForbiddenTerm"), false, "config term must not be printed");
  assert.equal(jsonRes.stdout.includes("internal-build-42"), false, "config pattern match must not be printed");
  const secretLike = data.findings.filter(
    (f) =>
      f.rule === "secret-token" ||
      f.rule === "secret-private-key" ||
      f.rule === "private-path",
  );
  assert.equal(secretLike.length, 7);
  for (const finding of secretLike) assert.match(finding.excerpt, /redacted/);

  const secrets = [github, githubPat, aws, slack, jwt, bearer, pem, macPath];
  for (const secret of secrets) {
    assert.equal(jsonRes.stdout.includes(secret), false, `JSON leaked secret: ${secret}`);
    assert.equal(jsonRes.stderr.includes(secret), false);
  }

  const again = runTool(repo, ["--staged", "--json"]);
  assert.equal(again.code, 1);
  assert.equal(again.stdout, jsonRes.stdout, "findings must be deterministic");

  const human = runTool(repo, ["--staged"]);
  assert.equal(human.code, 1, human.out);
  assert.match(human.stdout, /^agents:leak-check .*mode=staged files=1 findings=10 config=\.agents\/leak-guard\.json$/m);
  assert.match(human.stdout, /^finding: docs\/leak\.md:4 rule=private-path /m);
  assert.match(human.stdout, /^finding: docs\/leak\.md:5 rule=secret-private-key /m);
  assert.match(human.stdout, /^result: FINDINGS \(exit 1\)$/m);
  for (const secret of secrets) {
    assert.equal(human.stdout.includes(secret), false, `human output leaked secret: ${secret}`);
    assert.equal(human.stderr.includes(secret), false);
  }
  assert.equal(human.stdout.includes("ExampleForbiddenTerm"), false, "human output leaked config term");
  assert.equal(human.stdout.includes("internal-build-42"), false, "human output leaked config pattern match");
});

test("custom secret-like config terms/patterns are fully redacted in findings", (t) => {
  const repo = setupRepo(t);
  const customSecret = "sk-CUSTOMSECRET12345";
  const privateTerm = "PrivateClientName";
  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify({ terms: [privateTerm], patterns: ["sk-[A-Za-z0-9]{8,}"] })}\n`,
  );
  writeFile(path.join(repo, "secret.txt"), `key ${customSecret} here and ${privateTerm} too\n`);
  runGit(["add", "secret.txt"], repo);

  for (const args of [["--staged", "--json"], ["--staged"]]) {
    const res = runTool(repo, args);
    assert.equal(res.code, 1, res.out);
    assert.equal(res.stdout.includes(customSecret), false, `${args.join(" ")} leaked custom pattern secret`);
    assert.equal(res.stdout.includes(privateTerm), false, `${args.join(" ")} leaked private term`);
    assert.equal(res.stderr.includes(customSecret), false);
    assert.equal(res.stderr.includes(privateTerm), false);
  }
  const json = JSON.parse(runTool(repo, ["--staged", "--json"]).stdout);
  assert.deepEqual(
    json.findings.map((f) => `${f.rule}:${f.excerpt}`),
    [
      "config-pattern:[redacted:config-pattern]",
      "config-term:[redacted:config-term]",
    ],
  );
});

test("private home paths on macOS, Linux and Windows are flagged and redacted", (t) => {
  const repo = setupRepo(t);
  const paths = [
    synth.macPath(),
    synth.linuxPath(),
    synth.winBackslashPath(),
    synth.winSlashPath(),
  ];
  writeFile(path.join(repo, "docs", "paths.md"), `${paths.join("\n")}\n`);
  runGit(["add", "docs/paths.md"], repo);

  const res = runTool(repo, ["--staged", "--json"]);
  assert.equal(res.code, 1, res.out);
  const data = JSON.parse(res.stdout);
  assert.equal(data.findings.length, 4);
  for (const finding of data.findings) {
    assert.equal(finding.rule, "private-path");
    assert.equal(finding.path, "docs/paths.md");
    assert.equal(finding.excerpt, "[redacted:private-path]");
  }
  assert.deepEqual(
    data.findings.map((f) => f.line),
    [1, 2, 3, 4],
  );
  assert.equal(res.stdout.includes("fixture-user"), false);
  assert.equal(res.stdout.includes("FixtureUser"), false);
});

test("forbidden files are flagged with allowed env/template exceptions", (t) => {
  const repo = setupRepo(t);
  const files = {
    ".env": "EXAMPLE=1\n",
    ".env.local": "EXAMPLE=2\n",
    ".env.example": "EXAMPLE=3\n",
    ".env.sample": "EXAMPLE=4\n",
    ".env.template": "EXAMPLE=5\n",
    "certs/server.key": "placeholder-key\n",
    "cert.pem": "placeholder-cert\n",
    "bundle.p12": "placeholder-bundle\n",
    "bundle.pfx": "placeholder-pfx\n",
    ".agents/leak-guard.json": "{}\n",
    ".agents/leak-guard.example.json": "{}\n",
    ".agents/state/archive/abc/manifest.json": "{}\n",
    ".agents/state/.prune.lock": "{}\n",
    ".agents/state/status.json": '{"agents":{},"sessions":{}}\n',
    ".agents/state/checkpoints/agent-a.md": "# checkpoint\n",
    ".agents/state/checkpoints/README.md": "# readme\n",
    ".agents/state/checkpoints/_template.md": "# template\n",
    ".agents/memory/agent-a.md": "# memory\n",
    ".agents/memory/README.md": "# readme\n",
    ".agents/memory/_template.md": "# template\n",
    "docs/guide.md": "# guide\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    writeFile(path.join(repo, rel), content);
  }
  runGit(["add", "-A"], repo);

  const res = runTool(repo, ["--staged", "--json"]);
  assert.equal(res.code, 1, res.out);
  const data = JSON.parse(res.stdout);
  assert.ok(data.findings.every((f) => f.rule === "forbidden-file"));
  assert.ok(data.findings.every((f) => f.line === 0));
  const flagged = data.findings.map((f) => f.path);
  assert.deepEqual(flagged, [
    ".agents/leak-guard.json",
    ".agents/memory/agent-a.md",
    ".agents/state/.prune.lock",
    ".agents/state/archive/abc/manifest.json",
    ".agents/state/checkpoints/agent-a.md",
    ".agents/state/status.json",
    ".env",
    ".env.local",
    "bundle.p12",
    "bundle.pfx",
    "cert.pem",
    "certs/server.key",
  ]);
  const flaggedSet = new Set(flagged);
  for (const allowed of [
    ".env.example",
    ".env.sample",
    ".env.template",
    ".agents/leak-guard.example.json",
    ".agents/state/checkpoints/README.md",
    ".agents/state/checkpoints/_template.md",
    ".agents/memory/README.md",
    ".agents/memory/_template.md",
    "docs/guide.md",
  ]) {
    assert.equal(flaggedSet.has(allowed), false, `${allowed} must be allowed`);
  }
});

test("config terms/patterns match case-insensitively and allow skips globs, prefixes and overrides", (t) => {
  const repo = setupRepo(t);
  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify(
      {
        terms: ["ExampleForbiddenTerm"],
        patterns: ["internal-build-[0-9]+"],
        allow: [
          "docs/public/**",
          "tests/fixtures/",
          ".env.local",
          ".agents/state/checkpoints/allowed.md",
        ],
      },
      null,
      2,
    )}\n`,
  );
  const files = {
    "docs/public/intro.md": "exampleforbiddenterm internal-build-7\n",
    "tests/fixtures/leak.txt": "ExampleForbiddenTerm\n",
    ".env.local": "ExampleForbiddenTerm\n",
    ".agents/state/checkpoints/allowed.md": "ExampleForbiddenTerm\n",
    "src/app.md": "Line one\nEXAMPLEFORBIDDENTERM internal-build-9\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    writeFile(path.join(repo, rel), content);
  }
  runGit(["add", "docs/public/intro.md", "tests/fixtures/leak.txt", ".env.local", ".agents/state/checkpoints/allowed.md", "src/app.md"], repo);

  const res = runTool(repo, ["--staged", "--json"]);
  assert.equal(res.code, 1, res.out);
  const data = JSON.parse(res.stdout);
  assert.equal(data.filesScanned, 1, "allowed paths must not be scanned");
  assert.deepEqual(
    data.findings.map((f) => `${f.path}:${f.line}:${f.rule}`),
    ["src/app.md:2:config-pattern", "src/app.md:2:config-term"],
  );
});

test("allow prefixes match only on a path boundary", (t) => {
  const repo = setupRepo(t);
  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify({ terms: ["ExampleForbiddenTerm"], allow: ["docs/notes", "tests/fixtures/"] })}\n`,
  );
  writeFile(path.join(repo, "docs", "notes", "ok.md"), "ExampleForbiddenTerm\n");
  writeFile(path.join(repo, "docs", "notes-secret.md"), "ExampleForbiddenTerm\n");
  writeFile(path.join(repo, "tests", "fixtures", "ok.md"), "ExampleForbiddenTerm\n");
  runGit(["add", "docs/notes/ok.md", "docs/notes-secret.md", "tests/fixtures/ok.md"], repo);

  const res = runTool(repo, ["--staged", "--json"]);
  assert.equal(res.code, 1, res.out);
  const data = JSON.parse(res.stdout);
  assert.equal(data.filesScanned, 1);
  assert.deepEqual(
    data.findings.map((f) => `${f.path}:${f.rule}`),
    ["docs/notes-secret.md:config-term"],
  );
});

test("malformed config JSON, schema and invalid regex exit 2", (t) => {
  const repo = setupRepo(t);
  const configPath = path.join(repo, ".agents", "leak-guard.json");
  const cases = [
    ["{ not json", /malformed config JSON/],
    ['{"terms":"not-array"}', /malformed config schema/],
    ['{"terms":["ok"],"extra":[]}', /unknown key/],
    ['{"terms":[""]}', /non-empty strings/],
    ['{"allow":[123]}', /non-empty strings/],
    ['{"patterns":["("]}', /invalid config pattern/],
  ];
  for (const [content, pattern] of cases) {
    writeFile(configPath, content);
    const res = runTool(repo, ["--staged"]);
    assert.equal(res.code, 2, `${content}\n${res.out}`);
    assert.match(res.stderr, pattern);
  }

  if (process.platform !== "win32") {
    fs.rmSync(configPath, { force: true });
    const real = path.join(repo, "real-config.json");
    writeFile(real, "{}\n");
    fs.symlinkSync(real, configPath);
    const symlink = runTool(repo, ["--staged"]);
    assert.equal(symlink.code, 2, symlink.out);
    assert.match(symlink.stderr, /must not be a symlink/);
    fs.rmSync(configPath, { force: true });
  }
});

test("range mode scans merge-base..HEAD added lines and committed file paths", (t) => {
  const repo = setupRepo(t);
  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify({ terms: ["ExampleForbiddenTerm"] })}\n`,
  );

  const cleanRange = runTool(repo, ["--range", "--base", "main", "--json"]);
  assert.equal(cleanRange.code, 0, cleanRange.out);
  assert.deepEqual(JSON.parse(cleanRange.stdout).findings, []);

  runGit(["checkout", "-q", "-b", "feature"], repo);
  writeFile(path.join(repo, "src", "feature.js"), "line one\nExampleForbiddenTerm here\n");
  runGit(["add", "src/feature.js"], repo);
  commit(repo, "feat: feature");
  writeFile(path.join(repo, "secrets", ".env"), "KEY=value\n");
  runGit(["add", "secrets/.env"], repo);
  commit(repo, "feat: add env");
  runGit(["rm", "-q", "secrets/.env"], repo);
  commit(repo, "chore: remove env");

  const byBase = runTool(repo, ["--range", "--base", "main", "--json"]);
  assert.equal(byBase.code, 1, byBase.out);
  const data = JSON.parse(byBase.stdout);
  assert.equal(data.mode, "range");
  assert.deepEqual(
    data.findings.map((f) => `${f.path}:${f.line}:${f.rule}`),
    ["secrets/.env:0:forbidden-file", "src/feature.js:2:config-term"],
  );

  const defaultBase = runTool(repo, ["--range", "--json"]);
  assert.equal(defaultBase.code, 1, defaultBase.out);
  assert.deepEqual(JSON.parse(defaultBase.stdout).findings, data.findings);

  const explicitRange = runTool(repo, ["--range", "main..feature", "--json"]);
  assert.equal(explicitRange.code, 1, explicitRange.out);
  assert.deepEqual(JSON.parse(explicitRange.stdout).findings, data.findings);

  const revAndBase = runTool(repo, ["--range", "feature", "--base", "main", "--json"]);
  assert.equal(revAndBase.code, 1, revAndBase.out);
  assert.deepEqual(JSON.parse(revAndBase.stdout).findings, data.findings);

  const badRange = runTool(repo, ["--range", "a..b..c"]);
  assert.equal(badRange.code, 2, badRange.out);
  assert.match(badRange.stderr, /invalid --range value/);
});

test("all mode scans tracked text files, skips binary/oversized and flags forbidden paths", (t) => {
  const repo = setupRepo(t);
  const clean = runTool(repo, ["--all", "--json"]);
  assert.equal(clean.code, 0, clean.out);
  const cleanData = JSON.parse(clean.stdout);
  assert.equal(cleanData.mode, "all");
  assert.equal(cleanData.filesScanned, 1);
  assert.deepEqual(cleanData.findings, []);

  writeFile(
    path.join(repo, ".agents", "leak-guard.json"),
    `${JSON.stringify({ terms: ["ExampleForbiddenTerm"] })}\n`,
  );
  writeFile(path.join(repo, "docs", "leak.md"), "clean line\nExampleForbiddenTerm line\n");
  writeFile(path.join(repo, "docs", "clean.md"), "all clean\n");
  const binary = Buffer.concat([
    Buffer.from([0, 1, 2]),
    Buffer.from("ExampleForbiddenTerm\n"),
  ]);
  writeFile(path.join(repo, "binary.dat"), binary);
  writeFile(
    path.join(repo, "huge.txt"),
    `ExampleForbiddenTerm\n${"x".repeat(1024 * 1024)}\n`,
  );
  writeFile(path.join(repo, ".env"), "KEY=value\n");
  runGit(
    ["add", "-f", ".env", "docs/leak.md", "docs/clean.md", "binary.dat", "huge.txt"],
    repo,
  );
  commit(repo, "add fixtures");

  const res = runTool(repo, ["--all", "--json"]);
  assert.equal(res.code, 1, res.out);
  const data = JSON.parse(res.stdout);
  assert.equal(data.mode, "all");
  assert.equal(data.filesScanned, 6);
  assert.deepEqual(
    data.findings.map((f) => `${f.path}:${f.line}:${f.rule}`),
    [".env:0:forbidden-file", "docs/leak.md:2:config-term"],
  );
});

test("install-hooks writes executable marker hooks, is idempotent, refuses foreign hooks", (t) => {
  const repo = setupRepo(t);
  const realRepo = fs.realpathSync(repo);
  const first = runTool(repo, ["--install-hooks", "--json"]);
  assert.equal(first.code, 0, first.out);
  const installed = JSON.parse(first.stdout);
  assert.equal(installed.ok, true);
  assert.equal(installed.mode, "install-hooks");
  assert.equal(installed.hooks.length, 2);
  const preCommit = path.join(realRepo, ".git", "hooks", "pre-commit");
  const prePush = path.join(realRepo, ".git", "hooks", "pre-push");
  assert.deepEqual(installed.hooks, [preCommit, prePush]);

  for (const hookPath of [preCommit, prePush]) {
    const stat = fs.statSync(hookPath);
    assert.equal(stat.mode & 0o111, 0o111, `${hookPath} must be executable`);
    const body = fs.readFileSync(hookPath, "utf8");
    assert.match(body, /^#!\/bin\/sh\n/);
    assert.match(body, /# agents-123 leak-check/);
    assert.match(body, /cd '/);
    assert.match(body, new RegExp(realRepo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(fs.readFileSync(preCommit, "utf8"), /exec node .*agents-leak-check\.mjs --project '.+' --staged$/m);
  assert.match(fs.readFileSync(prePush, "utf8"), /exec node .*agents-leak-check\.mjs --project '.+' --range$/m);

  const before = fs.readFileSync(preCommit, "utf8");
  const second = runTool(repo, ["--install-hooks"]);
  assert.equal(second.code, 0, second.out);
  assert.match(second.stdout, /installed hook:/);
  assert.equal(fs.readFileSync(preCommit, "utf8"), before);

  // Installed hooks actually run the tool from the repo root even when the tool lives outside it.
  writeFile(path.join(repo, "src", "clean.js"), "const ok = true;\n");
  runGit(["add", "src/clean.js"], repo);
  const cleanHook = spawnSync(preCommit, [], { cwd: repo, encoding: "utf8", env: GIT_ENV });
  assert.equal(cleanHook.status, 0, `${cleanHook.stdout}\n${cleanHook.stderr}`);
  assert.match(cleanHook.stdout, /mode=staged files=1 findings=0/);

  writeFile(path.join(repo, ".agents", "leak-guard.json"), '{"terms":["fixture-hook-term"]}\n');
  writeFile(path.join(repo, "src", "bad.js"), "fixture-hook-term\n");
  runGit(["add", "src/bad.js"], repo);
  const badHook = spawnSync(preCommit, [], { cwd: repo, encoding: "utf8", env: GIT_ENV });
  assert.equal(badHook.status, 1, `${badHook.stdout}\n${badHook.stderr}`);
  assert.match(badHook.stdout, /mode=staged files=2 findings=1/);

  const repo2 = setupRepo(t);
  fs.mkdirSync(path.join(repo2, ".git", "hooks"), { recursive: true });
  const foreign = path.join(repo2, ".git", "hooks", "pre-push");
  fs.writeFileSync(foreign, "#!/bin/sh\necho custom hook\n", { mode: 0o755 });
  const refused = runTool(repo2, ["--install-hooks"]);
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.stderr, /refusing to overwrite foreign hook/);
  assert.equal(fs.readFileSync(foreign, "utf8"), "#!/bin/sh\necho custom hook\n");
  assert.equal(fs.existsSync(path.join(repo2, ".git", "hooks", "pre-commit")), false);

  // Hooks installed under the legacy agents-kit marker are migrated to the new marker.
  const repo3 = setupRepo(t);
  fs.mkdirSync(path.join(repo3, ".git", "hooks"), { recursive: true });
  const legacyHook = path.join(repo3, ".git", "hooks", "pre-commit");
  const legacyMarker = ["#", ["agents", "kit"].join("-"), "leak-check"].join(" ");
  fs.writeFileSync(legacyHook, `#!/bin/sh\n${legacyMarker} — old\n`, { mode: 0o755 });
  const migrated = runTool(repo3, ["--install-hooks"]);
  assert.equal(migrated.code, 0, migrated.out);
  const migratedBody = fs.readFileSync(legacyHook, "utf8");
  assert.match(migratedBody, /# agents-123 leak-check/);
  assert.doesNotMatch(migratedBody, /agents-kit leak-check/);
});

test("install-hooks uses the repo-relative tool path when installed under .agents/tools", (t) => {
  const repo = setupRepo(t);
  const realRepo = fs.realpathSync(repo);
  const installedTool = path.join(repo, ".agents", "tools", "agents-leak-check.mjs");
  writeFile(installedTool, fs.readFileSync(TOOL, "utf8"));

  const res = runInstalled(installedTool, ["--project", repo, "--install-hooks"], { cwd: repo });
  assert.equal(res.code, 0, res.out);
  const preCommit = fs.readFileSync(path.join(realRepo, ".git", "hooks", "pre-commit"), "utf8");
  const prePush = fs.readFileSync(path.join(realRepo, ".git", "hooks", "pre-push"), "utf8");
  assert.match(preCommit, /^exec node \.agents\/tools\/agents-leak-check\.mjs --project '.+' --staged$/m);
  assert.match(prePush, /^exec node \.agents\/tools\/agents-leak-check\.mjs --project '.+' --range$/m);

  writeFile(path.join(repo, "src", "clean.js"), "const ok = true;\n");
  runGit(["add", "src/clean.js"], repo);
  const hook = spawnSync(path.join(realRepo, ".git", "hooks", "pre-commit"), [], {
    cwd: repo,
    encoding: "utf8",
    env: GIT_ENV,
  });
  assert.equal(hook.status, 0, `${hook.stdout}\n${hook.stderr}`);
  assert.match(hook.stdout, /mode=staged files=1 findings=0/);
});

test("setup installs the leak-check tool/example and patches scripts + gitignore", (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "agents-leak-setup-"));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  writeFile(
    path.join(target, "package.json"),
    `${JSON.stringify(
      { name: "example-project", version: "1.0.0", scripts: { lint: "echo lint" } },
      null,
      2,
    )}\n`,
  );
  writeFile(path.join(target, ".gitignore"), "node_modules/\n");

  const install = spawnSync(
    process.execPath,
    [SETUP, "--target", target, "--name", "Example Project", "--skip-install"],
    { encoding: "utf8", env: GIT_ENV },
  );
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);

  const installedTool = path.join(target, ".agents", "tools", "agents-leak-check.mjs");
  assert.ok(fs.existsSync(installedTool), "leak-check tool must be copied");
  assert.equal(fs.readFileSync(installedTool, "utf8"), fs.readFileSync(TOOL, "utf8"));

  const examplePath = path.join(target, ".agents", "leak-guard.example.json");
  assert.ok(fs.existsSync(examplePath), "leak-guard example config must be copied");
  const example = JSON.parse(fs.readFileSync(examplePath, "utf8"));
  assert.ok(Array.isArray(example.terms));
  assert.ok(Array.isArray(example.patterns));
  assert.ok(Array.isArray(example.allow));

  const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
  assert.equal(pkg.scripts.lint, "echo lint");
  assert.equal(pkg.scripts["agents:leak-check"], "node .agents/tools/agents-leak-check.mjs");
  const ignore = fs.readFileSync(path.join(target, ".gitignore"), "utf8");
  assert.match(ignore, /^node_modules\/$/m);
  assert.match(ignore, /^\.agents\/leak-guard\.json$/m);
  assert.match(ignore, /^\.agents\/state\/archive\/$/m);
  assert.match(ignore, /^\.agents\/state\/\.prune\.lock$/m);

  runGit(["init", "-q", "-b", "main"], target);
  runGit(["config", "user.name", "Test User"], target);
  runGit(["config", "user.email", "test@example.com"], target);
  runGit(["add", ".gitignore"], target);
  commit(target, "init");

  const help = runInstalled(installedTool, ["--help"], { cwd: target });
  assert.equal(help.code, 0, help.out);
  assert.match(help.stdout, /Usage: node \.agents\/tools\/agents-leak-check\.mjs/);

  const clean = runInstalled(installedTool, [], { cwd: target });
  assert.equal(clean.code, 0, clean.out);
  assert.match(clean.stdout, /mode=staged files=0 findings=0/);
  assert.match(clean.stdout, /result: CLEAN \(exit 0\)/);

  const allMode = runInstalled(installedTool, ["--all", "--json"], { cwd: target });
  assert.equal(allMode.code, 0, allMode.out);
  assert.equal(JSON.parse(allMode.stdout).ok, true);
});
