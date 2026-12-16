/**
 * Client-half guard: materialize client.js exactly the way the Host's module
 * loader does — `factory(require)` with NO `module` / `exports` in scope — and
 * exercise what can run without a DOM. This is the test that would have caught
 * build .2's `ReferenceError: exports is not defined` (a bundle that never
 * registers its dock cells shows no pill and no error pill either).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, "..", "client.js"), "utf8");

/** Stub React: the factory only reads these names at module scope. */
const reactStub = Object.freeze({
	useCallback: (fn) => fn,
	useEffect: () => {},
	useId: () => "id",
	useRef: (v) => ({ current: v }),
	useState: (v) => [v, () => {}],
	useSyncExternalStore: (_s, get) => get(),
	createElement: () => null,
});
const reactDomStub = Object.freeze({ createPortal: () => null });

/** Run the bundle's top-level script the way the browser does and capture its registration. */
function materialize(language = "zh-CN") {
	let registered = null;
	const window = { __ModuleLoader__: { load: (spec) => { registered = spec; } } };
	const navigator = { language };
	// `new Function` gives the factory a scope without `module`/`exports`,
	// matching `registered.factory(makeRequire(...))` in dsh-client-modules.
	new Function("window", "navigator", source)(window, navigator);
	assert.ok(registered, "bundle did not call window.__ModuleLoader__.load");
	assert.equal(registered.id, "dsh-usage-meter");
	const exports = registered.factory((name) => {
		if (name === "react") return reactStub;
		if (name === "react-dom") return reactDomStub;
		throw new Error("unexpected require: " + name);
	});
	return exports;
}

test("client bundle materializes under the Host loader contract and exports its plugin surface", () => {
	const mod = materialize();
	for (const key of ["apply", "fmtCompact", "fmtTps", "fmtMoney", "fmtPath", "quotaSectionLabel", "translator", "errorText"]) {
		assert.equal(typeof mod[key], "function", "exports." + key + " missing");
	}
	assert.equal(typeof mod.BUILD, "string");
	assert.equal(typeof mod.ROUTE, "string");
	assert.deepEqual([...mod.inject], ["slots", "locale"]);
	assert.equal(mod.ROUTE, "/dsh-usage-meter");
	assert.match(mod.BUILD, /^\d{4}-\d{2}-\d{2}\.\d+$/);
	// Keep the Host and Client build stamps in lockstep (diagnostics compare them).
	const host = fs.readFileSync(path.join(here, "..", "index.js"), "utf8");
	assert.equal(host.match(/export const BUILD = "([^"]+)"/)[1], mod.BUILD, "index.js BUILD differs from client.js BUILD");
});

test("apply registers two dock cells beside the shipped pills and two Session-panel sections under Environment, once per page", () => {
	const mod = materialize();
	const registrations = [];
	const localeRegistrations = [];
	const effects = [];
	const ctx = {
		effect: (fn) => { effects.push(fn); return fn(); },
		locale: { register: (ns, dicts) => localeRegistrations.push({ ns, dicts }) },
		slots: {
			inject: (name, gen) => { for (const r of gen()) registrations.push({ slot: name, ...r }); },
			register: (opts, Component) => ({ id: opts.id, order: opts.order, label: opts.label, Component }),
		},
	};
	mod.apply(ctx);
	assert.deepEqual(registrations.map((r) => r.slot + "#" + r.id + "@" + r.order), [
		"conversation.composer.dock#usage-meter-peak@2",
		"conversation.composer.dock#usage-meter-project@3",
		// order 100/101 sort after the built-in Environment section (order 0).
		"conversation.session.panel.section#usage-meter-quota@100",
		"conversation.session.panel.section#usage-meter-daily@101",
	]);
	for (const r of registrations) assert.equal(typeof r.Component, "function", r.id + " component missing");
	for (const [index, zh, en] of [[2, "套餐与余额", "Plan & balance"], [3, "每日用量", "Daily usage"]]) {
		const section = registrations[index];
		assert.equal(typeof section.label, "function", "section label must be a thunk so it follows the active locale");
		assert.equal(section.label(), zh);
	}
	const enBundle = materialize("en-US");
	assert.equal(enBundle.quotaSectionLabel(), "Plan & balance");
	assert.equal(enBundle.dailySectionLabel(), "Daily usage");
	assert.equal(materialize().dailySectionLabel(), "每日用量");
	assert.equal(localeRegistrations.length, 1);
	assert.equal(localeRegistrations[0].ns, "usage-meter");
	assert.deepEqual(Object.keys(localeRegistrations[0].dicts).sort(), ["en", "zh"]);
	// A second materialization on the same page must not throw (duplicate cell ids would).
	assert.doesNotThrow(() => mod.apply(ctx));
	// Release guards registered through effect() restore the apply guard.
	assert.equal(effects.length, 3);
});

test("every locale key the section and dialog render exists in both tables, and no dead pill keys remain", () => {
	const mod = materialize();
	const zh = mod.translator(undefined);
	const en = materialize("en-US").translator(undefined);
	const keys = [
		"quota.sectionTitle", "quota.loadingShort", "quota.manage", "quota.configure", "quota.title", "quota.glm", "quota.deepseek",
		"quota.window.5h", "quota.window.week", "quota.window.other", "quota.usedOf", "quota.resetAt", "quota.resetAtEstimate", "quota.resetRolling", "quota.resetRestored", "quota.resetUnknown",
		"quota.notConfigured", "quota.disabled", "quota.refresh", "quota.refreshing", "quota.fetchedAt", "quota.autoEvery", "quota.stale", "quota.error",
		"quota.granted", "quota.toppedUp", "quota.unavailable", "quota.noPlan", "quota.region.cn", "quota.region.intl", "common.unavailable",
		"addon.resetCard", "addon.resetCard.5h", "addon.resetCard.week", "addon.count", "addon.nearest", "addon.noneAvailable",
		"addon.booster", "addon.booster.none", "addon.booster.used", "addon.booster.inUse", "addon.booster.gift", "addon.booster.expires", "addon.error",
		"daily.sectionTitle", "daily.nav", "daily.prev", "daily.next", "daily.monthTotal", "daily.today", "daily.dailyAvg", "daily.models", "daily.noUsage", "daily.tokensUnit", "daily.donutLabel",
		"daily.legendLess", "daily.legendMore", "daily.streak", "daily.peak", "daily.cellTitle", "daily.error", "daily.scan", "daily.scanning", "daily.scanned", "daily.scanNone", "daily.cellNone", "daily.tipEmpty", "daily.tipMore",
	];
	for (const key of keys) {
		assert.notEqual(zh(key), key, "zh missing " + key);
		assert.notEqual(en(key), key, "en missing " + key);
	}
	assert.match(zh("daily.monthTotal"), /\{tokens\}/);
	assert.equal(zh("daily.tokensUnit"), "tok");
	assert.equal(zh("quota.sectionTitle"), "套餐与余额");
	assert.equal(en("quota.sectionTitle"), "Plan & balance");
	for (const dead of ["quota.pillLoading", "quota.pillUnconfigured", "quota.textGlm", "quota.fiveHourShort", "common.on"]) {
		assert.equal(zh(dead), dead, dead + " should have been removed");
	}
});

test("formatting helpers: compact counts, tok/s rounding, money, path ellipsis", () => {
	const mod = materialize();
	assert.equal(mod.fmtCompact(517), "517");
	assert.equal(mod.fmtCompact(12_234), "12.2K");
	assert.equal(mod.fmtCompact(19_444_862), "19.4M");
	assert.equal(mod.fmtTps(71.14), "71.1");
	assert.equal(mod.fmtTps(103.15), "103");
	assert.equal(mod.fmtTps(null), "—");
	assert.equal(mod.fmtMoney(501.45, "CNY"), "¥501.45");
	assert.equal(mod.fmtMoney(2, "USD"), "$2.00");
	assert.equal(mod.fmtMoney(2, "EUR"), "2.00 EUR");
	assert.equal(mod.fmtPath("/a/b"), "/a/b");
	assert.equal(mod.fmtPath("/Users/x/Documents/very/long/project/dir"), "…/project/dir  (Users/…)");
	// The slot translator wins over the embedded table; unknown keys fall back to zh, then en, then the key.
	const tr = mod.translator((key) => (key === "only.slot" ? "from slot" : key));
	assert.equal(tr("only.slot"), "from slot");
	assert.equal(tr("quota.disabled"), "已关闭");
	assert.equal(tr("nope"), "nope");
	assert.equal(mod.errorText(mod.translator(undefined), { code: "NO_PROJECT" }), "当前会话没有项目目录。");
	assert.equal(mod.errorText(mod.translator(undefined), { message: "boom" }), "操作失败：boom");
});
