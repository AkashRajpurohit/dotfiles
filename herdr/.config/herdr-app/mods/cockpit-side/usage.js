import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, notify, window } from "herdr";
import { systemNotify } from "./alerts.js";

const EVERY = 180000;
const NAMES = { "team-1": "Team 1", "team-2": "Team 2", team: "Team", team2: "Team 2", personal: "Personal", codex: "Codex" };

function left(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return "now";
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d${h % 24}h` : h ? `${h}h${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

function ago(at) {
  const s = Math.floor((Date.now() - at) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
}

const tone = (t, pct) => pct >= 85 ? t.ansi1 : pct >= 60 ? t.ansi3 : t.ansi2;

function warning(rows) {
  for (const r of rows) {
    const pace = r.pace ?? "";
    if (r.pct >= 100 || pace.startsWith("limit hit")) return { level: "hit", text: `${r.label} limit hit · back in ${left(r.reset)}` };
  }
  for (const r of rows) {
    const pace = r.pace ?? "";
    if (pace.startsWith("over pace")) return { level: "over", text: `${r.label === "5-hour" ? "5h" : r.label} ${pace.replace(/^over pace\s*[—-]\s*/, "").split(",")[0]}` };
  }
  return null;
}

export class Usage {
  constructor(cx, persist, on) {
    this.on = on ?? null;
    this.data = null;
    this.error = null;
    this.at = 0;
    this.loading = false;
    this.started = 0;
    this.tried = 0;
    if (!persist) return;
    this.load(cx);
    cx.timer.every(20000, cx => this.tick(cx));
  }

  tick(cx) {
    const now = Date.now();
    if (this.loading && now - this.started > 90000) this.loading = false;
    const active = Boolean(window()?.active);
    const woke = active && !this.wasActive;
    this.wasActive = active;
    const age = now - Math.max(this.at, this.tried);
    if (!this.loading && window()?.visible !== false && (age >= EVERY || (woke && age >= 60000))) this.load(cx);
    else cx.notify();
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    this.started = this.tried = Date.now();
    cx.notify();
    const run = this.started;
    cx.spawn(async cx => {
      try {
        const r = await exec("ccu", ["--json"], { on: this.on, timeout: 60000 });
        if (run !== this.started) return;
        const parsed = JSON.parse(r.stdout);
        this.alert(parsed);
        this.data = parsed;
        this.error = null;
        this.at = Date.now();
      } catch (e) {
        if (run !== this.started) return;
        this.error = String(e?.message ?? e).split("\n")[0];
      }
      this.loading = false;
      cx.notify();
    });
  }

  alert(next) {
    const steps = [80, 95, 100];
    this.warned = this.warned ?? new Map();
    for (const [name, rows] of Object.entries(next ?? {})) {
      if (!Array.isArray(rows) || name === "codex") continue;
      for (const r of rows) {
        if (r.window !== 18000 && r.label !== "Weekly") continue;
        const key = `${name}:${r.label}:${r.reset?.slice(0, 13)}`;
        const step = steps.filter(x => r.pct >= x).at(-1);
        const before = this.warned.get(key);
        this.warned.set(key, step ?? 0);
        if (!step || before === undefined && !this.data || (before ?? 0) >= step) continue;
        const title = `${NAMES[name] ?? name}: ${r.label} at ${Math.round(r.pct)}%`;
        const body = `Resets in ${left(r.reset)}${r.pace ? ` · ${r.pace}` : ""}`;
        notify({ title, body, level: step >= 95 ? "error" : "warning" });
        if (!window()?.active) systemNotify(title, body);
      }
    }
  }

  meter(t, label, row) {
    if (!row) return div().flex_1();
    const pct = Math.round(row.pct);
    const color = tone(t, pct);
    return v_flex().id(`usage-${label}-${row.label}`).flex_1().min_w(0).gap(3)
      .tooltip(`${row.label}: ${pct}% · resets in ${left(row.reset)}${row.pace ? ` · ${row.pace}` : ""}`)
      .child(h_flex().justify_between().items_center().gap(4).text_size(10.5)
        .child(div().min_w(0).truncate().text_color(t.dim).child(`${label} · ${left(row.reset)}`))
        .child(div().flex_none().font_medium().text_color(color).child(`${pct}%`)))
      .child(div().h(4).w_full().rounded(2).bg(t.hover)
        .child(div().h_full().rounded(2).bg(color).w(`${Math.max(0, Math.min(100, pct))}%`)));
  }

  account(t, name, rows) {
    const five = rows.find(r => r.window === 18000);
    const week = rows.find(r => r.label === "Weekly") ?? rows.find(r => r.window === 604800);
    const warn = warning(rows.filter(r => r === five || r === week || r.pct > 0));
    return v_flex().flex_none().px(8).py(5).gap(4)
      .child(h_flex().gap(10).items_center()
        .child(div().w(48).flex_none().truncate().text_size(12).text_color(t.muted).child(NAMES[name] ?? name))
        .child(this.meter(t, "5h", five))
        .child(this.meter(t, "week", week)))
      .when(Boolean(warn), el => el.child(div().pl(58).truncate().text_size(10.5)
        .text_color(warn.level === "hit" ? t.ansi1 : t.ansi3).child(warn.text)));
  }

  render(t, heading) {
    const status = this.loading && !this.data ? "loading…" : this.error && !this.data ? "unavailable" : this.at ? ago(this.at) : "";
    const title = h_flex().gap(6).items_center().child("Usage")
      .child(div().text_color(t.dim).opacity(0.8).child([this.on, status].filter(Boolean).join(" · ")));
    const refresh = div().id("usage-refresh").px(6).h(22).flex_none().rounded(6).text_size(13)
      .text_color(this.loading ? t.accent : t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer().tooltip(this.error ? `Last refresh failed: ${this.error}` : "Refresh")
      .on_click((_e, cx) => this.load(cx)).child("↻");
    const accounts = Object.entries(this.data ?? {}).filter(([, rows]) => Array.isArray(rows) && rows.length);
    return v_flex().size_full().min_h(0).text_size(13)
      .child(heading(t, title).mx(8).mt(4).child(refresh))
      .child(v_flex().id("usage-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().mode("hover")
        .when(accounts.length === 0, el => el.child(div().px(8).text_size(12).text_color(t.dim)
          .child(this.error ? "Couldn't read usage (ccu)." : "Reading usage…")))
        .children(accounts.map(([name, rows]) => this.account(t, name, rows))));
  }
}
