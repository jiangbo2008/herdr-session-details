import { execFile, spawn } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";

const exec = promisify(execFile);
export const LABEL = "herdr.session-details";

const CLIENTS = {
  "claude-code": {
    apps: ["claude", "claude-code"],
    pattern: /(?:^|[/\\])claude(?:\.exe)?$|[/\\]@anthropic-ai[/\\]claude-code[/\\]/,
  },
  codex: {
    apps: ["codex"],
    pattern: /(?:^|[/\\])codex(?:\.exe|\.js)?$/,
  },
  agy: {
    apps: ["antigravity", "agy"],
    pattern: /(?:^|[/\\])(?:agy|antigravity)(?:\.exe)?$/,
  },
};

export async function readInput() {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (Buffer.byteLength(input) > 2 * 1024 * 1024) throw new Error("Hook input too large");
  }
  return input;
}

export async function forwardStatusline(command, input) {
  if (!command) return 0;
  return new Promise(resolve => {
    const child = spawn(command, { shell: true, stdio: ["pipe", "inherit", "inherit"] });
    child.stdin.on("error", () => {});
    child.on("error", () => resolve(1));
    child.on("exit", code => resolve(code ?? 1));
    child.stdin.end(input);
  });
}

export function ownsTerminal(terminal, client) {
  const entry = CLIENTS[client];
  if (!entry) return false;
  return terminal?.state === "live" && Number.isInteger(terminal.foreground?.pid)
    && (terminal.status?.app ? entry.apps.includes(terminal.status.app)
      : terminal.foreground.argv?.slice(0, 2).some(arg => entry.pattern.test(arg)));
}

export async function getTerminal(client) {
  const address = process.env.HC_TERMINAL_ID;
  if (!address) return null;
  const { stdout } = await exec("hc", ["get", address, "--json"], { timeout: 2000, maxBuffer: 256 * 1024 });
  const terminal = JSON.parse(stdout);
  return ownsTerminal(terminal, client) ? terminal : null;
}

export function previousStatus(terminal, client) {
  try {
    const value = JSON.parse(terminal.labels?.[LABEL]);
    return value?.version === 2 && value.client === client && value.pid === terminal.foreground.pid ? value : null;
  } catch { return null; }
}

export async function writeLabels(terminal, labels) {
  const entries = Object.entries(labels).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  await exec("hc", ["label", terminal.address, ...entries], { timeout: 2000 });
}

export async function publish(client, snapshot, expectedPid, labels = {}) {
  // Claude/AGY build synchronously before this read; Codex passes its pre-I/O pid to reject process switches.
  const current = await getTerminal(client);
  if (!current || (expectedPid !== undefined && current.foreground.pid !== expectedPid)) return;
  const value = { ...snapshot, version: 2, client, pid: current.foreground.pid, updatedAt: Date.now() };
  const previous = previousStatus(current, client);
  if (["claude-code", "agy"].includes(client) && previous) {
    // Identical event-driven reports keep their timestamps; they don't need a heartbeat.
    const comparable = { ...value, updatedAt: previous.updatedAt };
    if (comparable.quota && previous.quota) comparable.quota = { ...comparable.quota, fetchedAt: previous.quota.fetchedAt };
    if (isDeepStrictEqual(comparable, previous)) return;
  }
  await writeLabels(current, { [LABEL]: value, ...labels });
  return true;
}
