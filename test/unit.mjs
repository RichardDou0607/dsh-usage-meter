/**
 * dsh-usage-meter — unit tests for the pure folds, parsers, history scan,
 * config normalization, and the JSON state store.
 * Run: node --test test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
	addDailyUsage,
	addProjectUsage,
	dayKeyOf,
	emptyBuckets,
	emptyProject,
	firstTokenTimeOf,
	foldStep,
	formatCompact,
	formatTps,
	isBetterPeak,
	modelKeyOf,
	sliceDailySince,
	normalizeCwd,
	percentOf,
	qualifiesForPeak,
	toPeak,
	usageBuckets,
} from "../lib/fold.js";
import {
	fetchGlmAddOns,
	fetchGlmUsageActivity,
	fetchGlmUsageByModel,
	parseBeijingTime,
	parseDeepSeekBalance,
	parseGlmBoosterOrders,
	parseGlmBoosterRemaining,
	withResetFallbacks,
	parseGlmQuota,
	parseGlmResetCards,
	parseGlmUsageActivity,
	parseGlmUsageByModel,
	shanghaiDayRange,
	shanghaiWallClock,
} from "../lib/quota.js";
import { scanAllHistoryDaily, scanProjectHistory } from "../lib/history.js";
import { StateStore, defaultState } from "../lib/store.js";
import { normalizeConfig } from "../index.js";

const LIMITS = { peakMinTokens: 16, peakMinDecodeMs: 100 };
const ev = (type, seq, time, data) => ({ type, seq, time, data });

test("firstTokenTimeOf mirrors the dsh-llm reading over raw chunks and packed runs", () => {
	const raw = [{ type: "chunk", time: 10, chunk: { type: "block-start", index: 0, blockType: "text" } }, { type: "chunk", time: 20, chunk: { type: "text-delta", index: 0, text: "" } }, { type: "chunk", time: 30, chunk: { type: "text-delta", index: 0, text: "h" } }];
	assert.equal(firstTokenTimeOf(raw), 30);
	const reasoningRun = [{ type: "reasoning-chunks", time0: 100, index: 0, dt: [5, 7], texts: ["", "think"] }];
	assert.equal(firstTokenTimeOf(reasoningRun), 105);
	const namedToolRun = [{ type: "tool-call-chunks", time0: 500, index: 0, dt: [], id: "c1", name: "bash", args: [""] }];
	assert.equal(firstTokenTimeOf(namedToolRun), 500);
	const toolRun = [{ type: "tool-call-chunks", time0: 500, index: 0, dt: [3, 4], id: "c1", args: ["", "{"] }];
	assert.equal(firstTokenTimeOf(toolRun), 503);
	assert.equal(firstTokenTimeOf([{ type: "chunk", time: 1, chunk: { type: "usage", usage: {} } }]), null);
	assert.equal(firstTokenTimeOf(undefined), null);
});

test("foldStep times a step from its first token and reports usage once", () => {
	let state = null;
	let folded = foldStep(state, ev("step/start", 1, 1000, { turn: 1, step: 0 }));
	assert.deepEqual(folded.state, { turn: 1, step: 0, startTime: 1000, firstTokenTime: null });
	state = folded.state;
	folded = foldStep(state, ev("assistant/attempt", 2, 1300, { turn: 1, step: 0, stream: [{ type: "chunk", time: 1100, chunk: { type: "text-delta", index: 0, text: "a" } }] }));
	assert.equal(folded.state.firstTokenTime, 1100);
	assert.equal(folded.timed, null);
	state = folded.state;
	folded = foldStep(state, ev("assistant/message", 3, 4100, { turn: 1, step: 0, usage: { inputTokens: 100, outputTokens: 120, cacheReadTokens: 40 }, message: { source: { kind: "model", provider: "p", model: "m" } }, stream: [] }));
	assert.equal(folded.state, null);
	assert.equal(folded.timed.decodeMs, 3000);
	assert.equal(folded.timed.tps, 40);
	assert.equal(folded.timed.model, "m");
	assert.deepEqual(folded.usage, { inputTokens: 100, outputTokens: 120, cacheReadTokens: 40, cacheWriteTokens: 0 });
	assert.equal(qualifiesForPeak(folded.timed, LIMITS), true);
	assert.equal(qualifiesForPeak({ ...folded.timed, outputTokens: 5 }, LIMITS), false);
	assert.equal(qualifiesForPeak({ ...folded.timed, decodeMs: 50 }, LIMITS), false);
	assert.equal(qualifiesForPeak(null, LIMITS), false);
	assert.equal(qualifiesForPeak({ ...folded.timed, tps: null }, LIMITS), false);
});

test("foldStep restarts decode timing on llm/retry-started", () => {
	let state = foldStep(null, ev("step/start", 1, 1000, { turn: 1, step: 0 })).state;
	state = foldStep(state, ev("assistant/attempt", 2, 1200, { turn: 1, step: 0, stream: [{ type: "chunk", time: 1100, chunk: { type: "text-delta", index: 0, text: "x" } }] })).state;
	assert.equal(state.firstTokenTime, 1100);
	state = foldStep(state, ev("llm/retry-started", 3, 1400, { turn: 1, step: 0 })).state;
	assert.equal(state.firstTokenTime, null);
	state = foldStep(state, ev("assistant/attempt", 4, 1600, { turn: 1, step: 0, stream: [{ type: "chunk", time: 1500, chunk: { type: "reasoning-delta", index: 0, text: "r" } }] })).state;
	assert.equal(state.firstTokenTime, 1500);
	const folded = foldStep(state, ev("assistant/message", 5, 2500, { turn: 1, step: 0, usage: { inputTokens: 9, outputTokens: 100 } }));
	assert.equal(folded.timed.decodeMs, 1000);
	assert.equal(folded.timed.tps, 100);
	assert.equal(folded.timed.provider, null);
});

test("foldStep ignores other steps and keeps usage of a message without an open step", () => {
	const folded = foldStep(null, ev("assistant/message", 9, 500, { turn: 2, step: 1, usage: { inputTokens: 1, outputTokens: 2 } }));
	assert.equal(folded.state, null);
	assert.deepEqual(folded.usage, { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 });
	const state = foldStep(null, ev("step/start", 1, 1, { turn: 1, step: 0 })).state;
	assert.equal(foldStep(state, ev("step/end", 2, 2, { turn: 1, step: 1 })).state, state);
	assert.equal(foldStep(state, ev("step/end", 3, 3, { turn: 1, step: 0 })).state, null);
	assert.equal(foldStep(state, ev("tool/call", 4, 4, { turn: 1, step: 0 })).state, state);
	assert.equal(usageBuckets(undefined), null);
	assert.equal(usageBuckets({ inputTokens: "x" }), null);
});

test("peak records compare by rate", () => {
	const slow = { tps: 10, outputTokens: 20, decodeMs: 2000, at: 1, turn: 1, step: 0, provider: null, model: null };
	const fast = { ...slow, tps: 90 };
	assert.equal(isBetterPeak(slow, null), true);
	assert.equal(isBetterPeak(slow, toPeak(fast, "s")), false);
	assert.equal(isBetterPeak(fast, toPeak(slow, "s")), true);
	assert.equal(toPeak(fast, "s").sessionId, "s");
});

test("project accumulation adds every bucket and tracks sessions and times", () => {
	const project = emptyProject();
	addProjectUsage(project, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 }, 2000, "a");
	addProjectUsage(project, { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, 1000, "b");
	assert.deepEqual([project.inputTokens, project.outputTokens, project.cacheReadTokens, project.cacheWriteTokens, project.requests], [11, 6, 2, 1, 2]);
	assert.equal(Object.keys(project.sessions).length, 2);
	assert.equal(project.firstAt, 1000);
	assert.equal(project.lastAt, 2000);
});

test("normalizeCwd matches the shipped JSONL project directory names", () => {
	assert.equal(normalizeCwd("/Users/richard_dou/Desktop/插件工厂"), "--Users-richard_dou-Desktop-~63D2~4EF6~5DE5~5382--");
	assert.equal(normalizeCwd("/Users/richard_dou/Desktop/IDE开发"), "--Users-richard_dou-Desktop-IDE~5F00~53D1--");
	assert.equal(normalizeCwd("/home/me/proj"), "--home-me-proj--");
	assert.equal(normalizeCwd(""), "_no-cwd");
	assert.equal(normalizeCwd(undefined), "_no-cwd");
	// Shipped projectKey parity: drive colon, collapsed separator runs, ~ escape, padding, spaces.
	assert.equal(normalizeCwd("C:\\Users\\me\\proj"), "--C-Users-me-proj--");
	// A trailing separator stays as a hyphen in the shipped key (only leading `-` is stripped).
	assert.equal(normalizeCwd("/home//me/proj/"), "--home-me-proj---");
	assert.equal(normalizeCwd("/home//me/proj"), "--home-me-proj--");
	assert.equal(normalizeCwd("/home/me/~x"), "--home-me-~007Ex--");
	assert.equal(normalizeCwd("/Users/me/My Docs"), "--Users-me-My~0020Docs--");
	assert.equal(normalizeCwd("///"), "--root--");
});

test("formatters stay compact and honest", () => {
	assert.equal(formatCompact(517), "517");
	assert.equal(formatCompact(12_234), "12.2K");
	assert.equal(formatCompact(1_234_567), "1.2M");
	assert.equal(formatTps(142.34), "142");
	assert.equal(formatTps(42.57), "42.6");
	assert.equal(formatTps(null), "—");
	assert.equal(percentOf(1, 4), 25);
	assert.equal(percentOf(1, 0), null);
});

test("parseGlmQuota reads 5-hour and weekly windows and orders them", () => {
	const parsed = parseGlmQuota({
		code: 200,
		data: {
			level: "pro",
			limits: [
				{ type: "CREDIT_LIMIT", unit: 6, number: 7, usage: 60000, currentValue: 10800, remaining: 49200, nextResetTime: 1_800_000_000_000 },
				{ type: "CREDIT_LIMIT", unit: 3, number: 5, usage: 12000, remaining: 6960, nextResetTime: 1_700_000_000_000 },
				{ type: "TIME_LIMIT", unit: 1, usage: 0 },
			],
		},
	});
	assert.equal(parsed.level, "pro");
	assert.deepEqual(parsed.windows.map((w) => w.kind), ["5h", "week"]);
	assert.equal(parsed.windows[0].used, 5040);
	assert.equal(parsed.windows[0].percentage, 42);
	assert.equal(parsed.windows[1].percentage, 18);
	assert.throws(() => parseGlmQuota({ code: 200, data: {} }), /no coding plan/);
	assert.throws(() => parseGlmQuota({ data: { limits: [] } }), (error) => error.code === "NO_PLAN");
});

test("parseDeepSeekBalance reads balances per currency", () => {
	const parsed = parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" }] });
	assert.equal(parsed.isAvailable, true);
	assert.deepEqual(parsed.balances, [{ currency: "CNY", total: 110, granted: 10, toppedUp: 100 }]);
	assert.throws(() => parseDeepSeekBalance({}), (error) => error.code === "BAD_RESPONSE");
});

test("scanProjectHistory folds each stored event exactly once across runs", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-test-"));
	try {
		const cwd = "/Users/me/proj";
		fs.mkdirSync(path.join(root, normalizeCwd(cwd), "session-a"), { recursive: true });
		fs.mkdirSync(path.join(root, normalizeCwd(cwd), "session-b"), { recursive: true });
		const events = {
			"session-a": [
				ev("step/start", 0, 1000, { turn: 1, step: 0 }),
				ev("assistant/message", 1, 2000, { turn: 1, step: 0, usage: { inputTokens: 100, outputTokens: 20 }, stream: [{ type: "chunk", time: 1900, chunk: { type: "text-delta", index: 0, text: "x" } }] }),
				ev("step/end", 2, 2001, { turn: 1, step: 0 }),
				ev("assistant/message", 3, 3000, { turn: 1, step: 1, usage: { inputTokens: 200, outputTokens: 30 } }),
			],
		};
		const sessionData = {
			async open(id) {
				if (events[id] === undefined) throw new Error("unknown session " + id);
				const list = events[id];
				return { seq: list.length, header: { createdAt: 1 }, readEvents: async () => list, close: async () => {} };
			},
		};
		const state = defaultState();
		const ensureSession = (s, id, dir) => {
			s.sessions[id] ??= { cwd: dir, throughSeq: 0, steps: 0, decodeMs: 0, decodeTokens: 0, requests: 0, peak: null, createdAt: null, updatedAt: null };
			return s.sessions[id];
		};
		const ensureProject = (s, dir) => (s.projects[dir] ??= emptyProject());

		const first = await scanProjectHistory({ sessionsRoot: root, cwd, sessionData, state, limits: LIMITS, ensureProject, ensureSession });
		assert.equal(first.scanned, 1);
		assert.equal(first.skipped, 1);
		assert.equal(first.requests, 2);
		assert.deepEqual(first.added, { inputTokens: 300, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 });
		assert.equal(state.projects[cwd].sessions["session-a"], true);
		assert.equal(state.sessions["session-a"].throughSeq, 4);
		assert.equal(state.sessions["session-a"].steps, 1);
		assert.equal(state.sessions["session-a"].timedSteps, 1);
		// The 20-token step is below the peak threshold (16 tokens, 100 ms → 100ms/20tok qualifies? 20 ≥ 16 and 100 ≥ 100 → yes)
		assert.equal(state.sessions["session-a"].peak.outputTokens, 20);

		const second = await scanProjectHistory({ sessionsRoot: root, cwd, sessionData, state, limits: LIMITS, ensureProject, ensureSession });
		assert.equal(second.requests, 0);
		assert.equal(state.projects[cwd].requests, 2);

		events["session-a"].push(ev("assistant/message", 4, 4000, { turn: 2, step: 0, usage: { inputTokens: 1, outputTokens: 2 } }));
		const third = await scanProjectHistory({ sessionsRoot: root, cwd, sessionData, state, limits: LIMITS, ensureProject, ensureSession });
		assert.equal(third.requests, 1);
		assert.equal(state.projects[cwd].requests, 3);
		assert.equal(state.sessions["session-a"].throughSeq, 5);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("parseBeijingTime reads console wall-clock strings as Beijing time and passes epochs through", () => {
	// "2026-12-22 23:59:59" in UTC+8 is 15:59:59Z the same day.
	assert.equal(parseBeijingTime("2026-12-22 23:59:59"), Date.UTC(2026, 11, 22, 15, 59, 59));
	assert.equal(parseBeijingTime(1_797_676_108_999), 1_797_676_108_999);
	assert.equal(parseBeijingTime("2026-12-22T15:59:59Z"), Date.UTC(2026, 11, 22, 15, 59, 59));
	assert.equal(parseBeijingTime(""), null);
	assert.equal(parseBeijingTime("not a date"), null);
	assert.equal(parseBeijingTime(0), null);
	assert.equal(parseBeijingTime(null), null);
});

test("parseGlmResetCards keeps each card's own expiry and the server's available flag (real 2026-12-15 shape)", () => {
	const parsed = parseGlmResetCards({
		code: 200,
		data: {
			targetType: "PERSONAL",
			lastFiveHourResetTime: "2026-12-10 18:08:21",
			lastWeekResetTime: "2026-12-11 14:41:49",
			fiveHourResets: [{ recordId: 3317558, grantType: "DIRECT", expireTime: "2026-12-11 20:55:23", available: false }],
			weekResets: [
				{ recordId: 10, grantType: "GLOBAL", expireTime: "2026-12-22 23:59:59", available: true },
				{ recordId: 13, grantType: "GLOBAL", expireTime: "2026-12-27 23:59:59", available: true },
			],
		},
	});
	assert.deepEqual(parsed.fiveHour, [{ recordId: 3317558, grantType: "DIRECT", available: false, expireAt: Date.UTC(2026, 11, 11, 12, 55, 23) }]);
	assert.equal(parsed.week.length, 2);
	assert.ok(parsed.week.every((card) => card.available && card.grantType === "GLOBAL"));
	assert.equal(parsed.week[1].expireAt, Date.UTC(2026, 11, 27, 15, 59, 59));
	assert.equal(parsed.lastFiveHourAt, Date.UTC(2026, 11, 10, 10, 8, 21));
	assert.equal(parsed.lastWeekAt, Date.UTC(2026, 11, 11, 6, 41, 49));
	// Nothing held yet still parses (empty arrays); a non-object is a bad response.
	assert.deepEqual(parseGlmResetCards({ data: {} }).week, []);
	assert.throws(() => parseGlmResetCards({ data: [] }), /unexpected reset-card/);
	assert.throws(() => parseGlmResetCards({ code: 400, data: null }), /unexpected reset-card/);
});

test("parseGlmBoosterOrders lists active packs soonest-expiry first with used/total, in-use, gift and status", () => {
	const packs = parseGlmBoosterOrders({
		code: 200,
		data: [
			{ productName: "70k 积分加油包", usedQuota: "12000", totalQuota: 70000, effectiveTime: "2026-01-15 10:00:00", expireTime: "2026-03-15 23:59:59", inUse: false, displayStatus: null, refundable: true, amount: 199 },
			{ productName: "10k 积分加油包", usedQuota: 1800, totalQuota: 10000, effectiveTime: "2026-01-02 09:30:00", expireTime: "2026-02-15 23:59:59", inUse: true, displayStatus: null, refundable: false, amount: 0 },
		],
	});
	assert.deepEqual(packs.map((p) => p.name), ["10k 积分加油包", "70k 积分加油包"]);
	assert.deepEqual(packs[0], { name: "10k 积分加油包", used: 1800, total: 10000, effectiveAt: Date.UTC(2026, 0, 2, 1, 30), expireAt: Date.UTC(2026, 1, 15, 15, 59, 59), inUse: true, status: null, gift: true });
	assert.equal(packs[1].used, 12000);
	assert.equal(packs[1].gift, false);
	assert.equal(packs[1].inUse, false);
	assert.deepEqual(parseGlmBoosterOrders({ code: 200, data: [] }), []);
	assert.throws(() => parseGlmBoosterOrders({ code: 200, data: { list: [] } }), /unexpected booster-pack/);
});

test("parseGlmBoosterRemaining reads the account summary and tolerates the empty account", () => {
	assert.deepEqual(parseGlmBoosterRemaining({ code: 200, data: { remainingPercent: null, totalBalance: 0, totalMagnitude: 0, packageCount: 0, unusedPackCount: 0, nearestExpireTime: null } }), {
		remainingPercent: null,
		packageCount: 0,
		unusedPackCount: 0,
		nearestExpireTime: null,
	});
	const held = parseGlmBoosterRemaining({ code: 200, data: { remainingPercent: "82.5", packageCount: "2", unusedPackCount: 1, nearestExpireTime: "2026-02-15 23:59:59" } });
	assert.equal(held.remainingPercent, 82.5);
	assert.equal(held.packageCount, 2);
	assert.equal(held.nearestExpireTime, Date.UTC(2026, 1, 15, 15, 59, 59));
	assert.throws(() => parseGlmBoosterRemaining({ code: 500, data: null }), /unexpected booster summary/);
});

test("fetchGlmAddOns reads the three add-on endpoints with the raw key and isolates a failed one", async () => {
	const calls = [];
	// Self-contained fixture (was a machine-local /tmp capture that disappeared).
	const resetBody = {
		fiveHourResets: [{ recordId: 1, grantType: "gift", available: false, expireTime: "2026-12-22 23:59:59" }],
		weekResets: [
			{ recordId: 2, grantType: "gift", available: true, expireTime: "2026-12-22 23:59:59" },
			{ recordId: 3, grantType: "gift", available: true, expireTime: "2026-12-29 23:59:59" },
			{ recordId: 4, grantType: "gift", available: true, expireTime: "2027-01-05 23:59:59" },
		],
		lastFiveHourResetTime: "2026-12-15 12:00:00",
		lastWeekResetTime: "2026-12-15 00:00:00",
	};
	const fetchImpl = async (url, init) => {
		calls.push({ url, auth: init.headers.authorization, method: init.method });
		if (url.endsWith("/api/biz/customer-package-reset/list?targetType=PERSONAL")) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: resetBody }) };
		if (url.endsWith("/api/biz/boosterPack/orders?tab=ACTIVE")) return { ok: false, status: 500, text: async () => JSON.stringify({ code: 500, msg: "tab 参数不合法" }) };
		if (url.endsWith("/api/biz/boosterPack/usage/remaining")) return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: { remainingPercent: null, packageCount: 0, unusedPackCount: 0, nearestExpireTime: null } }) };
		throw new Error("unexpected url " + url);
	};
	const result = await fetchGlmAddOns({ key: "raw.key", host: "https://open.bigmodel.cn/", fetchImpl });
	assert.equal(calls.length, 3);
	assert.ok(calls.every((c) => c.method === "GET" && c.auth === "raw.key"), "raw key, no Bearer prefix");
	assert.ok(calls.every((c) => c.url.startsWith("https://open.bigmodel.cn/api/biz/")));
	assert.equal(result.resetCards.week.length, 3);
	assert.equal(result.resetCards.fiveHour[0].available, false);
	assert.equal(result.boosterPacks, null);
	assert.equal(result.errors.boosterPacks.code, "HTTP_500");
	assert.match(result.errors.boosterPacks.message, /500/);
	assert.deepEqual(result.boosterRemaining, { remainingPercent: null, packageCount: 0, unusedPackCount: 0, nearestExpireTime: null });
	assert.equal(result.errors.resetCards, undefined);
	// Team plans ask for the team list.
	const team = await fetchGlmAddOns({ key: "k", host: "https://open.bigmodel.cn", targetType: "TEAM", fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data: url.includes("reset/list") ? { fiveHourResets: [], weekResets: [] } : url.includes("remaining") ? {} : [] }) }) });
	assert.deepEqual(team.resetCards, { fiveHour: [], week: [], lastFiveHourAt: null, lastWeekAt: null });
});

test("scanProjectHistory reports a missing project directory instead of failing", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-test-"));
	try {
		const result = await scanProjectHistory({ sessionsRoot: root, cwd: "/nowhere", sessionData: {}, state: defaultState(), limits: LIMITS, ensureProject: (s, d) => (s.projects[d] ??= emptyProject()), ensureSession: (s, id, d) => (s.sessions[id] ??= { cwd: d, throughSeq: 0 }) });
		assert.equal(result.note, "NO_HISTORY_DIR");
		assert.equal(result.scanned, 0);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("normalizeConfig fills defaults and repairs malformed values", () => {
	const defaults = normalizeConfig(undefined);
	assert.equal(defaults.peakMinTokens, 16);
	assert.equal(defaults.peakMinDecodeMs, 100);
	assert.equal(defaults.quotaRefreshMinutes, 10);
	assert.equal(defaults.autoRefreshSeconds, 60);
	assert.equal(defaults.glm.region, "cn");
	assert.equal(defaults.glm.planType, null);
	assert.deepEqual(defaults.glm.apiKeyEnvs, ["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY", "GLM_API_KEY"]);
	const custom = normalizeConfig({ peakMinTokens: 32, quotaRefreshMinutes: 0, glm: { region: "intl", apiKeyEnv: "bad name", planType: "2" }, deepseek: { enabled: false } });
	assert.equal(custom.peakMinTokens, 32);
	assert.equal(custom.quotaRefreshMinutes, 1);
	assert.equal(custom.autoRefreshSeconds, 60);
	assert.equal(normalizeConfig({ autoRefreshSeconds: 0 }).autoRefreshSeconds, 0);
	assert.equal(normalizeConfig({ autoRefreshSeconds: "90" }).autoRefreshSeconds, 60);
	assert.equal(normalizeConfig({ autoRefreshSeconds: 99_999 }).autoRefreshSeconds, 3600);
	assert.equal(custom.glm.region, "intl");
	assert.equal(custom.glm.apiKeyEnv, "ZAI_CODING_CN_API_KEY");
	assert.equal(custom.glm.planType, 2);
	assert.equal(custom.deepseek.enabled, false);
	assert.equal(normalizeConfig({ glm: { region: "mars" } }).glm.region, "cn");
	const own = normalizeConfig({ glm: { apiKeyEnv: ["MY_GLM_KEY", "MY_GLM_KEY", "ZAI_API_KEY"] } });
	assert.deepEqual(own.glm.apiKeyEnvs, ["MY_GLM_KEY", "ZAI_API_KEY", "ZAI_CODING_CN_API_KEY", "GLM_API_KEY"]);
	assert.equal(own.glm.apiKeyEnv, "MY_GLM_KEY");
});

test("StateStore persists atomically and reloads", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-test-"));
	try {
		const file = path.join(root, "nested", "state.json");
		const store = new StateStore(file);
		store.load();
		store.get().allTime.peak = toPeak({ tps: 77, outputTokens: 100, decodeMs: 1300, at: 5, turn: 1, step: 0, provider: "p", model: "m" }, "s");
		store.markDirty();
		await store.flush();
		assert.equal(fs.readFileSync(file, "utf8").includes('"tps":77'), true);
		const again = new StateStore(file);
		again.load();
		assert.equal(again.get().allTime.peak.tps, 77);
		again.dispose();
		assert.deepEqual(again.get().sessions, {});
		assert.deepEqual(emptyBuckets(), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("shanghaiWallClock / shanghaiDayRange work in Beijing time regardless of the Host's zone", () => {
	// 2026-12-15T16:30:00Z is 2026-12-16 00:30:00 in Beijing.
	assert.equal(shanghaiWallClock(Date.UTC(2026, 11, 15, 16, 30)), "2026-12-16 00:30:00");
	assert.equal(shanghaiWallClock(Date.UTC(2026, 11, 15, 1, 2, 3)), "2026-12-15 09:02:03");
	assert.deepEqual(shanghaiDayRange("2026-12-15"), { start: Date.UTC(2026, 11, 14, 16), end: Date.UTC(2026, 11, 15, 15, 59, 59, 999) });
});

test("parseGlmUsageActivity reads one entry per day with tokens and the streak summary (real shape)", () => {
	const parsed = parseGlmUsageActivity({
		code: 200,
		data: {
			granularity: "DAY",
			timezone: "Asia/Shanghai",
			summary: { totalTokens: 20026429276, peakDailyTokens: 1370615714, peakDailyTokensDate: "2026-09-30", totalUsageDurationMs: 1918095752, currentStreakDays: 28, longestStreakDays: 51 },
			series: [
				{ date: "2026-12-13", totalCredits: "12000.5", totalTokens: 327480537, mcpCalls: 2 },
				{ date: "2026-12-14", totalCredits: "0.0000", totalTokens: 0, mcpCalls: 0 },
				{ date: "bad-date", totalCredits: "1", totalTokens: 1, mcpCalls: 0 },
			],
		},
	});
	assert.deepEqual(parsed.days, [
		{ date: "2026-12-13", credits: 12000.5, tokens: 327480537, mcpCalls: 2 },
		{ date: "2026-12-14", credits: 0, tokens: 0, mcpCalls: 0 },
	]);
	assert.equal(parsed.summary.peakDailyTokensDate, "2026-09-30");
	assert.equal(parsed.summary.currentStreakDays, 28);
	assert.equal(parsed.summary.longestStreakDays, 51);
	assert.throws(() => parseGlmUsageActivity({ code: 500, data: null }), /unexpected activity/);
});

test("parseGlmUsageByModel keeps per-day token series per model and sorts the models by tokens", () => {
	const parsed = parseGlmUsageByModel({
		code: 200,
		data: {
			granularity: "DAY",
			timezone: "Asia/Shanghai",
			summary: { totalCredits: { value: "461046.6877", trend: "0.5" }, averageDailyCredits: { value: "15368.2", trend: "0" }, cacheHitRate: { value: "0.9835", trend: "0" } },
			modelUsage: {
				totalUsage: { totalTokens: 6115092130, totalCredits: "461046.6877" },
				modelDataList: [
					{ modelCode: "glm-5.3", modelName: "GLM-5.3", totalTokensUsage: ["1000", "2000", "3000"], totalCreditsUsage: ["1", "2", "3"] },
					{ modelCode: "glm-5.4", modelName: "GLM-5.4", totalTokensUsage: ["50000", "0", "0"], totalCreditsUsage: ["9", "0", "0"] },
					{ modelCode: "idle", modelName: "Idle", totalTokensUsage: ["0", "0"], totalCreditsUsage: ["0", "0"] },
				],
			},
		},
	});
	assert.deepEqual(parsed.models.map((m) => m.code), ["glm-5.4", "glm-5.3"]);
	assert.deepEqual(parsed.models[0].tokensByDay, [50000, 0, 0]);
	assert.equal(parsed.models[0].tokens, 50000);
	assert.equal(parsed.models[1].creditsByDay[2], 3);
	assert.equal(parsed.days, 3);
	assert.equal(parsed.totalTokens, 56000);
	assert.equal(parsed.summary.cacheHitRate, 0.9835);
	assert.throws(() => parseGlmUsageByModel({ code: 200, data: { summary: {} } }), /unexpected usage-detail/);
});

test("fetchGlmUsageActivity / fetchGlmUsageByModel send Beijing wall-clock ranges with the raw key", async () => {
	const calls = [];
	const fetchImpl = async (url, init) => {
		calls.push({ url, auth: init.headers.authorization });
		const data = url.includes("/activity")
			? { granularity: "DAY", timezone: "Asia/Shanghai", summary: { totalTokens: 10, peakDailyTokens: 10, peakDailyTokensDate: "2026-12-13", currentStreakDays: 1, longestStreakDays: 1 }, series: [{ date: "2026-12-13", totalCredits: "5", totalTokens: 10, mcpCalls: 0 }] }
			: { granularity: "DAY", timezone: "Asia/Shanghai", summary: {}, modelUsage: { totalUsage: {}, modelDataList: [{ modelCode: "glm-5.4", modelName: "GLM-5.4", totalTokensUsage: ["10"], totalCreditsUsage: ["5"] }] } };
		return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, data }) };
	};
	const start = shanghaiDayRange("2026-12-01").start;
	const end = shanghaiDayRange("2026-12-15").end;
	const activity = await fetchGlmUsageActivity({ key: "raw.key", host: "https://open.bigmodel.cn", start, end, fetchImpl });
	const byModel = await fetchGlmUsageByModel({ key: "raw.key", host: "https://open.bigmodel.cn", start, end, fetchImpl });
	assert.equal(calls.length, 2);
	assert.ok(calls.every((c) => c.auth === "raw.key"));
	assert.match(calls[0].url, /^https:\/\/open\.bigmodel\.cn\/api\/monitor\/credit-usage\/activity\?startTime=2026-12-01%2000%3A00%3A00&endTime=2026-12-15%2023%3A59%3A59&type=1$/);
	assert.match(calls[1].url, /^https:\/\/open\.bigmodel\.cn\/api\/monitor\/credit-usage\/usage-detail\?startTime=2026-12-01%2000%3A00%3A00&endTime=2026-12-15%2023%3A59%3A59&type=1&usageType=MODEL$/);
	assert.equal(activity.days.length, 1);
	assert.equal(byModel.models[0].tokens, 10);
});

test("dayKeyOf / modelKeyOf / addDailyUsage: Beijing days, provider-qualified models, cumulative buckets", () => {
	// 16:30Z on the 15th is 00:30 on the 16th in Beijing.
	assert.equal(dayKeyOf(Date.UTC(2026, 11, 15, 16, 30)), "2026-12-16");
	assert.equal(dayKeyOf(Date.UTC(2026, 11, 15, 1, 2)), "2026-12-15");
	assert.equal(modelKeyOf("glm-5.4", "zai-coding-cn"), "zai-coding-cn/glm-5.4");
	assert.equal(modelKeyOf("deepseek-flash", "deepseek-account"), "deepseek-account/deepseek-flash");
	assert.equal(modelKeyOf("m", null), "m");
	assert.equal(modelKeyOf(null, null), "unknown");
	const daily = {};
	addDailyUsage(daily, { inputTokens: 10, outputTokens: 2, cacheReadTokens: 30, cacheWriteTokens: 0 }, Date.UTC(2026, 11, 15, 4), "glm-5.4", "zai-coding-cn");
	addDailyUsage(daily, { inputTokens: 1, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, Date.UTC(2026, 11, 15, 5), "glm-5.4", "zai-coding-cn");
	addDailyUsage(daily, { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 }, Date.UTC(2026, 11, 15, 6), "deepseek-flash", "deepseek-account");
	addDailyUsage(daily, { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, Date.UTC(2026, 11, 16, 4), "glm-5.4", null);
	// Missing time or usage is ignored rather than throwing.
	addDailyUsage(daily, null, 1, "m", "p");
	addDailyUsage(daily, { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, null, "m", "p");
	assert.deepEqual(daily["2026-12-15"]["zai-coding-cn/glm-5.4"], { inputTokens: 11, outputTokens: 7, cacheReadTokens: 30, cacheWriteTokens: 0 });
	assert.deepEqual(daily["2026-12-15"]["deepseek-account/deepseek-flash"], { inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 });
	assert.deepEqual(daily["2026-12-16"]["glm-5.4"], { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
	assert.equal(Object.keys(daily).length, 2);
});

test("foldStep reports the model and provider of an assistant message even when no step is open", () => {
	const opened = foldStep(null, ev("step/start", 0, 1000, { turn: 1, step: 0 }));
	const message = ev("assistant/message", 1, 2000, { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 5 }, message: { source: { provider: "deepseek-account", model: "deepseek-flash" } } });
	const folded = foldStep(opened.state, message);
	assert.equal(folded.usage.outputTokens, 5);
	assert.equal(folded.model, "deepseek-flash");
	assert.equal(folded.provider, "deepseek-account");
	// A message without a matching open step still carries its source.
	const stray = foldStep(null, ev("assistant/message", 2, 3000, { turn: 9, step: 9, usage: { inputTokens: 1, outputTokens: 1 }, message: { source: { provider: "zai-coding-cn", model: "glm-5.4" } } }));
	assert.equal(stray.model, "glm-5.4");
	assert.equal(stray.provider, "zai-coding-cn");
});

test("scanAllHistoryDaily folds every project's sessions into daily × model exactly once", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-daily-"));
	try {
		fs.mkdirSync(path.join(root, "dir-a", "session-a"), { recursive: true });
		fs.mkdirSync(path.join(root, "dir-b", "session-b"), { recursive: true });
		const events = {
			"session-a": [
				ev("assistant/message", 0, Date.UTC(2026, 11, 15, 4), { turn: 1, step: 0, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300 }, message: { source: { provider: "zai-coding-cn", model: "glm-5.4" } } }),
			],
			"session-b": [
				ev("assistant/message", 0, Date.UTC(2026, 11, 15, 5), { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 7 }, message: { source: { provider: "deepseek-account", model: "deepseek-flash" } } }),
				ev("assistant/message", 1, Date.UTC(2026, 11, 16, 5), { turn: 2, step: 0, usage: { inputTokens: 5, outputTokens: 5 }, message: { source: { provider: "deepseek-account", model: "deepseek-flash" } } }),
			],
		};
		const sessionData = {
			async open(id) {
				const list = events[id];
				if (list === undefined) throw new Error("unknown session " + id);
				return { seq: list.length, header: { createdAt: 1 }, readEvents: async () => list, close: async () => {} };
			},
		};
		const state = defaultState();
		const first = await scanAllHistoryDaily({ sessionsRoot: root, sessionData, state, limits: { maxSessions: 400 } });
		assert.equal(first.scanned, 2);
		assert.equal(first.requests, 3);
		assert.equal(first.found, 2);
		assert.deepEqual(state.daily["2026-12-15"]["zai-coding-cn/glm-5.4"], { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 0 });
		assert.deepEqual(state.daily["2026-12-15"]["deepseek-account/deepseek-flash"], { inputTokens: 10, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 });
		assert.deepEqual(state.daily["2026-12-16"]["deepseek-account/deepseek-flash"], { inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 });
		assert.equal(state.dailySeq["session-a"], 1);
		assert.equal(state.dailySeq["session-b"], 2);
		assert.equal(typeof state.dailyBackfillAt, "number");
		// Second run: nothing new to fold (exclusive per-session watermark).
		const second = await scanAllHistoryDaily({ sessionsRoot: root, sessionData, state, limits: { maxSessions: 400 } });
		assert.equal(second.requests, 0);
		assert.equal(state.daily["2026-12-15"]["zai-coding-cn/glm-5.4"].inputTokens, 100);
		// A new event after the watermark is the only one added.
		events["session-a"].push(ev("assistant/message", 1, Date.UTC(2026, 11, 17, 4), { turn: 2, step: 0, usage: { inputTokens: 9, outputTokens: 1 }, message: { source: { provider: "zai-coding-cn", model: "glm-5.4" } } }));
		await scanAllHistoryDaily({ sessionsRoot: root, sessionData, state, limits: { maxSessions: 400 } });
		assert.equal(state.daily["2026-12-15"]["zai-coding-cn/glm-5.4"].inputTokens, 100);
		assert.equal(state.daily["2026-12-17"]["zai-coding-cn/glm-5.4"].inputTokens, 9);
		// Missing root → NO_HISTORY_DIR, not a throw.
		const none = await scanAllHistoryDaily({ sessionsRoot: path.join(root, "missing"), sessionData, state, limits: {} });
		assert.equal(none.note, "NO_HISTORY_DIR");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("sliceDailySince returns the days from `since` on and leaves the rest untouched", () => {
	const days = { "2026-12-14": { a: {} }, "2026-12-15": { b: {} }, "2026-12-16": { c: {} } };
	assert.deepEqual(Object.keys(sliceDailySince(days, "2026-12-15")), ["2026-12-15", "2026-12-16"]);
	assert.deepEqual(sliceDailySince(days, "2026-12-17"), {});
	assert.deepEqual(sliceDailySince(days, null), days);
	assert.deepEqual(sliceDailySince(days, "bad"), days);
	assert.deepEqual(sliceDailySince(undefined, "2026-12-15"), {});
});

test("live session events advance the daily watermark across non-usage events and fold usage into daily × model", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-live-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = root;
	try {
		const { apply } = await import("../index.js");
		const handlers = [];
		const cleanups = [];
		const ctx = {
			effect(fn) { const r = fn(); cleanups.push(() => { if (typeof r === "function") r(); }); return r; },
			on(name, fn) { handlers.push({ name, fn }); return () => {}; },
			get() { return undefined; },
			sessions: { list: () => [], get: () => undefined },
		};
		apply(ctx, { stateFile: "state.json" });
		const emit = handlers.find((h) => h.name === "session/event").fn;
		const session = { id: "session-live", header: { cwd: "/Users/me/proj" } };
		const t = Date.UTC(2026, 11, 15, 4);
		// Two turns, each mixing non-usage events with usage messages: a watermark
		// that only advances on usage events stalls at the first step/start.
		const events = [
			ev("step/start", 0, t, { turn: 1, step: 0 }),
			ev("step/end", 1, t + 1, { turn: 1, step: 0 }),
			ev("assistant/message", 2, t + 2, { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20 }, message: { source: { provider: "deepseek-account", model: "deepseek-flash" } } }),
			ev("step/start", 3, t + 3, { turn: 2, step: 0 }),
			ev("step/end", 4, t + 4, { turn: 2, step: 0 }),
			ev("assistant/message", 5, t + 5, { turn: 2, step: 0, usage: { inputTokens: 4, outputTokens: 1 }, message: { source: { provider: "zai-coding-cn", model: "glm-5.4" } } }),
		];
		for (const event of events) emit(session, event);
		// Flush synchronously through the store's dispose cleanup, then reload from disk.
		for (const cleanup of cleanups) cleanup();
		const persisted = JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8"));
		assert.equal(persisted.dailySeq["session-live"], 6, "watermark advanced past every event");
		assert.deepEqual(persisted.daily["2026-12-15"]["deepseek-account/deepseek-flash"], { inputTokens: 10, outputTokens: 3, cacheReadTokens: 20, cacheWriteTokens: 0 });
		assert.deepEqual(persisted.daily["2026-12-15"]["zai-coding-cn/glm-5.4"], { inputTokens: 4, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 });
		assert.equal(persisted.sessions["session-live"].throughSeq, 6);
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("apply resolves the HTTP route through ctx.inject(webServer) so a late webServer registration still happens", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-inject-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = root;
	try {
		const { apply } = await import("../index.js");
		const cleanups = [];
		const injections = [];
		const ctx = {
			effect(fn) { const r = fn(); cleanups.push(() => { if (typeof r === "function") r(); }); return r; },
			on() { return () => {}; },
			get() { return undefined; },
			inject(names, callback) { injections.push({ names, callback }); },
			sessions: { list: () => [], get: () => undefined },
		};
		apply(ctx, { stateFile: "state.json" });
		// The plugin applied BEFORE webServer existed: nothing is registered yet.
		const injected = injections.find((entry) => entry.names.includes("webServer"));
		assert.ok(injected !== undefined, "webServer is requested through ctx.inject");
		assert.deepEqual(injected.names, ["webServer"]);
		// Later the webServer fiber becomes active: Cordis calls the injection
		// callback with a scoped context; the route is registered then.
		const routes = [];
		let disposed = false;
		const scope = {
			effect(fn) { const r = fn(); return r; },
			webServer: { register(route) { routes.push(route); return () => { disposed = true; }; } },
			get: ctx.get,
		};
		injected.callback(scope);
		assert.equal(routes.length, 1);
		assert.equal(routes[0].kind, "exact");
		assert.equal(routes[0].path, "/dsh-usage-meter");
		assert.equal(typeof routes[0].handler, "function");
		// The route is owned by the scope: dispose runs with the effect cleanup.
		const handler = routes[0].handler;
		const calls = [];
		const res = { writeHead(code, headers) { calls.push([code, headers]); }, end() {} };
		await handler({ method: "GET" }, res);
		assert.equal(calls[0][0], 405);
		assert.equal(disposed, false);
		for (const cleanup of cleanups) cleanup();
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("apply asks for sessionData through ctx.inject and backfills history once it is available", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "usage-meter-backfill-"));
	fs.mkdirSync(path.join(root, "sessions"), { recursive: true });
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = root;
	try {
		const { apply } = await import("../index.js");
		const cleanups = [];
		const injections = [];
		const ctx = {
			effect(fn) { const r = fn(); cleanups.push(() => { if (typeof r === "function") r(); }); return r; },
			on() { return () => {}; },
			get() { return undefined; },
			inject(names, callback) { injections.push({ names, callback }); },
			sessions: { list: () => [], get: () => undefined },
		};
		apply(ctx, { stateFile: "state.json" });
		const injected = injections.find((entry) => entry.names.includes("sessionData"));
		assert.ok(injected !== undefined, "sessionData is requested through ctx.inject");
		// The service becomes active later: the scoped callback schedules the backfill.
		injected.callback({ effect: (fn) => fn(), sessionData: { open: async () => { throw new Error("no sessions"); } } });
		await new Promise((resolve) => setTimeout(resolve, 1800));
		for (const cleanup of cleanups) cleanup();
		const persisted = JSON.parse(fs.readFileSync(path.join(root, "state.json"), "utf8"));
		assert.equal(typeof persisted.dailyBackfillAt, "number", "backfill ran after sessionData became available");
	} finally {
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("withResetFallbacks derives the weekly reset from the last cycle and marks an empty 5h window as restored", () => {
	const now = Date.UTC(2026, 11, 16, 12, 0, 0);
	const week = (resetAt) => ({ kind: "week", type: "CREDIT_LIMIT", unit: 6, used: 0, total: 140000, percentage: 0, resetAt });
	const five = (used, resetAt) => ({ kind: "5h", type: "CREDIT_LIMIT", unit: 3, used, total: 28000, percentage: 0, resetAt });
	// Weekly rollover: the API sends no nextResetTime; the previous cycle anchors the next.
	const derived = withResetFallbacks([week(null)], [week(now - 10 * 86_400_000)], now);
	assert.equal(derived[0].resetAt, now - 3 * 86_400_000 + 7 * 86_400_000, "advanced by whole 7-day cycles past now");
	assert.equal(derived[0].resetAtDerived, true);
	// A reset time the API reported is never touched.
	const kept = withResetFallbacks([week(now + 1000)], [week(now - 10 * 86_400_000)], now);
	assert.equal(kept[0].resetAt, now + 1000);
	assert.equal(kept[0].resetAtDerived, undefined);
	// 5h sliding window with no pending reset: empty => fresh; used => untouched (no fabricated time).
	const empty = withResetFallbacks([five(0, null)], [], now);
	assert.equal(empty[0].resetAt, null);
	assert.equal(empty[0].fresh, true);
	const busy = withResetFallbacks([five(500, null)], [], now);
	assert.equal(busy[0].fresh, undefined);
	// Empty weekly window without any anchor still says restored rather than unknown.
	const noAnchor = withResetFallbacks([week(null)], [], now);
	assert.equal(noAnchor[0].fresh, true);
	assert.equal(noAnchor[0].resetAt, null);
	assert.deepEqual(withResetFallbacks(undefined, undefined, now), []);
});
