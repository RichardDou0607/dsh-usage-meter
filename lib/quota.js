/**
 * dsh-usage-meter — official quota / balance APIs.
 *
 * GLM Coding Plan (Zhipu / Z.AI): `GET <host>/api/monitor/usage/quota/limit`
 * authenticates with the RAW key in `authorization` (NO Bearer prefix; a Bearer
 * prefix is rejected). Hosts: open.bigmodel.cn (CN) / api.z.ai (intl).
 * `data.limits[]` windows: unit 3 = 5-hour cycle, unit 6 = weekly; `usage` is
 * the cap, `currentValue` the used amount, `nextResetTime` epoch ms.
 *
 * Plan add-ons (same raw-key auth, BigModel CN): reset cards
 * `GET /api/biz/customer-package-reset/list?targetType=PERSONAL` →
 * `data.fiveHourResets[] / weekResets[]` of `{ recordId, grantType,
 * expireTime "YYYY-MM-DD HH:mm:ss" (Beijing time), available }`; booster
 * packs `GET /api/biz/boosterPack/orders?tab=ACTIVE` → `data[]` of
 * `{ productName, usedQuota, totalQuota, effectiveTime, expireTime, inUse,
 * displayStatus, refundable, amount }`, summarized by
 * `GET /api/biz/boosterPack/usage/remaining` → `{ remainingPercent,
 * packageCount, unusedPackCount, nearestExpireTime }`.
 *
 * DeepSeek balance: `GET https://api.deepseek.com/user/balance` with
 * `Authorization: Bearer <key>` → `{ is_available, balance_infos[] }`.
 */
const DEFAULT_TIMEOUT_MS = 15000;

export const GLM_HOSTS = Object.freeze({ cn: "https://open.bigmodel.cn", intl: "https://api.z.ai" });

export const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";

function nonNegative(value) {
	const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

async function getJson(url, headers, timeoutMs, fetchImpl) {
	const doFetch = fetchImpl ?? globalThis.fetch;
	if (typeof doFetch !== "function") {
		throw Object.assign(new Error("fetch is unavailable in this Host"), { code: "FETCH_UNAVAILABLE" });
	}
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	timer.unref?.();
	try {
		const response = await doFetch(url, { method: "GET", headers, signal: controller.signal, redirect: "error" });
		const text = await response.text();
		let body = null;
		try {
			body = JSON.parse(text);
		} catch {
			body = null;
		}
		if (!response.ok) {
			const detail = body?.msg ?? body?.message ?? body?.error?.message;
			throw Object.assign(new Error("HTTP " + String(response.status) + (detail ? ": " + String(detail) : "")), {
				code: "HTTP_" + String(response.status),
				status: response.status,
			});
		}
		return body;
	} catch (error) {
		if (error?.name === "AbortError") throw Object.assign(new Error("request timed out"), { code: "TIMEOUT" });
		throw error;
	} finally {
		clearTimeout(timer);
	}
}

const WINDOW_RANK = { "5h": 0, week: 1, other: 2 };

/**
 * Parse the GLM quota/limit response.
 * @param body - parsed JSON.
 * @returns `{ level, windows: [{ type, unit, kind, used, total, remaining, percentage, resetAt }] }`.
 * @throws {code: 'NO_PLAN'} when the account has no coding plan (empty `data`).
 */
export function parseGlmQuota(body) {
	const data = body?.data;
	if (!data || typeof data !== "object" || !Array.isArray(data.limits) || data.limits.length === 0) {
		const message = typeof body?.msg === "string" && body.msg !== "" ? body.msg : "no coding plan on this key";
		throw Object.assign(new Error(message), { code: "NO_PLAN" });
	}
	const windows = [];
	for (const raw of data.limits) {
		if (!raw || typeof raw !== "object") continue;
		const total = nonNegative(raw.usage);
		if (total === null || total <= 0) continue;
		const remainingRaw = nonNegative(raw.remaining);
		const used = nonNegative(raw.currentValue) ?? (remainingRaw !== null ? Math.max(0, total - remainingRaw) : 0);
		const unit = typeof raw.unit === "number" ? raw.unit : null;
		windows.push({
			type: typeof raw.type === "string" ? raw.type : "UNKNOWN",
			unit,
			kind: unit === 3 ? "5h" : unit === 6 ? "week" : "other",
			used,
			total,
			remaining: Math.max(0, total - used),
			percentage: Math.max(0, Math.min(100, Math.round((used / total) * 100))),
			resetAt: nonNegative(raw.nextResetTime),
		});
	}
	if (windows.length === 0) throw Object.assign(new Error("no quota windows on this key"), { code: "NO_PLAN" });
	windows.sort((left, right) => (WINDOW_RANK[left.kind] ?? 2) - (WINDOW_RANK[right.kind] ?? 2));
	return { level: String(data.planName ?? data.level ?? "").trim(), windows };
}

/**
 * Fill gaps in the reset times the monitor leaves at a window rollover.
 *
 * - The weekly window runs on a fixed 7-day cycle from the plan start. When the
 *   API omits nextResetTime at its rollover, the next reset is the last known
 *   weekly reset + 7 days, advanced until it is in the future (resetAtDerived).
 * - The 5-hour window is a SLIDING window (quota refreshes 5 h after each
 *   request), so an empty window has no pending reset and the API sends no
 *   nextResetTime. Mark it `fresh` so the UI says "restored" instead of
 *   "reset time unknown".
 *
 * @param windows - freshly parsed windows.
 * @param previous - the last stored windows (the weekly anchor).
 * @param now - epoch ms.
 */
export function withResetFallbacks(windows, previous, now = Date.now()) {
	const WEEK_MS = 7 * 86_400_000;
	const anchor = (kind) => {
		const hit = (Array.isArray(previous) ? previous : []).find((window) => window && window.kind === kind && typeof window.resetAt === "number" && Number.isFinite(window.resetAt));
		return hit === undefined ? null : hit.resetAt;
	};
	return (Array.isArray(windows) ? windows : []).map((window) => {
		if (window === null || typeof window !== "object") return window;
		if (typeof window.resetAt === "number" && Number.isFinite(window.resetAt)) return window;
		if (window.kind === "week") {
			let next = anchor("week");
			if (next !== null) {
				while (next <= now) next += WEEK_MS;
				return { ...window, resetAt: next, resetAtDerived: true };
			}
		}
		if (window.used === 0) return { ...window, fresh: true };
		return window;
	});
}

/**
 * Parse the DeepSeek balance response.
 * @returns `{ isAvailable, balances: [{ currency, total, granted, toppedUp }] }`.
 */
export function parseDeepSeekBalance(body) {
	if (!body || typeof body !== "object" || !Array.isArray(body.balance_infos)) {
		throw Object.assign(new Error("unexpected balance response"), { code: "BAD_RESPONSE" });
	}
	const balances = [];
	for (const info of body.balance_infos) {
		if (!info || typeof info !== "object") continue;
		const currency = String(info.currency ?? "").trim();
		if (currency === "") continue;
		balances.push({ currency, total: nonNegative(info.total_balance) ?? 0, granted: nonNegative(info.granted_balance) ?? 0, toppedUp: nonNegative(info.topped_up_balance) ?? 0 });
	}
	return { isAvailable: body.is_available === true, balances };
}

/** Fetch the GLM Coding Plan quota for one key. */
export async function fetchGlmQuota({ key, host, type = null, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const base = String(host ?? GLM_HOSTS.cn).replace(/\/+$/, "");
	const query = type === null || type === undefined || type === "" ? "" : "?type=" + encodeURIComponent(String(type));
	const body = await getJson(
		base + "/api/monitor/usage/quota/limit" + query,
		{ authorization: key, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8", "content-type": "application/json" },
		timeoutMs,
		fetchImpl,
	);
	return parseGlmQuota(body);
}

/** Fetch the DeepSeek account balance for one key. */
export async function fetchDeepSeekBalance({ key, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const body = await getJson(DEEPSEEK_BALANCE_URL, { authorization: "Bearer " + key, accept: "application/json" }, timeoutMs, fetchImpl);
	return parseDeepSeekBalance(body);
}

/** Compact, JSON-safe error for the wire. */
export function describeError(error) {
	return {
		code: typeof error?.code === "string" ? error.code : "ERROR",
		status: typeof error?.status === "number" ? error.status : undefined,
		message: String(error?.message ?? error),
	};
}

/* ---------------------------------------------------------------- */
/* GLM daily usage: per-model breakdown + activity calendar          */
/* ---------------------------------------------------------------- */

/**
 * The monitor endpoints take Beijing wall-clock strings without an offset
 * ("2026-12-15 00:00:00"); format an epoch that way.
 */
export function shanghaiWallClock(ms) {
	const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
	const get = (type) => parts.find((part) => part.type === type)?.value ?? "00";
	return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

/** Day start/end of a Beijing calendar date given as "YYYY-MM-DD". */
export function shanghaiDayRange(date) {
	const start = Date.parse(date + "T00:00:00+08:00");
	return { start, end: start + 86_400_000 - 1 };
}

const numericString = (value) => {
	const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/**
 * `/api/monitor/credit-usage/activity` → one entry per day with the credits
 * spent, plus the account's streak / peak summary.
 */
export function parseGlmUsageActivity(body) {
	const data = body?.data;
	const series = data?.series;
	if (!data || typeof data !== "object" || !Array.isArray(series)) throw Object.assign(new Error("unexpected activity response"), { code: "BAD_RESPONSE" });
	const days = series
		.filter((item) => item && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date))
		.map((item) => ({ date: item.date, credits: numericString(item.totalCredits) ?? 0, tokens: numericString(item.totalTokens) ?? 0, mcpCalls: numericString(item.mcpCalls) ?? 0 }));
	const summary = data.summary && typeof data.summary === "object" ? data.summary : {};
	return {
		days,
		summary: {
			totalTokens: numericString(summary.totalTokens) ?? 0,
			peakDailyTokens: numericString(summary.peakDailyTokens) ?? 0,
			peakDailyTokensDate: typeof summary.peakDailyTokensDate === "string" ? summary.peakDailyTokensDate : null,
			currentStreakDays: numericString(summary.currentStreakDays) ?? 0,
			longestStreakDays: numericString(summary.longestStreakDays) ?? 0,
		},
	};
}

/**
 * `/api/monitor/credit-usage/usage-detail?usageType=MODEL` → per model the
 * per-day token and credit series of the queried range. Every model keeps its
 * daily credit series so a calendar could stack by model later.
 */
export function parseGlmUsageByModel(body) {
	const data = body?.data;
	const list = data?.modelUsage?.modelDataList;
	if (!data || typeof data !== "object" || !Array.isArray(list)) throw Object.assign(new Error("unexpected usage-detail response"), { code: "BAD_RESPONSE" });
	const series = (values) => (Array.isArray(values) ? values.map((value) => numericString(value) ?? 0) : []);
	const models = list
		.filter((item) => item && typeof item === "object")
		.map((item) => {
			const creditsByDay = series(item.totalCreditsUsage);
			const tokensByDay = series(item.totalTokensUsage);
			return {
				code: typeof item.modelCode === "string" ? item.modelCode : "unknown",
				name: typeof item.modelName === "string" && item.modelName !== "" ? item.modelName : String(item.modelCode ?? "unknown"),
				creditsByDay,
				tokensByDay,
				credits: creditsByDay.reduce((sum, value) => sum + value, 0),
				tokens: tokensByDay.reduce((sum, value) => sum + value, 0),
			};
		})
		.filter((model) => model.credits > 0 || model.tokens > 0)
		.sort((left, right) => right.credits - left.credits);
	const summary = data.summary && typeof data.summary === "object" ? data.summary : {};
	const read = (key) => numericString(summary[key]?.value) ?? null;
	return {
		days: Math.max(0, ...models.map((model) => model.creditsByDay.length)),
		totalCredits: models.reduce((sum, model) => sum + model.credits, 0),
		totalTokens: models.reduce((sum, model) => sum + model.tokens, 0),
		models,
		summary: { totalCredits: read("totalCredits"), averageDailyCredits: read("averageDailyCredits"), cacheHitRate: read("cacheHitRate"), offPeakUsageRate: read("offPeakUsageRate") },
	};
}

/** Fetch the activity calendar covering `[start, end]` epoch ms (Beijing wall-clock on the wire). */
export async function fetchGlmUsageActivity({ key, host, start, end, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const base = String(host ?? GLM_HOSTS.cn).replace(/\/+$/, "");
	const query = "startTime=" + encodeURIComponent(shanghaiWallClock(start)) + "&endTime=" + encodeURIComponent(shanghaiWallClock(end)) + "&type=1";
	const body = await getJson(base + "/api/monitor/credit-usage/activity?" + query, GLM_ADDON_HEADERS(key), timeoutMs, fetchImpl);
	return parseGlmUsageActivity(body);
}

/** Fetch the per-model breakdown of `[start, end]` epoch ms. */
export async function fetchGlmUsageByModel({ key, host, start, end, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const base = String(host ?? GLM_HOSTS.cn).replace(/\/+$/, "");
	const query = "startTime=" + encodeURIComponent(shanghaiWallClock(start)) + "&endTime=" + encodeURIComponent(shanghaiWallClock(end)) + "&type=1&usageType=MODEL";
	const body = await getJson(base + "/api/monitor/credit-usage/usage-detail?" + query, GLM_ADDON_HEADERS(key), timeoutMs, fetchImpl);
	return parseGlmUsageByModel(body);
}

/* ---------------------------------------------------------------- */
/* GLM plan add-ons: reset cards + booster packs                     */
/* ---------------------------------------------------------------- */

const GLM_ADDON_HEADERS = (key) => ({ authorization: key, "accept-language": "zh-CN,zh;q=0.9,en;q=0.8", "content-type": "application/json" });
const BEIJING_WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * Epoch ms of a BigModel console timestamp. Console strings carry no offset
 * and are Beijing wall-clock time ("2026-12-22 23:59:59"); epoch numbers and
 * ISO strings pass through. Null when unparseable.
 */
export function parseBeijingTime(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value > 0 ? value : null;
	if (typeof value !== "string" || value.trim() === "") return null;
	const text = value.trim();
	const ms = Date.parse(BEIJING_WALL_CLOCK.test(text) ? text.replace(" ", "T") + "+08:00" : text);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * Normalize the reset-card list. Each card keeps its own expiry (they expire
 * independently); `available` is the server's flag, `expireAt` epoch ms.
 * @returns `{ fiveHour, week, lastFiveHourAt, lastWeekAt }` with card arrays.
 */
export function parseGlmResetCards(body) {
	const data = body?.data;
	if (!data || typeof data !== "object" || Array.isArray(data)) throw Object.assign(new Error("unexpected reset-card response"), { code: "BAD_RESPONSE" });
	const cards = (list) =>
		(Array.isArray(list) ? list : [])
			.filter((item) => item && typeof item === "object")
			.map((item) => ({
				recordId: typeof item.recordId === "number" || typeof item.recordId === "string" ? item.recordId : null,
				grantType: typeof item.grantType === "string" ? item.grantType : null,
				available: item.available === true,
				expireAt: parseBeijingTime(item.expireTime),
			}));
	return {
		fiveHour: cards(data.fiveHourResets),
		week: cards(data.weekResets),
		lastFiveHourAt: parseBeijingTime(data.lastFiveHourResetTime),
		lastWeekAt: parseBeijingTime(data.lastWeekResetTime),
	};
}

/** Active booster packs, soonest expiry first; `displayStatus` names why one left the active list. */
export function parseGlmBoosterOrders(body) {
	const list = body?.data;
	if (!Array.isArray(list)) throw Object.assign(new Error("unexpected booster-pack response"), { code: "BAD_RESPONSE" });
	const packs = list
		.filter((item) => item && typeof item === "object")
		.map((item) => ({
			name: typeof item.productName === "string" && item.productName !== "" ? item.productName : "booster pack",
			used: nonNegative(item.usedQuota) ?? 0,
			total: nonNegative(item.totalQuota) ?? 0,
			effectiveAt: parseBeijingTime(item.effectiveTime),
			expireAt: parseBeijingTime(item.expireTime),
			inUse: item.inUse === true,
			status: typeof item.displayStatus === "string" && item.displayStatus !== "" ? item.displayStatus : null,
			// The console's rule for a gifted pack: not refundable and paid 0.
			gift: item.refundable === false && Number(item.amount) === 0,
		}));
	packs.sort((left, right) => (left.expireAt ?? Infinity) - (right.expireAt ?? Infinity));
	return packs;
}

/** Account-level booster summary shown beside the pack list. */
export function parseGlmBoosterRemaining(body) {
	const data = body?.data;
	if (!data || typeof data !== "object" || Array.isArray(data)) throw Object.assign(new Error("unexpected booster summary response"), { code: "BAD_RESPONSE" });
	const percent = nonNegative(data.remainingPercent);
	return {
		remainingPercent: percent !== null ? Math.min(100, percent) : null,
		packageCount: Math.floor(nonNegative(data.packageCount) ?? 0),
		unusedPackCount: Math.floor(nonNegative(data.unusedPackCount) ?? 0),
		nearestExpireTime: parseBeijingTime(data.nearestExpireTime),
	};
}

/**
 * Fetch reset cards and booster packs. The three reads are independent: a
 * failed one leaves its slot null and records an error, so the plan windows
 * and the other add-ons still render.
 * @returns `{ resetCards, boosterPacks, boosterRemaining, errors }`
 */
export async function fetchGlmAddOns({ key, host, targetType = "PERSONAL", fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const base = String(host ?? GLM_HOSTS.cn).replace(/\/+$/, "");
	const headers = GLM_ADDON_HEADERS(key);
	const read = async (path, parse) => {
		try {
			return { ok: true, value: parse(await getJson(base + path, headers, timeoutMs, fetchImpl)) };
		} catch (error) {
			return { ok: false, error: describeError(error) };
		}
	};
	const [resetCards, boosterPacks, boosterRemaining] = await Promise.all([
		read("/api/biz/customer-package-reset/list?targetType=" + encodeURIComponent(targetType), parseGlmResetCards),
		read("/api/biz/boosterPack/orders?tab=ACTIVE", parseGlmBoosterOrders),
		read("/api/biz/boosterPack/usage/remaining", parseGlmBoosterRemaining),
	]);
	const errors = {};
	if (!resetCards.ok) errors.resetCards = resetCards.error;
	if (!boosterPacks.ok) errors.boosterPacks = boosterPacks.error;
	if (!boosterRemaining.ok) errors.boosterRemaining = boosterRemaining.error;
	return {
		resetCards: resetCards.ok ? resetCards.value : null,
		boosterPacks: boosterPacks.ok ? boosterPacks.value : null,
		boosterRemaining: boosterRemaining.ok ? boosterRemaining.value : null,
		errors,
	};
}
