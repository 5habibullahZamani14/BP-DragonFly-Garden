const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const { createSystemUpdateService } = require("./systemUpdateService");

const execFileAsync = promisify(execFile);
let testRoot;
let repository;
let remote;
let remotePublishCount;
const TEST_SIGNER = "A".repeat(40);

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commandRunner = (command, args, options) => {
  if (command === "git" && args[0] === "verify-commit") {
    return Promise.resolve({ stdout: "", stderr: `[GNUPG:] VALIDSIG ${TEST_SIGNER} 20260101 0 4 0 1 10 00 ${TEST_SIGNER}` });
  }
  const commandName = process.platform === "win32" && command === "npm"
    ? process.env.ComSpec || "cmd.exe"
    : command;
  const commandArgs = process.platform === "win32" && command === "npm"
    ? ["/d", "/s", "/c", "npm.cmd", ...args]
    : args;
  return execFileAsync(commandName, commandArgs, {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: options.timeout,
    env: options.env,
  });
};

const writeFile = (filePath, value) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, value);
};

const publishRemoteUpdate = (files, message) => {
  const publisher = path.join(testRoot, `publisher-${remotePublishCount++}`);
  git(testRoot, ["clone", remote, publisher]);
  git(publisher, ["config", "user.name", "Updater Tests"]);
  git(publisher, ["config", "user.email", "updater-tests@example.invalid"]);
  Object.entries(files).forEach(([relativePath, contents]) => writeFile(path.join(publisher, relativePath), contents));
  git(publisher, ["add", "-A"]);
  git(publisher, ["commit", "-m", message]);
  git(publisher, ["push", "origin", "main"]);
  return git(publisher, ["rev-parse", "HEAD"]);
};

const createService = (options = {}) => createSystemUpdateService({
  repoRoot: repository,
  branch: "main",
  tempDirectory: path.join(testRoot, "staging"),
  trustedCommitSigners: [TEST_SIGNER],
  commandRunner,
  ...options,
});

const validateRelease = async (stagingRoot) => {
  writeFile(path.join(stagingRoot, "frontend", "dist", "index.html"), "new validated frontend");
};

test.beforeEach(() => {
  remotePublishCount = 0;
  testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dragonfly-update-test-"));
  repository = path.join(testRoot, "repository");
  remote = path.join(testRoot, "remote.git");
  fs.mkdirSync(path.join(testRoot, "staging"));
  git(testRoot, ["init", "--bare", remote]);
  git(testRoot, ["--git-dir", remote, "symbolic-ref", "HEAD", "refs/heads/main"]);
  git(testRoot, ["-c", "init.defaultBranch=main", "init", repository]);
  git(repository, ["config", "user.name", "Updater Tests"]);
  git(repository, ["config", "user.email", "updater-tests@example.invalid"]);
  writeFile(path.join(repository, ".gitignore"), ".env\nfrontend/dist/\n");
  writeFile(path.join(repository, ".env"), "LOCAL_ONLY=test\n");
  writeFile(path.join(repository, "app.txt"), "initial application");
  writeFile(
    path.join(repository, "restaurant-system", "backend", "package.json"),
    '{"name":"backend","version":"1.0.0","scripts":{"test":"node scripts/test.cjs"}}\n'
  );
  writeFile(
    path.join(repository, "restaurant-system", "backend", "package-lock.json"),
    '{"name":"backend","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"backend","version":"1.0.0"}}}\n'
  );
  writeFile(
    path.join(repository, "frontend", "package.json"),
    '{"name":"frontend","version":"1.0.0","scripts":{"test":"node scripts/test.cjs","build":"node scripts/build.cjs"}}\n'
  );
  writeFile(
    path.join(repository, "frontend", "package-lock.json"),
    '{"name":"frontend","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"frontend","version":"1.0.0"}}}\n'
  );
  git(repository, ["add", "-A"]);
  git(repository, ["commit", "-m", "Initial application"]);
  git(repository, ["remote", "add", "origin", remote]);
  git(repository, ["push", "--set-upstream", "origin", "main"]);
  writeFile(path.join(repository, "frontend", "dist", "index.html"), "previous frontend");
});

test.afterEach(() => {
  if (testRoot) fs.rmSync(testRoot, { recursive: true, force: true });
});

test("rejects invalid update branch configuration", () => {
  assert.throws(() => createService({ branch: "main; unexpected-command" }), /UPDATE_BRANCH must be a valid Git branch name/);
});

test("applies only the reviewed fast-forward after staged validation and preserves local configuration", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "updated application" }, "Publish update");
  const service = createService({ validateStagedRelease: validateRelease });

  const result = await service.applyUpdate(expectedCommit);

  assert.equal(result.success, true);
  assert.equal(result.commit, expectedCommit);
  assert.equal(git(repository, ["rev-parse", "HEAD"]), expectedCommit);
  assert.equal(fs.readFileSync(path.join(repository, "frontend", "dist", "index.html"), "utf8"), "new validated frontend");
  assert.equal(fs.readFileSync(path.join(repository, ".env"), "utf8"), "LOCAL_ONLY=test\n");
  assert.equal(git(repository, ["status", "--porcelain"]), "");
  assert.deepEqual(fs.readdirSync(path.join(testRoot, "staging")), []);
});

test("runs npm installation, backend tests, and the frontend build in the staged worktree", async () => {
  const expectedCommit = publishRemoteUpdate({
    "restaurant-system/backend/scripts/test.cjs": [
      'if (process.env.JWT_SECRET || process.env.RESEND_API_KEY) throw new Error("secret environment leaked");',
      'process.stdout.write("backend tests passed\\n");',
      "",
    ].join("\n"),
    "frontend/scripts/test.cjs": [
      'if (process.env.JWT_SECRET || process.env.RESEND_API_KEY) throw new Error("secret environment leaked");',
      'process.stdout.write("frontend tests passed\\n");',
      "",
    ].join("\n"),
    "frontend/scripts/build.cjs": [
      'const fs = require("node:fs");',
      'if (process.env.JWT_SECRET || process.env.RESEND_API_KEY) throw new Error("secret environment leaked");',
      'fs.mkdirSync("dist", { recursive: true });',
      'fs.writeFileSync("dist/index.html", "built by staged npm script");',
      "",
    ].join("\n"),
  }, "Add isolated release checks");

  const originalJwtSecret = process.env.JWT_SECRET;
  const originalResendKey = process.env.RESEND_API_KEY;
  process.env.JWT_SECRET = "test-only-secret";
  process.env.RESEND_API_KEY = "test-only-email-key";
  let result;
  try {
    result = await createService().applyUpdate(expectedCommit);
  } finally {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    if (originalResendKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalResendKey;
  }

  assert.equal(result.success, true);
  assert.equal(fs.readFileSync(path.join(repository, "frontend", "dist", "index.html"), "utf8"), "built by staged npm script");
  assert.deepEqual(fs.readdirSync(path.join(testRoot, "staging")), []);
});

test("refuses unsigned or untrusted updates and reports the signature gate", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "unsigned update" }, "Publish unsigned update");
  const unsignedRunner = (command, args, options) => {
    if (command === "git" && args[0] === "verify-commit") {
      return Promise.reject(Object.assign(new Error("unsigned commit"), { code: 1 }));
    }
    return commandRunner(command, args, options);
  };
  const status = await createService({ commandRunner: unsignedRunner }).getUpdateStatus();

  assert.equal(status.latest_commit, expectedCommit);
  assert.equal(status.trusted_commit_signature, false);
  assert.equal(status.can_update, false);
  assert.match(status.reason, /does not have a verifiable GPG signature/);
});

test("refuses to update a dirty installation without changing tracked files", async () => {
  publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  writeFile(path.join(repository, "app.txt"), "local uncommitted change");
  const service = createService({ validateStagedRelease: validateRelease });

  const status = await service.getUpdateStatus();

  assert.equal(status.can_update, false);
  assert.match(status.reason, /Local or untracked project changes/);
  await assert.rejects(service.applyUpdate(status.latest_commit), /Local or untracked project changes/);
  assert.equal(fs.readFileSync(path.join(repository, "app.txt"), "utf8"), "local uncommitted change");
});

test("refuses a remote branch that diverged from the installed commit", async () => {
  writeFile(path.join(repository, "app.txt"), "local-only commit");
  git(repository, ["add", "app.txt"]);
  git(repository, ["commit", "-m", "Local-only change"]);
  const clone = path.join(testRoot, "remote-clone");
  git(testRoot, ["clone", remote, clone]);
  git(clone, ["config", "user.name", "Updater Tests"]);
  git(clone, ["config", "user.email", "updater-tests@example.invalid"]);
  writeFile(path.join(clone, "remote.txt"), "remote-only change");
  git(clone, ["add", "remote.txt"]);
  git(clone, ["commit", "-m", "Remote-only change"]);
  git(clone, ["push", "origin", "main"]);

  const status = await createService().getUpdateStatus();

  assert.equal(status.can_update, false);
  assert.match(status.reason, /not a fast-forward/);
});

test("blocks automatic updates when backend dependency manifests changed", async () => {
  publishRemoteUpdate({
    "app.txt": "remote update",
    "restaurant-system/backend/package-lock.json": '{"lockfileVersion":3,"changed":true}\n',
  }, "Change backend dependencies");

  const status = await createService().getUpdateStatus();

  assert.equal(status.can_update, false);
  assert.match(status.reason, /Backend dependencies changed/);
});

test("does not automatically apply a remote update that changes an environment file", async () => {
  publishRemoteUpdate(
    { "restaurant-system/backend/.env.production": "REMOTE_SECRET=must-not-be-installed\n" },
    "Change environment file"
  );

  const status = await createService().getUpdateStatus();

  assert.equal(status.can_update, false);
  assert.equal(status.environment_files_unchanged, false);
  assert.match(status.reason, /will not overwrite machine-specific configuration/);
});

test("keeps the installation and current frontend intact when staged validation fails", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  const originalHead = git(repository, ["rev-parse", "HEAD"]);
  const service = createService({
    validateStagedRelease: async () => { throw new Error("staged tests failed"); },
  });

  await assert.rejects(service.applyUpdate(expectedCommit), /staged tests failed/);

  assert.equal(git(repository, ["rev-parse", "HEAD"]), originalHead);
  assert.equal(fs.readFileSync(path.join(repository, "frontend", "dist", "index.html"), "utf8"), "previous frontend");
  assert.deepEqual(fs.readdirSync(path.join(testRoot, "staging")), []);
});

test("restores the previous frontend when the fast-forward cannot be applied", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  const runner = (command, args, options) => {
    if (command === "git" && args[0] === "merge") {
      const error = new Error("simulated fast-forward failure");
      error.code = 1;
      return Promise.reject(error);
    }
    return commandRunner(command, args, options);
  };
  const service = createService({
    commandRunner: runner,
    validateStagedRelease: validateRelease,
  });

  await assert.rejects(service.applyUpdate(expectedCommit), /simulated fast-forward failure/);

  assert.notEqual(git(repository, ["rev-parse", "HEAD"]), expectedCommit);
  assert.equal(fs.readFileSync(path.join(repository, "frontend", "dist", "index.html"), "utf8"), "previous frontend");
});

test("rejects a stale reviewed commit before preparing a worktree", async () => {
  const reviewedCommit = publishRemoteUpdate({ "app.txt": "first remote update" }, "First update");
  publishRemoteUpdate({ "app.txt": "second remote update" }, "Second update");

  const service = createService({ validateStagedRelease: validateRelease });

  await assert.rejects(service.applyUpdate(reviewedCommit), /remote update changed after review/);
  assert.deepEqual(fs.readdirSync(path.join(testRoot, "staging")), []);
});

test("blocks update before backup or maintenance when the operational preflight fails", async () => {
  const originalCommit = git(repository, ["rev-parse", "HEAD"]);
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  let maintenanceEntered = false;
  let backupCreated = false;
  const service = createService({
    validateStagedRelease: validateRelease,
    preflight: async () => ({ eligible: false, reasons: ["An unpaid order remains active."] }),
    enterMaintenance: async () => { maintenanceEntered = true; },
    createVerifiedBackup: async () => { backupCreated = true; return { verified: true, filename: "backup.enc" }; },
  });

  const status = await service.getUpdateStatus();
  assert.equal(status.can_update, false);
  assert.match(status.reason, /unpaid order remains active/);
  await assert.rejects(service.applyUpdate(expectedCommit), /unpaid order remains active/);
  assert.equal(maintenanceEntered, false);
  assert.equal(backupCreated, false);
  assert.equal(git(repository, ["rev-parse", "HEAD"]), originalCommit);
});

test("creates a verified backup after entering maintenance and keeps writes locked until restart", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  const calls = [];
  const service = createService({
    validateStagedRelease: validateRelease,
    enterMaintenance: async () => { calls.push("maintenance"); },
    createVerifiedBackup: async () => {
      calls.push("backup");
      return { verified: true, filename: "full_backup.tar.gz.enc", size: 128, created_at: new Date().toISOString() };
    },
  });

  const result = await service.applyUpdate(expectedCommit);

  assert.deepEqual(calls, ["maintenance", "backup"]);
  assert.equal(result.backup.verified, true);
  assert.equal(service.getOperationStatus().restart_required, true);
  assert.equal(service.getOperationStatus().in_progress, false);
});

test("does not install an update when a staged database migration fails", async () => {
  const originalCommit = git(repository, ["rev-parse", "HEAD"]);
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  let maintenanceReleased = false;
  const service = createService({
    validateStagedRelease: validateRelease,
    validateStagedDatabaseMigration: async () => { throw new Error("migration failed on copied database"); },
    leaveMaintenance: () => { maintenanceReleased = true; },
  });

  await assert.rejects(service.applyUpdate(expectedCommit), /migration failed on copied database/);

  assert.equal(git(repository, ["rev-parse", "HEAD"]), originalCommit);
  assert.equal(fs.readFileSync(path.join(repository, "frontend", "dist", "index.html"), "utf8"), "previous frontend");
  assert.equal(maintenanceReleased, true);
  assert.equal(service.getOperationStatus().restart_required, false);
});

test("recovers an interrupted frontend publish when Git did not advance", async () => {
  const previousCommit = git(repository, ["rev-parse", "HEAD"]);
  const currentDist = path.join(repository, "frontend", "dist");
  const previousDistName = ".dist-previous-12345678-1234-1234-1234-123456789abc";
  const replacementDistName = ".dist-update-12345678-1234-1234-1234-123456789abc";
  const previousDist = path.join(repository, "frontend", previousDistName);
  const replacementDist = path.join(repository, "frontend", replacementDistName);
  fs.renameSync(currentDist, previousDist);
  writeFile(path.join(currentDist, "index.html"), "partially published frontend");
  writeFile(path.join(replacementDist, "index.html"), "staged frontend");
  const journalPath = path.join(repository, ".git", "dragonfly-system-update.json");
  writeFile(journalPath, JSON.stringify({
    previous_commit: previousCommit,
    target_commit: "b".repeat(40),
    previous_dist: previousDistName,
    replacement_dist: replacementDistName,
    created_at: new Date().toISOString(),
  }));
  const service = createService({ validateStagedRelease: validateRelease });

  const result = await service.recoverInterruptedUpdate();

  assert.equal(result.rolled_back, true);
  assert.equal(fs.readFileSync(path.join(currentDist, "index.html"), "utf8"), "previous frontend");
  assert.equal(fs.existsSync(replacementDist), false);
  assert.equal(fs.existsSync(journalPath), false);
});

test("cleans an interrupted staged worktree before serving the application", async () => {
  const stagingPath = path.join(testRoot, "staging", `dragonfly-update-${"c".repeat(8)}-${"d".repeat(4)}-${"e".repeat(4)}-${"f".repeat(4)}-${"a".repeat(12)}`);
  git(repository, ["worktree", "add", "--detach", stagingPath, "HEAD"]);
  const service = createService();

  await service.recoverInterruptedUpdate();

  assert.equal(fs.existsSync(stagingPath), false);
  assert.equal(git(repository, ["worktree", "list", "--porcelain"]).includes(stagingPath), false);
});

test("refuses updates from a repository other than the configured trusted origin", async () => {
  const originalCommit = git(repository, ["rev-parse", "HEAD"]);
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  const service = createService({
    expectedRemoteUrl: "https://github.com/someone-else/untrusted.git",
    validateStagedRelease: validateRelease,
  });

  await assert.rejects(service.applyUpdate(expectedCommit), /does not match the trusted update repository/);
  assert.equal(git(repository, ["rev-parse", "HEAD"]), originalCommit);
});

test("atomically claims and removes an interrupted update lock", async () => {
  const journalPath = path.resolve(repository, git(repository, ["rev-parse", "--git-path", "dragonfly-system-update.json"]));
  const lockPath = `${journalPath}.lock`;
  writeFile(lockPath, JSON.stringify({ pid: 2147483647, token: "interrupted-update" }));

  await createService().getUpdateStatus();

  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.readdirSync(path.dirname(lockPath)).some((name) => name.includes(".stale-")), false);
});

test("prevents a second backend process from using the same update repository", async () => {
  const expectedCommit = publishRemoteUpdate({ "app.txt": "remote update" }, "Publish update");
  let finishValidation;
  const validationWait = new Promise((resolve) => { finishValidation = resolve; });
  const firstService = createService({
    validateStagedRelease: async (stagingRoot) => {
      await validateRelease(stagingRoot);
      await validationWait;
    },
  });
  const update = firstService.applyUpdate(expectedCommit);

  const lockPath = path.join(repository, ".git", "dragonfly-system-update.json.lock");
  for (let attempt = 0; attempt < 500 && !fs.existsSync(lockPath); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(fs.existsSync(lockPath), true);
  const secondService = createService();
  await assert.rejects(secondService.getUpdateStatus(), /Another backend process is running a system update/);
  finishValidation();
  await update;
});
