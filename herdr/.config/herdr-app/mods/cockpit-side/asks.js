import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, exec, hc, run, terminals, window } from "herdr";

export function parseReport(report) {
  const msg = report?.msg ?? "";
  if (report?.kind === "question") {
    const m = /^answer:\s*([\s\S]*?)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/.exec(msg);
    if (m) {
      const options = m[2].split(" · ").map(s => s.trim()).filter(Boolean)
        .map((label, i) => ({ key: String(i + 1), label: label.replace(/\s*\(recommended\)/i, ""), recommended: /\(recommended\)/i.test(label) }));
      return { kind: "Decision", question: m[1], options };
    }
    return { kind: "Question", question: msg.replace(/^answer:\s*/, ""), options: [] };
  }
  if (report?.kind === "permission") {
    const m = /^approve\s+([^:]+):\s*([\s\S]*)$/.exec(msg);
    return { kind: "Approval", question: m ? `${m[1]}: ${m[2]}` : msg.replace(/^approve\s*/, ""),
      options: [{ key: "1", label: "Allow", recommended: false }, { key: "esc", label: "Deny", recommended: false }] };
  }
  if (report?.kind === "auth") return { kind: "Logged out", question: "Run /login in the terminal.", options: [] };
  return null;
}

const OPTION = /^\s*([>❯]\s*)?(\d{1,2})\.\s+(.*?)\s*$/;
const RULE = /^[\s─╌═━]+$/;

export function parseScreen(text) {
  const lines = (text ?? "").replace(/\r/g, "").split("\n").map(l => l.replace(/^\s*│\s?/, "").replace(/\s*│\s*$/, ""));
  let options = [], first = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = OPTION.exec(lines[i]);
    if (!m) continue;
    const n = Number(m[2]);
    if (options.length && n !== options.at(-1).n + 1) options = [];
    if (!options.length && n !== 1) continue;
    if (n === 1) first = i;
    options.push({ n, label: m[3] });
  }
  let question = "";
  for (let i = first - 1; first > 0 && i >= 0 && first - i < 12; i--) {
    const l = lines[i].trim();
    if (!l || RULE.test(l)) continue;
    if (/\?\s*$/.test(l)) { question = l; break; }
  }
  return {
    question,
    options: options.filter(o => !/^(type something|chat about this)/i.test(o.label))
      .map(o => ({ key: String(o.n), label: o.label.replace(/\s*\(recommended\)/i, ""), recommended: /\(recommended\)/i.test(o.label) })),
  };
}

const quote = s => String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').slice(0, 220);

export function systemNotify(title, body) {
  if (window()?.platform !== "macos") return;
  exec("osascript", ["-e", `display notification "${quote(body)}" with title "${quote(title)}"`]).catch(() => {});
}

export class Asks {
  constructor(cx, persist) {
    this.persist = persist;
    this.last = new Map();
    this.sent = new Map();
    this.primed = false;
    this.screens = new Map();
    if (persist) cx.timer.every(2500, cx => this.readScreens(cx));
  }

  readScreens(cx) {
    const blocked = agents().filter(a => a.status === "blocked");
    const live = new Set(blocked.map(a => a.address));
    for (const address of this.screens.keys()) if (!live.has(address)) this.screens.delete(address);
    for (const a of blocked) {
      const seen = this.screens.get(a.address);
      if (seen && seen.since === a.since) continue;
      this.screens.set(a.address, { since: a.since, parsed: null });
      cx.spawn(async cx => {
        try {
          const r = await hc(["read", a.address]);
          const entry = this.screens.get(a.address);
          if (entry && entry.since === a.since) entry.parsed = parseScreen(r.stdout);
          cx.notify();
        } catch {}
      });
    }
  }

  watch() {
    if (!this.persist) return;
    const now = new Map(agents().map(a => [a.address, a]));
    const active = window()?.active;
    if (this.primed && !active) {
      for (const [address, a] of now) {
        const before = this.last.get(address);
        if (before === a.status || (a.status !== "blocked" && a.status !== "done")) continue;
        const t = terminals().find(k => k.address === address);
        const ask = parseReport(t?.report ?? t?.status);
        const who = a.space_name || a.tab_name || "Agent";
        if (a.status === "blocked") systemNotify(`${who} needs you`, ask?.question || t?.report?.msg || "Waiting for you");
        else systemNotify(`${who} finished`, t?.report?.msg || a.title || "");
      }
    }
    this.last = new Map([...now].map(([k, a]) => [k, a.status]));
    this.primed = true;
  }

  items() {
    const byAddress = new Map(terminals().map(k => [k.address, k]));
    return agents().filter(a => a.status === "blocked").map(a => {
      const t = byAddress.get(a.address);
      const report = t?.report ?? t?.status;
      const screen = this.screens.get(a.address)?.parsed;
      let ask = parseReport(report);
      if (screen && ask && !ask.options.length && screen.options.length && ask.kind !== "Logged out") ask = { ...ask, kind: "Decision", options: screen.options };
      if (ask && !ask.question && screen?.question) ask = { ...ask, question: screen.question };
      if (!ask && screen?.options.length) ask = { kind: "Decision", question: screen.question || "Waiting on a choice", options: screen.options };
      if (!ask) ask = { kind: "Needs you", question: report?.msg || a.title || "Waiting for you", options: [] };
      return { agent: a, ask };
    });
  }

  answer(a, key, cx) {
    this.sent.set(a.address, key);
    cx.notify();
    cx.spawn(async cx => {
      try { await hc(["keys", a.address, key]); } catch {}
      cx.timer.after(4000, cx => { this.sent.delete(a.address); cx.notify(); });
    });
  }

  card(t, { agent: a, ask }) {
    const pending = this.sent.has(a.address);
    const button = (o, i) => div().id(`ask-${a.address}-${i}`).px(7).py(2).rounded(6).text_size(11.5)
      .bg(o.recommended ? t.accent + "33" : t.hover).text_color(o.recommended ? t.accent : t.foreground)
      .border(1).border_color(o.recommended ? t.accent + "66" : t.border)
      .hover(s => s.bg(t.selected)).cursor_pointer().tooltip(o.key === "esc" ? "Press Esc" : `Press ${o.key}`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.answer(a, o.key, cx); })
      .child(div().max_w(200).truncate().child(`${o.key === "esc" ? "" : o.key + ". "}${o.label}`));
    return v_flex().id(`ask-card-${a.address}`).mx(8).mt(4).mb(4).p(8).gap(5).rounded(9).flex_none()
      .bg(t.blocked + "14").border(1).border_color(t.blocked + "55")
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(div().font_semibold().text_color(t.blocked).child(ask.kind.toUpperCase()))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(a.space_name || a.tab_name))
        .child(div().id(`ask-open-${a.address}`).px(5).rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer().tooltip("Open the terminal").on_click(() => run("pane.focus", { pane: a.pane })).child("Open ↗")))
      .child(div().text_size(12.5).line_height("17px").text_color(t.foreground).child(ask.question.length > 160 ? ask.question.slice(0, 157) + "…" : ask.question))
      .when(pending, el => el.child(div().text_size(11).text_color(t.dim).child("Sent…")))
      .when(!pending && ask.options.length > 0, el => el.child(h_flex().flex_wrap().gap(5).children(ask.options.map(button))));
  }

  cards(t) {
    this.watch();
    return this.items().map(item => this.card(t, item));
  }
}
