const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const execFileAsync = promisify(execFile);
const COMMIT_PATTERN = /^[a-f0-9]{40,64}$/i;
const BACKEND_DEPENDENCY_FILES = [
  "restaurant-system/backend/package.json",
  "restaurant-system/backend/package-lock.json",
];
const ENV_FILE_PATTERN = /(^|\/)\.env(?:\.|\/|$)/i;
const NPM_CONFIG_FILES = [".npmrc", "frontend/.npmrc", "restaurant-system/backend/.npmrc"];
const GIT_TIMEOUT_MS = 60_000;
const NPM_TIMEOUT_MS = 15 * 60_000;
const MAX_UPDATE_COMMITS = 500;
const SAFE_UPDATE_ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "PROCESSOR_ARCHITECTURE",
];

const validateBranch = (branch) => {
  if (
    typeof branch !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)
    || branch.includes("..")
    || branch.includes("//")
    || branch.endsWith("/")
    || branch.endsWith(".")
  ) {
    throw new Error("UPDATE_BRANCH must be a valid Git branch name.");
  }
  return branch;
};

const runCommand = async (command, args, options = {}) => {
  const commandName = process.platform === "win32" && command === "npm"
    ? process.env.ComSpec || "cmd.exe"
    : command;
  const commandArgs = process.platform === "win32" && command === "npm"
    ? ["/d", "/s", "/c", "npm.cmd", ...args]
    : args;
  return execFileAsync(commandName, commandArgs, {
    cwd: options.cwd,
    timeout: options.timeout || GIT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    shell: false,
    env: options.env,
  });
};

const createSanitizedUpdateEnvironment = (userConfigPath, globalConfigPath) => {
  const env = {};
  for (const key of SAFE_UPDATE_ENVIRONMENT_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.CI = "true";
  env.NPM_CONFIG_USERCONFIG = userConfigPath;
  env.NPM_CONFIG_GLOBALCONFIG = globalConfigPath;
  env.NPM_CONFIG_AUDIT = "false";
  env.NPM_CONFIG_FUND = "false";
  return env;
};

const parseTrustedSigners = (value) => {
  const signers = Array.isArray(value) ? value : String(value || "").split(",");
  return signers
    .map((signer) => String(signer).trim().toUpperCase())
    .filter((signer) => /^[A-F0-9]{40,64}$/.test(signer));
};

const createSystemUpdateService = ({
  repoRoot,
  branch = "main",
  expectedRemoteUrl,
  commandRunner = runCommand,
  validateStagedRelease,
  validateStagedDatabaseMigration = async () => {},
  preflight = async () => ({ eligible: true, reasons: [] }),
  createVerifiedBackup = async () => ({ verified: true, filename: "test-backup" }),
  enterMaintenance = async () => {},
  leaveMaintenance = () => {},
  markRestartRequired = () => {},
  trustedCommitSigners = process.env.UPDATE_TRUSTED_COMMIT_SIGNERS,
  fileSystem = fs,
  tempDirectory = os.tmpdir(),
}) => {
  const updateBranch = validateBranch(branch);
  const trustedSigners = parseTrustedSigners(trustedCommitSigners);
  let updateInProgress = false;
  let updatePhase = "idle";
  let maintenanceHandoff = false;
  let targetCommit = null;
  let maintenanceEntered = false;
  const lockToken = randomUUID();
  let updateLockPath = null;
  let updateLockOwned = false;

  const runGit = async (args, cwd = repoRoot, timeout = GIT_TIMEOUT_MS) =>
    commandRunner("git", args, { cwd, timeout });

  const normalizeRemoteUrl = (remoteUrl) => {
    if (typeof remoteUrl !== "string" || !remoteUrl.trim()) return null;
    let value = remoteUrl.trim();
    const scpForm = value.match(/^git@([^:]+):(.+)$/i);
    if (scpForm) value = `https://${scpForm[1]}/${scpForm[2]}`;
    if (value.startsWith("ssh://git@")) value = value.replace(/^ssh:\/\/git@/i, "https://");
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:") return null;
      return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase()}`;
    } catch {
      return null;
    }
  };

  const isAncestor = async (ancestor, descendant) => {
    try {
      await runGit(["merge-base", "--is-ancestor", ancestor, descendant]);
      return true;
    } catch (error) {
      if (error.code === 1) return false;
      throw error;
    }
  };

  const verifyTrustedCommit = async (commit) => {
    if (trustedSigners.length === 0) {
      return { verified: false, reason: "No trusted GPG signing fingerprints are configured for automatic updates." };
    }

    let verification;
    try {
      verification = await runGit(["verify-commit", "--raw", commit]);
    } catch (error) {
      return {
        verified: false,
        reason: error.code === "ENOENT"
          ? "Git signature verification is unavailable on this installation."
          : "The latest commit does not have a verifiable GPG signature.",
      };
    }
    const output = `${verification.stdout || ""}\n${verification.stderr || ""}`;
    const fingerprints = [...output.matchAll(/\bVALIDSIG\s+([A-F0-9]{40,64})\b/gi)]
      .map((match) => match[1].toUpperCase());
    const trustedFingerprint = fingerprints.find((fingerprint) => trustedSigners.includes(fingerprint));
    if (!trustedFingerprint) {
      return {
        verified: false,
        reason: "The latest commit is not signed by a configured trusted GPG key.",
      };
    }
    return { verified: true, signer: trustedFingerprint };
  };

  const verifyTrustedCommitRange = async (baseCommit, targetCommit) => {
    const range = await runGit(["rev-list", "--reverse", `${baseCommit}..${targetCommit}`]);
    const commits = range.stdout.trim().split(/\s+/).filter(Boolean);
    if (commits.length > MAX_UPDATE_COMMITS) {
      return {
        verified: false,
        reason: `The update contains more than ${MAX_UPDATE_COMMITS} commits and requires the documented manual review procedure.`,
      };
    }
    for (const commit of commits) {
      const verification = await verifyTrustedCommit(commit);
      if (!verification.verified) {
        return {
          verified: false,
          reason: `Commit ${commit.slice(0, 12)} is not signed by a configured trusted GPG key. ${verification.reason}`,
        };
      }
    }
    return { verified: commits.length > 0 };
  };

  const getUpdateStatus = async ({ allowInProgress = false } = {}) => {
    if (updateInProgress && !allowInProgress) {
      const error = new Error("A system update is already in progress.");
      error.status = 409;
      throw error;
    }
    const journalPath = await resolveUpdateJournalPath();
    assertUpdateLockAvailable(`${journalPath}.lock`);
    const rootResult = await runGit(["rev-parse", "--show-toplevel"]);
    const actualRoot = path.resolve(rootResult.stdout.trim());
    if (process.platform === "win32"
      ? actualRoot.toLowerCase() !== path.resolve(repoRoot).toLowerCase()
      : actualRoot !== path.resolve(repoRoot)) {
      throw new Error("The running application directory is not the Git repository root.");
    }

    const [branchResult, headResult, statusResult] = await Promise.all([
      runGit(["branch", "--show-current"]),
      runGit(["rev-parse", "HEAD"]),
      runGit(["status", "--porcelain", "--untracked-files=normal"]),
    ]);
    const currentBranch = branchResult.stdout.trim();
    const currentCommit = headResult.stdout.trim();
    if (!COMMIT_PATTERN.test(currentCommit)) {
      throw new Error("Could not determine the current Git commit.");
    }

    if (expectedRemoteUrl) {
      const remoteResult = await runGit(["remote", "get-url", "origin"]);
      const expectedRemote = normalizeRemoteUrl(expectedRemoteUrl);
      if (!expectedRemote || normalizeRemoteUrl(remoteResult.stdout) !== expectedRemote) {
        throw new Error("The configured origin does not match the trusted update repository.");
      }
    }

    await runGit(["fetch", "--no-tags", "origin", `refs/heads/${updateBranch}`], repoRoot, 120_000);
    const remoteResult = await runGit(["rev-parse", "FETCH_HEAD^{commit}"]);
    const latestCommit = remoteResult.stdout.trim();
    if (!COMMIT_PATTERN.test(latestCommit)) {
      throw new Error(`Could not resolve the latest commit for the configured update branch.`);
    }

    const needsUpdate = currentCommit !== latestCommit;
    const workingTreeDirty = statusResult.stdout.trim().length > 0;
    const reasons = [];
    if (needsUpdate && currentBranch !== updateBranch) {
      reasons.push(`The app is on branch "${currentBranch || "detached HEAD"}", not "${updateBranch}".`);
    }
    if (needsUpdate && workingTreeDirty) {
      reasons.push("Local or untracked project changes are present. They will not be overwritten; update after safely preserving them.");
    }

    let fastForward = false;
    let backendDependenciesChanged = false;
    let environmentFilesChanged = false;
    let trustedCommitSignature = false;
    const operationalPreflight = needsUpdate
      ? await preflight()
      : { eligible: true, reasons: [] };
    if (!operationalPreflight.eligible) reasons.push(...operationalPreflight.reasons);
    if (needsUpdate && currentBranch === updateBranch && !workingTreeDirty) {
      fastForward = await isAncestor(currentCommit, latestCommit);
      if (!fastForward) {
        reasons.push("The remote branch is not a fast-forward of this installation. No automatic merge will be attempted.");
      } else {
        const signature = await verifyTrustedCommitRange(currentCommit, latestCommit);
        trustedCommitSignature = signature.verified;
        if (!signature.verified) reasons.push(signature.reason);
        const changedFilesResult = await runGit(["diff", "--name-only", "-z", currentCommit, latestCommit]);
        const changedFiles = changedFilesResult.stdout.split("\0").filter(Boolean).map((file) => file.replace(/\\/g, "/"));
        backendDependenciesChanged = changedFiles.some((file) => BACKEND_DEPENDENCY_FILES.includes(file));
        environmentFilesChanged = changedFiles.some((file) => ENV_FILE_PATTERN.test(file));
        if (backendDependenciesChanged) {
          reasons.push("Backend dependencies changed. Stop the backend and use the documented maintenance update procedure.");
        }
        if (environmentFilesChanged) {
          reasons.push("The update changes an .env file. Automatic updates will not overwrite machine-specific configuration.");
        }
      }
    }

    return {
      branch: updateBranch,
      current_commit: currentCommit,
      latest_commit: latestCommit,
      needs_update: needsUpdate,
      can_update: needsUpdate && currentBranch === updateBranch && !workingTreeDirty && fastForward
        && !backendDependenciesChanged && !environmentFilesChanged && trustedCommitSignature
        && operationalPreflight.eligible,
      working_tree_clean: !workingTreeDirty,
      environment_files_unchanged: !environmentFilesChanged,
      trusted_commit_signature: trustedCommitSignature,
      maintenance_preflight: operationalPreflight,
      reason: reasons.join(" "),
    };
  };

  const validateRelease = validateStagedRelease || (async (stagingRoot) => {
    const backendDirectory = path.join(stagingRoot, "restaurant-system", "backend");
    const frontendDirectory = path.join(stagingRoot, "frontend");
    const npmrcPaths = NPM_CONFIG_FILES.map((file) => path.join(stagingRoot, ...file.split("/")));
    if (npmrcPaths.some((file) => fileSystem.existsSync(file))) {
      throw new Error("Automatic validation refuses project .npmrc files. Use the documented manual update process.");
    }
    const userNpmConfigPath = path.join(stagingRoot, ".update-npmrc.user");
    const globalNpmConfigPath = path.join(stagingRoot, ".update-npmrc.global");
    fileSystem.writeFileSync(userNpmConfigPath, "audit=false\nfund=false\n");
    fileSystem.writeFileSync(globalNpmConfigPath, "audit=false\nfund=false\n");
    const env = createSanitizedUpdateEnvironment(userNpmConfigPath, globalNpmConfigPath);
    await commandRunner("npm", ["ci"], { cwd: backendDirectory, timeout: NPM_TIMEOUT_MS, env });
    await commandRunner("npm", ["test"], { cwd: backendDirectory, timeout: NPM_TIMEOUT_MS, env });
    await commandRunner("npm", ["ci"], { cwd: frontendDirectory, timeout: NPM_TIMEOUT_MS, env });
    await commandRunner("npm", ["test"], { cwd: frontendDirectory, timeout: NPM_TIMEOUT_MS, env });
    await commandRunner("npm", ["run", "build"], { cwd: frontendDirectory, timeout: NPM_TIMEOUT_MS, env });
  });

  const resolveUpdateJournalPath = async () => {
    const result = await runGit(["rev-parse", "--git-path", "dragonfly-system-update.json"]);
    return path.resolve(repoRoot, result.stdout.trim());
  };

  const isProcessRunning = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === "EPERM";
    }
  };

  const readUpdateLock = (lockPath) => {
    if (!fileSystem.existsSync(lockPath)) return null;
    try {
      const owner = JSON.parse(fileSystem.readFileSync(lockPath, "utf8"));
      if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== "string") {
        throw new Error("invalid lock fields");
      }
      return owner;
    } catch (error) {
      throw new Error(`The system update lock is unreadable: ${error.message}. Verify that no updater is running before removing it.`);
    }
  };

  const assertUpdateLockAvailable = (lockPath) => {
    const owner = readUpdateLock(lockPath);
    if (!owner || (updateLockOwned && owner.pid === process.pid && owner.token === lockToken)) return;
    if (owner.pid === process.pid || isProcessRunning(owner.pid)) {
      const error = new Error("Another backend process is running a system update.");
      error.status = 409;
      throw error;
    }
    const staleLockPath = `${lockPath}.stale-${randomUUID()}`;
    try {
      fileSystem.renameSync(lockPath, staleLockPath);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw new Error(`Could not claim the stale system update lock: ${error.message}`);
    }
    try {
      fileSystem.rmSync(staleLockPath);
    } catch (error) {
      throw new Error(`Could not remove the stale system update lock ${path.basename(staleLockPath)}: ${error.message}`);
    }
  };

  const acquireUpdateLock = async () => {
    updateLockPath = `${await resolveUpdateJournalPath()}.lock`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assertUpdateLockAvailable(updateLockPath);
      let descriptor;
      let created = false;
      try {
        descriptor = fileSystem.openSync(updateLockPath, "wx", 0o600);
        created = true;
        fileSystem.writeFileSync(descriptor, JSON.stringify({ pid: process.pid, token: lockToken }));
        fileSystem.closeSync(descriptor);
        descriptor = undefined;
        updateLockOwned = true;
        return;
      } catch (error) {
        const cleanupErrors = [];
        if (descriptor !== undefined) {
          try {
            fileSystem.closeSync(descriptor);
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError.message);
          }
        }
        if (created) {
          try {
            fileSystem.rmSync(updateLockPath, { force: true });
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError.message);
          }
        }
        if (cleanupErrors.length > 0) {
          throw new Error(`Failed to create the system update lock (${error.message}) and clean it up: ${cleanupErrors.join("; ")}`);
        }
        if (error.code !== "EEXIST") throw error;
      }
    }
    const error = new Error("Another backend process is running a system update.");
    error.status = 409;
    throw error;
  };

  const releaseUpdateLock = () => {
    if (!updateLockOwned || !updateLockPath) return;
    const owner = readUpdateLock(updateLockPath);
    if (owner && owner.pid === process.pid && owner.token === lockToken) {
      fileSystem.rmSync(updateLockPath, { force: true });
    }
    updateLockOwned = false;
  };

  const writeUpdateJournal = (journalPath, journal) => {
    const temporaryPath = `${journalPath}.tmp`;
    fileSystem.writeFileSync(temporaryPath, JSON.stringify(journal), { mode: 0o600 });
    fileSystem.renameSync(temporaryPath, journalPath);
  };

  const prepareFrontendBuild = (sourceDirectory, frontendDirectory, journalPath, commits) => {
    const token = randomUUID();
    const replacementDirectory = path.join(frontendDirectory, `.dist-update-${token}`);
    const currentDirectory = path.join(frontendDirectory, "dist");
    const previousDirectory = path.join(frontendDirectory, `.dist-previous-${token}`);
    const previousExists = fileSystem.existsSync(currentDirectory);
    writeUpdateJournal(journalPath, {
      previous_commit: commits.previous,
      target_commit: commits.target,
      previous_dist: previousExists ? path.basename(previousDirectory) : null,
      replacement_dist: path.basename(replacementDirectory),
      created_at: new Date().toISOString(),
    });
    let previousMoved = false;
    let replacementPromoted = false;
    const rollback = () => {
      if (replacementPromoted && fileSystem.existsSync(currentDirectory)) {
        fileSystem.rmSync(currentDirectory, { recursive: true, force: true });
      }
      if (previousMoved && fileSystem.existsSync(previousDirectory)) {
        fileSystem.renameSync(previousDirectory, currentDirectory);
      }
      if (fileSystem.existsSync(replacementDirectory)) {
        fileSystem.rmSync(replacementDirectory, { recursive: true, force: true });
      }
    };

    try {
      fileSystem.cpSync(sourceDirectory, replacementDirectory, { recursive: true });
      if (fileSystem.existsSync(currentDirectory)) {
        fileSystem.renameSync(currentDirectory, previousDirectory);
        previousMoved = true;
      }
      fileSystem.renameSync(replacementDirectory, currentDirectory);
      replacementPromoted = true;
    } catch (error) {
      try {
        rollback();
      } catch (rollbackError) {
        throw new Error(`${error.message}; frontend rollback also failed: ${rollbackError.message}`);
      }
      throw error;
    }

    return {
      rollback,
      finalize: () => {
        if (previousMoved) {
          try {
            fileSystem.rmSync(previousDirectory, { recursive: true, force: true });
          } catch (error) {
            return `The previous frontend build remains at ${path.basename(previousDirectory)} because cleanup failed: ${error.message}`;
          }
        }
        try {
          fileSystem.rmSync(journalPath, { force: true });
          return null;
        } catch (error) {
          return `The update recovery record remains at ${path.basename(journalPath)} because cleanup failed: ${error.message}`;
        }
      },
    };
  };

  const recoverInterruptedUpdate = async () => {
    if (!fileSystem.existsSync(path.join(repoRoot, ".git"))) return { recovered: false };
    const journalPath = await resolveUpdateJournalPath();
    const lockPath = `${journalPath}.lock`;
    const lockOwner = readUpdateLock(lockPath);
    if (lockOwner) {
      if (lockOwner.pid === process.pid || isProcessRunning(lockOwner.pid)) {
        throw new Error("Another backend updater is still active; startup recovery cannot run yet.");
      }
      fileSystem.rmSync(lockPath, { force: true });
    }
    const worktrees = await runGit(["worktree", "list", "--porcelain"]);
    const stagingPaths = worktrees.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => path.resolve(line.slice("worktree ".length)))
      .filter((worktreePath) => {
        const basename = path.basename(worktreePath);
        const parent = path.dirname(worktreePath);
        const expectedParent = path.resolve(tempDirectory);
        const parentMatches = process.platform === "win32"
          ? parent.toLowerCase() === expectedParent.toLowerCase()
          : parent === expectedParent;
        return parentMatches && /^dragonfly-update-[a-f0-9-]{36}$/i.test(basename);
      });
    for (const stagingPath of stagingPaths) {
      try {
        await runGit(["worktree", "remove", "--force", stagingPath]);
      } catch (removeError) {
        try {
          fileSystem.rmSync(stagingPath, { recursive: true, force: true });
          await runGit(["worktree", "prune"]);
        } catch (cleanupError) {
          throw new Error(`Could not clean up interrupted update workspace ${path.basename(stagingPath)}: ${cleanupError.message || removeError.message}`);
        }
      }
    }
    if (!fileSystem.existsSync(journalPath)) return { recovered: false };

    let journal;
    try {
      journal = JSON.parse(fileSystem.readFileSync(journalPath, "utf8"));
    } catch (error) {
      throw new Error(`The system update recovery record is unreadable: ${error.message}`);
    }

    if (
      !journal
      || !COMMIT_PATTERN.test(journal.previous_commit || "")
      || !COMMIT_PATTERN.test(journal.target_commit || "")
      || (journal.previous_dist !== null && !/^\.dist-previous-[a-f0-9-]+$/i.test(journal.previous_dist || ""))
      || !/^\.dist-update-[a-f0-9-]+$/i.test(journal.replacement_dist || "")
    ) {
      throw new Error("The system update recovery record is invalid. Keep the system offline and contact support.");
    }

    const headResult = await runGit(["rev-parse", "HEAD"]);
    const currentCommit = headResult.stdout.trim();
    if (currentCommit !== journal.previous_commit && currentCommit !== journal.target_commit) {
      throw new Error("The repository changed after the interrupted update. Resolve the code revision before starting the server.");
    }
    const frontendDirectory = path.join(repoRoot, "frontend");
    const currentDirectory = path.join(frontendDirectory, "dist");
    const replacementDirectory = path.join(frontendDirectory, journal.replacement_dist);
    const previousDirectory = journal.previous_dist
      ? path.join(frontendDirectory, journal.previous_dist)
      : null;

    if (currentCommit === journal.target_commit) {
      if (previousDirectory && fileSystem.existsSync(previousDirectory)) {
        fileSystem.rmSync(previousDirectory, { recursive: true, force: true });
      }
    } else {
      if (previousDirectory && fileSystem.existsSync(previousDirectory)) {
        if (fileSystem.existsSync(currentDirectory)) {
          fileSystem.rmSync(currentDirectory, { recursive: true, force: true });
        }
        fileSystem.renameSync(previousDirectory, currentDirectory);
      } else if (!journal.previous_dist && fileSystem.existsSync(currentDirectory)) {
        fileSystem.rmSync(currentDirectory, { recursive: true, force: true });
      } else if (journal.previous_dist && !fileSystem.existsSync(currentDirectory)) {
        throw new Error("The previous frontend build needed for update recovery is missing.");
      }
    }

    if (fileSystem.existsSync(replacementDirectory)) {
      fileSystem.rmSync(replacementDirectory, { recursive: true, force: true });
    }
    fileSystem.rmSync(journalPath, { force: true });
    return {
      recovered: true,
      rolled_back: currentCommit !== journal.target_commit,
      commit: currentCommit,
    };
  };

  const applyUpdate = async (expectedCommit) => {
    if (maintenanceHandoff) {
      const error = new Error("The update is already installed. Restart the backend before attempting another update.");
      error.status = 409;
      throw error;
    }
    if (updateInProgress) {
      const error = new Error("A system update is already in progress.");
      error.status = 409;
      throw error;
    }
    if (typeof expectedCommit !== "string" || !COMMIT_PATTERN.test(expectedCommit)) {
      const error = new Error("The reviewed update commit is invalid. Check for updates again.");
      error.status = 400;
      throw error;
    }

    updateInProgress = true;
    targetCommit = expectedCommit;
    updatePhase = "checking";
    const logs = [];
    let stagingRoot = null;
    let worktreeAdded = false;
    let updateJournalPath = null;
    let frontendDeployment = null;
    try {
      await acquireUpdateLock();
      let status = await getUpdateStatus({ allowInProgress: true });
      if (!status.needs_update) {
        const error = new Error("This installation is already up to date.");
        error.status = 409;
        throw error;
      }
      if (status.latest_commit !== expectedCommit) {
        const error = new Error("The remote update changed after review. Check for updates again before applying it.");
        error.status = 409;
        throw error;
      }
      if (!status.can_update) {
        const error = new Error(status.reason || "This installation cannot be updated automatically.");
        error.status = 409;
        throw error;
      }

      updatePhase = "entering maintenance mode";
      await enterMaintenance();
      maintenanceEntered = true;
      status = await getUpdateStatus({ allowInProgress: true });
      if (status.latest_commit !== expectedCommit || !status.can_update) {
        const error = new Error(status.reason || "The installation changed or is no longer eligible after entering maintenance mode. Check for updates again.");
        error.status = 409;
        throw error;
      }

      updatePhase = "creating and verifying a backup";
      logs.push("Creating and verifying an encrypted backup of restaurant data and uploaded assets...");
      const backup = await createVerifiedBackup();
      if (!backup || backup.verified !== true || typeof backup.filename !== "string" || !backup.filename) {
        throw new Error("The pre-update backup could not be verified. No application files were changed.");
      }

      stagingRoot = path.join(tempDirectory, `dragonfly-update-${randomUUID()}`);
      updatePhase = "preparing temporary workspace";
      logs.push("Preparing an isolated copy of the reviewed update...");
      await runGit(["worktree", "add", "--detach", stagingRoot, status.latest_commit]);
      worktreeAdded = true;

      updatePhase = "validating backend and frontend";
      logs.push("Installing staged dependencies and running backend and frontend tests...");
      logs.push("Building the staged frontend...");
      await validateRelease(stagingRoot);
      const stagedDist = path.join(stagingRoot, "frontend", "dist");
      if (!fileSystem.existsSync(stagedDist)) {
        throw new Error("The staged frontend build did not produce frontend/dist.");
      }
      updatePhase = "validating database migrations";
      logs.push("Validating database migrations against a disposable copy of the live database...");
      await validateStagedDatabaseMigration(stagingRoot);

      const [currentHeadResult, currentStatusResult, currentBranchResult] = await Promise.all([
        runGit(["rev-parse", "HEAD"]),
        runGit(["status", "--porcelain", "--untracked-files=normal"]),
        runGit(["branch", "--show-current"]),
      ]);
      if (
        currentHeadResult.stdout.trim() !== status.current_commit
        || currentStatusResult.stdout.trim()
        || currentBranchResult.stdout.trim() !== updateBranch
      ) {
        const error = new Error("The installed repository changed during update validation. No update was applied; review the working tree and try again.");
        error.status = 409;
        throw error;
      }

      updatePhase = "publishing validated frontend and code";
      logs.push("Publishing the validated frontend build...");
      updateJournalPath = await resolveUpdateJournalPath();
      frontendDeployment = prepareFrontendBuild(stagedDist, path.join(repoRoot, "frontend"), updateJournalPath, {
        previous: status.current_commit,
        target: status.latest_commit,
      });
      try {
        logs.push("Applying the validated update with a fast-forward-only Git merge...");
        await runGit(["merge", "--ff-only", status.latest_commit]);
      } catch (error) {
        try {
          frontendDeployment.rollback();
          fileSystem.rmSync(updateJournalPath, { force: true });
        } catch (rollbackError) {
          maintenanceHandoff = true;
          throw new Error(`${error.message}; frontend rollback also failed: ${rollbackError.message}`);
        }
        throw error;
      }
      const cleanupWarning = frontendDeployment.finalize();
      if (cleanupWarning) logs.push(cleanupWarning);
      logs.push(`Verified backup created: ${backup.filename}`);
      logs.push("Update installed. Restart the backend before returning to service.");
      updatePhase = "installed; backend restart required";
      maintenanceHandoff = true;

      return {
        success: true,
        message: "The update passed backend and frontend tests, the production build, and a database-migration trial on a disposable copy. Restart the backend to activate the new server code.",
        commit: status.latest_commit,
        backup,
        restart_required: true,
        restart_instructions: process.platform === "win32"
          ? "Use Settings → Server control to stop the backend, then open the Manager shortcut to start it again."
          : "Restart the backend using its normal process manager.",
        logs,
      };
    } catch (error) {
      if (updateJournalPath && fileSystem.existsSync(updateJournalPath)) {
        try {
          const recovery = await recoverInterruptedUpdate();
          if (recovery.recovered) {
            logs.push("Recovered the frontend files after the update operation failed.");
            maintenanceHandoff = !recovery.rolled_back;
            if (maintenanceHandoff) updatePhase = "update installed; backend restart required";
          }
        } catch (recoveryError) {
          maintenanceHandoff = true;
          updatePhase = "manual recovery required";
          error.message = `${error.message}; automatic recovery failed: ${recoveryError.message}`;
        }
      }
      error.updateLogs = logs;
      throw error;
    } finally {
      if (worktreeAdded && stagingRoot) {
        try {
          await runGit(["worktree", "remove", "--force", stagingRoot]);
        } catch (cleanupError) {
          try {
            fileSystem.rmSync(stagingRoot, { recursive: true, force: true });
            await runGit(["worktree", "prune"]);
          } catch {
            const message = `Could not remove temporary update workspace ${path.basename(stagingRoot)}: ${cleanupError.message}`;
            logs.push(message);
          }
        }
      }
      if (maintenanceEntered && !maintenanceHandoff) {
        leaveMaintenance();
        maintenanceEntered = false;
      }
      if (maintenanceHandoff) markRestartRequired();
      if (!maintenanceHandoff) releaseUpdateLock();
      updateInProgress = false;
      if (!maintenanceHandoff) {
        targetCommit = null;
        updatePhase = "idle";
      }
    }
  };

  const getOperationStatus = () => ({
    in_progress: updateInProgress,
    phase: updatePhase,
    restart_required: maintenanceHandoff,
    target_commit: targetCommit,
  });

  return {
    getUpdateStatus,
    applyUpdate,
    getOperationStatus,
    recoverInterruptedUpdate,
    get updateInProgress() { return updateInProgress; },
  };
};

module.exports = {
  BACKEND_DEPENDENCY_FILES,
  COMMIT_PATTERN,
  createSanitizedUpdateEnvironment,
  createSystemUpdateService,
  parseTrustedSigners,
  validateBranch,
};
