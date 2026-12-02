import { readFile } from "node:fs/promises";
import { emptyQuota, timestamp } from "./usage.mjs";
import { forwardStatusline, readInput, publish } from "./terminal.mjs";

function quotaFamily(model) {
  const id = model?.id ?? "";
  const name = model?.display_name ?? "";
  if (!id && !name) return null;
  const geminiOrOrchestrator = /^(?:gemini|orchestrator\b)/i;
  if (geminiOrOrchestrator.test(id) || geminiOrOrchestrator.test(name)) return "gemini";
  return "3p";
}

function fractionLeft(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value * 100)) : null;
}

function bucketResetAt(bucket, now) {
  const parsed = timestamp(bucket?.reset_time);
  // AGY emits epoch 0 ("1970-01-01T00:00:00Z") when a quota window has not started counting down yet.
  if (parsed != null && parsed > 0) return parsed;
  if (parsed === null && typeof bucket?.reset_in_seconds === "number"
    && Number.isFinite(bucket.reset_in_seconds) && bucket.reset_in_seconds > 0) {
    return now + bucket.reset_in_seconds * 1000;
  }
  return null;
}

export function agySnapshot(data, now = Date.now()) {
  const effort = typeof data.model?.effort === "string" && data.model.effort.trim()
    ? data.model.effort.trim().toLowerCase() : null;
  const rawId = data.model?.id || data.model?.display_name || "";
  const rawName = data.model?.display_name || data.model?.id || "";
  let modelName = rawName;
  if (effort && modelName) {
    const match = modelName.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    if (match && match[2].trim().toLowerCase() === effort) modelName = match[1];
  }
  const model = rawId ? { id: rawId, name: modelName || rawId, provider: null } : null;

  const context = data.context_window?.used_percentage;
  const contextUnknown = data.context_window?.context_window_size === 0 && data.context_window?.current_usage == null;
  const contextPercent = !contextUnknown && typeof context === "number" && Number.isFinite(context)
    ? Math.max(0, Math.min(100, context)) : null;

  const family = quotaFamily(data.model);
  const rawSession = family ? data.quota?.[`${family}-5h`] : null;
  const rawWeekly = family ? data.quota?.[`${family}-weekly`] : null;
  const session = rawSession && !rawSession.disabled ? rawSession : null;
  const weekly = rawWeekly && !rawWeekly.disabled ? rawWeekly : null;

  return {
    cwd: data.workspace?.current_dir ?? data.cwd ?? null,
    model,
    effort,
    contextPercent,
    capabilities: { session: session != null, weekly: weekly != null, resetCredits: false },
    quota: session || weekly ? {
      ...emptyQuota(now),
      sessionLeft: fractionLeft(session?.remaining_fraction),
      sessionResetAt: bucketResetAt(session, now),
      weeklyLeft: fractionLeft(weekly?.remaining_fraction),
      weeklyResetAt: bucketResetAt(weekly, now),
    } : null,
  };
}

async function update(input) {
  await publish("agy", agySnapshot(JSON.parse(input)));
}

if (import.meta.main) {
  const input = await readInput().catch(() => "");
  const previous = process.argv[2] === "--previous"
    ? await readFile(process.argv[3], "utf8").then(JSON.parse).catch(() => null) : null;
  const [code] = await Promise.all([
    forwardStatusline(previous?.command, input),
    update(input).catch(() => {}), // Optional metadata must never break the status line.
  ]);
  process.exitCode = code;
}
