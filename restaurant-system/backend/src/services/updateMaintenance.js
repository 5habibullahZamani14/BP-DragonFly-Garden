let maintenanceActive = false;
let activeMutations = 0;
let drainWaiters = [];
let beforeMaintenance;
let afterMaintenance;
let restartRequired = false;

const isUpdaterRequest = (req) => {
  const method = req.method.toUpperCase();
  const route = req.path;
  return (
    (method === "POST" && [
      "/management/system/check-version",
      "/management/system/update",
    ].includes(route))
    || (method === "GET" && route === "/management/system/update-status")
    || (method === "POST" && route === "/management/system/shutdown" && restartRequired)
  );
};

const isReadOnlyRequest = (req) =>
  ["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());

const releaseMutation = () => {
  activeMutations = Math.max(0, activeMutations - 1);
  if (activeMutations === 0) {
    const waiters = drainWaiters;
    drainWaiters = [];
    waiters.forEach((resolve) => resolve());
  }
};

const guardUpdateMaintenance = (req, res, next) => {
  if (maintenanceActive && !isReadOnlyRequest(req) && !isUpdaterRequest(req)) {
    res.setHeader("Retry-After", "10");
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({
      success: false,
      code: "SYSTEM_UPDATE_MAINTENANCE",
      message: "The system is updating. Try again after the manager restarts the server.",
    });
  }

  if (isReadOnlyRequest(req) || isUpdaterRequest(req)) return next();

  activeMutations += 1;
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releaseMutation();
  };
  res.once("finish", releaseOnce);
  res.once("close", releaseOnce);
  return next();
};

const enterUpdateMaintenance = async ({ drainTimeoutMs = 30_000 } = {}) => {
  if (maintenanceActive) {
    const error = new Error("System maintenance is already active.");
    error.status = 409;
    throw error;
  }

  maintenanceActive = true;
  restartRequired = false;

  let timeout;
  let resolveDrained;
  let drained = false;
  try {
    if (activeMutations > 0) {
      await Promise.race([
        new Promise((resolve) => {
          resolveDrained = () => {
            drained = true;
            resolve();
          };
          drainWaiters.push(resolveDrained);
        }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error("The system could not reach an idle state because active operations did not finish in time.");
            error.status = 409;
            reject(error);
          }, drainTimeoutMs);
        }),
      ]);
    }
    await beforeMaintenance?.();
  } catch (error) {
    maintenanceActive = false;
    afterMaintenance?.();
    throw error;
  } finally {
    clearTimeout(timeout);
    if (!drained && resolveDrained) {
      drainWaiters = drainWaiters.filter((resolve) => resolve !== resolveDrained);
    }
  }
};

const leaveUpdateMaintenance = () => {
  maintenanceActive = false;
  restartRequired = false;
  afterMaintenance?.();
};

const markUpdateRestartRequired = () => {
  restartRequired = true;
};

const isUpdateMaintenanceActive = () => maintenanceActive;

const registerUpdateMaintenanceHooks = (hooks = {}) => {
  beforeMaintenance = hooks.beforeMaintenance;
  afterMaintenance = hooks.afterMaintenance;
};

module.exports = {
  enterUpdateMaintenance,
  guardUpdateMaintenance,
  isUpdateMaintenanceActive,
  leaveUpdateMaintenance,
  markUpdateRestartRequired,
  registerUpdateMaintenanceHooks,
};
