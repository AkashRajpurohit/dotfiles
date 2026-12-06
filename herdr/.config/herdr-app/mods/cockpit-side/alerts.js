import { agents, exec, terminals, window } from "herdr";

const quote = s => String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').slice(0, 220);

export function systemNotify(title, body) {
  if (window()?.platform !== "macos") return;
  exec("osascript", ["-e", `display notification "${quote(body)}" with title "${quote(title)}"`]).catch(() => {});
}

function question(report) {
  const msg = report?.msg ?? "";
  if (report?.kind === "question") return msg.replace(/^answer:\s*/, "").replace(/\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*$/, "");
  if (report?.kind === "permission") return msg.replace(/^approve\s*/, "Allow ");
  if (report?.kind === "auth") return "Logged out: run /login";
  return msg;
}

export class Alerts {
  constructor(persist) {
    this.persist = persist;
    this.last = new Map();
    this.primed = false;
  }

  watch() {
    if (!this.persist) return;
    const now = new Map(agents().map(a => [a.address, a]));
    if (this.primed && !window()?.active) {
      for (const [address, a] of now) {
        if (this.last.get(address) === a.status || (a.status !== "blocked" && a.status !== "done")) continue;
        const t = terminals().find(k => k.address === address);
        const report = t?.report ?? (typeof t?.status === "object" ? t.status : null);
        const who = a.space_name || a.tab_name || "Agent";
        if (a.status === "blocked") systemNotify(`${who} needs you`, question(report) || "Waiting for you");
        else systemNotify(`${who} finished`, report?.msg || a.title || "");
      }
    }
    this.last = new Map([...now].map(([k, a]) => [k, a.status]));
    this.primed = true;
  }
}
