const express = require("express");
const rateLimit = require("express-rate-limit");

const STAGES = new Set(["app_start", "menu", "table"]);
const ALLOWED_FIELDS = new Set(["stage", "result", "duration_ms", "attempt", "failure_kind", "browser", "os"]);
const RESULTS_BY_STAGE = {
  app_start: new Set(["started", "timeout"]),
  menu: new Set(["success", "failure"]),
  table: new Set(["success", "failure"]),
};
const FAILURE_KINDS = new Set(["timeout", "network", "http_error", "unknown"]);
const BROWSERS = new Set(["chrome", "safari", "firefox", "edge", "opera", "other"]);
const OPERATING_SYSTEMS = new Set(["ios", "android", "windows", "macos", "linux", "other"]);

const normalizeStartupDiagnostic = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (Object.keys(body).some((key) => !ALLOWED_FIELDS.has(key))) return null;
  const { stage, result, duration_ms: durationMs, attempt, failure_kind: failureKind, browser, os } = body;
  if (!STAGES.has(stage) || !RESULTS_BY_STAGE[stage].has(result)) return null;
  if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > 120000) return null;
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 10) return null;
  if (result === "failure" && !FAILURE_KINDS.has(failureKind)) return null;
  if (result === "timeout" && failureKind !== "timeout") return null;
  if ((result === "success" || result === "started") && failureKind !== undefined) return null;
  if (browser !== undefined && !BROWSERS.has(browser)) return null;
  if (os !== undefined && !OPERATING_SYSTEMS.has(os)) return null;

  return {
    stage,
    result,
    duration_ms: durationMs,
    attempt,
    ...(failureKind ? { failure_kind: failureKind } : {}),
    ...(browser ? { browser } : {}),
    ...(os ? { os } : {}),
  };
};

const startupDiagnosticLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many startup diagnostics. Try again later." },
});

const router = express.Router();
router.post("/", startupDiagnosticLimiter, (req, res) => {
  const diagnostic = normalizeStartupDiagnostic(req.body);
  if (!diagnostic) return res.status(400).json({ error: "Invalid startup diagnostic." });

  console.info("[customer-startup]", JSON.stringify({
    received_at: new Date().toISOString(),
    ...diagnostic,
  }));
  return res.status(202).json({ accepted: true });
});

module.exports = { router, normalizeStartupDiagnostic };
