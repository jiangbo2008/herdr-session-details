import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { claudeSnapshot } from "../mods/session-details/integrations/claude.mjs";
import { agySnapshot } from "../mods/session-details/integrations/agy.mjs";
import { applyRecord, readTranscript, codexSnapshot } from "../mods/session-details/integrations/codex.mjs";
import { ownsTerminal } from "../mods/session-details/integrations/terminal.mjs";
import { liveStatus, quotaStatus } from "../mods/session-details/status.js";

const now = Date.parse("2026-10-31T12:00:00Z");
async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), "session-details-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const records = provider => [
  { type: "session_meta", payload: { id: "session-a", model_provider: provider } },
  { type: "turn_context", payload: { model: "model-a", effort: "high" } },
  { type: "response_item", payload: { content: "PRIVATE_CONVERSATION" } },
  { type: "event_msg", timestamp: "2026-10-31T12:00:00Z", payload: { type: "token_count", info: {
    total_token_usage: { total_tokens: 900000 }, last_token_usage: { total_tokens: 40000 }, model_context_window: 200000,
  }, rate_limits: { primary: { used_percent: 70, window_minutes: 10080, resets_at: now / 1000 + 3600 },
    secondary: { used_percent: 20, window_minutes: 300, resets_at: now / 1000 + 600 } } } },
];
async function transcript(t, provider = "openai") {
  const dir = await directory(t);
  const path = join(dir, "rollout.jsonl");
  await writeFile(path, records(provider).map(record => JSON.stringify(record)).join("\n") + '\n{"partial":');
  return { dir, path };
}

test("Claude reports model, effort, context and both quotas without exporting unrelated fields", () => {
  const result = claudeSnapshot({ model: { id: "claude-sonnet", display_name: "Sonnet" }, effort: { level: "high" },
    workspace: { current_dir: "/project" }, context_window: { used_percentage: 23.5 },
    rate_limits: { seven_day: { used_percentage: 41.2, resets_at: now / 1000 + 3600 },
      five_hour: { used_percentage: 75, resets_at: "2026-10-31T13:00:00Z" } },
    prompt: "PRIVATE_CONVERSATION", session_id: "not-exported" }, now);
  assert.equal(result.model.name, "Sonnet");
  assert.equal(result.effort, "high");
  assert.equal(result.contextPercent, 23.5);
  assert.equal(result.quota.weeklyLeft, 58.8);
  assert.equal(result.quota.weeklyResetAt, now + 3600000);
  assert.equal(result.quota.sessionLeft, 25);
  assert.equal(result.quota.sessionResetAt, now + 3600000);
  assert.deepEqual(result.capabilities, { session: true, weekly: true, resetCredits: false });
  assert.ok(!JSON.stringify(result).includes("PRIVATE_CONVERSATION"));
  assert.ok(!JSON.stringify(result).includes("not-exported"));
});

test("Claude without reported limits does not pretend to have a subscription quota", () => {
  const claude = claudeSnapshot({ model: { id: "bedrock-model", display_name: "Bedrock" } });
  assert.equal(claude.model.name, "Bedrock");
  assert.equal(claude.contextPercent, null);
  assert.deepEqual(claude.capabilities, { session: false, weekly: false, resetCredits: false });
});

test("Claude distinguishes an unknown 5h allowance from an unsupported one", () => {
  const result = claudeSnapshot({ rate_limits: { five_hour: { used_percentage: "75", resets_at: "invalid" } } }, now);
  assert.deepEqual(result.capabilities, { session: true, weekly: false, resetCredits: false });
  assert.equal(result.quota.sessionLeft, null);
  assert.equal(result.quota.sessionResetAt, null);
  assert.equal(result.quota.weeklyLeft, null);
});

test("Codex uses last-turn context, not lifetime tokens, and verifies the transcript session", async t => {
  const { path } = await transcript(t);
  const result = await readTranscript(path, "session-a");
  assert.equal(result.model, "model-a");
  assert.equal(result.effort, "high");
  assert.equal(result.contextPercent, 20);
  assert.equal(result.quota.weeklyLeft, 30);
  assert.equal(result.quota.sessionLeft, 80);
  assert.equal(result.quota.sessionResetAt, now + 600000);
  assert.ok(!JSON.stringify(result).includes("PRIVATE_CONVERSATION"));
  await assert.rejects(readTranscript(path, "session-b"), /does not belong/);
  applyRecord(result, { type: "turn_context", payload: { model: "model-b" } });
  assert.equal(result.contextPercent, null);
  applyRecord(result, records("openai")[3]);
  applyRecord(result, { type: "compacted", payload: {} });
  assert.equal(result.contextPercent, null);
});

test("Codex transcript windows follow duration, including 5h-only and unknown reports", () => {
  for (const slot of ["primary", "secondary"]) {
    const state = {};
    const record = { type: "event_msg", timestamp: "2026-10-31T12:00:00Z", payload: { type: "token_count",
      rate_limits: { [slot]: { used_percent: 100, window_minutes: 300, resets_at: now / 1000 + 600 } } } };
    applyRecord(state, record);
    assert.deepEqual(state.capabilities, { session: true, weekly: false, resetCredits: false });
    assert.equal(state.quota.sessionLeft, 0);
    assert.equal(state.quota.weeklyLeft, null);
    record.payload.rate_limits[slot].used_percent = "unknown";
    applyRecord(state, record);
    assert.equal(state.quota.sessionLeft, null);
    record.payload.rate_limits[slot].window_minutes = 60;
    applyRecord(state, record);
    assert.equal(state.capabilities.session, false);
    assert.equal(state.quota, null);
  }
});

test("Codex local/API-key sessions do not fetch a ChatGPT subscription", async t => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", () => { requests++; throw new Error("Unexpected network request"); });
  for (const provider of ["ollama", "openai"]) {
    const { dir, path } = await transcript(t, provider);
    await writeFile(join(dir, "auth.json"), JSON.stringify({ auth_mode: "apikey" }));
    const result = await codexSnapshot({ session_id: "session-a", transcript_path: path, model: "model-a" }, { codexHome: dir });
    assert.equal(result.contextPercent, 20);
    assert.deepEqual(result.capabilities, { session: true, weekly: true, resetCredits: false });
    assert.equal(result.quota.sessionLeft, 80);
  }
  assert.equal(requests, 0);
});

test("event-driven CLI metadata stays bound to its process; expired limits become unknown", () => {
  const value = { version: 2, client: "claude-code", pid: 123, updatedAt: now - 3600000,
    quota: { fetchedAt: now - 3600000, sessionLeft: 80, sessionResetAt: now - 1, weeklyLeft: 30, weeklyResetAt: now - 1, resetCount: 2, firstResetExpiresAt: now - 1 } };
  const terminal = { foreground: { pid: 123 }, labels: { "herdr.session-details": JSON.stringify(value) } };
  assert.equal(liveStatus(terminal, now)?.client, "claude-code");
  assert.equal(liveStatus({ ...terminal, foreground: { pid: 456 } }, now), null);
  assert.equal(liveStatus({ ...terminal, report: { app: "pi" } }, now), null);
  assert.equal(quotaStatus(value, now).sessionLeft, null);
  assert.equal(quotaStatus(value, now).weeklyLeft, null);
  assert.equal(quotaStatus(value, now).resetCount, null);
  assert.equal(liveStatus({ ...terminal, labels: { "herdr.session-details": JSON.stringify({ ...value, client: "pi" }) } }, now), null);
});

test("native hooks cannot publish into a parent's Pi terminal", () => {
  const terminal = { state: "live", foreground: { pid: 123, argv: ["node", "/pi/cli.js"] }, status: { app: "pi" } };
  assert.equal(ownsTerminal(terminal, "claude-code"), false);
  assert.equal(ownsTerminal(terminal, "codex"), false);
  for (const [client, alias] of [["claude-code", "claude"], ["codex", "codex"]]) {
    const foreground = { pid: 123, argv: ["node", "/pi/cli.js", "--model", alias] };
    assert.equal(ownsTerminal({ ...terminal, foreground }, client), false);
    assert.equal(ownsTerminal({ ...terminal, status: null, foreground }, client), false);
  }
  assert.equal(ownsTerminal({ ...terminal, status: null, foreground: { pid: 123, argv: ["/opt/bin/claude"] } }, "claude-code"), true);
  assert.equal(ownsTerminal({ ...terminal, status: null, foreground: { pid: 123, argv: ["node", "/node_modules/@openai/codex/bin/codex.js"] } }, "codex"), true);
});

test("Claude wrapper preserves existing status-line output and stdin", async t => {
  const dir = await directory(t);
  const script = join(dir, "previous.mjs");
  await writeFile(script, 'let s=""; for await(const c of process.stdin) s+=c; process.stdout.write(JSON.parse(s).model.display_name+" ORIGINAL\\n");');
  const previous = join(dir, "previous.json");
  await writeFile(previous, JSON.stringify({ command: `"${process.execPath}" "${script}"` }));
  const input = JSON.stringify({ model: { display_name: "Sonnet" } });
  const wrapper = new URL("../mods/session-details/integrations/claude.mjs", import.meta.url).pathname;
  const result = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [wrapper, "--previous", previous], { env: { ...process.env, HC_TERMINAL_ID: "" } }, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
    child.stdin.end(input);
  });
  assert.equal(result.stdout, "Sonnet ORIGINAL\n");
  assert.equal(result.stderr, "");
});

async function hookHarness(t, app, switchedPid) {
  const dir = await directory(t);
  const state = join(dir, "terminal.json"), calls = join(dir, "calls");
  await writeFile(state, JSON.stringify({ address: "t1", state: "live", status: { app }, foreground: { pid: 123 }, labels: {} }));
  await writeFile(calls, "");
  await writeFile(join(dir, "hc"), `#!${process.execPath}
import { readFileSync, writeFileSync, appendFileSync, renameSync } from "node:fs";
const args = process.argv.slice(2), path = process.env.HC_TEST_STATE;
const terminal = JSON.parse(readFileSync(path, "utf8"));
function saveTerminal() {
  const stagedPath = path + "." + process.pid;
  writeFileSync(stagedPath, JSON.stringify(terminal));
  renameSync(stagedPath, path);
}
if (args[0] === "get") {
  if (process.env.HC_TEST_SWITCH_PID) {
    if (terminal.read) terminal.foreground.pid = Number(process.env.HC_TEST_SWITCH_PID);
    terminal.read = true;
    saveTerminal();
  }
  process.stdout.write(JSON.stringify(terminal));
} else if (args[0] === "label") {
  const entry = args[2], separator = entry.indexOf("=");
  terminal.labels[entry.slice(0, separator)] = entry.slice(separator + 1);
  saveTerminal();
} else process.exit(1);
appendFileSync(process.env.HC_TEST_CALLS, args[0] + "\\n");
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, HC_TERMINAL_ID: "t1",
    HC_TEST_STATE: state, HC_TEST_CALLS: calls, HC_TEST_SWITCH_PID: switchedPid ? String(switchedPid) : "" };
  return { state, calls, env, async run(adapter, input, options = {}) {
    const path = new URL(`../mods/session-details/integrations/${adapter}.mjs`, import.meta.url).pathname;
    await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [path], { ...options, env: { ...env, ...options.env } }, (error, stdout, stderr) => {
        if (error) return reject(error);
        try { assert.equal(stdout, ""); assert.equal(stderr, ""); resolve(); } catch (error) { reject(error); }
      });
      child.stdin.end(JSON.stringify(input));
    });
  } };
}

test("Claude reads once per tick and only labels changed snapshots, not timestamp changes", async t => {
  const hook = await hookHarness(t, "claude");
  const input = { model: { id: "sonnet" }, rate_limits: { five_hour: { used_percentage: 75 } } };
  await hook.run("claude", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\n");
  const first = JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"];
  await hook.run("claude", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\nget\n");
  assert.equal(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"], first);
  input.rate_limits.five_hour.used_percentage = 80;
  await hook.run("claude", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\nget\nget\nlabel\n");
  const terminal = JSON.parse(await readFile(hook.state, "utf8"));
  assert.equal(JSON.parse(terminal.labels["herdr.session-details"]).quota.sessionLeft, 20);
  terminal.foreground.pid = 456;
  await writeFile(hook.state, JSON.stringify(terminal));
  await hook.run("claude", input);
  assert.equal(JSON.parse(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"]).pid, 456);
});

test("Codex publishes only if the process still owns its session metadata", async t => {
  const { path } = await transcript(t, "ollama");
  for (const switchedPid of [undefined, 456]) {
    const hook = await hookHarness(t, "codex", switchedPid);
    await hook.run("codex", { session_id: "session-a", transcript_path: path, model: "model-a" });
    assert.equal(await readFile(hook.calls, "utf8"), switchedPid ? "get\nget\n" : "get\nget\nlabel\n");
    const labels = JSON.parse(await readFile(hook.state, "utf8")).labels;
    if (switchedPid) assert.deepEqual(labels, {});
    else assert.equal(JSON.parse(labels["herdr.session-details"]).pid, 123);
  }
});

test("Codex hooks return before a stalled quota lookup and the panel shows its eventual result", async t => {
  const usage = Promise.withResolvers();
  const server = createServer(async (request, response) => {
    if (request.url === "/usage") await usage.promise;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(request.url === "/usage" ? {
      rate_limit: { primary_window: { limit_window_seconds: 18000, used_percent: 25 } },
    } : { credits: [] }));
  });
  const sockets = new Set();
  let connections = 0;
  server.on("connection", socket => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  // Hold TLS connections open without a handshake. HTTP serves the recovery response.
  server.on("clientError", (_error, socket) => socket.pause());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });

  const dir = await directory(t);
  const path = join(dir, "rollout.jsonl");
  const entries = records("openai");
  const limits = entries[3].payload.rate_limits;
  delete entries[3].payload.rate_limits;
  const writeTranscript = () => writeFile(path, entries.map(record => JSON.stringify(record)).join("\n") + "\n");
  await writeTranscript();
  await writeFile(join(dir, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {
    access_token: "test-token", account_id: "test-account",
  } }));
  const hook = await hookHarness(t, "codex");
  const port = server.address().port;
  const preload = `const request = globalThis.fetch;
    globalThis.fetch = (url, options) => request(
      process.env.TEST_QUOTA_ORIGIN + new URL(url).pathname.split('/').pop(), options);`;
  const env = { CODEX_HOME: dir, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(preload)}` };
  const input = { session_id: "session-a", transcript_path: path, model: "model-a" };
  const statusLabel = "herdr.session-details";
  const readTerminal = async () => JSON.parse(await readFile(hook.state, "utf8"));
  const run = (protocol, event) => hook.run("codex", { ...input, hook_event_name: event }, {
    env: { ...env, TEST_QUOTA_ORIGIN: `${protocol}://127.0.0.1:${port}/` }, timeout: 4000,
  });
  async function waitForQuota(predicate) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const quota = liveStatus(await readTerminal())?.quota;
      if (await predicate(quota)) return quota;
      await delay(50);
    }
    assert.fail("The background worker did not publish quota");
  }

  await run("https", "UserPromptSubmit");
  const pending = liveStatus(await readTerminal());
  assert.equal(pending.contextPercent, 20);
  assert.equal(pending.quota, null);
  for (const event of ["SessionStart", "Stop", "PostCompact"]) await run("https", event);
  // Four hook snapshots and one completed background write.
  const failed = await waitForQuota(async () => (await readFile(hook.calls, "utf8")).match(/^label$/gm)?.length === 5);
  assert.equal(failed, null);
  assert.equal(connections, 2);

  // A turn can supply usable limits even while the subscription endpoint is unavailable.
  const reportedAt = Date.now();
  entries[3].timestamp = new Date(reportedAt).toISOString();
  for (const window of Object.values(limits)) window.resets_at = reportedAt / 1000 + 3600;
  entries[3].payload.rate_limits = limits;
  await writeTranscript();
  await run("https", "Stop");
  const fallback = quotaStatus(liveStatus(await readTerminal()));
  assert.equal(fallback.sessionLeft, 80);
  assert.equal(fallback.weeklyLeft, 30);
  assert.equal(fallback.fetchedAt, reportedAt);
  assert.equal(fallback.resetCount, null);

  const terminal = await readTerminal();
  const snapshot = JSON.parse(terminal.labels[statusLabel]);
  snapshot.quotaRequestedAt -= 60000;
  terminal.labels[statusLabel] = JSON.stringify(snapshot);
  await writeFile(hook.state, JSON.stringify(terminal));
  await run("http", "UserPromptSubmit");

  // A result from a previous session can arrive while this session's request is running.
  const refreshing = await readTerminal();
  refreshing.labels["herdr.codex-quota"] = JSON.stringify({ pid: 123, sessionId: "previous-session", quota: { sessionLeft: 12 } });
  await writeFile(hook.state, JSON.stringify(refreshing));
  assert.equal(liveStatus(refreshing).quota.sessionLeft, 80);
  usage.resolve();
  await waitForQuota(quota => quota?.sessionLeft === 75);
});

test("AGY status line returns before the adapter starts, keeps the previous command's output, and still publishes", async t => {
  const hook = await hookHarness(t, "antigravity");
  const dir = await directory(t);
  // AGY waits for the command's stdout and stderr to close, as execFile does, and kills it at its deadline.
  const slowNode = join(dir, "slow-node");
  await writeFile(slowNode, `#!/bin/sh\nsleep 2\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const previous = join(dir, "previous.mjs");
  await writeFile(previous, 'let s=""; for await(const c of process.stdin) s+=c; process.stdout.write(JSON.stringify(s));');
  const statusLine = new URL("../mods/session-details/integrations/agy.sh", import.meta.url).pathname;
  const input = `${JSON.stringify({ model: { id: "gemini-3-pro", display_name: "Neon" }, context_window: { used_percentage: 4 } })}\n\n`;
  const runStatusLine = (...args) => new Promise((resolve, reject) => {
    const started = Date.now();
    const child = execFile("sh", [statusLine, slowNode, ...args], { env: { ...hook.env, TMPDIR: dir } }, (error, stdout, stderr) =>
      error ? reject(error) : resolve({ stdout, stderr, elapsed: Date.now() - started }));
    child.stdin.end(input);
  });

  const quiet = await runStatusLine();
  assert.deepEqual({ stdout: quiet.stdout, stderr: quiet.stderr }, { stdout: "", stderr: "" });
  assert.ok(quiet.elapsed < 2000, `status line waited ${quiet.elapsed} ms for the adapter`);
  const forwarded = await runStatusLine(`"${process.execPath}" "${previous}"`);
  assert.equal(forwarded.stdout, JSON.stringify(input));
  assert.ok(forwarded.elapsed < 2000, `status line waited ${forwarded.elapsed} ms for the adapter`);

  const deadline = Date.now() + 15000;
  while (!(await readFile(hook.calls, "utf8")).includes("label") && Date.now() < deadline) await delay(50);
  const label = JSON.parse(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"]);
  assert.equal(label.model.name, "Neon");
  assert.equal(label.contextPercent, 4);
});

test("AGY publishes only the last of status-line calls that arrive within two seconds", async t => {
  const hook = await hookHarness(t, "antigravity");
  const dir = await directory(t);
  const statusLine = new URL("../mods/session-details/integrations/agy.sh", import.meta.url).pathname;
  for (const used_percentage of [10, 11, 12]) {
    await new Promise((resolve, reject) => {
      const child = execFile("sh", [statusLine, process.execPath], { env: { ...hook.env, TMPDIR: dir } }, error => error ? reject(error) : resolve());
      child.stdin.end(JSON.stringify({ model: { id: "gemini-3-pro" }, context_window: { used_percentage } }));
    });
  }
  const deadline = Date.now() + 15000;
  while (!(await readFile(hook.calls, "utf8")).includes("label") && Date.now() < deadline) await delay(50);
  await delay(2500);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\n");
  assert.equal(JSON.parse(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"]).contextPercent, 12);
});

test("Claude's final ownership read rejects an unrelated foreground client", async t => {
  const hook = await hookHarness(t, "pi");
  await hook.run("claude", { model: { id: "sonnet" } });
  assert.equal(await readFile(hook.calls, "utf8"), "get\n");
  assert.deepEqual(JSON.parse(await readFile(hook.state, "utf8")).labels, {});
});

test("AGY maps Gemini, Orchestrator and 3P models to the matching quota bucket and hides private fields", () => {
  const gemini = agySnapshot({
    model: { id: "Gemini 4 Neon (XHigh)", display_name: "Gemini 4 Neon (XHigh)", effort: "xhigh" },
    workspace: { current_dir: "/repo" },
    context_window: { context_window_size: 1048576, used_percentage: 14.25, current_usage: { input_tokens: 10 } },
    quota: {
      "gemini-5h": { remaining_fraction: 0.85, reset_time: "2026-10-31T15:00:00Z", reset_in_seconds: 10800 },
      "gemini-weekly": { remaining_fraction: 0.9, reset_time: "2026-11-05T06:00:00Z" },
      "3p-5h": { remaining_fraction: 0.2, reset_time: "2026-10-31T14:00:00Z" },
      "3p-weekly": { remaining_fraction: 0.3, reset_time: "2026-11-04T06:00:00Z" },
    },
    email: "user@example.com",
    conversation_id: "conv-123",
    transcript_path: "/tmp/PRIVATE_CONVERSATION.jsonl",
  }, now);
  assert.deepEqual(gemini.model, { id: "Gemini 4 Neon (XHigh)", name: "Gemini 4 Neon", provider: null });
  assert.equal(gemini.effort, "xhigh");
  assert.equal(gemini.contextPercent, 14.25);
  assert.deepEqual(gemini.capabilities, { session: true, weekly: true, resetCredits: false });
  assert.equal(gemini.quota.sessionLeft, 85);
  assert.equal(gemini.quota.sessionResetAt, Date.parse("2026-10-31T15:00:00Z"));
  assert.equal(gemini.quota.weeklyLeft, 90);
  assert.ok(!JSON.stringify(gemini).includes("user@example.com"));
  assert.ok(!JSON.stringify(gemini).includes("conv-123"));
  assert.ok(!JSON.stringify(gemini).includes("PRIVATE_CONVERSATION"));

  const orchestrator = agySnapshot({
    model: { id: "Orchestrator (Neon)", display_name: "Orchestrator (Neon)" },
    context_window: { context_window_size: 0, used_percentage: 0, current_usage: null },
    quota: {
      "gemini-5h": { remaining_fraction: 0.99, reset_time: "2026-10-31T16:00:00Z" },
      "gemini-weekly": { remaining_fraction: 0.91, reset_time: "2026-11-05T06:00:00Z" },
      "3p-5h": { remaining_fraction: 0.1, reset_time: "1970-01-01T00:00:00Z" },
    },
  }, now);
  assert.deepEqual(orchestrator.model, { id: "Orchestrator (Neon)", name: "Orchestrator (Neon)", provider: null });
  assert.equal(orchestrator.effort, null);
  assert.equal(orchestrator.contextPercent, null);
  assert.equal(orchestrator.quota.sessionLeft, 99);
  assert.equal(orchestrator.quota.weeklyLeft, 91);

  const thirdParty = agySnapshot({
    model: { id: "Claude Opus 5.5 (High)", display_name: "Claude Opus 5.5 (High)", effort: "high" },
    context_window: { context_window_size: 1000000, used_percentage: 0, current_usage: null },
    quota: {
      "gemini-5h": { remaining_fraction: 0.5, reset_time: "2026-10-31T16:00:00Z" },
      "3p-5h": { remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z", reset_in_seconds: 0 },
      "3p-weekly": { reset_time: "2026-10-31T18:00:00Z" },
    },
  }, now);
  assert.deepEqual(thirdParty.model, { id: "Claude Opus 5.5 (High)", name: "Claude Opus 5.5", provider: null });
  assert.equal(thirdParty.contextPercent, 0);
  assert.equal(thirdParty.quota.sessionLeft, 100);
  assert.equal(thirdParty.quota.sessionResetAt, null);
  assert.equal(thirdParty.quota.weeklyLeft, 0);
  assert.equal(thirdParty.quota.weeklyResetAt, Date.parse("2026-10-31T18:00:00Z"));

  const disabledOrUnknown = agySnapshot({
    model: { id: "claude-sonnet-5-5-medium", display_name: "Claude Sonnet 5.5 (Medium)", effort: "medium" },
    quota: {
      "3p-5h": { disabled: true, remaining_fraction: 0.5 },
      "3p-weekly": { remaining_amount: 12, reset_time: "2026-10-31T18:00:00Z" },
    },
  }, now);
  assert.deepEqual(disabledOrUnknown.capabilities, { session: false, weekly: true, resetCredits: false });
  assert.equal(disabledOrUnknown.quota.sessionLeft, null);
  assert.equal(disabledOrUnknown.quota.weeklyLeft, null);
  assert.equal(agySnapshot({ model: { id: "claude-sonnet-5-5-medium" }, quota: { "3p-weekly": { remaining_fraction: "invalid" } } }, now).quota.weeklyLeft, null);

  const noModel = agySnapshot({ quota: { "3p-5h": { remaining_fraction: 0.5 } } }, now);
  assert.deepEqual(noModel.capabilities, { session: false, weekly: false, resetCredits: false });
  assert.equal(noModel.quota, null);

  const idOnlyOrch = agySnapshot({
    model: { id: "Orchestrator (Neon)" },
    quota: { "gemini-5h": { remaining_fraction: 0.75, reset_time: "2026-10-31T16:00:00Z" } },
  }, now);
  assert.equal(idOnlyOrch.quota.sessionLeft, 75);
});

test("AGY terminal ownership, status validation and dedup", async t => {
  assert.equal(ownsTerminal({ state: "live", status: { app: "antigravity" }, foreground: { pid: 123 } }, "agy"), true);
  assert.equal(ownsTerminal({ state: "live", status: null, foreground: { pid: 123, argv: ["/usr/local/bin/agy"] } }, "agy"), true);
  assert.equal(ownsTerminal({ state: "live", status: { app: "pi" }, foreground: { pid: 123, argv: ["node", "/pi/cli.js", "--model", "agy"] } }, "agy"), false);
  assert.equal(ownsTerminal({ state: "live", status: null, foreground: { pid: 123, argv: ["node", "/pi/cli.js", "--model", "agy"] } }, "agy"), false);

  const agyPayload = {
    version: 2,
    client: "agy",
    pid: 123,
    updatedAt: now - 3600000,
    quota: { fetchedAt: now - 3600000, sessionLeft: 100, sessionResetAt: null, weeklyLeft: 90, weeklyResetAt: now + 3600000 },
  };
  const terminal = { status: { app: "antigravity" }, foreground: { pid: 123 }, labels: { "herdr.session-details": JSON.stringify(agyPayload) } };
  assert.equal(liveStatus(terminal, now)?.client, "agy");
  assert.equal(quotaStatus(agyPayload, now).sessionLeft, 100);
  assert.equal(quotaStatus(agyPayload, now).weeklyLeft, 90);
  assert.equal(liveStatus({ ...terminal, status: { app: "claude" } }, now), null);

  const hook = await hookHarness(t, "antigravity");
  const input = {
    model: { id: "Orchestrator (Neon)", display_name: "Orchestrator (Neon)" },
    context_window: { context_window_size: 1048576, used_percentage: 2.5 },
    quota: {
      "gemini-5h": { remaining_fraction: 0.95, reset_time: "2026-10-31T15:00:00Z", reset_in_seconds: 10800 },
      "gemini-weekly": { remaining_fraction: 0.9, reset_time: "2026-11-05T06:00:00Z", reset_in_seconds: 400000 },
    },
  };
  await hook.run("agy", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\n");
  const first = JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"];
  // Ticking reset_in_seconds alone must not rewrite the label when reset_time is unchanged.
  input.quota["gemini-5h"].reset_in_seconds = 10795;
  await hook.run("agy", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\nget\n");
  assert.equal(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"], first);

  input.context_window.used_percentage = 3.0;
  await hook.run("agy", input);
  assert.equal(await readFile(hook.calls, "utf8"), "get\nlabel\nget\nget\nlabel\n");
  assert.equal(JSON.parse(JSON.parse(await readFile(hook.state, "utf8")).labels["herdr.session-details"]).contextPercent, 3);

  const rejected = await hookHarness(t, "pi");
  await rejected.run("agy", input);
  assert.equal(await readFile(rejected.calls, "utf8"), "get\n");
  assert.deepEqual(JSON.parse(await readFile(rejected.state, "utf8")).labels, {});
});
