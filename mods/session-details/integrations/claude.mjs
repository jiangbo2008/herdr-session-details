import { readFile } from "node:fs/promises";
import { emptyQuota, remaining, timestamp } from "./usage.mjs";
import { forwardStatusline, readInput, publish } from "./terminal.mjs";

export { forwardStatusline };

export function claudeSnapshot(data, now = Date.now()) {
  const session = data.rate_limits?.five_hour;
  const weekly = data.rate_limits?.seven_day;
  const context = data.context_window?.used_percentage;
  return {
    cwd: data.workspace?.current_dir ?? data.cwd ?? null,
    model: data.model?.id ? { id: data.model.id, name: data.model.display_name || data.model.id, provider: null } : null,
    effort: typeof data.effort?.level === "string" ? data.effort.level : null,
    contextPercent: typeof context === "number" && Number.isFinite(context) ? Math.max(0, Math.min(100, context)) : null,
    capabilities: { session: session != null, weekly: weekly != null, resetCredits: false },
    quota: session || weekly ? {
      ...emptyQuota(now), sessionLeft: remaining(session?.used_percentage), sessionResetAt: timestamp(session?.resets_at),
      weeklyLeft: remaining(weekly?.used_percentage), weeklyResetAt: timestamp(weekly?.resets_at),
    } : null,
  };
}

async function update(input) {
  await publish("claude-code", claudeSnapshot(JSON.parse(input)));
}

if (import.meta.main) {
  const input = await readInput().catch(() => "");
  const previous = process.argv[2] === "--previous"
    ? await readFile(process.argv[3], "utf8").then(JSON.parse).catch(() => null) : null;
  const command = previous?.command;
  const [code] = await Promise.all([
    forwardStatusline(command, input),
    update(input).catch(() => {}), // Optional metadata must never break the existing status line.
  ]);
  process.exitCode = code;
}
