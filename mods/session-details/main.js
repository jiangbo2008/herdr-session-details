import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, panes, terminals, spaces, agents, theme, run, props, shared, window, settings, keys } from "herdr";
import {
  CTX_WARN, QUOTA_WARN, liveStatus, percent, dateTime, quotaStatus, resetSummary, capabilities,
  unconnectedClient, clientKey as normalizeClientKey, resetLabel, resetCountdown, estimateLeftWidth, footerTier, lowestQuotaKey,
} from "./status.js";

const CLIENT_HELP = {
  pi: "run /reload in pi to connect.",
  claude: "connect the claude code status line.",
  codex: "send a prompt; if still blank, check the hooks.",
  antigravity: "connect the antigravity status line.",
};

export default class SessionDetails extends View {
  init(_props, cx) {
    this.width = props()?.footer ? 1000 : 268;
    cx.timer.every(15000, cx => cx.notify());
  }

  paletteHint(compact) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = (keys() ?? []).find(k => k.section === "global" && k.action === "app.palette");
    const parts = b?.keys ? (b.keys === "-" ? ["-"] : b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b.keys.split("-")) : undefined;
    const key = parts && parts.map(p => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    if (compact) return key || "commands";
    return key ? `${key}  commands` : "commands";
  }

  footerMetric(keyLabel, value, { unit = "", warn = false, suffix = "", tooltip = "", font }) {
    const t = theme();
    const amount = percent(value);
    const displayValue = amount === null ? "—" : `${Math.round(amount)}%${suffix}`;
    return h_flex().flex_none().gap(4).items_center().font_family(font).text_size(11)
      .tooltip(tooltip).accessibility_label(tooltip)
      .child(div().text_color(warn ? t.blocked : t.dim).when(warn, el => el.font_semibold()).child(keyLabel))
      .child(div().text_color(warn ? t.blocked : t.muted).when(warn, el => el.font_semibold()).when(!warn, el => el.font_medium()).child(displayValue))
      .when(!warn && Boolean(unit) && amount !== null, el => el.child(div().text_color(t.dim).child(unit)));
  }

  metric(label, value, color, detail = "") {
    const t = theme();
    const amount = percent(value);
    const exact = amount === null ? `${label}: unavailable` : `${label}: ${amount.toFixed(1)}%`;
    const description = detail ? `${exact}. ${detail}` : exact;
    return v_flex().flex_1().min_w(0).gap(5).tooltip(description).accessibility_label(description)
      .child(div().h(28).line_height("14px").text_size(11.5).text_color(t.muted).child(label.replace(" ", "\n")))
      .child(div().text_size(14).font_normal().text_color(t.muted).child(amount === null ? "—" : `${Math.round(amount)}%`))
      .child(div().mt(3).h(3).w_full().bg(t.border).rounded(2).overflow_hidden()
        .when(amount !== null, el => el.child(div().h(3).w(`${amount}%`).bg(color).rounded(2))));
  }

  render() {
    const now = Date.now();
    const t = theme();
    const font = settings().font_family ?? "JetBrains Mono";
    const focus = focused();
    const address = focus?.shown ?? focus?.terminal;
    const pane = panes().find(p => p.terminal === address);
    const terminal = terminals().find(item => item.address === address);
    const status = liveStatus(terminal, now);
    const quota = quotaStatus(status, now);
    const supported = capabilities(status);
    const program = terminal?.program ?? pane?.program;
    const reported = status?.version === 2 && status.client !== "pi" && quota
      ? `reported ${dateTime(quota.fetchedAt)} (local time)` : "";
    const folder = status?.cwd ?? pane?.cwd ?? focus?.cwd;
    const space = spaces().find(s => s.active);

    const resets = resetSummary(quota, now);
    const sessionReset = quota?.sessionResetAt ? `resets ${dateTime(quota.sessionResetAt)} (local time)` : "";
    const weeklyReset = quota?.weeklyResetAt ? `resets ${dateTime(quota.weeklyResetAt)} (local time)` : "";

    if (props()?.footer) {
      const list = agents() ?? [];
      const needs = list.filter(a => a.status === "blocked").length;
      const machineLabel = space?.machine || "This computer";
      const branchLabel = space?.branch ?? "";
      const leftWidth = estimateLeftWidth({
        machine: machineLabel,
        branch: branchLabel,
        agentCount: list.length,
        needsCount: needs,
      });
      const tier = footerTier(this.width, leftWidth);
      const compactBar = tier === "minimal" || tier === "none";
      const label = (icon, text) => h_flex().gap(6).items_center()
        .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13).flex_none())
        .child(div().min_w(0).max_w(170).truncate().child(text));
      const effort = (status?.effort ?? "").toLowerCase();
      const ctxVal = percent(status?.contextPercent);
      const ctxWarn = ctxVal !== null && ctxVal >= CTX_WARN;
      const s5Val = percent(quota?.sessionLeft);
      const s5Warn = s5Val !== null && s5Val <= QUOTA_WARN;
      const wkVal = percent(quota?.weeklyLeft);
      const wkWarn = wkVal !== null && wkVal <= QUOTA_WARN;
      const anyQuotaLow = s5Warn || wkWarn;

      const resetsTooltip = resets.detail && resets.detail !== resets.label ? `${resets.label}. ${resets.detail}` : resets.label;
      const ctxTooltip = ctxVal === null ? "context used: unavailable" : `context used: ${ctxVal.toFixed(1)}%`;
      const s5Tooltip = [s5Val === null ? "5h remaining: unavailable" : `5h remaining: ${s5Val.toFixed(1)}%`, sessionReset, reported].filter(Boolean).join(". ");
      const wkExtra = supported.resetCredits && Number.isInteger(quota?.resetCount) ? resetsTooltip : "";
      const wkTooltip = [wkVal === null ? "weekly remaining: unavailable" : `weekly remaining: ${wkVal.toFixed(1)}%`, weeklyReset, reported, wkExtra].filter(Boolean).join(". ");

      const showModel = (tier === "full" || tier === "compact") && Boolean(status?.model?.name);
      const showEffort = tier === "full" && Boolean(effort);
      const showLeft = tier === "full";
      const showResetTime = tier === "full";
      const showResets = tier === "full" && Boolean(supported.resetCredits) && Number.isInteger(quota?.resetCount) && quota.resetCount > 0 && anyQuotaLow;
      const lowestKey = tier === "minimal" ? lowestQuotaKey(quota, supported) : null;
      const showSession = Boolean(supported.session) && (tier === "full" || tier === "compact" || tier === "metrics" || lowestKey === "session");
      const showWeekly = Boolean(supported.weekly) && (tier === "full" || tier === "compact" || tier === "metrics" || lowestKey === "weekly");
      const s5ResetStr = showResetTime && s5Warn ? resetLabel(quota?.sessionResetAt, now) : "";
      const wkResetStr = showResetTime ? resetLabel(quota?.weeklyResetAt, now) : "";
      const wkCountStr = wkResetStr ? resetCountdown(quota?.weeklyResetAt, now) : "";
      const wkResetFull = wkResetStr ? (wkCountStr ? `${wkResetStr} (${wkCountStr})` : wkResetStr) : "";
      const s5Suffix = s5ResetStr ? ` → ${s5ResetStr}` : "";
      const wkSuffix = wkWarn && wkResetFull ? ` → ${wkResetFull}` : "";
      const wkUnit = showLeft ? (wkResetFull ? `→ ${wkResetFull}` : "left") : "";

      const unconnKey = !status ? unconnectedClient(terminal, program) : null;
      const footerHelp = space?.machine
        ? `install the adapter on ${space.machine}.`
        : (CLIENT_HELP[unconnKey] ?? "connect a pi, claude code, codex or antigravity adapter.");
      const paletteText = this.paletteHint(compactBar);

      let sessionSlot;
      if (Boolean(status) && tier !== "none") {
        sessionSlot = h_flex().id("footer-session-slot").min_w(0).flex_shrink(1).items_center()
          .gap(compactBar ? 10 : 13).pr(compactBar ? 10 : 16)
          .when(showModel, m => m.child(div().min_w(0).max_w(150).flex_shrink(1).truncate().text_size(11.8).text_color(t.muted)
            .tooltip(status?.model?.id ?? status.model.name).child(status.model.name.toLowerCase())))
          .when(showEffort, m => m.child(div().flex_none().text_size(11.5).text_color(t.dim)
            .tooltip(`reasoning effort: ${effort}`).accessibility_label(`reasoning effort: ${effort}`).child(effort)))
          .child(this.footerMetric("ctx", status?.contextPercent, { warn: ctxWarn, tooltip: ctxTooltip, font }))
          .when(showSession, m => m.child(this.footerMetric("5h", quota?.sessionLeft, {
            unit: showLeft ? "left" : "", warn: s5Warn, suffix: s5Suffix, tooltip: s5Tooltip, font,
          })))
          .when(showWeekly, m => m.child(this.footerMetric("wk", quota?.weeklyLeft, {
            unit: wkUnit, warn: wkWarn, suffix: wkSuffix, tooltip: wkTooltip, font,
          })))
          .when(showResets, m => m.child(div().flex_none().text_size(11.5).text_color(t.muted)
            .tooltip([resetsTooltip, reported].filter(Boolean).join(". "))
            .accessibility_label(resetsTooltip)
            .child(`${quota.resetCount} ${quota.resetCount === 1 ? "reset" : "resets"}`)))
          .child(div().id("footer-sep").ml(compactBar ? 0 : 3).w(1).h(12).flex_none().bg(t.border));
      } else if (Boolean(unconnKey) && !compactBar) {
        sessionSlot = h_flex().id("footer-session-slot").min_w(0).flex_shrink(1).items_center().gap(16).pr(16)
          .child(div().min_w(0).flex_shrink(1).truncate().text_size(11.8).text_color(t.dim)
            .tooltip(`${unconnKey} · not connected — ${footerHelp}`)
            .accessibility_label(`${unconnKey} not connected. ${footerHelp}`)
            .child(`${unconnKey} · not connected`))
          .child(div().id("footer-sep").w(1).h(12).flex_none().bg(t.border));
      } else {
        sessionSlot = div().id("footer-session-slot").flex_none();
      }

      return h_flex().id("session-details").size_full().px(compactBar ? 10 : 14).gap(compactBar ? 10 : 16).items_center()
        .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
        .on_size_change((size, cx) => {
          const w = Math.round(size.width);
          if (w > 0 && w !== this.width) { this.width = w; cx.notify(); }
        })
        .child(h_flex().id("footer-left").flex_none().gap(compactBar ? 10 : 16).items_center()
          .child(label(space?.machine ? "server" : "monitor", machineLabel))
          .when(Boolean(branchLabel), el => el.child(label("branch", branchLabel)))
          .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim))
            .child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
            .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`)))))
        .child(div().flex_1().min_w(0))
        .child(h_flex().id("footer-right").min_w(0).flex_shrink(1).items_center()
          .child(sessionSlot)
          .child(div().id("palette").flex_none().cursor_pointer().text_color(t.dim)
            .tooltip("commands").accessibility_label("commands")
            .on_click(() => run("app.palette")).child(paletteText)));
    }

    const root = v_flex().id("session-details").font_family(font).size_full().min_w(0).bg(t.chrome).border_t(1).border_color(t.border)
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); });
    if (this.width < 160) {
      return root.items_center().pt(12).gap(12)
        .child(div().id("expand-details").cursor_pointer().tooltip("show session details").accessibility_label("show session details")
          .on_click(() => run("layout.resize", { id: "sidebar", px: shared("sidebar.width") ?? 268 }))
          .child(program?.icon
            ? (program.tint ? svg(program.icon) : image(program.icon)).size(18).text_color(t.muted)
            : svg("mods/workspace-chrome/sidebar.svg").size(18).text_color(t.muted)))
        .child(div().text_size(11).text_color(t.muted).child(percent(status?.contextPercent) === null ? "—" : `${Math.round(status.contextPercent)}%`));
    }
    const effort = (status?.effort ?? "").toLowerCase();
    const help = space?.machine ? "install the adapter on this machine." : CLIENT_HELP[normalizeClientKey(program?.key)] ?? "connect a pi, claude code, codex or antigravity adapter.";
    return root.p(16).gap(16).text_size(12).overflow_y_scrollbar()
      .child(v_flex().gap(7)
        .child(h_flex().gap(12).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_normal().text_color(t.foreground)
            .tooltip(status?.model?.id ?? "session details").child((status?.model?.name ?? program?.name ?? "session details").toLowerCase()))
          .child(div().flex_none().text_size(11.5).text_color(t.muted)
            .tooltip(`reasoning effort: ${effort || "unavailable"}`).accessibility_label(`reasoning effort: ${effort || "unavailable"}`).child(effort)))
        .child(h_flex().gap(14).items_center().text_color(t.muted)
          .child(h_flex().flex_1().min_w(0).gap(5).items_center().tooltip(folder ?? "folder unavailable").accessibility_label(`folder: ${folder ?? "unavailable"}`)
            .child(svg("mods/workspace-chrome/folder.svg").size(12).flex_none())
            .child(div().min_w(0).truncate().child((folder?.split(/[\\/]/).filter(Boolean).at(-1) || folder || "—").toLowerCase())))
          .when(Boolean(pane?.branch), el => el.child(h_flex().min_w(0).max_w("50%").gap(5).items_center()
            .tooltip(`branch: ${pane.branch}`).accessibility_label(`branch: ${pane.branch}`)
            .child(svg("mods/workspace-chrome/branch.svg").size(12).flex_none())
            .child(div().min_w(0).truncate().child(pane.branch.toLowerCase()))))))
      .child(h_flex().gap(12)
        .child(this.metric("context used", status?.contextPercent, t.muted))
        .when(supported.session, el => el.child(this.metric("5h remaining", quota?.sessionLeft, t.muted, [sessionReset, reported].filter(Boolean).join(". "))))
        .when(supported.weekly, el => el.child(this.metric("weekly remaining", quota?.weeklyLeft, t.muted, [weeklyReset, reported].filter(Boolean).join(". ")))))
      .when(supported.resetCredits, el => el.child(h_flex().gap(8).items_center().text_size(11.5).text_color(t.muted)
        .tooltip([resets.detail, reported].filter(Boolean).join(". ")).accessibility_label(`${resets.label}. ${resets.detail}`)
        .child(div().flex_1().min_w(0).truncate().child(resets.label))
        .child(div().flex_none().child(resets.expiry))))
      .when(!status, el => el.child(div().text_size(11.5).text_color(t.muted).child(help)));
  }
}
