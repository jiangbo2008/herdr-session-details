import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import {
  liveStatus, percent, dateTime, shortDate, quotaStatus, resetSummary, capabilities,
  unconnectedClient, clientKey, resetLabel, resetCountdown, estimateLeftWidth, footerTier, lowestQuotaKey,
} from "../mods/session-details/status.js";

const now = new Date(2026, 9, 31, 12).getTime();
const snapshot = { version: 1, pid: 123, updatedAt: now, model: { name: "Test" } };
const terminal = { foreground: { pid: 123 }, labels: { "pi.live-status": JSON.stringify(snapshot) } };

test("metadata belongs to the live foreground process and expires", () => {
  assert.deepEqual(liveStatus(terminal, now), snapshot);
  assert.equal(liveStatus({ ...terminal, foreground: { pid: 456 } }, now), null);
  assert.equal(liveStatus(terminal, now + 76000), null);
  assert.equal(liveStatus(terminal, now - 31000), null);
  assert.equal(liveStatus({ labels: { "pi.live-status": "broken" } }, now), null);
  assert.equal(liveStatus(null, now), null);
  assert.equal(liveStatus({ labels: { "pi.live-status": JSON.stringify({ version: 1, updatedAt: now }) } }, now), null);
});

test("unknown percentages are not displayed as zero; old quotas are hidden", () => {
  assert.equal(percent(null), null);
  assert.equal(percent(undefined), null);
  assert.equal(percent(NaN), null);
  assert.equal(percent(0), 0);
  assert.equal(percent(101), 100);
  assert.equal(quotaStatus({ quota: { fetchedAt: now - 121000 } }, now), null);
  assert.equal(quotaStatus({ quota: { fetchedAt: now, weeklyLeft: 31 } }, now).weeklyLeft, 31);
});

test("5h expiry is independent of weekly quota and old labels remain compatible", () => {
  const quota = { fetchedAt: now, sessionLeft: 25, sessionResetAt: now, weeklyLeft: 80, weeklyResetAt: now + 3600000 };
  assert.equal(quotaStatus({ quota }, now).sessionLeft, null);
  assert.equal(quotaStatus({ quota }, now).weeklyLeft, 80);
  assert.equal(quotaStatus({ quota }, now - 1).sessionLeft, 25);
  assert.equal(capabilities({ version: 2, capabilities: { weekly: true } }).session, undefined);
  assert.equal(capabilities(snapshot).session, undefined);
});

test("compact dates are lowercase English; tooltips retain the exact local time and year", () => {
  const time = new Date(2026, 10, 7, 0, 18).getTime();
  assert.equal(shortDate(time, now), "nov 7");
  assert.equal(dateTime(time), "nov 7, 2026 at 00:18");
  assert.equal(shortDate(new Date(2027, 0, 2).getTime(), now), "jan 2, 2027");
  assert.equal(dateTime(null), "—");
  assert.equal(shortDate(null, now), "—");
});

test("reset summary distinguishes unavailable, zero, expiring and non-expiring credits", () => {
  const time = new Date(2026, 10, 7, 0, 18).getTime();
  assert.deepEqual(resetSummary({ resetCount: 1, firstResetExpiresAt: time }, now), {
    label: "1 reset available", expiry: "expires nov 7",
    detail: "first reset expires nov 7, 2026 at 00:18 (local time)",
  });
  assert.equal(resetSummary(null, now).label, "resets unavailable");
  assert.equal(resetSummary({ resetCount: 0, firstResetExpiresAt: time }, now).expiry, "");
  assert.equal(resetSummary({ resetCount: 0 }, now).label, "0 resets available");
  assert.equal(resetSummary({ resetCount: 2, firstResetExpiresAt: null }, now).expiry, "no expiry");
  assert.equal(resetSummary({ resetCount: 2 }, now).label, "2 resets available");
});

test("panel renders supported 5h values, hides old/unsupported fields and keeps the footer", async () => {
  function element() {
    const node = { styles: {}, children: [] };
    const builder = new Proxy(node, { get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "when") return args[0] ? args[1](builder) : builder;
        if (key === "child") node.children.push(args[0]);
        else node.styles[key] = args;
        return builder;
      };
    } });
    return builder;
  }
  let value, app, program, terminalState, footer = false, space = null, agentList = [], keyList = [];
  const dependencies = {
    "gpui-kit": { View: class {}, div: element, svg: element, image: element },
    "gpui-base": { h_flex: element, v_flex: element },
    "./status.js": {
      CTX_WARN: 85, QUOTA_WARN: 15, liveStatus, percent, dateTime, quotaStatus, resetSummary, capabilities,
      unconnectedClient, clientKey, resetLabel, resetCountdown, estimateLeftWidth, footerTier, lowestQuotaKey,
    },
    herdr: { focused: () => ({ terminal: "t1" }), panes: () => [], spaces: () => (space ? [space] : []),
      agents: () => agentList, keys: () => keyList,
      terminals: () => [{ address: "t1", ...(app ? { status: { app } } : {}), program, foreground: { pid: 123 }, ...(terminalState ? { state: terminalState } : {}), labels: { "herdr.session-details": JSON.stringify(value) } }],
      props: () => ({ footer }), theme: () => ({ border: "#d", dim: "#9", muted: "#6", blocked: "#c" }), settings: () => ({}), shared: () => null, window: () => ({ platform: "macos" }), run() {} },
  };
  const mod = new vm.SourceTextModule(await readFile(new URL("../mods/session-details/main.js", import.meta.url), "utf8"));
  await mod.link(name => new vm.SyntheticModule(Object.keys(dependencies[name]), function () {
    for (const [key, item] of Object.entries(dependencies[name])) this.setExport(key, item);
  }));
  await mod.evaluate();
  const view = new mod.namespace.default();
  let timerRegistered = false;
  view.init({}, { timer: { every() { timerRegistered = true; } } });
  assert.equal(timerRegistered, true);
  const nodes = node => typeof node === "object" ? [node, ...node.children.flatMap(nodes)] : [];
  const text = node => typeof node === "string" ? [node] : node.children.flatMap(text);
  for (const [supported, left, expired, expected] of [[true, 25, false, "25%"], [true, null, false, "—"], [true, 0, false, "0%"], [true, 25, true, "—"], [false, 25, false, null], [undefined, 25, false, null]]) {
    value = { version: 2, client: "claude-code", pid: 123, updatedAt: Date.now(),
      capabilities: { weekly: true, ...(supported === undefined ? {} : { session: supported }) },
      quota: { fetchedAt: Date.now(), sessionLeft: left, sessionResetAt: expired ? 1 : Date.now() + 3600000, weeklyLeft: 80 } };
    const rendered = view.render();
    const metric = nodes(rendered).find(node => node.styles.tooltip?.[0]?.startsWith("5h remaining:"));
    if (expected === null) assert.equal(metric, undefined);
    else {
      assert.deepEqual(text(metric), ["5h\nremaining", expected]);
      assert.deepEqual(metric.children[0].styles.line_height, ["14px"], "GPUI treats bare line heights as multipliers, not pixels");
      assert.equal(metric.styles.accessibility_label[0], metric.styles.tooltip[0]);
    }
    assert.ok(text(rendered).includes("80%"), "weekly allowance stays visible, including old v2 labels");
  }
  app = "antigravity";
  value = { version: 2, client: "agy", pid: 123, updatedAt: Date.now(),
    model: { id: "Orchestrator (Neon)", name: "Orchestrator (Neon)" }, contextPercent: 12.4,
    capabilities: { session: true, weekly: true },
    quota: { fetchedAt: Date.now(), sessionLeft: 99, sessionResetAt: Date.now() + 3600000, weeklyLeft: 90 } };
  const agyRendered = view.render();
  assert.ok(text(agyRendered).includes("orchestrator (neon)"));
  assert.ok(text(agyRendered).includes("12%"));
  assert.ok(text(agyRendered).includes("99%"));
  value = null;
  program = { key: "antigravity", name: "Antigravity" };
  assert.ok(text(view.render()).includes("connect the antigravity status line."));

  // Footer mode shares workspace-status left group, inline session metrics, alerts, and narrow tiers.
  app = undefined;
  program = undefined;
  footer = true;
  let footerTimer = false;
  const footerView = new mod.namespace.default();
  footerView.init({}, { timer: { every() { footerTimer = true; } } });
  assert.equal(footerTimer, true, "footer mode also keeps the 15s refresh timer active");

  space = { active: true, machine: "bwgdc2", branch: "main" };
  agentList = [...Array.from({ length: 14 }, () => ({ status: "idle" })), { status: "blocked" }, { status: "blocked" }];
  keyList = [{ section: "global", action: "app.palette", keys: "cmd-shift-p" }];

  // 1. Plain shell hides session group while keeping fixed 3-child / 2-child slot structure.
  value = null;
  const shellFooter = footerView.render();
  assert.equal(shellFooter.children.length, 3);
  assert.deepEqual(shellFooter.children[2].styles.id, ["footer-right"]);
  assert.equal(shellFooter.children[2].children.length, 2);
  assert.deepEqual(shellFooter.children[2].children[0].styles.id, ["footer-session-slot"]);
  assert.equal(shellFooter.children[2].children[0].children.length, 0);
  assert.deepEqual(shellFooter.children[2].children[1].styles.id, ["palette"]);
  const shellText = text(shellFooter);
  assert.ok(shellText.includes("bwgdc2"));
  assert.ok(shellText.includes("main"));
  assert.ok(shellText.includes("16 agents"));
  assert.ok(shellText.includes("· 2 need you"));
  assert.ok(shellText.includes("⌘⇧P  commands"));
  assert.ok(!shellText.includes("not connected"));

  // 2. Unconnected remote AI terminal shows dim '<client> · not connected' and keeps the same 2-child right slot.
  program = { key: "antigravity", name: "Antigravity" };
  const unconnFooter = footerView.render();
  assert.equal(unconnFooter.children.length, 3);
  assert.equal(unconnFooter.children[2].children.length, 2);
  assert.deepEqual(unconnFooter.children[2].children[0].styles.id, ["footer-session-slot"]);
  assert.deepEqual(unconnFooter.children[2].children[1].styles.id, ["palette"]);
  assert.ok(text(unconnFooter).includes("antigravity · not connected"));
  assert.ok(nodes(unconnFooter).some(n => n.styles.tooltip?.[0]?.includes("install the adapter on bwgdc2.")));

  // 3. Codex warning renders amber metrics with reset time, while '2 resets' stays muted.
  program = undefined;
  const resetAt = new Date(2026, 9, 31, 18, 40).getTime();
  const origNow = Date.now;
  Date.now = () => new Date(2026, 9, 31, 15, 0).getTime();
  try {
    const warnValue = {
      version: 2, client: "codex", pid: 123, updatedAt: Date.now(),
      model: { id: "gpt-6.2-sol", name: "gpt-6.2-sol" }, effort: "xhigh", contextPercent: 88,
      capabilities: { session: true, weekly: true, resetCredits: true },
      quota: { fetchedAt: Date.now(), sessionLeft: 12, sessionResetAt: resetAt, weeklyLeft: 64, weeklyResetAt: Date.now() + 5 * 86400000, resetCount: 2 },
    };
    value = warnValue;
    const warnFooter = footerView.render();
    assert.equal(warnFooter.children.length, 3);
    assert.equal(warnFooter.children[2].children.length, 2);
    assert.deepEqual(warnFooter.children[2].children[0].styles.id, ["footer-session-slot"]);
    assert.deepEqual(warnFooter.children[2].children[1].styles.id, ["palette"]);
    const warnText = text(warnFooter);
    assert.ok(warnText.includes("gpt-6.2-sol"));
    assert.ok(warnText.includes("88%"));
    assert.ok(warnText.includes("12% → 18:40"));
    assert.ok(warnText.includes("64%"));
    assert.ok(warnText.includes("→ nov 5 (5d)"));
    assert.ok(!warnText.includes("left"));
    const wkResetNode = nodes(warnFooter).find(n => n.children.includes("→ nov 5 (5d)"));
    assert.deepEqual(wkResetNode.styles.text_color, ["#9"]);
    assert.ok(warnText.includes("2 resets"));
    const resetsNode = nodes(warnFooter).find(n => n.children.includes("2 resets"));
    assert.deepEqual(resetsNode.styles.text_color, ["#6"]);
    const modelNode = nodes(warnFooter).find(n => n.children.includes("gpt-6.2-sol"));
    assert.deepEqual(modelNode.styles.flex_shrink, [1]);

    // Normal 5h keeps 'left', while normal wk shows reset date + compact countdown in dim tone.
    value = {
      ...value,
      contextPercent: 29,
      quota: { fetchedAt: Date.now(), sessionLeft: 62, sessionResetAt: resetAt, weeklyLeft: 85, weeklyResetAt: Date.now() + 5 * 86400000 },
    };
    const normalResetText = text(footerView.render());
    assert.ok(normalResetText.includes("62%"));
    assert.ok(normalResetText.includes("left"));
    assert.ok(!normalResetText.includes("→ 18:40"));
    assert.ok(normalResetText.includes("85%"));
    assert.ok(normalResetText.includes("→ nov 5 (5d)"));

    // < 24h weekly reset displays clock time + hour countdown cleanly.
    value = { ...value, quota: { ...value.quota, weeklyResetAt: Date.now() + 12 * 3600000 } };
    assert.ok(text(footerView.render()).includes("→ 03:00 (12h)"));

    // Normal wk without weeklyResetAt falls back cleanly to 'left'.
    value = { ...value, quota: { ...value.quota, weeklyResetAt: null } };
    const noWkResetText = text(footerView.render());
    assert.ok(noWkResetText.includes("left"));
    assert.ok(!noWkResetText.includes("→"));

    // Warning wk displays percentage, reset date, and countdown inline in blocked color.
    value = {
      ...value,
      quota: { fetchedAt: Date.now(), sessionLeft: 62, sessionResetAt: resetAt, weeklyLeft: 12, weeklyResetAt: Date.now() + 5 * 86400000 },
    };
    const wkWarnFooter = footerView.render();
    assert.ok(text(wkWarnFooter).includes("12% → nov 5 (5d)"));
    const wkWarnNode = nodes(wkWarnFooter).find(n => n.children.includes("12% → nov 5 (5d)"));
    assert.deepEqual(wkWarnNode.styles.text_color, ["#c"]);

    // Missing model name does not inject literal "session details" into the footer.
    value = { ...value, model: null };
    const noModelText = text(footerView.render());
    assert.ok(!noModelText.includes("session details"));

    // Narrow 560px with '2 needs you' degrades to minimal tier without model/left/wk/reset.
    value = warnValue;
    keyList = [];
    warnFooter.styles.on_size_change[0]({ width: 560 }, { notify() {} });
    const narrowUnbound = text(footerView.render());
    assert.ok(narrowUnbound.includes("commands"), "unbound compact hint falls back to 'commands', not fake ⌘");
    keyList = [{ section: "global", action: "app.palette", keys: "cmd-shift-p" }];
    const narrowText = text(footerView.render());
    assert.ok(!narrowText.includes("gpt-6.2-sol"));
    assert.ok(narrowText.includes("88%"));
    assert.ok(narrowText.includes("12%"));
    assert.ok(!narrowText.includes("64%"));
    assert.ok(!narrowText.includes("→ nov 5 (5d)"));
    assert.ok(!narrowText.includes("left"));
    assert.ok(!narrowText.includes("2 resets"));
    assert.ok(narrowText.includes("⌘⇧P"));
  } finally {
    Date.now = origNow;
  }
});

test("footer helpers distinguish reset formatting, AI clients, lowest quota and width tiers", () => {
  const base = new Date(2026, 11, 2, 15, 0).getTime();
  assert.equal(resetLabel(base + 3 * 3600000, base), "18:00");
  assert.equal(resetLabel(base + 48 * 3600000, base), "dec 4");
  assert.equal(resetLabel(base - 1000, base), "");
  assert.equal(resetLabel(null, base), "");

  const min = 60 * 1000;
  const hr = 60 * min;
  const day = 24 * hr;
  assert.equal(resetCountdown(base + 30 * 1000, base), "1m");
  assert.equal(resetCountdown(base + 10 * min, base), "10m");
  assert.equal(resetCountdown(base + hr - 1000, base), "59m");
  assert.equal(resetCountdown(base + hr, base), "1h");
  assert.equal(resetCountdown(base + 12 * hr, base), "12h");
  assert.equal(resetCountdown(base + day - min, base), "23h");
  assert.equal(resetCountdown(base + day, base), "1d");
  assert.equal(resetCountdown(base + 35 * hr + 59 * min, base), "1d");
  assert.equal(resetCountdown(base + 36 * hr, base), "2d");
  assert.equal(resetCountdown(base + Math.round(3.2 * day), base), "3d");
  assert.equal(resetCountdown(base + Math.round(5.8 * day), base), "6d");
  assert.equal(resetCountdown(base - 1000, base), "");
  assert.equal(resetCountdown(null, base), "");
  assert.equal(resetCountdown(NaN, base), "");

  assert.equal(unconnectedClient({ state: "live" }, { key: "antigravity" }), "antigravity");
  assert.equal(unconnectedClient({ state: "finished", status: { app: "codex" } }, { key: "codex" }), null);
  assert.equal(unconnectedClient({ state: "live", status: { app: "bash" } }, { key: "codex" }), null);
  assert.equal(unconnectedClient({ status: { app: "agy" } }, null), "antigravity");
  assert.equal(unconnectedClient({ status: { app: "bash" } }, { key: "bash" }), null);

  assert.equal(lowestQuotaKey({ sessionLeft: 12, weeklyLeft: 64 }, { session: true, weekly: true }), "session");
  assert.equal(lowestQuotaKey({ sessionLeft: null, weeklyLeft: 98 }, { session: true, weekly: true }), "weekly");
  assert.equal(lowestQuotaKey({ sessionLeft: 50, weeklyLeft: 80 }, { session: false, weekly: true }), "weekly");

  const leftDefault = estimateLeftWidth({ machine: "bwgdc2", branch: "main", agentCount: 16, needsCount: 0 });
  const leftNeeds = estimateLeftWidth({ machine: "bwgdc2", branch: "main", agentCount: 16, needsCount: 2 });
  const macLeftIdle = estimateLeftWidth({ machine: "This computer", branch: "main", agentCount: 3, needsCount: 0 });
  const macLeftBlocked = estimateLeftWidth({ machine: "This computer", branch: "main", agentCount: 4, needsCount: 1 });
  assert.equal(footerTier(1000, leftDefault), "full");
  assert.equal(footerTier(1000, leftNeeds), "full");
  assert.equal(footerTier(1000, macLeftBlocked), "full");
  assert.equal(footerTier(760, macLeftIdle), "compact");
  assert.equal(footerTier(820, leftNeeds), "compact");
  assert.equal(footerTier(660, leftDefault), "metrics");
  assert.equal(footerTier(700, macLeftIdle), "metrics");
  assert.equal(footerTier(560, macLeftBlocked), "minimal");
  assert.equal(footerTier(560, leftNeeds), "minimal");
  assert.equal(footerTier(440, macLeftBlocked), "none");
  assert.equal(footerTier(440, leftNeeds), "none");
});
