const APP_NAMES = {
  pi: ["pi"],
  "claude-code": ["claude-code", "claude"],
  codex: ["codex"],
  agy: ["agy", "antigravity"],
};

const PROGRAM_KEYS = {
  pi: "pi",
  "claude-code": "claude",
  claude: "claude",
  codex: "codex",
  agy: "antigravity",
  antigravity: "antigravity",
};

export const CTX_WARN = 85;
export const QUOTA_WARN = 15;
export const AI_PROGRAM_KEYS = ["pi", "claude", "codex", "antigravity"];

function codexQuota(terminal, status) {
  try {
    const value = JSON.parse(terminal.labels?.["herdr.codex-quota"]);
    if (value.pid === status.pid && value.sessionId === status.sessionId) return value.quota ?? status.quota;
  } catch {}
  return status.quota;
}

export function liveStatus(terminal, now = Date.now()) {
  try {
    const value = JSON.parse(terminal?.labels?.["herdr.session-details"] ?? terminal?.labels?.["pi.live-status"] ?? "null");
    const client = value?.version === 1 ? "pi" : value?.client;
    if (![1, 2].includes(value?.version) || !Object.hasOwn(APP_NAMES, client)
      || !Number.isInteger(value.pid) || !Number.isFinite(value.updatedAt)
      || (client === "pi" && now - value.updatedAt > 75000) || value.updatedAt > now + 30000
      || terminal?.foreground?.pid !== value.pid || terminal?.state === "finished") return null;
    const app = terminal?.report?.app ?? terminal?.status?.app;
    if (app && !APP_NAMES[client].includes(app)) return null;
    if (client === "codex" && value.capabilities?.resetCredits) {
      return { ...value, quota: codexQuota(terminal, value) };
    }
    return value;
  } catch { return null; }
}

export function percent(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value)) : null;
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function shortDate(time, now = Date.now()) {
  if (!Number.isFinite(time)) return "—";
  const date = new Date(time);
  const year = date.getFullYear() === new Date(now).getFullYear() ? "" : `, ${date.getFullYear()}`;
  return `${months[date.getMonth()]} ${date.getDate()}${year}`;
}

export function dateTime(time) {
  if (!Number.isFinite(time)) return "—";
  const date = new Date(time);
  const pad = n => String(n).padStart(2, "0");
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} at ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function resetSummary(quota, now = Date.now()) {
  const count = quota?.resetCount;
  if (!Number.isInteger(count) || count < 0) return { label: "resets unavailable", expiry: "", detail: "reset credits are unavailable" };
  const label = `${count} reset${count === 1 ? "" : "s"} available`;
  const expires = count > 0 && Number.isFinite(quota.firstResetExpiresAt);
  return {
    label,
    expiry: expires ? `expires ${shortDate(quota.firstResetExpiresAt, now)}` : count > 0 ? "no expiry" : "",
    detail: expires ? `first reset expires ${dateTime(quota.firstResetExpiresAt)} (local time)` : label,
  };
}

export function capabilities(status) {
  if (status?.version === 2) return status.capabilities ?? {};
  return {
    weekly: ["openai-codex", "anthropic"].includes(status?.model?.provider),
    resetCredits: status?.model?.provider === "openai-codex",
  };
}

export function quotaStatus(status, now = Date.now()) {
  const quota = status?.quota;
  const eventDriven = status?.version === 2 && ["claude-code", "codex", "agy"].includes(status.client);
  if (!quota || !Number.isFinite(quota.fetchedAt) || quota.fetchedAt > now + 30000
    || (!eventDriven && now - quota.fetchedAt >= 120000)) return null;
  return {
    ...quota,
    sessionLeft: quota.sessionResetAt != null && quota.sessionResetAt <= now ? null : quota.sessionLeft,
    weeklyLeft: quota.weeklyResetAt != null && quota.weeklyResetAt <= now ? null : quota.weeklyLeft,
    resetCount: quota.firstResetExpiresAt != null && quota.firstResetExpiresAt <= now ? null : quota.resetCount,
  };
}

export function unconnectedClient(terminal, program) {
  if (!terminal || terminal.state === "finished") return null;
  const rawApp = terminal.report?.app ?? terminal.status?.app;
  if (rawApp) return PROGRAM_KEYS[rawApp] ?? null;
  return PROGRAM_KEYS[program?.key] ?? null;
}

export function clientKey(key) {
  return PROGRAM_KEYS[key] ?? key ?? null;
}

export function resetLabel(time, now = Date.now()) {
  if (!Number.isFinite(time) || time <= now) return "";
  if (time - now < 24 * 3600 * 1000) {
    const date = new Date(time);
    const pad = n => String(n).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  return shortDate(time, now);
}

export function resetCountdown(time, now = Date.now()) {
  if (!Number.isFinite(time) || time <= now) return "";
  const ms = time - now;
  const hour = 3600 * 1000;
  const day = 24 * hour;
  if (ms >= day) return `${Math.round(ms / day)}d`;
  if (ms >= hour) return `${Math.floor(ms / hour)}h`;
  return `${Math.max(1, Math.floor(ms / 60000))}m`;
}

export function estimateLeftWidth({ machine = "This computer", branch = "", agentCount = 0, needsCount = 0 } = {}) {
  const machineShown = String(machine).slice(0, 24);
  const branchShown = String(branch).slice(0, 24);
  const agentsText = `${agentCount} ${agentCount === 1 ? "agent" : "agents"}`;
  const needsText = needsCount > 0 ? `· ${needsCount} ${needsCount === 1 ? "needs" : "need"} you` : "";
  return 14
    + 19 + machineShown.length * 5.8
    + (branchShown ? 35 + branchShown.length * 5.8 : 0)
    + 28 + agentsText.length * 5.8
    + (needsText ? 6 + needsText.length * 5.8 : 0);
}

export function footerTier(barWidth, leftWidth) {
  const avail = barWidth - leftWidth - 135;
  if (avail >= 440) return "full";
  if (avail >= 340) return "compact";
  if (avail >= 180) return "metrics";
  const compactAvail = barWidth - leftWidth - 60;
  return compactAvail >= 105 ? "minimal" : "none";
}

export function lowestQuotaKey(quota, supported) {
  const hasSession = Boolean(supported?.session);
  const hasWeekly = Boolean(supported?.weekly);
  if (!hasSession && !hasWeekly) return null;
  if (!hasSession) return "weekly";
  if (!hasWeekly) return "session";
  const s = percent(quota?.sessionLeft);
  const w = percent(quota?.weeklyLeft);
  if (s !== null && w !== null) return s <= w ? "session" : "weekly";
  if (s !== null) return "session";
  if (w !== null) return "weekly";
  return "session";
}
