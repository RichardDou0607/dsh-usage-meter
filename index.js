/**
 * dsh-usage-meter — Host half.
 *
 * Three independent counters beside the shipped composer pills, without
 * touching the shipped packages:
 *
 * - Peak speed record — the fastest single-step decode rate of the session
 *   (tokens ÷ first-token→message time, the same per-step reading the shipped
 *   `sessionStats` unit aggregates) plus the all-time record across sessions.
 * - Project tokens — every billed token of every session whose header cwd is
 *   the current project, counted live from the post-commit `session/event`
 *   feed and backfillable from stored logs through the official read-only
 *   opener. Per-session watermarks make live counting and the scan
 *   exactly-once.
 * - Coding plan / balance — the GLM Coding Plan quota windows and the
 *   DeepSeek balance, fetched from the official APIs with keys resolved
 *   through `ctx.get("credentials")` (never stored by this plugin).
 *
 * State lives in one JSON document under DSH_HOME. Wire: `POST
 * /dsh-usage-meter` (exact webServer route, JSON, same-origin); the Client
 * half calls it.
 */
import os from "node:os";
import path from "node:path";
import {
	addDailyUsage,
	sliceDailySince,
	addProjectUsage,
	emptyBuckets,
	emptyProject,
	emptySessionRecord,
	foldStep,
	isBetterPeak,
	qualifiesForPeak,
	toPeak,
	totalTokens,
} from "./lib/fold.js";
import { StateStore } from "./lib/store.js";
import {
	GLM_HOSTS,
	describeError,
	withResetFallbacks,
	fetchDeepSeekBalance,
	fetchGlmAddOns,
	fetchGlmQuota,
	fetchGlmUsageActivity,
	fetchGlmUsageByModel,
	shanghaiDayRange,
} from "./lib/quota.js";
import { scanAllHistoryDaily, scanProjectHistory } from "./lib/history.js";

/** Route the Client posts to. */
export const ROUTE = "/dsh-usage-meter";
/** Package version reported by `inspect`. */
export const VERSION = "1.0.0";
/** Build stamp shared with the Client half (diagnostics only). */
export const BUILD = "2026-12-16.04";
/** Upper bound on one request body (no images ride this route). */
const MAX_BODY_BYTES = 64 * 1024;
/** Stored sessions one history scan reads at most. */
const MAX_SCAN_SESSIONS = 400;
/** Credential reference names are POSIX shell identifiers. */
const CREDENTIAL_REF = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Characters an HTTP header carries verbatim (dsh-credentials' transport invariant). */
const LEGAL_KEY = /^[\x21-\x7E]+$/;
const ACTIONS = new Set(["snapshot", "refreshQuota", "resetPeak", "resetProject", "scanHistory", "scanDailyHistory", "dailyUsage", "setKey", "unsetKey", "usageActivity", "usageByModel", "inspect"]);
const NO_CWD = "(no-cwd)";
/** The 365-day activity calendar is stable enough to refetch this often. */
const ACTIVITY_TTL_MS = 6 * 60 * 60_000;
/** Month ranges remembered for the by-model breakdown. */
const BY_MODEL_CACHE_LIMIT = 32;

const DEFAULTS = {
	peakMinTokens: 16,
	peakMinDecodeMs: 100,
	quotaRefreshMinutes: 10,
	// Cadence of the Client section's automatic refresh; 0 turns it off.
	autoRefreshSeconds: 60,
	stateFile: "usage-meter/state.json",
	// Candidate credential references, tried in order; the first one that holds a
	// value is used and reported. ZAI_CODING_CN_API_KEY is the reference the
	// common `zai-coding-cn` model provider is configured with.
	glm: { enabled: true, region: "cn", apiKeyEnv: ["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY", "GLM_API_KEY"], planType: null },
	deepseek: { enabled: true, apiKeyEnv: ["DEEPSEEK_API_KEY"] },
};

export class MeterError extends Error {
	constructor(code, message, status = 400) {
		super(message);
		this.name = "MeterError";
		this.code = code;
		this.status = status;
	}
}

/** Credential reference list from a string, an array, or nothing; valid POSIX names only, de-duplicated. */
export function credentialRefs(value, fallback) {
	const list = Array.isArray(value) ? value : [value];
	const out = [];
	for (const item of list) {
		const name = String(item ?? "").trim();
		if (CREDENTIAL_REF.test(name) && !out.includes(name)) out.push(name);
	}
	return out.length > 0 ? out : [...fallback];
}

/** Fill defaults and reject malformed values from the row's `config`. */
export function normalizeConfig(config) {
	const raw = config && typeof config === "object" ? config : {};
	const count = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback);
	const section = (defaults, value) => ({ ...defaults, ...(value && typeof value === "object" ? value : {}) });
	const glm = section(DEFAULTS.glm, raw.glm);
	const deepseek = section(DEFAULTS.deepseek, raw.deepseek);
	for (const provider of [glm, deepseek]) {
		provider.enabled = provider.enabled !== false;
		// Configured references first; the built-in candidates stay as fallbacks so a
		// row that names one reference still finds a key stored under a well-known one.
		const defaults = DEFAULTS[provider === glm ? "glm" : "deepseek"].apiKeyEnv;
		provider.apiKeyEnvs = credentialRefs([...credentialRefs(provider.apiKeyEnv, []), ...defaults], defaults);
		provider.apiKeyEnv = provider.apiKeyEnvs[0];
	}
	glm.region = Object.hasOwn(GLM_HOSTS, glm.region) ? glm.region : DEFAULTS.glm.region;
	const planType = Number(glm.planType);
	glm.planType = Number.isFinite(planType) && planType > 0 ? planType : null;
	return {
		peakMinTokens: count(raw.peakMinTokens, DEFAULTS.peakMinTokens),
		peakMinDecodeMs: count(raw.peakMinDecodeMs, DEFAULTS.peakMinDecodeMs),
		quotaRefreshMinutes: Math.max(1, count(raw.quotaRefreshMinutes, DEFAULTS.quotaRefreshMinutes)),
		autoRefreshSeconds: Math.min(3600, count(raw.autoRefreshSeconds, DEFAULTS.autoRefreshSeconds)),
		stateFile: typeof raw.stateFile === "string" && raw.stateFile !== "" ? raw.stateFile : DEFAULTS.stateFile,
		glm,
		deepseek,
	};
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

function sendJson(response, status, value) {
	response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	response.end(JSON.stringify(value));
}

function readJson(request) {
	return new Promise((resolve, reject) => {
		const decoder = new TextDecoder();
		let text = "";
		let bytes = 0;
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		request.on("data", (chunk) => {
			if (settled) return;
			bytes += typeof chunk === "string" ? chunk.length : chunk.byteLength;
			if (bytes > MAX_BODY_BYTES) {
				fail(new MeterError("INVALID_REQUEST", "请求体过大"));
				return;
			}
			text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
		});
		request.on("error", (error) => fail(error));
		request.on("end", () => {
			if (settled) return;
			settled = true;
			try {
				text += decoder.decode();
				resolve(JSON.parse(text));
			} catch {
				reject(new MeterError("INVALID_REQUEST", "请求体不是合法 JSON"));
			}
		});
	});
}

/** Same-origin fence: browsers send Origin on every POST; local bridges omit it. */
function sameOrigin(request) {
	const origin = request.headers?.origin;
	if (typeof origin !== "string" || origin === "" || origin === "null") return true;
	const host = request.headers?.host;
	return typeof host === "string" && (origin === "http://" + host || origin === "https://" + host);
}

function decodeInput(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw new MeterError("INVALID_REQUEST", "请求体必须是对象");
	if (typeof value.action !== "string" || !ACTIONS.has(value.action)) throw new MeterError("INVALID_REQUEST", "未知的 action");
	const sessionId = typeof value.sessionId === "string" ? value.sessionId : null;
	if (value.action !== "setKey" && value.action !== "unsetKey" && value.action !== "inspect" && sessionId === null) {
		throw new MeterError("INVALID_REQUEST", "sessionId 不能为空");
	}
	switch (value.action) {
		case "resetPeak": {
			const scope = value.scope === "all" ? "all" : "session";
			return { action: value.action, sessionId, scope };
		}
		case "setKey":
		case "unsetKey": {
			if (value.provider !== "glm" && value.provider !== "deepseek") throw new MeterError("INVALID_REQUEST", "provider 必须是 glm 或 deepseek");
			if (value.action === "setKey" && typeof value.value !== "string") throw new MeterError("INVALID_REQUEST", "value 必须是字符串");
			return { action: value.action, provider: value.provider, value: value.action === "setKey" ? value.value : undefined };
		}
		default:
			if (value.action === "refreshQuota") {
				// `force` bypasses the Host's freshness window (the manual button);
				// `maxAgeMs` lets several panels share one fetch (the automatic tick).
				const force = value.force === true;
				const maxAgeMs = typeof value.maxAgeMs === "number" && Number.isFinite(value.maxAgeMs) && value.maxAgeMs >= 0 ? Math.min(value.maxAgeMs, 3_600_000) : null;
				return { action: value.action, sessionId, force, maxAgeMs };
			}
			if (value.action === "dailyUsage") {
				const since = typeof value.since === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.since) ? value.since : null;
				return { action: value.action, sessionId, since };
			}
			if (value.action === "usageActivity" || value.action === "usageByModel") {
				const epoch = (raw, fallback) => (typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : fallback);
				const now = Date.now();
				// A by-model query may name a Beijing calendar month instead of a range.
				let start = epoch(value.startTime, value.action === "usageActivity" ? now - 364 * 86_400_000 : now - 29 * 86_400_000);
				let end = epoch(value.endTime, now);
				if (value.action === "usageByModel" && typeof value.month === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.month)) {
					const [year, month] = value.month.split("-").map(Number);
					if (month >= 1 && month <= 12) {
						start = shanghaiDayRange(value.month.slice(0, 7) + "-01").start;
						end = shanghaiDayRange(`${year + Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}-01`).start - 1;
					}
				}
				if (end < start || end - start > 400 * 86_400_000) throw new MeterError("INVALID_REQUEST", "时间范围无效（最长 400 天）");
				return { action: value.action, sessionId, start, end, force: value.force === true };
			}
			return { action: value.action, sessionId };
	}
}

/* ------------------------------------------------------------------ */
/* plugin                                                              */
/* ------------------------------------------------------------------ */

export const inject = ["sessions"];

export function apply(ctx, config) {
	const cfg = normalizeConfig(config);
	const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
	const store = new StateStore(path.join(dshHome, cfg.stateFile));
	store.load();
	const state = store.get();
	state.daily ??= {};
	state.dailySeq ??= {};
	const folds = new Map();
	const byModelCache = new Map();
	// A live event whose seq is ahead of the daily watermark means the daily
	// aggregate missed some events (an older build, a gap). Heal by running one
	// backfill in the background — throttled, never on the minute poll path.
	let healing = false;
	let healedAt = 0;
	const healDaily = () => {
		if (healing || Date.now() - healedAt < 10 * 60_000) return;
		const sessionData = ctx.get?.("sessionData");
		if (sessionData?.open === undefined) return;
		healing = true;
		healedAt = Date.now();
		scanAllHistoryDaily({ sessionsRoot: path.join(dshHome, "sessions"), sessionData, state, limits: { maxSessions: MAX_SCAN_SESSIONS } })
			.then(() => store.markDirty())
			.catch(() => {})
			.finally(() => { healing = false; });
	};
	let inFlight = null;

	const ensureSession = (s, id, cwd) => {
		let record = s.sessions[id];
		if (record === undefined) {
			record = emptySessionRecord(cwd ?? null);
			record.createdAt = Date.now();
			s.sessions[id] = record;
		} else if (typeof cwd === "string" && cwd !== "" && record.cwd !== cwd) {
			record.cwd = cwd;
		}
		return record;
	};
	const ensureProject = (s, cwd) => {
		let project = s.projects[cwd];
		if (project === undefined) {
			project = emptyProject();
			s.projects[cwd] = project;
		}
		return project;
	};
	const liveSessions = () => {
		try {
			return ctx.sessions?.list?.() ?? [];
		} catch {
			return [];
		}
	};
	for (const live of liveSessions()) ensureSession(state, live.id, live.header?.cwd);

	function onSessionEvent(session, event) {
		if (!session || !event || typeof event.type !== "string") return;
		const id = session.id;
		if (typeof id !== "string") return;
		const cwd = typeof session.header?.cwd === "string" && session.header.cwd !== "" ? session.header.cwd : null;
		const record = ensureSession(state, id, cwd);
		const seq = typeof event.seq === "number" ? event.seq : null;
		// Two independent exactly-once rules: the project's exclusive watermark
		// (`record.throughSeq`, raised by live events and the project scan) and
		// the daily aggregate's contiguous watermark (`state.dailySeq`). An event
		// already folded into the project may still be the next one for the daily
		// aggregate, and vice versa.
		const inProject = seq !== null && seq < record.throughSeq;
		const dailyNext = typeof state.dailySeq[id] === "number" ? state.dailySeq[id] : 0;
		const needDaily = seq !== null && seq === dailyNext;
		if (seq !== null && seq > dailyNext) healDaily();
		if (inProject && !needDaily) return;
		let fold = folds.get(id) ?? null;
		const folded = foldStep(fold, event);
		if (folded.state !== fold) {
			if (folded.state === null) folds.delete(id);
			else folds.set(id, folded.state);
		}
		let counted = false;
		if (!inProject) {
			if (event.type === "step/end") {
				record.steps += 1;
				counted = true;
			}
			if (folded.usage) {
				addProjectUsage(ensureProject(state, cwd ?? NO_CWD), folded.usage, event.time, id);
				record.requests += 1;
				counted = true;
			}
			if (folded.timed) {
				record.timedSteps = (record.timedSteps ?? 0) + 1;
				record.decodeMs += folded.timed.decodeMs;
				record.decodeTokens += folded.timed.outputTokens;
				if (qualifiesForPeak(folded.timed, cfg)) {
					if (isBetterPeak(folded.timed, record.peak)) record.peak = toPeak(folded.timed, id);
					if (isBetterPeak(folded.timed, state.allTime.peak)) {
						state.allTime.peak = toPeak(folded.timed, id);
						state.allTime.updatedAt = Date.now();
					}
				}
				counted = true;
			}
		}
		if (needDaily) {
			// Advance on EVERY contiguous event, not only usage ones: step/start,
			// step/end and attempt events occupy seqs too, and a watermark that
			// stalls on one of them never matches another event again.
			if (folded.usage) addDailyUsage(state.daily, folded.usage, event.time, folded.model ?? null, folded.provider ?? null);
			state.dailySeq[id] = seq + 1;
			store.markDirty();
		}
		if (counted) {
			if (seq !== null) record.throughSeq = Math.max(record.throughSeq, seq + 1);
			record.updatedAt = Date.now();
			store.markDirty();
		}
	}
	ctx.effect(() => ctx.on("session/event", onSessionEvent), "usage-meter: session events");
			ctx.effect(() => () => store.dispose(), "usage-meter: state flush");

		// The daily aggregate covers every model of every provider from DSH's
		// stored sessions, not just what happened since this Host started: one
		// backfill per 12 h, off the activation path.
		const backfillDaily = async (sessionData) => {
			if (sessionData?.open === undefined) return;
			if (typeof state.dailyBackfillAt === "number" && Date.now() - state.dailyBackfillAt < 12 * 60 * 60_000) return;
			try {
				await scanAllHistoryDaily({ sessionsRoot: path.join(dshHome, "sessions"), sessionData, state, limits: { maxSessions: MAX_SCAN_SESSIONS } });
				store.markDirty();
			} catch {
				// keep whatever the live feed already counted
			}
		};
		const scheduleBackfill = (sessionData) => {
			const timer = setTimeout(() => {
				void backfillDaily(sessionData);
			}, 1500);
			timer.unref?.();
			return () => clearTimeout(timer);
		};
		// sessionData may become active after the plugin applies (fresh machine,
		// service restart). ctx.inject runs once it is there — a one-shot
		// ctx.get("sessionData") at 1.5 s would silently skip the backfill forever.
		if (typeof ctx.inject === "function") {
			ctx.inject(["sessionData"], (scope) => {
				scope.effect(() => scheduleBackfill(scope.sessionData), "usage-meter: daily backfill");
			});
		} else {
			ctx.effect(() => scheduleBackfill(ctx.get?.("sessionData")), "usage-meter: daily backfill");
		}

	/* ---------------------------- quota ---------------------------- */

	/**
	 * Resolve the first credential reference that holds a value: the Harness
	 * credential store first, then the launching environment, per name.
	 * @returns `{ value, source, ref }`, or null when none is set.
	 */
	async function resolveKey(names) {
		const credentials = ctx.get?.("credentials");
		for (const name of names) {
			if (credentials?.resolve !== undefined) {
				try {
					const hit = await credentials.resolve(name);
					if (typeof hit?.value === "string" && hit.value.trim() !== "") return { value: hit.value.trim(), source: "credential", ref: name };
				} catch {
					// try the next reference / the launching environment
				}
			}
		}
		for (const name of names) {
			const fromEnv = process.env[name];
			if (typeof fromEnv === "string" && fromEnv.trim() !== "") return { value: fromEnv.trim(), source: "env", ref: name };
		}
		return null;
	}

	async function refreshQuota(force, maxAgeMs = null) {
		if (inFlight !== null) return inFlight;
		const q = state.quota;
		// A provider that found no key last time is re-probed on every call: resolving
		// a credential is local, and the candidate list or the store may have changed.
		const unconfigured = q.glmConfigured === false || q.deepseekConfigured === false;
		const window = maxAgeMs ?? cfg.quotaRefreshMinutes * 60_000;
		if (!force && !unconfigured && typeof q.fetchedAt === "number" && Date.now() - q.fetchedAt < window) return;
		inFlight = (async () => {
			const errors = {};
			const [glmHit, deepseekHit] = await Promise.all([
				cfg.glm.enabled ? resolveKey(cfg.glm.apiKeyEnvs) : Promise.resolve(null),
				cfg.deepseek.enabled ? resolveKey(cfg.deepseek.apiKeyEnvs) : Promise.resolve(null),
			]);
			const glmKey = glmHit?.value ?? null;
			const deepseekKey = deepseekHit?.value ?? null;
			q.glmConfigured = cfg.glm.enabled ? glmKey !== null : null;
			q.deepseekConfigured = cfg.deepseek.enabled ? deepseekKey !== null : null;
			q.glmSource = glmHit?.source ?? null;
			q.deepseekSource = deepseekHit?.source ?? null;
			q.glmRef = glmHit?.ref ?? cfg.glm.apiKeyEnv;
			q.deepseekRef = deepseekHit?.ref ?? cfg.deepseek.apiKeyEnv;
			const tasks = [];
		if (glmKey !== null) {
			tasks.push(
				fetchGlmQuota({ key: glmKey, host: GLM_HOSTS[cfg.glm.region], type: cfg.glm.planType }).then(
						(data) => {
							// The monitor omits nextResetTime when a window rolls over; keep
							// a usable reset time (weekly cycle) / "restored" state (5h).
							q.glm = { ...data, windows: withResetFallbacks(data.windows, q.glm?.windows ?? [], Date.now()) };
							q.glmAt = Date.now();
						},
						(error) => {
							errors.glm = describeError(error);
						},
				),
			);
			// Reset cards + booster packs ride along on the same key; a failure
			// here is reported beside the windows and never hides them.
			tasks.push(
				fetchGlmAddOns({ key: glmKey, host: GLM_HOSTS[cfg.glm.region], targetType: cfg.glm.planType === 2 ? "TEAM" : "PERSONAL" }).then(
					(data) => {
						q.glmAddOns = data;
						q.glmAddOnsAt = Date.now();
					},
					(error) => {
						errors.glmAddOns = describeError(error);
					},
				),
			);
			} else if (cfg.glm.enabled) {
				q.glm = null;
				errors.glm = { code: "NO_KEY", message: "credential " + cfg.glm.apiKeyEnvs.join(" / ") + " is not set" };
			}
			if (deepseekKey !== null) {
				tasks.push(
					fetchDeepSeekBalance({ key: deepseekKey }).then(
						(data) => {
							q.deepseek = data;
							q.deepseekAt = Date.now();
						},
						(error) => {
							errors.deepseek = describeError(error);
						},
					),
				);
			} else if (cfg.deepseek.enabled) {
				q.deepseek = null;
				errors.deepseek = { code: "NO_KEY", message: "credential " + cfg.deepseek.apiKeyEnv + " is not set" };
			}
			await Promise.all(tasks);
			q.errors = errors;
			q.fetchedAt = Date.now();
			store.markDirty();
		})();
		try {
			await inFlight;
		} finally {
			inFlight = null;
		}
	}

	function quotaView() {
		const q = state.quota;
		const limit = cfg.quotaRefreshMinutes * 60_000 * 3;
		const now = Date.now();
		const stale = (at) => typeof at !== "number" || now - at > limit;
		return {
			fetchedAt: q.fetchedAt,
			refreshing: inFlight !== null,
			refreshMinutes: cfg.quotaRefreshMinutes,
			autoRefreshSeconds: cfg.autoRefreshSeconds,
			keyRefs: { glm: q.glmRef ?? cfg.glm.apiKeyEnv, deepseek: q.deepseekRef ?? cfg.deepseek.apiKeyEnv, glmCandidates: cfg.glm.apiKeyEnvs, deepseekCandidates: cfg.deepseek.apiKeyEnvs },
			glm: {
				enabled: cfg.glm.enabled,
				region: cfg.glm.region,
				configured: q.glmConfigured,
				source: q.glmSource,
				stale: q.glm !== null && stale(q.glmAt),
				data: q.glm,
				error: q.errors.glm ?? null,
				addOns: q.glmAddOns ?? null,
				addOnsStale: q.glmAddOns !== null && stale(q.glmAddOnsAt),
				addOnsError: q.errors.glmAddOns ?? null,
			},
			deepseek: { enabled: cfg.deepseek.enabled, configured: q.deepseekConfigured, source: q.deepseekSource, stale: q.deepseek !== null && stale(q.deepseekAt), data: q.deepseek, error: q.errors.deepseek ?? null },
		};
	}

	ctx.effect(() => {
		const timer = setInterval(() => {
			refreshQuota(false).catch(() => {});
		}, cfg.quotaRefreshMinutes * 60_000);
		timer.unref?.();
		return () => clearInterval(timer);
	}, "usage-meter: quota refresh timer");
	// On activation, refresh a reading older than a minute right away (the default
	// window is ten minutes, which would leave a freshly reloaded Host without
	// reset cards / booster packs until the first client tick).
	refreshQuota(false, 60_000).catch(() => {});
	// The credentials service may still be activating during the first probe (the
	// key then silently falls back to the launching environment). If a provider
	// came out unconfigured, re-probe once shortly after startup.
	const quotaRecheck = setTimeout(() => {
		const q = state.quota;
		if (q.glmConfigured === false || q.deepseekConfigured === false) refreshQuota(false).catch(() => {});
	}, 5000);
	quotaRecheck.unref?.();
	ctx.effect(() => () => clearTimeout(quotaRecheck), "usage-meter: quota startup re-check");

	/* ---------------------------- views ---------------------------- */

	/** The GLM key through the same resolution order the quota refresh uses; null when none. */
	async function glmKeyOrNull() {
		if (!cfg.glm.enabled) return null;
		return (await resolveKey(cfg.glm.apiKeyEnvs))?.value ?? null;
	}

	/** Day list + summary for the activity calendar, cached on the state document. */
	async function usageActivity(input) {
		const key = await glmKeyOrNull();
		if (key === null) return { configured: false, start: input.start, end: input.end, days: [], summary: null };
		const q = state.quota;
		const cached = q.glmActivity;
		const fresh = !input.force && cached !== null && cached !== undefined && typeof cached.fetchedAt === "number" && Date.now() - cached.fetchedAt < ACTIVITY_TTL_MS && cached.start <= input.start && cached.end >= input.end;
		if (fresh) return { configured: true, start: cached.start, end: cached.end, days: cached.days, summary: cached.summary, fetchedAt: cached.fetchedAt, cached: true };
		const data = await fetchGlmUsageActivity({ key, host: GLM_HOSTS[cfg.glm.region], start: input.start, end: input.end });
		q.glmActivity = { start: input.start, end: input.end, days: data.days, summary: data.summary, fetchedAt: Date.now() };
		store.markDirty();
		return { configured: true, ...q.glmActivity, cached: false };
	}

	/** Per-model breakdown of one month range, remembered per range. */
	async function usageByModel(input) {
		const key = await glmKeyOrNull();
		if (key === null) return { configured: false, start: input.start, end: input.end, models: [], totalCredits: 0, totalTokens: 0, days: 0, summary: null };
		const cacheKey = input.start + ":" + input.end;
		const cached = byModelCache.get(cacheKey);
		if (!input.force && cached !== undefined && Date.now() - cached.fetchedAt < ACTIVITY_TTL_MS / 4) return { configured: true, ...cached.data, fetchedAt: cached.fetchedAt, cached: true };
		const data = await fetchGlmUsageByModel({ key, host: GLM_HOSTS[cfg.glm.region], start: input.start, end: input.end });
		const record = { start: input.start, end: input.end, ...data, fetchedAt: Date.now() };
		if (byModelCache.size >= BY_MODEL_CACHE_LIMIT) byModelCache.delete(byModelCache.keys().next().value);
		byModelCache.set(cacheKey, record);
		return { configured: true, ...data, start: input.start, end: input.end, fetchedAt: record.fetchedAt, cached: false };
	}

	function projectView(cwd) {
		const project = state.projects[cwd];
		const base = project ?? emptyProject();
		return {
			cwd,
			name: path.basename(cwd) || cwd,
			inputTokens: base.inputTokens,
			outputTokens: base.outputTokens,
			cacheReadTokens: base.cacheReadTokens,
			cacheWriteTokens: base.cacheWriteTokens,
			total: totalTokens(base),
			requests: base.requests,
			sessions: Object.keys(base.sessions).length,
			firstAt: base.firstAt,
			lastAt: base.lastAt,
			scannedAt: base.scannedAt,
			known: project !== undefined,
		};
	}

	function sessionView(sessionId, record, cwd) {
		if (record === undefined) {
			return { id: sessionId, cwd, steps: 0, timedSteps: 0, decodeMs: 0, decodeTokens: 0, avgTps: null, peak: null, requests: 0, counted: false };
		}
		return {
			id: sessionId,
			cwd: record.cwd ?? cwd,
			steps: record.steps,
			timedSteps: record.timedSteps ?? 0,
			decodeMs: record.decodeMs,
			decodeTokens: record.decodeTokens,
			avgTps: record.decodeMs > 0 ? record.decodeTokens / (record.decodeMs / 1000) : null,
			peak: record.peak,
			requests: record.requests,
			counted: record.throughSeq > 0,
		};
	}

	function resolveCwd(sessionId) {
		const live = sessionId === null ? undefined : ctx.sessions?.get?.(sessionId);
		const record = sessionId === null ? undefined : state.sessions[sessionId];
		const liveCwd = live?.header?.cwd;
		if (typeof liveCwd === "string" && liveCwd !== "") return liveCwd;
		if (typeof record?.cwd === "string" && record.cwd !== "") return record.cwd;
		return null;
	}

	function buildSnapshot(sessionId) {
		const record = sessionId === null ? undefined : state.sessions[sessionId];
		const cwd = sessionId === null ? null : resolveCwd(sessionId);
		return {
			build: BUILD,
			limits: { peakMinTokens: cfg.peakMinTokens, peakMinDecodeMs: cfg.peakMinDecodeMs },
			session: sessionId === null ? null : sessionView(sessionId, record, cwd),
			allTime: { peak: state.allTime.peak, updatedAt: state.allTime.updatedAt },
			project: cwd === null ? null : projectView(cwd),
			quota: quotaView(),
		};
	}

	/* --------------------------- actions --------------------------- */

	async function handleAction(input) {
		switch (input.action) {
			case "snapshot": {
				void refreshQuota(false).catch(() => {});
				return buildSnapshot(input.sessionId);
			}
			case "refreshQuota":
				await refreshQuota(input.force === true, input.maxAgeMs);
				return quotaView();
			case "resetPeak": {
				if (input.scope === "all") {
					state.allTime = { peak: null, updatedAt: Date.now() };
				} else {
					const record = input.sessionId === null ? undefined : state.sessions[input.sessionId];
					if (record !== undefined) record.peak = null;
				}
				store.markDirty();
				const snapshot = buildSnapshot(input.sessionId);
				return { session: snapshot.session, allTime: snapshot.allTime };
			}
			case "resetProject": {
				const cwd = resolveCwd(input.sessionId);
				if (cwd === null) throw new MeterError("NO_PROJECT", "当前会话没有项目目录", 409);
				delete state.projects[cwd];
				// Cold sessions lose their watermark so the next history scan rebuilds
				// them; live sessions keep theirs so nothing after the reset is
				// counted twice.
				const liveIds = new Set(liveSessions().map((live) => live.id));
				for (const [id, record] of Object.entries(state.sessions)) {
					if (record.cwd === cwd && !liveIds.has(id)) record.throughSeq = 0;
				}
				store.markDirty();
				return projectView(cwd);
			}
			case "scanHistory": {
				const cwd = resolveCwd(input.sessionId);
				if (cwd === null) throw new MeterError("NO_PROJECT", "当前会话没有项目目录", 409);
				const sessionData = ctx.get?.("sessionData");
				if (sessionData?.open === undefined) throw new MeterError("SESSION_DATA_UNAVAILABLE", "Host 的 sessionData 服务不可用", 503);
				const result = await scanProjectHistory({
					sessionsRoot: path.join(dshHome, "sessions"),
					cwd,
					sessionData,
					state,
					limits: { peakMinTokens: cfg.peakMinTokens, peakMinDecodeMs: cfg.peakMinDecodeMs, maxSessions: MAX_SCAN_SESSIONS },
					ensureProject,
					ensureSession,
				});
				store.markDirty();
				return { ...result, added: { ...result.added }, project: projectView(cwd), session: input.sessionId === null ? null : sessionView(input.sessionId, state.sessions[input.sessionId], cwd) };
			}
			case "usageActivity":
				return usageActivity(input);
			case "usageByModel":
				return usageByModel(input);
			case "dailyUsage": {
				// Cheap read of the in-memory aggregate (kept current by live events).
				// With `since` only the days from that date on are sent, so the
				// minute poll costs a few hundred bytes and never scans a session.
				const since = input.since ?? null;
				return { days: sliceDailySince(state.daily ?? {}, since), backfillAt: state.dailyBackfillAt ?? null, since };
			}
			case "scanDailyHistory": {
				const sessionData = ctx.get?.("sessionData");
				if (sessionData?.open === undefined) throw new MeterError("SESSION_DATA_UNAVAILABLE", "Host 的 sessionData 服务不可用", 503);
				const result = await scanAllHistoryDaily({ sessionsRoot: path.join(dshHome, "sessions"), sessionData, state, limits: { maxSessions: MAX_SCAN_SESSIONS } });
				store.markDirty();
				return { ...result, added: { ...result.added }, days: Object.keys(state.daily ?? {}).length };
			}
			case "setKey":
			case "unsetKey": {
				const provider = input.provider === "glm" ? cfg.glm : cfg.deepseek;
				const credentials = ctx.get?.("credentials");
				if (credentials === undefined || (input.action === "setKey" ? credentials.set : credentials.unset) === undefined) {
					throw new MeterError("CREDENTIALS_UNAVAILABLE", "Host 的 credentials 服务不可用", 503);
				}
				if (input.action === "setKey") {
					const value = String(input.value ?? "").trim();
					if (!LEGAL_KEY.test(value)) throw new MeterError("INVALID_KEY", "Key 不能为空，且只能包含可见 ASCII 字符");
					// A key typed here always lands in the primary reference.
					await credentials.set(provider.apiKeyEnv, value);
				} else {
					// Remove the reference that actually resolved, so an alias cannot linger.
					const resolved = input.provider === "glm" ? state.quota.glmRef : state.quota.deepseekRef;
					await credentials.unset(resolved ?? provider.apiKeyEnv);
					const q = state.quota;
					if (input.provider === "glm") {
						q.glm = null;
						q.glmAt = null;
						q.glmAddOns = null;
						q.glmAddOnsAt = null;
						q.glmActivity = null;
						byModelCache.clear();
					} else {
						q.deepseek = null;
						q.deepseekAt = null;
					}
				}
				await refreshQuota(true);
				return quotaView();
			}
			case "inspect":
				return {
					build: BUILD,
					version: VERSION,
					stateFile: store.file,
					config: cfg,
					sessions: Object.keys(state.sessions).length,
					projects: Object.keys(state.projects).length,
					allTimePeak: state.allTime.peak,
					quota: quotaView(),
				};
			default:
				throw new MeterError("INVALID_REQUEST", "未知的 action");
		}
	}

	async function handleRequest(request, response) {
		if (request.method !== "POST") {
			response.writeHead(405, { allow: "POST" });
			response.end();
			return;
		}
		const contentType = request.headers?.["content-type"];
		if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json")) {
			sendJson(response, 415, { ok: false, error: { code: "INVALID_REQUEST", message: "需要 application/json" } });
			return;
		}
		if (!sameOrigin(request)) {
			sendJson(response, 403, { ok: false, error: { code: "FORBIDDEN", message: "仅允许同源请求" } });
			return;
		}
		try {
			const input = decodeInput(await readJson(request));
			sendJson(response, 200, { ok: true, value: await handleAction(input) });
		} catch (error) {
			const known = error instanceof MeterError;
			sendJson(response, known ? error.status : 500, {
				ok: false,
				error: { code: known ? error.code : "INTERNAL", message: error instanceof Error ? error.message : String(error) },
			});
		}
	}

	// Register the HTTP route through a webServer dependency injection, like the
	// shipped Host plugins do. Reading ctx.get("webServer") once at apply time was
	// a startup race: the plugin could apply before the webServer fiber became
	// active, get undefined, and never register — every Client request then hit
	// the static fallback and came back HTTP 405 until the plugin was toggled.
	// ctx.inject runs the callback when webServer is available and re-runs it if
	// the service restarts, so the route is always registered.
	const registerRoute = (scope) => {
		scope.effect(() => scope.webServer.register({ kind: "exact", path: ROUTE, handler: handleRequest }), "usage-meter: HTTP route");
	};
	if (typeof ctx.inject === "function") {
		ctx.inject(["webServer"], (scope) => registerRoute(scope));
	} else {
		// Minimal contexts (unit tests) may expose only ctx.get.
		const webServer = ctx.get?.("webServer");
		if (webServer?.register !== undefined) registerRoute({ effect: ctx.effect, webServer });
		else console.warn("[usage-meter] webServer unavailable; the Client half cannot reach the Host");
	}
}

export const ROUTE_PATH = ROUTE;
export { emptyBuckets };
