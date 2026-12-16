/**
 * Browser smoke harness for the Client half.
 *
 * The Host route sits behind the desktop login, so layout_audit/layout_assert
 * cannot reach the real page. This builds a standalone file:// page that
 * loads the REAL client.js with the EXACT React build DSH ships (pulled from
 * app.asar), mocks only `POST /dsh-usage-meter` with a snapshot shaped like
 * `buildSnapshot()` in index.js, and mounts the three registered cells into a
 * row that copies the official `.dock` CSS.
 *
 *   node test/browser/harness.mjs            # build → prints the file:// URL
 *                                            # (snapshot read from the live
 *                                            #  $DSH_HOME/usage-meter/state.json)
 *   layout_audit   "<url>"                   # layout / clipping at real widths
 *   layout_assert  "<url>"                   # labels, dialogs, focus, actions
 *
 * `?w=<px>` overrides the dock width (max real width is ≈864px) and `?panel=<px>`
 * the Session-panel column (the right sidebar; 300 is its minimum, the user's
 * measured ≈690). Needs the macOS app bundle; override with
 * DSH_ASAR=/path/to/app.asar.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { totalTokens } from "../../lib/fold.js";
import { withResetFallbacks } from "../../lib/quota.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");
const ASAR = process.env.DSH_ASAR ?? "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar";
const REACT_PKG = "@deepseek-ai/dsh-client-ui-react";
const PANEL_PKG = "@deepseek-ai/dsh-client-ui-session-panel";
const cacheDir = path.join(here, ".cache");

/* ------------------------- minimal asar reader ------------------------- */
function openAsar(file) {
	const fd = fs.openSync(file, "r");
	const head = Buffer.alloc(16);
	fs.readSync(fd, head, 0, 16, 0);
	const headerSize = head.readUInt32LE(4);
	const jsonLen = head.readUInt32LE(12);
	const json = Buffer.alloc(jsonLen);
	fs.readSync(fd, json, 0, jsonLen, 16);
	const header = JSON.parse(json.toString("utf8"));
	const files = new Map();
	(function walk(node, prefix) {
		for (const [name, entry] of Object.entries(node.files ?? {})) {
			const p = prefix + "/" + name;
			if (entry.files) walk(entry, p);
			else files.set(p, entry);
		}
	})(header, "");
	const base = 8 + headerSize;
	return (p) => {
		const entry = files.get(p);
		if (!entry || entry.unpacked) throw new Error("not in asar: " + p);
		const buf = Buffer.alloc(entry.size);
		fs.readSync(fd, buf, 0, entry.size, base + Number(entry.offset));
		return buf.toString("utf8");
	};
}

/* ------------------------------ snapshot ------------------------------ */
/** A snapshot with the exact shape of `buildSnapshot()`; `--live` reads real state instead. */
function snapshot() {
	const stateFile = path.join(process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"), "usage-meter", "state.json");
	const s = JSON.parse(fs.readFileSync(stateFile, "utf8"));
	const [sessionId] = Object.entries(s.sessions).sort((a, b) => b[1].steps - a[1].steps)[0] ?? [];
	if (!sessionId) throw new Error("state.json has no sessions yet; open a session in DSH first");
	const r = s.sessions[sessionId];
	const cwd = r.cwd ?? os.homedir();
	const p = s.projects[cwd] ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0, sessions: {}, firstAt: null, lastAt: null, scannedAt: null };
	const q = s.quota ?? {};
	// Same fallback the Host applies to the parsed windows (the monitor omits
	// nextResetTime when a window rolls over).
	const glmData = q.glm && Array.isArray(q.glm.windows) ? { ...q.glm, windows: withResetFallbacks(q.glm.windows, q.glm.windows, Date.now()) } : (q.glm ?? null);
	return {
		sessionId,
		snapshot: {
			build: "harness",
			limits: { peakMinTokens: 16, peakMinDecodeMs: 100 },
			session: { id: sessionId, cwd, steps: r.steps, timedSteps: r.timedSteps ?? 0, decodeMs: r.decodeMs, decodeTokens: r.decodeTokens, avgTps: r.decodeMs > 0 ? r.decodeTokens / (r.decodeMs / 1000) : null, peak: r.peak, requests: r.requests, counted: r.throughSeq > 0 },
			allTime: { peak: s.allTime?.peak ?? null, updatedAt: s.allTime?.updatedAt ?? null },
			project: { cwd, name: path.basename(cwd), inputTokens: p.inputTokens, outputTokens: p.outputTokens, cacheReadTokens: p.cacheReadTokens, cacheWriteTokens: p.cacheWriteTokens, total: totalTokens(p), requests: p.requests, sessions: Object.keys(p.sessions).length, firstAt: p.firstAt, lastAt: p.lastAt, scannedAt: p.scannedAt, known: s.projects[cwd] !== undefined },
			quota: {
				fetchedAt: q.fetchedAt ?? null, refreshing: false, refreshMinutes: 10, autoRefreshSeconds: 60,
				keyRefs: { glm: q.glmRef ?? "ZAI_CODING_CN_API_KEY", deepseek: q.deepseekRef ?? "DEEPSEEK_API_KEY", glmCandidates: ["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY", "GLM_API_KEY"], deepseekCandidates: ["DEEPSEEK_API_KEY"] },
				glm: {
					enabled: true, region: "cn", configured: q.glmConfigured ?? true, source: q.glmSource ?? "credential", stale: false, data: q.glm ?? null, error: null,
					// Live add-ons once the Host has fetched them; otherwise a fixture that exercises every row:
					// an expired 5-hour card, three weekly cards with two different expiries, one active pack.
					addOns: q.glmAddOns ?? {
						resetCards: {
							fiveHour: [{ recordId: 3317558, grantType: "DIRECT", available: false, expireAt: Date.UTC(2026, 11, 11, 12, 55, 23) }],
							week: [
								{ recordId: 10, grantType: "GLOBAL", available: true, expireAt: Date.UTC(2026, 11, 22, 15, 59, 59) },
								{ recordId: 11, grantType: "GLOBAL", available: true, expireAt: Date.UTC(2026, 11, 22, 15, 59, 59) },
								{ recordId: 13, grantType: "GLOBAL", available: true, expireAt: Date.UTC(2026, 11, 27, 15, 59, 59) },
							],
							lastFiveHourAt: Date.UTC(2026, 11, 10, 10, 8, 21), lastWeekAt: Date.UTC(2026, 11, 11, 6, 41, 49),
						},
						boosterPacks: [{ name: "10k 积分加油包", used: 1800, total: 10000, effectiveAt: Date.UTC(2026, 0, 2, 1, 30), expireAt: Date.UTC(2026, 1, 15, 15, 59, 59), inUse: true, status: null, gift: false }],
						boosterRemaining: { remainingPercent: 82, packageCount: 1, unusedPackCount: 0, nearestExpireTime: Date.UTC(2026, 1, 15, 15, 59, 59) },
						errors: {},
					},
					addOnsStale: false, addOnsError: null,
				},
				deepseek: { enabled: true, configured: q.deepseekConfigured ?? true, source: q.deepseekSource ?? "credential", stale: false, data: q.deepseek ?? null, error: null },
			},
		},
	};
}

/* -------------------------------- build -------------------------------- */
fs.mkdirSync(cacheDir, { recursive: true });
const read = openAsar(ASAR);
const reactDir = path.join(cacheDir, "react");
fs.mkdirSync(reactDir, { recursive: true });
const chunks = [];
for (const file of ["client.js", "client.rolldown-runtime.js", "client.react.js", "client.react-jsx-runtime.js", "client.react-dom.js", "client.react-dom-client.js"]) {
	const text = read(`/dsh/node_modules/${REACT_PKG}/lib/${file}`);
	fs.writeFileSync(path.join(reactDir, file), text);
	chunks.push(file);
}
const mock = snapshot();
const clientJs = "file://" + path.join(root, "client.js");

// The shipped Session-panel stylesheet, so the section's `data-row-part` rows
// inherit the real typography and heights in the harness.
const panelBundle = read(`/dsh/node_modules/${PANEL_PKG}/lib/client.js`);
const panelCssMatch = panelBundle.match(/"src\/client\/SessionPanel\.module\.css":\{text:context=>`([\s\S]*?)`\}\}/);
if (!panelCssMatch) throw new Error("SessionPanel.module.css not found in " + PANEL_PKG);
const panelCss = panelCssMatch[1];

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>dsh-usage-meter client smoke</title>
<style>
:root{color-scheme:dark;--dsw-alias-label-primary:#ececec;--dsw-alias-label-secondary:#c9c9c9;--dsw-alias-label-tertiary:#9a9a9a;--dsw-alias-separator-primary:#5a5a5a;--dsw-alias-interactive-bg-hover:rgba(255,255,255,.08);--dsw-alias-bg-base:#1e1e1f;--dsw-alias-border-l1:#3a3a3c;--dsw-alias-border-l2:#2e2e30;--dsw-specific-menu:#262627;--dsw-menu-backdrop-filter:none;--dsw-elevation-prominent:0 8px 24px rgba(0,0,0,.45);--dsw-radius-sm:6px;--dsw-radius-lg:12px;--dsw-alias-state-business-primary:#4d8dff;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-warn-secondary:#f7ad31;--dsw-alias-state-warn-label:#dd8629;--dsw-alias-state-error-primary:#e5534b;--dsw-alias-state-success-primary:#57ab5a;--dsw-alias-scrollbar-bg-l2:#555;--dsw-alias-scrollbar-hover-l2:#666;--dsw-focus-ring-width:2px;--dsw-focus-ring-color:#4d8dff;--dsh-content-font-size-secondary:13px;--dsh-frame-overlay-top:0px}
html,body{height:100%}body{background:#1b1b1d;color:#ececec;font:13px/20px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;margin:0;padding:12px;box-sizing:border-box}
#harness{padding:16px 8px}
.dock{justify-content:center;align-items:center;gap:12px;max-width:100%;padding-top:4px;display:flex;width:var(--dock-w,864px);margin:0 auto;min-height:22px}
.pill{box-sizing:border-box;border-radius:6px;max-width:100%;color:#9a9a9a;font-variant-numeric:tabular-nums;white-space:nowrap;background:0 0;border:none;align-items:center;gap:6px;padding:1px 8px;display:inline-flex;font-size:12px;line-height:20px}
.ring{display:inline-flex;align-items:center;border:1.5px solid #3a3a3c;border-radius:999px;padding:2px 7px;font-size:12px;line-height:16px;color:#9a9a9a}
#log{margin-top:16px;font:11px/16px ui-monospace,monospace;color:#9a9a9a;white-space:pre-wrap}
.columns{display:flex;gap:24px;align-items:flex-start}
.panelColumn{width:var(--panel-w,320px);flex:none}
.panelCard{background:var(--dsw-specific-menu);border-radius:12px;padding:8px 10px;min-height:120px}
</style></head>
<body>
<style>${panelCss}</style>
<style>
/* Keep the official row rules (they are scoped under .ilsnRa_panel) while
   undoing that class's real-sidebar geometry for the harness column. */
.ilsnRa_panel.harnessPanel{position:static;top:auto;right:auto;width:100%;max-height:none;padding:0;border-radius:0;background:transparent;box-shadow:none;overflow:visible}
</style>
<div id="harness"><div class="columns"><div style="flex:1;min-width:0"><div class="dock" id="dock"></div></div><div class="panelColumn"><div class="panelCard" id="panel"></div></div></div><div id="log"></div></div>
<script>
(function(){
  const registry = new Map(), cache = new Map();
  function makeRequire(pkgId){
    return function(name){
      if (name.startsWith("./")) return materialize(pkgId, name.slice(2));
      const own = registry.get(pkgId);
      const mapper = own && own.provides && own.provides[name];
      if (typeof mapper === "function") return mapper(makeRequire(pkgId));
      for (const [id, spec] of registry) { const m = spec.provides && spec.provides[name]; if (typeof m === "function") return m(makeRequire(id)); }
      throw new Error("ModuleLoader: cannot resolve '" + name + "' from " + pkgId);
    };
  }
  // Plain factory(require) call — no module/exports in scope, like dsh-client-modules.
  function materialize(pkgId, chunk){
    const key = chunk ? pkgId + "#" + chunk : pkgId;
    if (cache.has(key)) return cache.get(key);
    const spec = registry.get(key);
    if (!spec) throw new Error("ModuleLoader: not registered: " + key);
    const exports = spec.factory(makeRequire(pkgId));
    cache.set(key, exports);
    return exports;
  }
  window.__ModuleLoader__ = {
    load(spec){ registry.set(spec.chunk ? spec.id + "#" + spec.chunk : spec.id, spec); },
    materialize(pkgId){ return materialize(pkgId, ""); },
    provides(pkgId, name){ const s = registry.get(pkgId); const m = s && s.provides && s.provides[name]; return typeof m === "function" ? m(makeRequire(pkgId)) : undefined; },
  };
  window.__harness = { errors: [], applyCalls: 0, registrations: [], intervals: [] };
  addEventListener("error", (e) => __harness.errors.push("error: " + (e.message || e)));
  addEventListener("unhandledrejection", (e) => __harness.errors.push("rejection: " + (e.reason && e.reason.message || e.reason)));
  Object.defineProperty(navigator, "language", { value: "zh-CN", configurable: true });
})();
</script>
  ${chunks.map((f) => `<script src="react/${f}"></script>`).join("\n  ")}
<script>window.__ModuleLoader__.materialize("${REACT_PKG}");</script>
<script src="${clientJs}"></script>
<script>
(async function(){
  const params = new URLSearchParams(location.search);
  if (params.get("w")) document.documentElement.style.setProperty("--dock-w", params.get("w") + "px");
  if (params.get("panel")) document.documentElement.style.setProperty("--panel-w", params.get("panel") + "px");
  // ?maxh=<px> squeezes the panel like a tall composer does in the real app (max-height + scroll).
  // The panel element is rendered by React; wait for it before applying the squeeze.
  if (params.get("maxh")) {
    const applyMaxh = () => { const el = document.querySelector("#panel [data-session-panel]"); if (el) { el.style.maxHeight = params.get("maxh") + "px"; el.style.overflowY = "auto"; } else requestAnimationFrame(applyMaxh); };
    applyMaxh();
  }
  const log = (m) => { document.getElementById("log").textContent += m + "\\n"; };
  try {
    const ML = window.__ModuleLoader__;
    const React = ML.provides("${REACT_PKG}", "react");
    const ReactDOMClient = ML.provides("${REACT_PKG}", "react-dom/client");
    const um = ML.materialize("dsh-usage-meter");
    log("bundle BUILD=" + um.BUILD + " inject=" + JSON.stringify(um.inject));

    const MOCK = ${JSON.stringify(mock)};
    // ?weeknull=1 simulates the weekly rollover the Host reports as derived, and
    // the 5-hour sliding window with no pending reset (fresh).
    if (params.get("weeknull")) {
      for (const w of MOCK.snapshot.quota.glm.data.windows) {
        if (w.kind === "week") { w.resetAt = Date.now() + 3 * 86400000; w.resetAtDerived = true; }
        if (w.kind === "5h") { w.resetAt = null; w.used = 0; w.fresh = true; w.percentage = 0; }
      }
    }
    // ?auto=<seconds> shortens the section's automatic refresh so a test can watch it tick.
    if (params.get("auto")) MOCK.snapshot.quota.autoRefreshSeconds = Number(params.get("auto"));
    // ?packs=none renders the "no booster pack" branch.
    if (params.get("packs") === "none") { MOCK.snapshot.quota.glm.addOns.boosterPacks = []; MOCK.snapshot.quota.glm.addOns.boosterRemaining = { remainingPercent: null, packageCount: 0, unusedPackCount: 0, nearestExpireTime: null }; }
    let fetches = 0;
    // ?race=<n> mimics the startup race: the first n requests hit the static fallback (405).
    let raceLeft = Number(params.get("race") ?? 0);
    window.fetch = async (url, opts) => {
      fetches++;
      if (raceLeft > 0) { raceLeft--; return new Response("", { status: 405 }); }
      const body = JSON.parse(opts.body);
      (__harness.bodies ??= []).push(body);
      let value;
      switch (body.action) {
        case "snapshot": value = MOCK.snapshot; break;
        case "refreshQuota": value = MOCK.snapshot.quota; break;
        case "resetPeak": value = { session: MOCK.snapshot.session, allTime: MOCK.snapshot.allTime }; break;
        case "resetProject": value = MOCK.snapshot.project; break;
        case "scanHistory": value = { scanned: 95, skipped: 0, requests: 120, added: { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 3000, cacheWriteTokens: 0 }, note: null, found: 95, project: MOCK.snapshot.project, session: MOCK.snapshot.session }; break;
        case "setKey": case "unsetKey": value = MOCK.snapshot.quota; break;
        case "dailyUsage": {
          // DSH-wide daily × model totals (what the Host aggregates from session usage),
          // across providers: GLM, DeepSeek and another model, so the donut/legend show all.
          const days = {};
          const month = String(body.month ?? "").length ? null : null;
          const now = new Date(); let seed3 = 5;
          const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
          for (let i = 364; i >= 0; i--) {
            const d = new Date(now.getTime() - i * 86400000); const key = ymd(d);
            seed3 = (seed3 * 9301 + 49297) % 233280; const r = seed3 / 233280;
            if (i > 0 && r < 0.12) continue; // some days with no usage
            const base = Math.round(r * 900000000);
            days[key] = {
              "zai-coding-cn/glm-5.4": { inputTokens: Math.round(base * 0.10), outputTokens: Math.round(base * 0.02), cacheReadTokens: Math.round(base * 0.80), cacheWriteTokens: 0 },
              "zai-coding-cn/glm-5.3-flash": { inputTokens: Math.round(base * 0.02), outputTokens: Math.round(base * 0.005), cacheReadTokens: Math.round(base * 0.15), cacheWriteTokens: 0 },
              "deepseek-account/deepseek-flash": { inputTokens: Math.round(base * 0.08), outputTokens: Math.round(base * 0.03), cacheReadTokens: 0, cacheWriteTokens: 0 },
              "deepseek-official/deepseek-flash": { inputTokens: Math.round(base * 0.04), outputTokens: Math.round(base * 0.01), cacheReadTokens: 0, cacheWriteTokens: 0 },
              "anthropic/claude-sonnet": { inputTokens: Math.round(base * 0.03), outputTokens: Math.round(base * 0.01), cacheReadTokens: 0, cacheWriteTokens: 0 },
            };
          }
          const since = typeof body.since === "string" ? body.since : null;
          const filtered = since === null ? days : Object.fromEntries(Object.entries(days).filter(([d]) => d >= since));
          __harness.lastDailySince = since;
          value = { days: filtered, backfillAt: Date.now(), since };
          break;
        }
        case "scanDailyHistory": value = { scanned: 42, skipped: 0, requests: 120, found: 42, note: null, days: 300, added: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 0 } }; break;
        case "setKey": case "unsetKey": value = MOCK.snapshot.quota; break;
        case "usageActivity": {
          // 365 Beijing days ending today; a deterministic pseudo-random walk so the calendar shows every level.
          const end = new Date(); const series = []; let seed = 7;
          for (let i = 364; i >= 0; i--) { const d = new Date(end.getTime() - i * 86400000); const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(d); seed = (seed * 9301 + 49297) % 233280; const r = seed / 233280; const tokens = i > 0 && r < 0.12 ? 0 : Math.round(r * 900000000); series.push({ date: ymd, totalCredits: (tokens / 24000).toFixed(4), totalTokens: tokens, mcpCalls: 0 }); }
          window.__harness.lastActivity = series;
          // Parsed shape (what the Host action returns): { date, credits, tokens, mcpCalls }.
          const days = series.map((d) => ({ date: d.date, credits: Number(d.totalCredits), tokens: d.totalTokens, mcpCalls: d.mcpCalls }));
          value = { configured: true, start: body.startTime, end: body.endTime, days, summary: { totalTokens: series.reduce((s, d) => s + d.totalTokens, 0), peakDailyTokens: 900000000, peakDailyTokensDate: series[100].date, currentStreakDays: 28, longestStreakDays: 51 }, fetchedAt: Date.now(), cached: false };
          break;
        }
        case "usageByModel": {
          // The requested month: three models whose daily series sum to the activity days (roughly), by tokens.
          const month = String(body.month).slice(0, 7); const [y, m] = month.split("-").map(Number); const count = new Date(Date.UTC(y, m, 0)).getUTCDate(); const now = new Date();
          const mk = (name, share) => { const arr = []; for (let i = 1; i <= count; i++) { const ymd = month + "-" + String(i).padStart(2, "0"); const future = new Date(ymd + "T23:59:59+08:00") > now; seed2 = (seed2 * 9301 + 49297) % 233280; arr.push(future ? 0 : Math.round((seed2 / 233280) * 900000000 * share)); } return { modelCode: name, modelName: name.toUpperCase(), totalTokensUsage: arr, totalCreditsUsage: arr.map((v) => (v / 24000).toFixed(4)) }; };
          let seed2 = 11; const list = [mk("glm-5.4", 0.8), mk("glm-5.3-flash", 0.15), mk("glm-5.3", 0.05)];
          // Parsed shape (what the Host action returns): models with token totals and per-day series.
          const models = list.map((m) => ({ code: m.modelCode, name: m.modelName, tokensByDay: m.totalTokensUsage, creditsByDay: m.totalCreditsUsage.map(Number), tokens: m.totalTokensUsage.reduce((s, v) => s + v, 0), credits: 0 })).sort((x, z) => z.tokens - x.tokens);
          value = { configured: true, start: body.startTime, end: body.endTime, days: count, totalTokens: models.reduce((s, m) => s + m.tokens, 0), totalCredits: 0, models, summary: { totalCredits: null, averageDailyCredits: null, cacheHitRate: null, offPeakUsageRate: null }, fetchedAt: Date.now(), cached: false };
          break;
        }
        default: throw new Error("unmocked action " + body.action);
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, value }) };
    };
    window.__harness.fetchCount = () => fetches;
    // Capture intervals so a test can fire the minute tick without waiting for it.
    const realSetInterval = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...args) => { const id = realSetInterval(fn, ms, ...args); __harness.intervals.push({ ms, fn }); return id; };
    __harness.tick = (ms) => { for (const it of __harness.intervals) if (it.ms === ms) it.fn(); };

    const registrations = [];
    const ctx = {
      effect(fn){ return fn(); },
      locale: { register(ns, dict){ __harness.locale = { ns, keys: Object.keys(dict) }; } },
      slots: {
        inject(name, gen){ for (const r of gen()) registrations.push({ slot: name, ...r }); },
        register(opts, Component){ return { id: opts.id, order: opts.order, label: opts.label, Component }; },
      },
    };
    um.apply(ctx);
    __harness.applyCalls++;
    __harness.registrations = registrations.map((r) => r.slot + "#" + r.id + "@" + r.order);
    log("registered: " + __harness.registrations.join(", "));

    const h = React.createElement;
    const props = { sessionId: MOCK.sessionId, t: undefined, useProjection: undefined, useChat: undefined, presentation: "docked", dismissOverlay: () => {} };
    const dockCells = registrations.filter((r) => r.slot === "conversation.composer.dock").sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((r) => h(r.Component, { key: r.id, ...props }));
    ReactDOMClient.createRoot(document.getElementById("dock")).render(
      h("div", { style: { display: "flex", alignItems: "center", gap: "12px", width: "100%", justifyContent: "center" } },
        h("span", { className: "pill", "data-official": "activity" }, "1 轮 10 步 · 66 tok/s"),
        h("span", { className: "pill", "data-official": "usage" }, "338K tok · 缓存命中 80%"),
        ...dockCells,
        h("span", { className: "ring", "data-official": "ring" }, "7%"))
    );
    // Session panel: the shipped Environment card (order 0), then every registered
    // custom section in order, each wrapped the way the panel wraps it.
    const sectionCard = (id, title, body) => h("section", { key: id, className: "ilsnRa_section", "data-session-panel-section": id },
      h("div", { className: "ilsnRa_head" }, h("h2", { className: "ilsnRa_titleHeading" }, h("button", { type: "button", className: "ilsnRa_headToggle", "aria-expanded": true }, h("span", { className: "ilsnRa_title" }, title)))),
      h("div", { className: "ilsnRa_body" }, h("div", { "data-slot": "" }, h("div", { "data-slot-item": "" }, body))));
    const environment = sectionCard("environment", "环境",
      h("div", { "data-session-panel-row": "" }, h("span", { "data-row-part": "body" }, h("span", { "data-row-part": "icon", "aria-hidden": "true" }, "\\uD83D\\uDCC1"), h("span", { "data-row-part": "content" }, "插件工厂 · ~/Desktop"))));
    const sections = registrations.filter((r) => r.slot === "conversation.session.panel.section").sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((r) => sectionCard(r.id, typeof r.label === "function" ? r.label() : String(r.label), h(r.Component, { ...props })));
    ReactDOMClient.createRoot(document.getElementById("panel")).render(h("aside", { className: "ilsnRa_panel harnessPanel", "data-session-panel": "docked" }, environment, ...sections));
    log("rendered (session " + MOCK.sessionId.slice(0, 16) + "…)");
  } catch (e) { __harness.errors.push("mount: " + (e && e.stack || e)); log("MOUNT FAILED: " + (e && e.message || e)); }
})();
</script>
</body></html>
`;
const out = path.join(cacheDir, "index.html");
fs.writeFileSync(out, html);
console.log("harness: " + out);
console.log("layout_audit  file://" + out + "?w=864");
console.log("layout_assert file://" + out + "?w=864   (also try ?w=760 for a narrow dock)");
