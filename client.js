/**
 * dsh-usage-meter — Client half.
 *
 * Three independent entries in the SAME `conversation.composer.dock` list
 * slot as the shipped `activity` / `usage` pills, each under its OWN id
 * (`usage-meter-peak`, `usage-meter-project`, `usage-meter-quota`), so they
 * sit beside the shipped pills without replacing any cell; unloading this
 * plugin simply removes them. Pill and dialog skin is copied from the shipped
 * StatsPills / stat-dialog styles under the `dum-` prefix, theme tokens only.
 *
 * Data: one external store per Session, served by the Host route
 * `POST /dsh-usage-meter` (`snapshot`), refreshed when the session's
 * `sessionStats.steps` / `tokenUsage` projections move and on a slow timer.
 */
window.__ModuleLoader__.load({
	id: "dsh-usage-meter",
	factory: (require) => {
		// The Host's module loader calls `factory(require)` with no `module` /
		// `exports` in scope (same contract as every shipped bundle and
		// queue-plus); without these two lines the factory throws
		// `ReferenceError: exports is not defined` before `apply` can register
		// the dock cells, and no pill ever appears.
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } = React;
		const { createPortal } = require("react-dom");
		const h = React.createElement;

		const BUILD = "2026-12-16.04";
		const NS = "usage-meter";
		const ROUTE = "/dsh-usage-meter";
		const POLL_MS = 20000;
		const EMPTY = Object.freeze({ value: null, error: null, at: 0 });

		/* ---------------------------------------------------------------- */
		/* styles                                                            */
		/* ---------------------------------------------------------------- */

		const CSS = `
		.dum-anchor{display:inline-flex;min-width:0;font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px))}
.dum-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;cursor:default}
button.dum-pill{cursor:pointer}
.dum-pill svg{width:14px;height:14px;flex:none}
.dum-pill[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
@media (hover:hover){button.dum-pill:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}
.dum-pill:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dum-label{min-width:0;overflow:hidden;text-overflow:ellipsis}
.dum-sep{color:var(--dsw-alias-separator-primary);margin:0 6px}
.dum-panel{position:fixed;z-index:1100;box-sizing:border-box;width:max-content;min-width:min(320px,calc(100vw - 24px));max-width:min(460px,calc(100vw - 24px));padding:16px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:default;max-height:calc(100dvh - 12px - max(12px,var(--dsh-frame-overlay-top,12px)));overflow-x:hidden;overflow-y:auto;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:calc(anchor(top) + 8px);left:anchor(left);right:12px;position-try-fallbacks:--dum-window,--dum-opposite,--dum-wide-opposite,--dum-tall,--dum-viewport;align-self:end;justify-self:start;height:fit-content;min-height:0;margin:0}
.dum-panel:focus{outline:none}
.dum-title{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.dum-titleLabel{display:inline-flex;align-items:center;gap:6px;min-width:0}
.dum-titleLabel svg{width:14px;height:14px;flex:none}
.dum-titleRule{margin-bottom:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.dum-titleValue{font-variant-numeric:tabular-nums;white-space:nowrap}
.dum-details{display:grid;grid-template-columns:minmax(96px,auto) minmax(0,1fr);gap:6px 16px;margin:0;color:var(--dsw-alias-label-tertiary)}
.dum-details dt,.dum-details dd{min-width:0;margin:0}
.dum-details dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere}
.dum-section{margin-top:12px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
.dum-sectionHead{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:8px;color:var(--dsw-alias-label-primary);font-weight:500}
.dum-sectionMeta{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-tertiary);font-weight:400;font-size:11px;min-width:0}
.dum-window{display:grid;grid-template-columns:minmax(72px,auto) minmax(80px,1fr) auto;gap:8px;align-items:center;margin-top:6px}
.dum-windowLabel{color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dum-windowPct{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);min-width:36px;text-align:right}
.dum-windowSub{grid-column:1 / -1;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dum-bar{position:relative;height:6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden;min-width:80px}
.dum-barFill{position:absolute;inset:0 auto 0 0;background:var(--dsw-alias-state-business-primary,#4d8dff);border-radius:inherit}
.dum-barFill[data-level=warn]{background:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dum-barFill[data-level=crit]{background:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.dum-btn{box-sizing:border-box;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:28px;cursor:pointer;white-space:nowrap}
.dum-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dum-btn:disabled{opacity:.5;cursor:default}
.dum-btnDanger{color:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-btnDanger:hover:not(:disabled){color:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-btn:focus-visible,.dum-input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dum-keyRow{display:flex;gap:6px;margin-top:8px;align-items:center}
.dum-input{box-sizing:border-box;flex:1;min-width:0;height:28px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.dum-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;margin-top:8px}
.dum-note{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;margin-top:8px}
.dum-error{color:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-ok{color:var(--dsw-alias-state-success-primary,#1a7f37)}
.dum-muted{color:var(--dsw-alias-label-tertiary)}
.dum-badge{display:inline-block;margin-left:6px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:16px;vertical-align:middle;font-weight:400}
@position-try --dum-window{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:calc(anchor(top) + 8px);left:12px;right:12px;margin:0;align-self:safe end;justify-self:safe end}
@position-try --dum-opposite{top:calc(anchor(bottom) + 8px);bottom:12px;align-self:start}
@position-try --dum-wide-opposite{top:calc(anchor(bottom) + 8px);bottom:12px;left:12px;right:12px;align-self:start;justify-self:safe end}
@position-try --dum-tall{position-area:none;top:max(12px,var(--dsh-frame-overlay-top,12px));bottom:12px;left:anchor(left);right:12px;margin:0;align-self:safe start;justify-self:start}
@position-try --dum-viewport{position-area:none;inset:max(12px,var(--dsh-frame-overlay-top,12px)) 12px 12px;margin:0;align-self:safe start;justify-self:safe end}
/* Session-panel section: rows carry the panel's own data-row-part contract so
   typography, heights and colours come from the shipped stylesheet; only the
   bar line, the trailing reading and the footer are ours. */
.dum-secGroup{display:flex;flex-direction:column;gap:5px;margin:4px 0 2px;padding-left:10px;border-left:1.5px solid var(--dsw-alias-border-l2);min-width:0}
.dum-secItem{display:flex;flex-direction:column;gap:2px;min-width:0}
.dum-secItemLine{display:grid;grid-template-columns:auto minmax(40px,1fr) auto;gap:8px;align-items:center;width:100%;min-width:0}
.dum-secItemLabel{min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dum-secItemDetail{min-width:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dum-secItemLine .dum-bar{min-width:40px}
.dum-secItemLinePlain{grid-template-columns:minmax(0,1fr) auto}
.dum-secItemMeta{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:nowrap}
.dum-secItem.dum-secMuted .dum-secItemLabel,.dum-secItem.dum-secMuted .dum-secItemMeta{color:var(--dsw-alias-label-tertiary)}
.dum-secPct{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;min-width:34px;text-align:right}
.dum-secPct[data-level=warn]{color:var(--dsw-alias-state-warn-secondary,#f7ad31)}
.dum-secPct[data-level=crit]{color:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-secTrailing{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);font-size:13px;white-space:nowrap}
[data-session-panel-row].dum-secError>[data-row-part=body] [data-row-part=content],[data-session-panel-row].dum-secError>[data-row-part=body] [data-row-part=detail]{color:var(--dsw-alias-state-error-primary,#c0372b)}
.dum-secItem.dum-secError .dum-secItemLabel,.dum-secItem.dum-secError .dum-secItemDetail{color:var(--dsw-alias-state-error-primary,#c0372b)}
/* Daily usage section: month cursor, donut + legend, tinted month calendar. */
.dum-day{padding:0 2px;container-type:inline-size}
.dum-dayHead{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 4px 0}
.dum-dayTitle{min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dum-dayNav{display:inline-flex;gap:2px;flex:none}
.dum-dayBtn{box-sizing:border-box;width:22px;height:22px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:15px;line-height:22px;cursor:pointer}
.dum-dayBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dum-dayBtn:disabled{opacity:.35;cursor:default}
.dum-dayBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dum-daySummary{margin:0 4px 4px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:16px;font-variant-numeric:tabular-nums}
.dum-donutRow{display:flex;align-items:center;gap:10px;min-width:0;margin:0 4px 6px}
.dum-donut{flex:none;display:block}
.dum-donutText{fill:var(--dsw-alias-label-primary);font-size:10px;font-weight:600;font-variant-numeric:tabular-nums}
.dum-donutSub{fill:var(--dsw-alias-label-tertiary);font-size:6px}
.dum-legend{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dum-legendRow{display:grid;grid-template-columns:8px minmax(0,1fr) auto auto;gap:6px;align-items:center;font-size:12px;line-height:18px}
.dum-legendDot{width:8px;height:8px;border-radius:2px}
.dum-legendName{display:flex;flex-direction:column;gap:0;min-width:0;overflow:hidden;color:var(--dsw-alias-label-primary)}
.dum-legendModel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dum-legendProvider{min-width:0;color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dum-legendPct{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;min-width:28px;text-align:right}
.dum-legendVal{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;min-width:36px;text-align:right}
.dum-legendEmpty{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dum-cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px;margin:0 auto 4px;max-width:312px}
.dum-calWeekday{color:var(--dsw-alias-label-tertiary);font-size:10px;line-height:14px;text-align:center}
.dum-dayCell{box-sizing:border-box;aspect-ratio:1;min-height:24px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover);align-items:center;justify-content:center;display:flex;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:14px;font-variant-numeric:tabular-nums}
.dum-dayCell.dum-dayEmpty{background:transparent}
.dum-dayCell[data-level="1"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 18%,transparent)}
.dum-dayCell[data-level="2"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 38%,transparent)}
.dum-dayCell[data-level="3"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 62%,transparent)}
.dum-dayCell[data-level="4"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 95%,transparent);color:#fff}
.dum-dayCell.dum-dayToday{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-business-primary,#4d8dff)}
.dum-dayCell.dum-dayFuture{opacity:.45}
.dum-dayFoot{display:flex;align-items:center;justify-content:space-between;flex-wrap:nowrap;gap:4px 8px;min-width:0;margin:0 4px;padding:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
@container (max-width: 345px){.dum-day .dum-dayScale{display:none}}
.dum-dayFootRight{flex:0 1 auto}
.dum-dayFootRight{display:inline-flex;align-items:center;gap:8px;min-width:0;margin-left:auto;flex:0 1 auto}
.dum-dayNote{margin:4px 4px 0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dum-dayScale{display:inline-flex;align-items:center;gap:3px;flex:none}
.dum-dayScale i{box-sizing:border-box;width:10px;height:10px;border-radius:2px;display:inline-block;background:var(--dsw-alias-interactive-bg-hover)}
.dum-dayScale i[data-level="1"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 18%,transparent)}
.dum-dayScale i[data-level="2"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 38%,transparent)}
.dum-dayScale i[data-level="3"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 62%,transparent)}
.dum-dayScale i[data-level="4"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d8dff) 95%,transparent)}
.dum-dayStreak{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.dum-calWrap{min-width:0}
.dum-tip{position:fixed;z-index:1200;box-sizing:border-box;min-width:132px;max-width:260px;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);pointer-events:none;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.dum-tipHead{margin-bottom:4px;padding-bottom:4px;border-bottom:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:500}
.dum-tipRow{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dum-tipName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dum-tipVal{flex:none;color:var(--dsw-alias-label-primary)}
.dum-tipEmpty{color:var(--dsw-alias-label-tertiary)}
.dum-dayCell:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
/* Center the conversation column in the space LEFT of a docked Session panel.
   The shipped inset only nudges the column once the panel would overlap it, so
   the column stays centered in the full frame (under the panel) and looks
   right-shifted. Reserve the panel own reserve width (panel-clear + panel-edge
   + panel-min-width) instead; --dsh-chat-end-inset is what the scroll body
   padding and the width handles both read, so they stay in sync. Gated on a
   DOCKED aside (not just pinned): in narrow/overlay/hidden states there is no
   docked panel and the inset must stay the shipped value, or the content would
   be squeezed with nothing to reserve for. */
[data-conversation-content]:not([data-conversation-variant=embedded]):has(aside[data-session-panel=docked]){--dsh-chat-end-inset:var(--dsh-chat-end-reserve,0px)}
/* A docked panel sits in the gutter the inset reserved for it, so the composer
   no longer runs under it: let the panel use the whole right column instead of
   stopping above the composer. That gives the largest (default) layout of the
   usage sections room; the compact levels are only for short windows. */
[data-conversation-content]:not([data-conversation-variant=embedded]):has(aside[data-session-panel=docked]) aside[data-session-panel=docked]{max-height:calc(var(--dsh-conversation-viewport-height,100dvh) - 24px)}
.dum-dayError{margin:4px 4px 0}
/* Squeezed panel (tall composer, queue or notices above the composer): a
   ResizeObserver in the daily section sets data-usage-meter-compact="1" on
   the panel when its max-height drops below ~700px, and removes it again once
   it grows back, so the sections shrink instead of forcing a scroll. */
/* Level 1: moderate shrink for a slightly squeezed panel. */
[data-session-panel][data-usage-meter-compact="1"] .dum-cal{max-width:262px}
[data-session-panel][data-usage-meter-compact="1"] .dum-dayCell{font-size:11px;min-height:22px}
[data-session-panel][data-usage-meter-compact="1"] .dum-legendRow{font-size:11px;line-height:16px}
[data-session-panel][data-usage-meter-compact="1"] .dum-legendProvider{font-size:9px;line-height:11px}
[data-session-panel][data-usage-meter-compact="1"] .dum-daySummary{font-size:11px;line-height:16px;margin:0 4px 4px}
[data-session-panel][data-usage-meter-compact="1"] .dum-dayFoot{font-size:11px;line-height:15px;padding:0}
[data-session-panel][data-usage-meter-compact="1"] .dum-dayHead{margin:2px 4px 0}
[data-session-panel][data-usage-meter-compact="1"] .dum-donutRow{margin:0 4px 4px}
[data-session-panel][data-usage-meter-compact="1"] .dum-donut{width:46px;height:46px}
[data-session-panel][data-usage-meter-compact="1"] .dum-dayScale{display:none}
[data-session-panel][data-usage-meter-compact="1"] .dum-secItemDetail{line-height:16px}
[data-session-panel][data-usage-meter-compact="1"] .dum-secGroup{gap:4px;margin:4px 0 0}
[data-session-panel][data-usage-meter-compact="1"] .dum-secFoot{min-height:22px;padding:0 6px 0 30px}
[data-session-panel][data-usage-meter-compact="1"] .dum-legend{gap:2px}
/* Level 2: tight shrink, only when level 1 still does not fit. */
[data-session-panel][data-usage-meter-compact="2"] .dum-cal{max-width:170px}
[data-session-panel][data-usage-meter-compact="2"] .dum-dayCell{font-size:10px;min-height:18px}
[data-session-panel][data-usage-meter-compact="2"] .dum-legendRow{line-height:14px}
[data-session-panel][data-usage-meter-compact="2"] .dum-legendProvider{font-size:9px;line-height:11px}
[data-session-panel][data-usage-meter-compact="2"] .dum-daySummary{line-height:14px}
[data-session-panel][data-usage-meter-compact="2"] .dum-dayFoot{font-size:10px;line-height:14px}
[data-session-panel][data-usage-meter-compact="2"] .dum-donutRow{margin-bottom:2px}
[data-session-panel][data-usage-meter-compact="2"] .dum-secItemDetail{line-height:14px}
[data-session-panel][data-usage-meter-compact="2"] .dum-secGroup{gap:2px}
[data-session-panel][data-usage-meter-compact="2"] .dum-donut{width:34px;height:34px}
[data-session-panel][data-usage-meter-compact="2"] .dum-dayScale{display:none}
[data-session-panel][data-usage-meter-compact="2"] .dum-legendRow{font-size:10px}
[data-session-panel][data-usage-meter-compact="2"] .dum-legendPct{min-width:24px}
[data-session-panel][data-usage-meter-compact="2"] .dum-legendVal{min-width:32px}
[data-session-panel][data-usage-meter-compact="2"] .dum-dayHead{margin:0 4px}
[data-session-panel][data-usage-meter-compact="2"] .dum-daySummary{font-size:11px;line-height:14px;margin:0 4px 2px}
[data-session-panel][data-usage-meter-compact="2"] .dum-cal{margin:0 auto 2px}
[data-session-panel][data-usage-meter-compact="2"] .dum-dayFoot{padding:0}
[data-session-panel][data-usage-meter-compact="2"] .dum-secFoot{min-height:20px;padding:0 6px 0 30px}
[data-session-panel][data-usage-meter-compact="2"] .dum-secGroup{margin:2px 0 0}
[data-session-panel][data-usage-meter-compact="2"] .dum-legend{gap:2px}
[data-session-panel][data-usage-meter-compact="2"] .dum-donutRow{margin:0 4px 2px}
.dum-secFoot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 8px;min-height:22px;padding:0 6px 0 30px}
.dum-secMeta{min-width:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dum-secActions{display:inline-flex;align-items:center;gap:4px;flex:none;margin-left:auto}
.dum-secBtn{box-sizing:border-box;height:20px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:20px;cursor:pointer;white-space:nowrap}
.dum-secBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dum-secBtn:disabled{opacity:.5;cursor:default}
.dum-secBtn[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dum-secBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
`.replaceAll(/^\t\t/gm, "");

		function ensureStyle() {
			if (typeof document === "undefined") return;
			if (document.querySelector('style[data-plugin-css="dsh-usage-meter"]') !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = NS;
			tag.dataset.pluginCss = "dsh-usage-meter";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		function removeStyle() {
			if (typeof document === "undefined") return;
			document.querySelector('style[data-plugin-css="dsh-usage-meter"]')?.remove();
		}

		/* ---------------------------------------------------------------- */
		/* locale                                                            */
		/* ---------------------------------------------------------------- */

		const zh = {
			"peak.pill": "{tps} tok/s",
			"peak.pillNone": "峰值 — tok/s",
			"peak.textNone": "还没有速度峰值记录",
			"peak.text": "速度峰值 {tps} tok/s（全程 {all}）",
			"peak.textAll": "本会话尚无峰值；全程峰值 {all}",
			"peak.title": "速度峰值记录",
			"peak.sessionPeak": "本会话峰值",
			"peak.sessionAvg": "本会话平均",
			"peak.timedSteps": "已计时步骤",
			"peak.stepOutput": "该步输出",
			"peak.decodeTime": "解码用时",
			"peak.model": "模型",
			"peak.at": "发生时间",
			"peak.allTime": "全程峰值",
			"peak.allTimeAt": "全程峰值时间",
			"peak.none": "还没有合格的步骤：单步至少输出 {tokens} tok 且解码 {ms} ms 以上才计入峰值。",
			"peak.hint": "峰值按单次请求计算（输出 token ÷ 首 token 到消息完成的时间），与官方「平均 tok/s」口径不同。",
			"peak.resetSession": "重置本会话峰值",
			"peak.resetAll": "重置全程峰值",
			"peak.resetAllConfirm": "再次点击确认重置",
			"peak.resetAllHint": "清除所有会话的最高速度记录，不可恢复。",
			"project.pill": "{tokens} tok",
			"project.title": "项目 Token 计数",
			"project.path": "项目目录",
			"project.total": "总计",
			"project.input": "输入（未命中）",
			"project.cacheRead": "缓存读取",
			"project.cacheWrite": "缓存写入",
			"project.output": "输出",
			"project.requests": "请求数",
			"project.sessions": "会话数",
			"project.since": "统计起始",
			"project.lastAt": "最近一次",
			"project.scannedAt": "历史扫描",
			"project.never": "从未",
			"project.unscanned": "未扫描历史",
			"project.unscannedShort": "未扫描",
			"project.scan": "扫描历史会话",
			"project.scanning": "扫描中…",
			"project.scanDone": "已扫描 {scanned} 个会话，补入 {tokens} tok（{requests} 次请求）{skipped}",
			"project.scanSkipped": "，{skipped} 个无法打开",
			"project.scanNone": "没有找到可扫描的历史会话",
			"project.scanTruncated": "会话数超过单次上限，本次只统计了前 400 个，其余未计入；再次扫描会优先处理未统计的会话。",
			"project.reset": "重置项目计数",
			"project.resetConfirm": "再次点击确认重置",
			"project.resetHint": "清零本项目计数；已结束的会话可在下次扫描时重建，当前打开的会话从重置时刻起计。",
			"project.resetDone": "项目计数已重置",
			"project.liveHint": "按会话所在目录累计，从插件安装后开始实时计数；点「扫描历史会话」补齐之前的记录。",
			"quota.sectionTitle": "套餐与余额",
			"quota.loadingShort": "读取中…",
			"quota.manage": "管理 Key…",
			"quota.configure": "配置 Key…",
			"quota.title": "套餐额度与余额",
			"quota.glm": "GLM Coding Plan",
			"quota.glmKey": "GLM Coding Plan API Key",
			"quota.deepseek": "DeepSeek 余额",
			"quota.deepseekKey": "DeepSeek API Key",
			"quota.window.5h": "5 小时窗口",
			"quota.window.week": "本周窗口",
			"quota.window.other": "其他限制",
			"quota.usedOf": "{used} / {total}",
			"quota.resetAt": "{time} 重置",
			"quota.resetAtEstimate": "预计 {time} 重置",
			"quota.resetRolling": "已恢复 · 使用后 5 小时重置",
			"quota.resetRestored": "已恢复",
			"quota.resetUnknown": "重置时间未知",
			"quota.notConfigured": "未配置 Key（{ref}）",
			"quota.fromEnv": "Key 来自启动环境变量 {ref}；要移除请在启动环境中删除",
			"quota.disabled": "已关闭",
			"quota.noKeyHint": "插件读不到模型提供方的 Key，请在这里单独填写一次。Key 存在 Harness 凭据里，不会写进插件配置。",
			"quota.refresh": "立即刷新",
			"quota.refreshing": "刷新中…",
			"quota.fetchedAt": "{time} 更新",
			"quota.refreshed": "已更新 {time}",
			"quota.autoEvery": "每 {interval}自动刷新",
			"quota.stale": "可能过期",
			"quota.error": "读取失败：{message}",
			"quota.balance": "余额",
			"quota.granted": "赠金",
			"quota.toppedUp": "充值",
			"quota.unavailable": "账户余额不足，API 调用可能被拒绝",
			"quota.noPlan": "这个 Key 没有对应的 Coding Plan（团队套餐可在插件配置里设置 glm.planType）",
			"quota.keyPlaceholder": "粘贴 API Key",
			"quota.saveKey": "保存 Key",
			"quota.savingKey": "保存中…",
			"quota.unsetKey": "清除 Key",
			"quota.unsetConfirm": "再次点击确认清除",
			"quota.unsetHint": "将清除 Harness 凭据 {ref}；使用同一凭据的模型提供方也会失去这个 Key。",
			"quota.keySaved": "Key 已保存",
			"quota.keyCleared": "Key 已清除",
			"quota.region": "区域",
			"quota.region.cn": "国内 bigmodel.cn",
			"quota.region.intl": "海外 api.z.ai",
			"addon.resetCard": "重置卡",
			"addon.resetCard.5h": "5 小时",
			"addon.resetCard.week": "本周",
			"addon.count": "×{count}",
			"addon.nearest": "最近到期 {time}",
			"addon.noneAvailable": "无可用",
			"addon.booster": "加油包",
			"addon.booster.none": "暂无",
			"addon.booster.used": "已用 {used} / {total}",
			"addon.booster.inUse": "使用中",
			"addon.booster.gift": "赠品",
			"addon.booster.expires": "到期 {time}",
			"addon.error": "重置卡 / 加油包读取失败：{message}",
			"daily.sectionTitle": "每日用量",
			"daily.nav": "切换月份",
			"daily.prev": "上个月",
			"daily.next": "下个月",
			"daily.monthTotal": "本月 {tokens} tok",
			"daily.today": "今日 {tokens} tok",
			"daily.dailyAvg": "日均 {tokens}",
			"daily.models": "{count} 个模型",
			"daily.noUsage": "本月暂无用量",
			"daily.tokensUnit": "tok",
			"daily.donutLabel": "本月按模型 token 占比",
			"daily.legendLess": "少",
			"daily.legendMore": "多",
			"daily.streak": "连续 {current} 天 · 最长 {longest} 天",
			"daily.peak": "峰值 {date}",
			"daily.cellTitle": "{date} · {tokens} tok",
			"daily.error": "用量统计读取失败：{message}",
			"daily.scan": "扫描历史",
			"daily.scanning": "扫描中…",
			"daily.scanned": "已扫描 {scanned} 个会话，{skipped} 个无法打开",
			"daily.scanNone": "没有可扫描的会话",
			"daily.cellNone": "{date} · 无用量",
			"daily.tipEmpty": "当天无用量",
			"daily.tipMore": "另有 {count} 个模型",
			"common.unavailable": "计数器不可用：{message}",
			"common.hour": "小时",
			"common.minute": "分钟",
			"common.second": "秒",
			"common.tok": "tok",
			"error.NO_PROJECT": "当前会话没有项目目录。",
			"error.INVALID_KEY": "Key 格式无效：不能为空，只能是可见 ASCII 字符。",
			"error.CREDENTIALS_UNAVAILABLE": "Host 的凭据服务不可用，无法保存 Key。",
			"error.SESSION_DATA_UNAVAILABLE": "Host 的会话读取服务不可用，无法扫描历史。",
			"error.INVALID_REQUEST": "请求无效。",
			"error.FORBIDDEN": "请求被拒绝（非同源）。",
			"error.generic": "操作失败：{message}"
		};

		const en = {
			"peak.pill": "{tps} tok/s",
			"peak.pillNone": "Peak — tok/s",
			"peak.textNone": "No speed record yet",
			"peak.text": "Peak {tps} tok/s (all-time {all})",
			"peak.textAll": "No session peak yet; all-time {all}",
			"peak.title": "Speed record",
			"peak.sessionPeak": "Session peak",
			"peak.sessionAvg": "Session average",
			"peak.timedSteps": "Timed steps",
			"peak.stepOutput": "Step output",
			"peak.decodeTime": "Decode time",
			"peak.model": "Model",
			"peak.at": "Recorded at",
			"peak.allTime": "All-time peak",
			"peak.allTimeAt": "All-time recorded at",
			"peak.none": "No qualifying step yet: a step needs at least {tokens} output tokens over {ms} ms of decoding.",
			"peak.hint": "The peak is per request (output tokens ÷ first-token-to-message time), unlike the shipped whole-session average.",
			"peak.resetSession": "Reset session peak",
			"peak.resetAll": "Reset all-time peak",
			"peak.resetAllConfirm": "Click again to confirm",
			"peak.resetAllHint": "Clears the fastest-step record of every session. This cannot be undone.",
			"project.pill": "{tokens} tok",
			"project.title": "Project tokens",
			"project.path": "Project directory",
			"project.total": "Total",
			"project.input": "Input (cache miss)",
			"project.cacheRead": "Cache read",
			"project.cacheWrite": "Cache write",
			"project.output": "Output",
			"project.requests": "Requests",
			"project.sessions": "Sessions",
			"project.since": "Counting since",
			"project.lastAt": "Last sample",
			"project.scannedAt": "History scan",
			"project.never": "never",
			"project.unscanned": "history not scanned",
			"project.unscannedShort": "unscanned",
			"project.scan": "Scan stored sessions",
			"project.scanning": "Scanning…",
			"project.scanDone": "Scanned {scanned} sessions, added {tokens} tok ({requests} requests){skipped}",
			"project.scanSkipped": "; {skipped} could not be opened",
			"project.scanNone": "No stored sessions found to scan",
			"project.scanTruncated": "More sessions than one scan reads: the first 400 were counted, the rest were not. Another scan starts with the uncounted ones.",
			"project.reset": "Reset project count",
			"project.resetConfirm": "Click again to confirm",
			"project.resetHint": "Zeroes this project. Closed sessions are rebuilt by the next scan; open sessions count from the reset on.",
			"project.resetDone": "Project count reset",
			"project.liveHint": "Counts by session directory, live since the plugin was installed. Scan stored sessions to backfill earlier work.",
			"quota.sectionTitle": "Plan & balance",
			"quota.loadingShort": "Loading…",
			"quota.manage": "Manage keys…",
			"quota.configure": "Add a key…",
			"quota.title": "Plan quota and balance",
			"quota.glm": "GLM Coding Plan",
			"quota.glmKey": "GLM Coding Plan API key",
			"quota.deepseek": "DeepSeek balance",
			"quota.deepseekKey": "DeepSeek API key",
			"quota.window.5h": "5-hour window",
			"quota.window.week": "Weekly window",
			"quota.window.other": "Other limit",
			"quota.usedOf": "{used} / {total}",
			"quota.resetAt": "resets {time}",
			"quota.resetAtEstimate": "expected to reset {time}",
			"quota.resetRolling": "restored · resets 5 h after use",
			"quota.resetRestored": "restored",
			"quota.resetUnknown": "reset time unknown",
			"quota.notConfigured": "No key set ({ref})",
			"quota.fromEnv": "Key comes from the launching environment ({ref}); remove it there to clear it",
			"quota.disabled": "Disabled",
			"quota.noKeyHint": "This plugin cannot read the model provider's key; enter it here once. Keys live in the Harness credential store, never in this plugin.",
			"quota.refresh": "Refresh now",
			"quota.refreshing": "Refreshing…",
			"quota.fetchedAt": "updated {time}",
			"quota.refreshed": "updated {time}",
			"quota.autoEvery": "auto-refreshes every {interval}",
			"quota.stale": "may be stale",
			"quota.error": "Fetch failed: {message}",
			"quota.balance": "Balance",
			"quota.granted": "Granted",
			"quota.toppedUp": "Topped up",
			"quota.unavailable": "Balance insufficient; API calls may be refused",
			"quota.noPlan": "This key has no Coding Plan (team plans may need glm.planType in the plugin config)",
			"quota.keyPlaceholder": "Paste an API key",
			"quota.saveKey": "Save key",
			"quota.savingKey": "Saving…",
			"quota.unsetKey": "Remove key",
			"quota.unsetConfirm": "Click again to confirm",
			"quota.unsetHint": "Removes Harness credential {ref}; model providers using the same credential lose this key too.",
			"quota.keySaved": "Key saved",
			"quota.keyCleared": "Key removed",
			"quota.region": "Region",
			"quota.region.cn": "CN bigmodel.cn",
			"quota.region.intl": "International api.z.ai",
			"addon.resetCard": "Reset card",
			"addon.resetCard.5h": "5-hour",
			"addon.resetCard.week": "Weekly",
			"addon.count": "×{count}",
			"addon.nearest": "next {time}",
			"addon.noneAvailable": "none available",
			"addon.booster": "Booster pack",
			"addon.booster.none": "none",
			"addon.booster.used": "{used} / {total} used",
			"addon.booster.inUse": "in use",
			"addon.booster.gift": "gift",
			"addon.booster.expires": "expires {time}",
			"addon.error": "Reset cards / booster packs: {message}",
			"daily.sectionTitle": "Daily usage",
			"daily.nav": "Change month",
			"daily.prev": "Previous month",
			"daily.next": "Next month",
			"daily.monthTotal": "{tokens} this month",
			"daily.today": "Today {tokens} tok",
			"daily.dailyAvg": "{tokens} / day",
			"daily.models": "{count} models",
			"daily.noUsage": "No usage this month",
			"daily.tokensUnit": "tok",
			"daily.donutLabel": "This month's tokens by model",
			"daily.legendLess": "less",
			"daily.legendMore": "more",
			"daily.streak": "{current}-day streak · best {longest}",
			"daily.peak": "peak {date}",
			"daily.cellTitle": "{date} · {tokens} tok",
			"daily.error": "Usage stats: {message}",
			"daily.scan": "Scan history",
			"daily.scanning": "Scanning…",
			"daily.scanned": "Scanned {scanned} sessions, {skipped} could not be opened",
			"daily.scanNone": "No sessions to scan",
			"daily.cellNone": "{date} · no usage",
			"daily.tipEmpty": "No usage that day",
			"daily.tipMore": "+{count} more models",
			"common.unavailable": "Meter unavailable: {message}",
			"common.hour": "h",
			"common.minute": "m",
			"common.second": "s",
			"common.tok": "tok",
			"error.NO_PROJECT": "This session has no project directory.",
			"error.INVALID_KEY": "Invalid key: non-empty printable ASCII only.",
			"error.CREDENTIALS_UNAVAILABLE": "The Host credential service is unavailable; the key cannot be saved.",
			"error.SESSION_DATA_UNAVAILABLE": "The Host session reader is unavailable; history cannot be scanned.",
			"error.INVALID_REQUEST": "Invalid request.",
			"error.FORBIDDEN": "Request refused (not same-origin).",
			"error.generic": "Operation failed: {message}"
		};

		function fill(text, slots) {
			if (!slots) return text;
			let out = text;
			for (const [name, value] of Object.entries(slots)) out = out.split("{" + name + "}").join(String(value));
			return out;
		}

		function activeTable() {
			try {
				return typeof navigator !== "undefined" && String(navigator.language ?? "").toLowerCase().startsWith("zh") ? zh : en;
			} catch {
				return zh;
			}
		}

		/**
		 * Slot translator when the dock provides one; a key the dock cannot
		 * translate falls back to the embedded tables, then to the key itself.
		 */
		function translator(allT) {
			if (typeof allT === "function") {
				return (key, slots) => {
					const text = allT(key, slots);
					if (typeof text === "string" && text !== key) return text;
					const table = activeTable();
					if (Object.hasOwn(table, key)) return fill(table[key], slots);
					if (Object.hasOwn(en, key)) return fill(en[key], slots);
					return key;
				};
			}
			const table = activeTable();
			return (key, slots) => fill(Object.hasOwn(table, key) ? table[key] : Object.hasOwn(en, key) ? en[key] : key, slots);
		}

		/** Host error → localized text by stable error code (queue-plus precedent). */
		function errorText(tr, error) {
			if (!error) return "";
			const code = typeof error?.code === "string" ? error.code : undefined;
			if (code !== undefined) {
				const key = "error." + code;
				const specific = tr(key);
				if (specific !== key) return specific;
			}
			const generic = tr("error.generic");
			if (generic !== "error.generic" && error?.message) return fill(generic, { message: error.message });
			return String(error?.message ?? error);
		}

		/* ---------------------------------------------------------------- */
		/* formatting                                                        */
		/* ---------------------------------------------------------------- */

		function fmtCompact(value) {
			const n = Number.isFinite(value) ? Math.max(0, value) : 0;
			const scaled = (candidate) => (candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10));
			if (n < 1000) return String(Math.round(n));
			if (n < 1_000_000) return scaled(n / 1000) + "K";
			return scaled(n / 1_000_000) + "M";
		}

		function fmtExact(value) {
			if (!Number.isFinite(value)) return "—";
			const digits = String(Math.round(value));
			const groups = [];
			for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end));
			return groups.join(",");
		}

		function fmtTps(value) {
			if (value === null || value === undefined || !Number.isFinite(value)) return "—";
			return value >= 100 ? value.toFixed(0) : value.toFixed(1);
		}

		function fmtSeconds(ms, tr) {
			if (!Number.isFinite(ms)) return "—";
			return (ms / 1000).toFixed(ms < 10_000 ? 2 : 1) + " " + tr("common.second");
		}

		function fmtClock(ms) {
			if (!Number.isFinite(ms)) return "—";
			try {
				return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
			} catch {
				return new Date(ms).toISOString().slice(11, 16);
			}
		}

		function fmtTime(ms) {
			if (!Number.isFinite(ms)) return "—";
			try {
				return new Intl.DateTimeFormat(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
			} catch {
				return new Date(ms).toISOString().slice(0, 16);
			}
		}

		function fmtDuration(ms, tr) {
			if (!Number.isFinite(ms) || ms < 0) return "—";
			const minutes = Math.round(ms / 60_000);
			if (minutes < 1) return Math.round(ms / 1000) + " " + tr("common.second");
			if (minutes < 60) return minutes + " " + tr("common.minute");
			const hours = Math.floor(minutes / 60);
			const rest = minutes % 60;
			return rest === 0 ? hours + " " + tr("common.hour") : hours + " " + tr("common.hour") + " " + rest + " " + tr("common.minute");
		}

		/** Whole minutes when the cadence divides evenly, otherwise seconds: "1 分钟" / "90 秒". */
		function fmtInterval(seconds, tr) {
			return seconds % 60 === 0 ? String(seconds / 60) + " " + tr("common.minute") : String(seconds) + " " + tr("common.second");
		}

		/** A recent reading as HH:mm; one from an earlier day keeps its date. */
		function fmtRecent(ms) {
			if (!Number.isFinite(ms)) return "—";
			const then = new Date(ms);
			const now = new Date();
			return then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate() ? fmtClock(ms) : fmtTime(ms);
		}

		function fmtMoney(amount, currency) {
			const n = Number.isFinite(amount) ? amount : 0;
			const text = n.toFixed(2);
			if (currency === "CNY") return "¥" + text;
			if (currency === "USD") return "$" + text;
			return text + " " + currency;
		}

		/** Middle-ellipsize a path so its last two segments stay readable. */
		function fmtPath(cwd) {
			if (typeof cwd !== "string" || cwd === "") return "—";
			const parts = cwd.split("/").filter(Boolean);
			if (parts.length <= 3 || cwd.length <= 34) return cwd;
			return "…" + "/" + parts.slice(-2).join("/") + "  (" + parts[0] + "/…)";
		}

		function severityOf(percentage) {
			if (percentage === null || percentage === undefined) return "ok";
			if (percentage >= 80) return "crit";
			if (percentage >= 50) return "warn";
			return "ok";
		}

		/* ---------------------------------------------------------------- */
		/* store: one snapshot per Session, shared by the three pills        */
		/* ---------------------------------------------------------------- */

		const store = {
			data: new Map(),
			inflight: new Map(),
			queued: new Set(),
			listeners: new Map(),
			timers: new Map(),
		};

		function emit(key) {
			const set = store.listeners.get(key);
			if (!set) return;
			for (const listener of set) listener();
		}

		// Right after the GUI opens, the page can ask before the Host has registered
		// the route (the static fallback answers POST with 405). Retry those
		// startup-transient statuses (and network failures) briefly before
		// surfacing an error, so the first paint never shows "update failed".
		const RETRY_STATUS = new Set([404, 405, 502, 503, 504]);
		const RETRY_DELAYS = [250, 500, 1000, 2000, 3000];
		const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

		async function request(body) {
			for (let attempt = 0; ; attempt += 1) {
				let response;
				try {
					response = await fetch(ROUTE, {
						method: "POST",
						credentials: "same-origin",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					});
				} catch (failure) {
					if (attempt < RETRY_DELAYS.length) {
						await wait(RETRY_DELAYS[attempt]);
						continue;
					}
					throw failure;
				}
				if (RETRY_STATUS.has(response.status) && attempt < RETRY_DELAYS.length) {
					await wait(RETRY_DELAYS[attempt]);
					continue;
				}
				let envelope = null;
				try {
					envelope = await response.json();
				} catch {
					envelope = null;
				}
				if (envelope && envelope.ok === true) return envelope.value;
				const error = new Error(envelope?.error?.message ?? "HTTP " + String(response.status));
				error.code = envelope?.error?.code;
				throw error;
			}
		}

		function refresh(key) {
			if (key === "") return Promise.resolve();
			if (store.inflight.has(key)) {
				store.queued.add(key);
				return store.inflight.get(key);
			}
			const run = (async () => {
				try {
					const value = await request({ action: "snapshot", sessionId: key });
					store.data.set(key, { value, error: null, at: Date.now() });
				} catch (error) {
					store.data.set(key, { value: store.data.get(key)?.value ?? null, error, at: Date.now() });
				}
				emit(key);
			})().finally(() => {
				store.inflight.delete(key);
				if (store.queued.delete(key)) void refresh(key);
			});
			store.inflight.set(key, run);
			return run;
		}

		/** Run one Host action, then resnapshot the Session. */
		async function act(sessionId, body) {
			const value = await request({ ...body, sessionId });
			await refresh(sessionId);
			return value;
		}

		function subscribe(key, listener) {
			let set = store.listeners.get(key);
			if (!set) {
				set = new Set();
				store.listeners.set(key, set);
			}
			set.add(listener);
			if (set.size === 1 && !store.timers.has(key)) {
				const timer = setInterval(() => {
					void refresh(key);
				}, POLL_MS);
				store.timers.set(key, timer);
			}
			return () => {
				set.delete(listener);
				if (set.size === 0) {
					store.listeners.delete(key);
					const timer = store.timers.get(key);
					if (timer !== undefined) {
						clearInterval(timer);
						store.timers.delete(key);
					}
				}
			};
		}

		function getSnapshot(key) {
			return store.data.get(key) ?? EMPTY;
		}

		/** Snapshot of one Session, refreshed on mount, on `triggerKey` change, and on a slow timer. */
		function useMeter(sessionId, triggerKey) {
			const key = typeof sessionId === "string" ? sessionId : "";
			const subscribeKey = useCallback((listener) => subscribe(key, listener), [key]);
			const read = useCallback(() => getSnapshot(key), [key]);
			const snapshot = useSyncExternalStore(subscribeKey, read, read);
			useEffect(() => {
				void refresh(key);
			}, [key, triggerKey]);
			return snapshot;
		}

		function useProjectionValue(useProjection, projection) {
			if (typeof useProjection !== "function") return undefined;
			try {
				return useProjection(projection);
			} catch {
				return undefined;
			}
		}

		/* ---------------------------------------------------------------- */
		/* dialog seat                                                       */
		/* ---------------------------------------------------------------- */

		/**
		 * Open state plus CSS-anchor identity. On open it moves focus into the
		 * panel (the first `initialFocus` match when given), closes on Escape
		 * and any outside pointer, and returns focus to the trigger on close.
		 */
		function useDialog(initialFocus) {
			const [open, setOpen] = useState(false);
			const rootRef = useRef(null);
			const panelRef = useRef(null);
			const suffix = useId().replace(/[^\w-]/g, "");
			const anchorName = "--dum-" + suffix;
			const panelId = "dum-panel-" + suffix;
			useEffect(() => {
				if (!open) return undefined;
				const previous = document.activeElement;
				const target = panelRef.current?.querySelector(initialFocus) ?? panelRef.current;
				if (target instanceof HTMLElement) target.focus();
				const onKeyDown = (event) => {
					if (event.key === "Escape") setOpen(false);
				};
				const onOutside = (event) => {
					const target_ = event.target;
					if (target_ instanceof Node && rootRef.current?.contains(target_) !== true && panelRef.current?.contains(target_) !== true) setOpen(false);
				};
				document.addEventListener("keydown", onKeyDown);
				document.addEventListener("pointerdown", onOutside, true);
				document.addEventListener("click", onOutside, true);
				return () => {
					document.removeEventListener("keydown", onKeyDown);
					document.removeEventListener("pointerdown", onOutside, true);
					document.removeEventListener("click", onOutside, true);
					if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
				};
			}, [open, initialFocus]);
			return { open, setOpen, rootRef, panelRef, anchorName, panelId };
		}

		/* ---------------------------------------------------------------- */
		/* atoms                                                             */
		/* ---------------------------------------------------------------- */

		const ICON_PATHS = {
			gauge: ["M10.9 4.2a5.5 5.5 0 1 0-5.8 0", "M8 9l3-3.2"],
			project: ["M8 2.5l5.5 3L8 8.5 2.5 5.5z", "M2.5 8.5L8 11.5l5.5-3", "M2.5 11.5L8 14.5l5.5-3"],
			wallet: ["M2.5 4.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z", "M10.5 8.5h3", "M2.5 4.5v-1"],
		};

		function Icon({ name }) {
			const paths = ICON_PATHS[name] ?? [];
			const children = paths.map((d, index) => h("path", { key: index, d }));
			if (name === "gauge") children.push(h("circle", { key: "hub", cx: 8, cy: 9, r: 1.1, fill: "currentColor", stroke: "none" }));
			return h(
				"svg",
				{ width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
				children,
			);
		}

		function Pill({ stat, icon, label, text, badge, onClick, expanded, anchorName, rootRef, controls }) {
			return h(
				"span",
				{ ref: rootRef, style: { anchorName }, className: "dum-anchor", "data-usage-meter": stat },
				h(
					"button",
					{ type: "button", className: "dum-pill", "aria-haspopup": "dialog", "aria-expanded": expanded === true, "aria-controls": controls, "aria-label": text, title: text, onClick, "data-usage-meter-action": "toggle" },
					h(Icon, { name: icon }),
					h("span", { className: "dum-label", "aria-hidden": true }, label),
					badge ? h("span", { className: "dum-badge", "aria-hidden": true }, badge) : null,
				),
			);
		}

		function UnavailablePill({ stat, icon, text }) {
			return h(
				"span",
				{ className: "dum-anchor", "data-usage-meter": stat, title: text },
				h("span", { className: "dum-pill dum-muted", role: "status" }, h(Icon, { name: icon }), h("span", { className: "dum-label" }, text)),
			);
		}

		function Dialog({ id, panelRef, anchorName, icon, title, titleValue, children }) {
			return createPortal(
				h(
					"div",
					{ id, ref: panelRef, className: "dum-panel", role: "dialog", "aria-labelledby": id + "-title", tabIndex: -1, style: { positionAnchor: anchorName }, "data-usage-meter-panel": "" },
					h(
						"div",
						{ className: "dum-title" },
						h("span", { id: id + "-title", className: "dum-titleLabel" }, h(Icon, { name: icon }), title),
						titleValue ? h("span", { className: "dum-titleValue" }, titleValue) : null,
					),
					h("div", { className: "dum-titleRule", "aria-hidden": true }),
					children,
				),
				document.body,
			);
		}

		function Rows({ rows }) {
			const children = [];
			rows.forEach(([label, value, title], index) => {
				children.push(h("dt", { key: index + ":dt" }, label));
				children.push(h("dd", { key: index + ":dd", title }, value));
			});
			return h("dl", { className: "dum-details" }, children);
		}

		function Button({ kind, disabled, onClick, children, "data-usage-meter-action": action }) {
			return h(
				"button",
				{ type: "button", className: kind === "danger" ? "dum-btn dum-btnDanger" : "dum-btn", disabled: disabled === true, onClick, "data-usage-meter-action": action },
				children,
			);
		}

		function Bar({ percentage }) {
			const pct = Number.isFinite(percentage) ? Math.max(0, Math.min(100, percentage)) : 0;
			return h("span", { className: "dum-bar", "aria-hidden": true }, h("span", { className: "dum-barFill", "data-level": severityOf(pct), style: { width: pct + "%" } }));
		}

		/**
		 * API-key row: password input + save, and (for a key the Harness
		 * credential store owns) a two-step remove. Env-sourced keys cannot be
		 * removed here, so the row says so instead of pretending.
		 */
		function KeyRow({ provider, labelName, placeholder, saveLabel, savingLabel, unsetLabel, unsetConfirmLabel, unsetHint, configured, source, keyRef, fromEnvText, onSave, onUnset }) {
			const [value, setValue] = useState("");
			const [busy, setBusy] = useState(false);
			const [confirming, setConfirming] = useState(false);
			const inputRef = useRef(null);
			const run = async (fn) => {
				setBusy(true);
				try {
					await fn();
				} finally {
					setBusy(false);
				}
			};
			const save = async () => {
				const trimmed = value.trim();
				if (trimmed === "") return;
				await run(async () => {
					await onSave(trimmed);
					setValue("");
				});
			};
			const removable = configured === true && source !== "env";
			return h(
				"div",
				{ role: "group", "aria-label": labelName, "data-usage-meter-key": provider },
				h(
					"div",
					{ className: "dum-keyRow" },
					h("input", {
						ref: inputRef,
						type: "password",
						className: "dum-input",
						value,
						placeholder,
						"aria-label": labelName,
						autoComplete: "off",
						spellCheck: false,
						onChange: (event) => setValue(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Enter" && value.trim() !== "" && !busy) void save();
						},
					}),
					h(Button, { disabled: busy || value.trim() === "", onClick: () => void save(), "data-usage-meter-action": "save-key" }, busy ? savingLabel : saveLabel),
					removable
						? h(Button, { disabled: busy, onClick: () => {
								if (!confirming) {
									setConfirming(true);
									return;
								}
								setConfirming(false);
								void run(() => onUnset());
							}, "data-usage-meter-action": "unset-key" }, confirming ? unsetConfirmLabel : unsetLabel)
						: null,
				),
				confirming ? h("p", { className: "dum-hint", role: "alert" }, fill(unsetHint, { ref: keyRef ?? "" })) : null,
				configured === true && source === "env" ? h("p", { className: "dum-hint" }, fill(fromEnvText, { ref: keyRef ?? "" })) : null,
			);
		}

		/* ---------------------------------------------------------------- */
		/* pills                                                             */
		/* ---------------------------------------------------------------- */

		function PeakPill(props) {
			const sessionId = props.sessionId ?? "";
			const tr = translator(props.t);
			const stats = useProjectionValue(props.useProjection, "sessionStats");
			const steps = typeof stats?.steps === "number" ? stats.steps : 0;
			const snapshot = useMeter(sessionId, "steps:" + String(steps));
			const dialog = useDialog(null);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const [confirmingAll, setConfirmingAll] = useState(false);
			const session = snapshot.value?.session ?? null;
			const allTime = snapshot.value?.allTime ?? null;

			if (session === null) {
				if (snapshot.error !== null && snapshot.value === null) {
					return h(UnavailablePill, { stat: "peak", icon: "gauge", text: fill(tr("common.unavailable"), { message: errorText(tr, snapshot.error) }) });
				}
				return null;
			}
			// Like the shipped pills: no data yet, no pill (the all-time record counts as data).
			if (session.peak === null && session.steps === 0 && !allTime?.peak) return null;

			const peak = session.peak;
			const allText = allTime?.peak ? fmtTps(allTime.peak.tps) + " tok/s" : null;
			const label = peak === null ? tr("peak.pillNone") : fill(tr("peak.pill"), { tps: fmtTps(peak.tps) });
			const text = peak === null
				? fill(tr("peak.textAll"), { all: allText ?? "—" })
				: fill(tr("peak.text"), { tps: fmtTps(peak.tps), all: allText ?? "—" });
			const toggle = () => {
				setError(null);
				setConfirmingAll(false);
				dialog.setOpen(!dialog.open);
			};
			const reset = async (scope) => {
				setBusy(true);
				setError(null);
				try {
					await act(sessionId, { action: "resetPeak", scope });
				} catch (failure) {
					setError(errorText(tr, failure));
				} finally {
					setBusy(false);
				}
			};
			const rows = [
				[tr("peak.sessionPeak"), peak === null ? "—" : fmtTps(peak.tps) + " tok/s"],
				[tr("peak.stepOutput"), peak === null ? "—" : fmtExact(peak.outputTokens) + " " + tr("common.tok")],
				[tr("peak.decodeTime"), peak === null ? "—" : fmtSeconds(peak.decodeMs, tr)],
				[tr("peak.model"), peak === null || peak.model === null ? "—" : peak.model],
				[tr("peak.at"), peak === null ? "—" : fmtTime(peak.at)],
				[tr("peak.sessionAvg"), fmtTps(session.avgTps) + " tok/s"],
				[tr("peak.timedSteps"), String(session.timedSteps ?? 0)],
				[tr("peak.allTime"), allText ?? tr("project.never")],
			];
			if (allTime?.peak) rows.push([tr("peak.allTimeAt"), fmtTime(allTime.peak.at) + (allTime.peak.model ? " · " + allTime.peak.model : "")]);

			return [
				h(Pill, { key: "pill", stat: "peak", icon: "gauge", label, text, onClick: toggle, expanded: dialog.open, anchorName: dialog.anchorName, rootRef: dialog.rootRef, controls: dialog.panelId }),
				dialog.open
					? h(
							Dialog,
							{ key: "dialog", id: dialog.panelId, panelRef: dialog.panelRef, anchorName: dialog.anchorName, icon: "gauge", title: tr("peak.title"), titleValue: peak === null ? null : fmtTps(peak.tps) + " tok/s" },
							peak === null ? h("p", { className: "dum-note" }, fill(tr("peak.none"), { tokens: String(snapshot.value?.limits?.peakMinTokens ?? 16), ms: String(snapshot.value?.limits?.peakMinDecodeMs ?? 100) })) : null,
							h(Rows, { rows }),
							h("p", { className: "dum-hint" }, tr("peak.hint")),
							error === null ? null : h("p", { className: "dum-hint dum-error", role: "alert" }, error),
							h(
								"div",
								{ className: "dum-actions" },
								h(Button, { disabled: busy || peak === null, onClick: () => void reset("session"), "data-usage-meter-action": "reset-session" }, tr("peak.resetSession")),
								h(Button, {
									kind: "danger",
									disabled: busy || !allTime?.peak,
									onClick: () => {
										if (!confirmingAll) {
											setConfirmingAll(true);
											return;
										}
										setConfirmingAll(false);
										void reset("all");
									},
									"data-usage-meter-action": "reset-all",
								}, confirmingAll ? tr("peak.resetAllConfirm") : tr("peak.resetAll")),
							),
							confirmingAll ? h("p", { className: "dum-hint" }, tr("peak.resetAllHint")) : null,
						)
					: null,
			];
		}

		function ProjectPill(props) {
			const sessionId = props.sessionId ?? "";
			const tr = translator(props.t);
			const usage = useProjectionValue(props.useProjection, "tokenUsage");
			const usageKey = usage ? [usage.inputTokens ?? usage.uncachedInputTokens ?? 0, usage.outputTokens ?? 0, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0].join(":") : "0";
			const snapshot = useMeter(sessionId, "usage:" + usageKey);
			const dialog = useDialog(null);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const [note, setNote] = useState(null);
			const [confirming, setConfirming] = useState(false);
			const project = snapshot.value?.project ?? null;

			if (project === null) {
				if (snapshot.error !== null && snapshot.value === null) {
					return h(UnavailablePill, { stat: "project", icon: "project", text: fill(tr("common.unavailable"), { message: errorText(tr, snapshot.error) }) });
				}
				return null;
			}

			const label = fill(tr("project.pill"), { tokens: fmtCompact(project.total) });
			const unscanned = project.scannedAt === null && project.total > 0;
			const text = tr("project.title") + " " + label + (unscanned ? " · " + tr("project.unscanned") : "") + " · " + project.cwd;
			const run = async (fn) => {
				setBusy(true);
				setError(null);
				setNote(null);
				try {
					await fn();
				} catch (failure) {
					setError(errorText(tr, failure));
				} finally {
					setBusy(false);
				}
			};
			const scan = () => run(async () => {
				const result = await act(sessionId, { action: "scanHistory" });
				if (result.note === "NO_HISTORY_DIR") {
					setNote(tr("project.scanNone"));
					return;
				}
				const added = result.added ?? {};
				const tokens = fmtExact((added.inputTokens ?? 0) + (added.outputTokens ?? 0) + (added.cacheReadTokens ?? 0) + (added.cacheWriteTokens ?? 0));
				const skipped = result.skipped > 0 ? fill(tr("project.scanSkipped"), { skipped: String(result.skipped) }) : "";
				setNote(fill(tr("project.scanDone"), { scanned: String(result.scanned), tokens, requests: String(result.requests), skipped }) + (result.note === "TRUNCATED" ? " " + tr("project.scanTruncated") : ""));
			});
			const reset = () => {
				if (!confirming) {
					setConfirming(true);
					return;
				}
				setConfirming(false);
				void run(async () => {
					await act(sessionId, { action: "resetProject" });
					setNote(tr("project.resetDone"));
				});
			};
			const rows = [
				[tr("project.path"), fmtPath(project.cwd), project.cwd],
				[tr("project.total"), fmtExact(project.total) + " " + tr("common.tok")],
				[tr("project.input"), fmtExact(project.inputTokens)],
				[tr("project.cacheRead"), fmtExact(project.cacheReadTokens)],
				[tr("project.cacheWrite"), fmtExact(project.cacheWriteTokens)],
				[tr("project.output"), fmtExact(project.outputTokens)],
				[tr("project.requests"), fmtExact(project.requests)],
				[tr("project.sessions"), String(project.sessions)],
				[tr("project.since"), project.firstAt === null ? tr("project.never") : fmtTime(project.firstAt)],
				[tr("project.lastAt"), project.lastAt === null ? tr("project.never") : fmtTime(project.lastAt)],
				[tr("project.scannedAt"), project.scannedAt === null ? tr("project.never") : fmtTime(project.scannedAt)],
			];

			return [
				h(Pill, {
					key: "pill",
					stat: "project",
					icon: "project",
					label,
					text,
					badge: unscanned ? tr("project.unscannedShort") : null,
					onClick: () => {
						setError(null);
						setNote(null);
						setConfirming(false);
						dialog.setOpen(!dialog.open);
					},
					expanded: dialog.open,
					anchorName: dialog.anchorName,
					rootRef: dialog.rootRef,
					controls: dialog.panelId,
				}),
				dialog.open
					? h(
							Dialog,
							{ key: "dialog", id: dialog.panelId, panelRef: dialog.panelRef, anchorName: dialog.anchorName, icon: "project", title: tr("project.title"), titleValue: fmtExact(project.total) + " " + tr("common.tok") },
							h(Rows, { rows }),
							h("p", { className: "dum-hint" }, tr("project.liveHint")),
							note === null ? null : h("p", { className: "dum-note", role: "status" }, note),
							error === null ? null : h("p", { className: "dum-hint dum-error", role: "alert" }, error),
							h(
								"div",
								{ className: "dum-actions" },
								h(Button, { disabled: busy, onClick: () => void scan(), "data-usage-meter-action": "scan" }, busy ? tr("project.scanning") : tr("project.scan")),
								h(Button, { kind: "danger", disabled: busy || (project.total === 0 && project.known !== true), onClick: reset, "data-usage-meter-action": "reset" }, confirming ? tr("project.resetConfirm") : tr("project.reset")),
							),
							confirming ? h("p", { className: "dum-hint" }, tr("project.resetHint")) : null,
						)
					: null,
			];
		}

		/* ---------------------- plan / balance panel section ---------------------- */

		/** Section title for the Session panel; a thunk, so it follows the active locale on every projection. */
		function quotaSectionLabel() {
			return fill(activeTable()["quota.sectionTitle"]);
		}

		/**
		 * Reset line for one window. The monitor omits nextResetTime when a window
		 * rolls over: the weekly one is derived from the last cycle (resetAtDerived),
		 * the 5-hour sliding window is simply restored (fresh) — both should never
		 * surface the generic "reset time unknown".
		 */
		function resetTextOf(w, tr) {
			if (typeof w.resetAt === "number") return fill(tr(w.resetAtDerived === true ? "quota.resetAtEstimate" : "quota.resetAt"), { time: fmtTime(w.resetAt) }) + " · " + fmtDuration(w.resetAt - Date.now(), tr);
			if (w.fresh === true) return w.kind === "5h" ? tr("quota.resetRolling") : tr("quota.resetRestored");
			return tr("quota.resetUnknown");
		}

		/** One plan window as an item NESTED under the plan group (no row contract): label · bar · percentage, used/total and reset time underneath. */
		function WindowItem({ window: w, tr }) {
			const title = w.kind === "5h" ? tr("quota.window.5h") : w.kind === "week" ? tr("quota.window.week") : tr("quota.window.other");
			const resetText = resetTextOf(w, tr);
			return h(
				"div",
				{ className: "dum-secItem", "data-usage-meter-window": w.kind },
				h(
					"span",
					{ className: "dum-secItemLine" },
					h("span", { className: "dum-secItemLabel" }, title),
					h(Bar, { percentage: w.percentage }),
					h("span", { className: "dum-secPct", "data-level": severityOf(w.percentage) }, String(w.percentage) + "%"),
				),
				h("span", { className: "dum-secItemDetail" }, fill(tr("quota.usedOf"), { used: fmtCompact(w.used), total: fmtCompact(w.total) }) + " · " + resetText),
			);
		}

		/** A nested two-part item under the plan group: category label · optional detail · count / expiry on the right. */
		function PlainItem({ label, detail, meta, muted, row, kind, key }) {
			return h(
				"div",
				{ key, className: "dum-secItem" + (muted === true ? " dum-secMuted" : ""), "data-usage-meter-row": row, "data-usage-meter-addon": kind ?? "" },
				h(
					"span",
					{ className: "dum-secItemLine dum-secItemLinePlain" },
					h("span", { className: "dum-secItemLabel" }, label),
					h("span", { className: "dum-secItemMeta" }, meta),
				),
				detail ? h("span", { className: "dum-secItemDetail" }, detail) : null,
			);
		}

		/**
		 * Reset cards and booster packs as nested items of the plan group.
		 * Cards: one line per kind with the count still usable and the nearest
		 * expiry (each card expires on its own). Packs: one line per active pack
		 * with used/total and its expiry; "none" when the account holds none.
		 * A failed read shows its own error line without hiding the others.
		 */
		function AddOnItems({ addOns, error, tr }) {
			const partError = (key, message) =>
				h("div", { key, className: "dum-secItem dum-secError", "data-usage-meter-row": "addons" }, h("span", { className: "dum-secItemDetail", role: "alert" }, fill(tr("addon.error"), { message })));
			if (error) return [partError("addons-error", error.message)];
			if (!addOns) return [];
			const items = [];
			const now = Date.now();
			if (addOns.resetCards) {
				for (const [kind, list, labelKey] of [["5h", addOns.resetCards.fiveHour, "addon.resetCard.5h"], ["week", addOns.resetCards.week, "addon.resetCard.week"]]) {
					const usable = list.filter((card) => card.available && card.expireAt !== null && card.expireAt > now);
					const nearest = usable.length > 0 ? Math.min(...usable.map((card) => card.expireAt)) : null;
					const meta = usable.length > 0 ? fill(tr("addon.count"), { count: String(usable.length) }) + (nearest !== null ? " · " + fill(tr("addon.nearest"), { time: fmtTime(nearest) }) : "") : tr("addon.noneAvailable");
					items.push(h(PlainItem, { key: "card:" + kind, kind: "reset-card-" + kind, row: "reset-card", label: tr("addon.resetCard") + " · " + tr(labelKey), meta, muted: usable.length === 0 }));
				}
			} else if (addOns.errors?.resetCards) items.push(partError("cards-error", addOns.errors.resetCards.message));
			if (addOns.boosterPacks) {
				if (addOns.boosterPacks.length === 0) {
					const count = addOns.boosterRemaining?.packageCount ?? 0;
					items.push(h(PlainItem, { key: "pack:none", kind: "booster", row: "booster", label: tr("addon.booster"), meta: count > 0 ? fill(tr("addon.count"), { count: String(count) }) : tr("addon.booster.none"), muted: true }));
				} else {
					for (const pack of addOns.boosterPacks) {
						const detail = [fill(tr("addon.booster.used"), { used: fmtCompact(pack.used), total: fmtCompact(pack.total) }), pack.inUse ? tr("addon.booster.inUse") : null, pack.gift ? tr("addon.booster.gift") : null].filter(Boolean).join(" · ");
						items.push(h(PlainItem, { key: "pack:" + pack.name + ":" + String(pack.effectiveAt), kind: "booster", row: "booster", label: pack.name, detail, meta: pack.expireAt !== null ? fill(tr("addon.booster.expires"), { time: fmtTime(pack.expireAt) }) : tr("quota.resetUnknown") }));
					}
				}
			} else if (addOns.errors?.boosterPacks) items.push(partError("packs-error", addOns.errors.boosterPacks.message));
			return items;
		}

		/** A plain Session-panel row: icon, primary text, optional detail underneath, optional nested children, optional trailing content. */
		function SecRow({ icon, text, detail, trailing, error, row, children }) {
			return h(
				"div",
				{ "data-session-panel-row": "", "data-usage-meter-row": row ?? "", className: error === true ? "dum-secError" : undefined },
				h(
					"span",
					{ "data-row-part": "body" },
					h("span", { "data-row-part": "icon", "aria-hidden": "true" }, h(Icon, { name: icon })),
					h(
						"span",
						{ "data-row-part": "lines" },
						h("span", { "data-row-part": "content" }, text),
						detail ? h("span", { "data-row-part": "detail" }, detail) : null,
						children ?? null,
					),
				),
				trailing ? h("span", { "data-row-part": "trailing", className: "dum-secTrailing" }, trailing) : null,
			);
		}

		/** Key management + refresh of the plan/balance dialog; owns its own busy/status state. */
		function QuotaDialogContent({ sessionId, tr, quota }) {
			const [busy, setBusy] = useState(false);
			const [status, setStatus] = useState(null);
			const run = async (fn) => {
				setBusy(true);
				setStatus(null);
				try {
					await fn();
				} catch (failure) {
					setStatus({ kind: "error", text: errorText(tr, failure) });
				} finally {
					setBusy(false);
				}
			};
			const saveKey = async (provider, value) => {
				await act(sessionId, { action: "setKey", provider, value });
				setStatus({ kind: "ok", text: tr("quota.keySaved") });
			};
			const unsetKey = async (provider) => {
				await act(sessionId, { action: "unsetKey", provider });
				setStatus({ kind: "ok", text: tr("quota.keyCleared") });
			};
			const keyRow = (provider, section) => h(KeyRow, {
				key: "key",
				provider,
				labelName: provider === "glm" ? tr("quota.glmKey") : tr("quota.deepseekKey"),
				placeholder: tr("quota.keyPlaceholder"),
				saveLabel: tr("quota.saveKey"),
				savingLabel: tr("quota.savingKey"),
				unsetLabel: tr("quota.unsetKey"),
				unsetConfirmLabel: tr("quota.unsetConfirm"),
				unsetHint: tr("quota.unsetHint"),
				fromEnvText: tr("quota.fromEnv"),
				configured: section.configured,
				source: section.source,
				keyRef: quota?.keyRefs?.[provider],
				onSave: (value) => saveKey(provider, value),
				onUnset: () => unsetKey(provider),
			});
			const glm = quota?.glm ?? null;
			const deepseek = quota?.deepseek ?? null;
			const sections = [];
			if (glm !== null) {
				const body = [];
				if (glm.enabled === false) {
					body.push(h("p", { key: "off", className: "dum-hint" }, tr("quota.disabled")));
				} else if (glm.data && Array.isArray(glm.data.windows)) {
					for (const window of glm.data.windows) {
						const title = window.kind === "5h" ? tr("quota.window.5h") : window.kind === "week" ? tr("quota.window.week") : tr("quota.window.other");
						const resetText = resetTextOf(window, tr);
						body.push(
							h(
								"div",
								{ key: window.kind + ":" + window.type, className: "dum-window", "data-usage-meter-window": window.kind },
								h("span", { className: "dum-windowLabel" }, title),
								h(Bar, { percentage: window.percentage }),
								h("span", { className: "dum-windowPct" }, String(window.percentage) + "%"),
								h("span", { className: "dum-windowSub" }, fill(tr("quota.usedOf"), { used: fmtCompact(window.used), total: fmtCompact(window.total) }) + " · " + resetText),
							),
						);
					}
				} else {
					body.push(h("p", { key: "nokey", className: "dum-hint" }, glm.configured === false ? fill(tr("quota.notConfigured"), { ref: quota?.keyRefs?.glm ?? "" }) : tr("quota.loadingShort")));
				}
				if (glm.error && glm.error.code !== "NO_KEY") {
					body.push(h("p", { key: "error", className: "dum-hint dum-error", role: "alert" }, glm.error.code === "NO_PLAN" ? tr("quota.noPlan") : fill(tr("quota.error"), { message: glm.error.message })));
				}
				sections.push(
					h(
						"div",
						{ key: "glm", className: "dum-section" },
						h(
							"div",
							{ className: "dum-sectionHead" },
							tr("quota.glm"),
							h("span", { className: "dum-sectionMeta" }, [
								glm.data?.level ? h("span", { key: "level" }, glm.data.level) : null,
								h("span", { key: "region" }, tr("quota.region." + glm.region)),
								glm.stale ? h("span", { key: "stale", className: "dum-badge" }, tr("quota.stale")) : null,
							]),
						),
						body,
						keyRow("glm", glm),
					),
				);
			}
			if (deepseek !== null) {
				const body = [];
				if (deepseek.enabled === false) {
					body.push(h("p", { key: "off", className: "dum-hint" }, tr("quota.disabled")));
				} else if (deepseek.data && Array.isArray(deepseek.data.balances)) {
					const rows = deepseek.data.balances.map((balance) => [
						tr("quota.balance") + (balance.currency ? " (" + balance.currency + ")" : ""),
						fmtMoney(balance.total, balance.currency) + "  ·  " + tr("quota.granted") + " " + fmtMoney(balance.granted, balance.currency) + "  ·  " + tr("quota.toppedUp") + " " + fmtMoney(balance.toppedUp, balance.currency),
					]);
					body.push(h(Rows, { key: "rows", rows }));
					if (deepseek.data.isAvailable === false) body.push(h("p", { key: "avail", className: "dum-hint dum-error" }, tr("quota.unavailable")));
				} else {
					body.push(h("p", { key: "nokey", className: "dum-hint" }, deepseek.configured === false ? fill(tr("quota.notConfigured"), { ref: quota?.keyRefs?.deepseek ?? "" }) : tr("quota.loadingShort")));
				}
				if (deepseek.error && deepseek.error.code !== "NO_KEY") {
					body.push(h("p", { key: "error", className: "dum-hint dum-error", role: "alert" }, fill(tr("quota.error"), { message: deepseek.error.message })));
				}
				sections.push(
					h(
						"div",
						{ key: "deepseek", className: "dum-section" },
						h("div", { className: "dum-sectionHead" }, tr("quota.deepseek"), h("span", { className: "dum-sectionMeta" }, deepseek.stale ? h("span", { className: "dum-badge" }, tr("quota.stale")) : null)),
						body,
						keyRow("deepseek", deepseek),
					),
				);
			}
			sections.push(h("p", { key: "keyhint", className: "dum-hint" }, tr("quota.noKeyHint")));
			return [
				sections,
				status === null ? null : h("p", { key: "status", className: "dum-hint " + (status.kind === "ok" ? "dum-ok" : "dum-error"), role: status.kind === "ok" ? "status" : "alert" }, status.text),
				h(
					"div",
					{ className: "dum-actions" },
					h(Button, { disabled: busy || quota?.refreshing === true, onClick: () => void run(async () => {
						await act(sessionId, { action: "refreshQuota" });
						setStatus({ kind: "ok", text: fill(tr("quota.refreshed"), { time: fmtClock(Date.now()) }) });
					}), "data-usage-meter-action": "refresh" }, quota?.refreshing === true ? tr("quota.refreshing") : tr("quota.refresh")),
				),
			];
		}

		/**
		 * Session-panel section under "Environment": the plan windows and the balance
		 * laid out as plain rows, always visible; "Manage keys" opens the key dialog.
		 * Renders nothing (and the panel hides the title with it) when both providers
		 * are disabled.
		 */
		function QuotaSection(props) {
			const sessionId = props.sessionId ?? "";
			const tr = translator(props.t);
			const snapshot = useMeter(sessionId, "quota");
			const dialog = useDialog('[data-usage-meter-key="glm"] input, [data-usage-meter-key="deepseek"] input');
			const [busy, setBusy] = useState(false);
			const [failure, setFailure] = useState(null);
			const quota = snapshot.value?.quota ?? null;
			const hidden = quota !== null && quota.glm?.enabled === false && quota.deepseek?.enabled === false;
			// Automatic refresh: one tick per interval while this section is mounted.
			// `maxAgeMs` lets every open panel share a single fetch per interval; the
			// manual button below still forces an immediate one.
			const autoSeconds = quota?.autoRefreshSeconds ?? 60;
			const autoError = useRef(null);
			autoError.current = (error) => setFailure(errorText(tr, error));
			useEffect(() => {
				if (hidden || quota === null || !(autoSeconds > 0)) return undefined;
				const timer = setInterval(() => {
					act(sessionId, { action: "refreshQuota", maxAgeMs: Math.max(0, autoSeconds * 1000 - 15_000) }).catch((error) => autoError.current?.(error));
				}, autoSeconds * 1000);
				return () => clearInterval(timer);
			}, [sessionId, autoSeconds, hidden, quota === null]);
			if (hidden) return null;

			const refresh = async () => {
				setBusy(true);
				setFailure(null);
				try {
					await act(sessionId, { action: "refreshQuota", force: true });
				} catch (error) {
					setFailure(errorText(tr, error));
				} finally {
					setBusy(false);
				}
			};
			const manageButton = (label, key) =>
				h("button", { key, type: "button", className: "dum-secBtn", "aria-haspopup": "dialog", "aria-expanded": dialog.open, "aria-controls": dialog.panelId, onClick: () => dialog.setOpen(true), "data-usage-meter-action": "manage" }, label);

			const rows = [];
			if (quota === null) {
				const unavailable = snapshot.error !== null;
				rows.push(h(SecRow, { key: "loading", icon: "wallet", row: "status", error: unavailable, text: unavailable ? fill(tr("common.unavailable"), { message: errorText(tr, snapshot.error) }) : tr("quota.loadingShort") }));
			} else {
				const glm = quota.glm;
				if (glm !== null && glm.enabled !== false) {
					const windows = glm.data && Array.isArray(glm.data.windows) ? glm.data.windows : null;
					const header = { icon: "wallet", row: "glm", text: tr("quota.glm") + (glm.data?.level ? " · " + glm.data.level : "") };
					if (windows !== null) {
						header.detail = tr("quota.region." + glm.region) + (glm.stale ? " · " + tr("quota.stale") : "");
					} else if (glm.configured === false) {
						header.detail = fill(tr("quota.notConfigured"), { ref: quota.keyRefs?.glm ?? "" });
						header.trailing = manageButton(tr("quota.configure"), "configure-glm");
					} else if (glm.error && glm.error.code !== "NO_KEY") {
						header.error = true;
						header.detail = glm.error.code === "NO_PLAN" ? tr("quota.noPlan") : fill(tr("quota.error"), { message: glm.error.message });
					} else {
						header.detail = tr("quota.loadingShort");
					}
					// Windows, reset cards and booster packs are CHILDREN of the plan:
					// nested under its title behind a guide line, one step smaller,
					// so they never read as sibling entries.
					const nested = [];
					if (windows !== null) {
						for (const w of windows) nested.push(h(WindowItem, { key: "window:" + w.kind + ":" + w.type, window: w, tr }));
						if (glm.error && glm.error.code !== "NO_KEY") {
							nested.push(h("div", { key: "glm-error", className: "dum-secItem dum-secError", "data-usage-meter-row": "glm-error" }, h("span", { className: "dum-secItemDetail", role: "alert" }, glm.error.code === "NO_PLAN" ? tr("quota.noPlan") : fill(tr("quota.error"), { message: glm.error.message }))));
						}
					}
					nested.push(...AddOnItems({ addOns: glm.addOns ?? null, error: glm.addOnsError ?? null, tr }));
					if (nested.length > 0) header.children = h("span", { className: "dum-secGroup" }, nested);
					rows.push(h(SecRow, { key: "glm", ...header }));
				}
				const deepseek = quota.deepseek;
				if (deepseek !== null && deepseek.enabled !== false) {
					const balances = deepseek.data && Array.isArray(deepseek.data.balances) ? deepseek.data.balances : null;
					if (balances !== null) {
						const multi = balances.length > 1;
						for (const balance of balances) {
							const split = balance.granted > 0 || multi ? tr("quota.granted") + " " + fmtMoney(balance.granted, balance.currency) + " · " + tr("quota.toppedUp") + " " + fmtMoney(balance.toppedUp, balance.currency) + (deepseek.stale ? " · " + tr("quota.stale") : "") : deepseek.stale ? tr("quota.stale") : null;
							rows.push(h(SecRow, { key: "balance:" + balance.currency, icon: "wallet", row: "balance", text: tr("quota.deepseek") + (multi ? " (" + balance.currency + ")" : ""), detail: split, trailing: fmtMoney(balance.total, balance.currency) }));
						}
						if (deepseek.data.isAvailable === false) rows.push(h(SecRow, { key: "ds-avail", icon: "wallet", row: "deepseek-error", error: true, text: tr("quota.deepseek"), detail: tr("quota.unavailable") }));
					} else if (deepseek.configured === false) {
						rows.push(h(SecRow, { key: "ds", icon: "wallet", row: "deepseek", text: tr("quota.deepseek"), detail: fill(tr("quota.notConfigured"), { ref: quota.keyRefs?.deepseek ?? "" }), trailing: manageButton(tr("quota.configure"), "configure-deepseek") }));
					} else if (deepseek.error && deepseek.error.code !== "NO_KEY") {
						rows.push(h(SecRow, { key: "ds", icon: "wallet", row: "deepseek-error", error: true, text: tr("quota.deepseek"), detail: fill(tr("quota.error"), { message: deepseek.error.message }) }));
					} else {
						rows.push(h(SecRow, { key: "ds", icon: "wallet", row: "deepseek", text: tr("quota.deepseek"), detail: tr("quota.loadingShort") }));
					}
				}
				if (failure !== null) rows.push(h(SecRow, { key: "failure", icon: "wallet", row: "failure", error: true, text: failure }));
			}

			const meta = [quota?.fetchedAt ? fill(tr("quota.fetchedAt"), { time: fmtRecent(quota.fetchedAt) }) : null, autoSeconds > 0 ? fill(tr("quota.autoEvery"), { interval: fmtInterval(autoSeconds, tr) }) : null].filter(Boolean).join(" · ");
			return [
				h("div", { key: "rows", className: "dum-sec", "data-usage-meter": "quota", "data-usage-meter-section": "" }, rows),
				h(
					"div",
					{ key: "foot", className: "dum-secFoot" },
					h("span", { className: "dum-secMeta", "data-usage-meter-meta": "" }, meta || null),
					h(
						"span",
						{ ref: dialog.rootRef, style: { anchorName: dialog.anchorName }, className: "dum-secActions" },
						h("button", { type: "button", className: "dum-secBtn", disabled: busy || quota === null || quota.refreshing === true, onClick: () => void refresh(), "data-usage-meter-action": "refresh" }, busy ? tr("quota.refreshing") : tr("quota.refresh")),
						manageButton(tr("quota.manage"), "manage"),
					),
				),
				dialog.open
					? h(
							Dialog,
							{ key: "dialog", id: dialog.panelId, panelRef: dialog.panelRef, anchorName: dialog.anchorName, icon: "wallet", title: tr("quota.title"), titleValue: quota?.fetchedAt ? fill(tr("quota.fetchedAt"), { time: fmtTime(quota.fetchedAt) }) : null },
							h(QuotaDialogContent, { sessionId, tr, quota }),
						)
					: null,
			];
		}

		/* ----------------------- daily usage panel section ----------------------- */

		/** Section title for the Session panel; a thunk, so it follows the active locale on every projection. */
		function dailySectionLabel() {
			return fill(activeTable()["daily.sectionTitle"]);
		}

		const DONUT_COLORS = ["#4d8dff", "#f59e0b", "#8b5cf6", "#10b981", "#ec4899", "#06b6d4", "#84cc16", "#f43f5e"];
		const DAY_MS = 86_400_000;
		/** The daily section refreshes its aggregate every minute (cheap incremental read). */
		const DAILY_REFRESH_MS = 60_000;

		/** The account's days are Beijing days: "YYYY-MM-DD" of an epoch in Asia/Shanghai. */
		function shanghaiYMD(ms) {
			const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
			const get = (type) => parts.find((part) => part.type === type)?.value ?? "01";
			return get("year") + "-" + get("month") + "-" + get("day");
		}

		/** "2026-12" shifted by whole months. */
		function shiftMonth(monthKey, delta) {
			const [year, month] = monthKey.split("-").map(Number);
			const date = new Date(Date.UTC(year, month - 1 + delta, 1));
			return date.getUTCFullYear() + "-" + String(date.getUTCMonth() + 1).padStart(2, "0");
		}

		/** Every "YYYY-MM-DD" of a Beijing calendar month. */
		function daysOfMonth(monthKey) {
			const [year, month] = monthKey.split("-").map(Number);
			const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
			const days = [];
			for (let day = 1; day <= count; day += 1) days.push(monthKey + "-" + String(day).padStart(2, "0"));
			return days;
		}

		function monthTitle(monthKey) {
			try {
				return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "Asia/Shanghai" }).format(new Date(monthKey + "-01T00:00:00+08:00"));
			} catch {
				return monthKey;
			}
		}

		/** Donut of this month's tokens by model; the total sits in the middle. */
		function Donut({ models, total, size, label, unit }) {
			const radius = 18;
			const circumference = 2 * Math.PI * radius;
			let offset = 0;
			const slices = total > 0
				? models.filter((model) => model.tokens > 0).map((model, index) => {
						const length = (model.tokens / total) * circumference;
						const shown = Math.max(0.5, length - 0.6);
						const slice = h("circle", {
							key: model.code,
							cx: 24,
							cy: 24,
							r: radius,
							fill: "none",
							stroke: DONUT_COLORS[index % DONUT_COLORS.length],
							strokeWidth: 7,
							strokeDasharray: shown + " " + (circumference - shown),
							strokeDashoffset: -offset,
							transform: "rotate(-90 24 24)",
							"data-usage-meter-slice": model.code,
						});
						offset += length;
						return slice;
					})
				: [];
			return h(
				"svg",
				{ className: "dum-donut", viewBox: "0 0 48 48", width: size, height: size, role: "img", "aria-label": label },
				h("circle", { cx: 24, cy: 24, r: radius, fill: "none", stroke: "var(--dsw-alias-interactive-bg-hover)", strokeWidth: 7 }),
				slices,
				h("text", { x: 24, y: 22, className: "dum-donutText", textAnchor: "middle" }, total > 0 ? fmtCompact(total) : "—"),
				h("text", { x: 24, y: 30, className: "dum-donutSub", textAnchor: "middle" }, unit),
			);
		}

		/**
		 * The month's days as a Monday-first grid, tinted by the tokens used.
		 * Hovering or focusing a day opens a tooltip with that day's total and its
		 * per-model breakdown (portal to the body, positioned against the viewport
		 * so it is never clipped by the panel).
		 */
		function Calendar({ days, byDate, dayModels, today, maxTokens, tr }) {
			const [tip, setTip] = useState(null);
			const first = Date.parse(days[0] + "T00:00:00+08:00");
			const lead = (new Date(first).getUTCDay() + 6) % 7;
			const weekdays = [1, 2, 3, 4, 5, 6, 7].map((weekday) => new Intl.DateTimeFormat(undefined, { weekday: "narrow" }).format(new Date(Date.UTC(2024, 0, weekday))));
			const show = (date, element) => {
				const box = element.getBoundingClientRect();
				const width = typeof window === "undefined" ? 0 : window.innerWidth;
				const height = typeof window === "undefined" ? 0 : window.innerHeight;
				const above = box.top > 96;
				setTip({
					date,
					left: Math.min(Math.max(box.left + box.width / 2, 108), Math.max(108, width - 108)),
					top: above ? box.top - 6 : box.bottom + 6,
					above,
				});
			};
			const hide = (date) => setTip((current) => (current !== null && current.date === date ? null : current));
			const cells = weekdays.map((name, index) => h("span", { key: "w" + index, className: "dum-calWeekday", "aria-hidden": "true" }, name));
			for (let index = 0; index < lead; index += 1) cells.push(h("span", { key: "lead" + index, className: "dum-dayCell dum-dayEmpty" }));
			for (const date of days) {
				const entry = byDate.get(date);
				const tokens = entry ? entry.tokens : 0;
				const level = tokens > 0 && maxTokens > 0 ? Math.min(4, 1 + Math.floor((tokens / maxTokens) * 3)) : 0;
				const future = date > today;
				const label = tokens > 0 ? fill(tr("daily.cellTitle"), { date: date.slice(5), tokens: fmtExact(tokens) }) : fill(tr("daily.cellNone"), { date: date.slice(5) });
				cells.push(
					h(
						"span",
						{
							key: date,
							className: "dum-dayCell" + (date === today ? " dum-dayToday" : "") + (future ? " dum-dayFuture" : ""),
							"data-level": String(level),
							"data-usage-meter-day": date,
							role: "img",
							tabIndex: 0,
							"aria-label": label,
							onMouseEnter: (event) => show(date, event.currentTarget),
							onMouseLeave: () => hide(date),
							onFocus: (event) => show(date, event.currentTarget),
							onBlur: () => hide(date),
						},
						String(Number(date.slice(8, 10))),
					),
				);
			}
			const models = tip === null ? null : dayModels?.[tip.date] ?? null;
			const rows =
				models === null
					? []
					: Object.entries(models)
							.map(([key, bucket]) => ({
								key,
								name: modelNameOf(key),
								tokens: (bucket.inputTokens ?? 0) + (bucket.outputTokens ?? 0) + (bucket.cacheReadTokens ?? 0) + (bucket.cacheWriteTokens ?? 0),
							}))
							.filter((row) => row.tokens > 0)
							.sort((left, right) => right.tokens - left.tokens);
			const tipNames = new Map();
			for (const row of rows) tipNames.set(row.name, (tipNames.get(row.name) ?? 0) + 1);
			for (const row of rows) {
				if ((tipNames.get(row.name) ?? 0) > 1) {
					const slash = row.key.lastIndexOf("/");
					row.name = (slash >= 0 ? row.key.slice(0, slash).split("/").pop() + "/" : "") + row.name;
				}
			}
			const shown = rows.slice(0, 8);
			const more = rows.length - shown.length;
			const tipNode =
				tip === null
					? null
					: createPortal(
							h(
								"div",
								{
									className: "dum-tip",
									role: "tooltip",
									"data-usage-meter-tip": tip.date,
									style: {
										left: tip.left + "px",
										top: tip.top + "px",
										transform: "translate(-50%, " + (tip.above ? "-100%" : "0") + ")",
									},
								},
								h("div", { className: "dum-tipHead" }, tip.date.slice(5), " · ", fmtExact(rows.reduce((sum, row) => sum + row.tokens, 0)), " tok"),
								shown.length === 0
									? h("div", { className: "dum-tipEmpty" }, tr("daily.tipEmpty"))
									: shown.map((row) =>
											h("div", { key: row.key, className: "dum-tipRow" }, h("span", { className: "dum-tipName" }, row.name), h("span", { className: "dum-tipVal" }, fmtExact(row.tokens))),
										),
								more > 0 ? h("div", { className: "dum-tipEmpty" }, fill(tr("daily.tipMore"), { count: String(more) })) : null,
							),
							document.body,
						);
			return h(
				"div",
				{ className: "dum-calWrap", "data-usage-meter-calendar": "" },
				h("div", { className: "dum-cal" }, cells),
				tipNode,
			);
		}

		/** "provider/model" → the model name (the whole key when there is no provider). */
		function modelNameOf(key) {
			const slash = key.lastIndexOf("/");
			return slash >= 0 ? key.slice(slash + 1) : key;
		}

		/**
		 * Session-panel section: this month's tokens by model as a donut (every
		 * model of every provider, from DSH's own session usage — not one plan's
		 * account view) and a month calendar tinted by the tokens used each day.
		 * A "scan" action backfills the aggregate from stored sessions.
		 */
		function DailySection(props) {
			const sessionId = props.sessionId ?? "";
			const tr = translator(props.t);
			const snapshot = useMeter(sessionId, "quota");
			const quota = snapshot.value?.quota ?? null;
			const bothDisabled = quota !== null && quota.glm?.enabled === false && quota.deepseek?.enabled === false;
			const today = shanghaiYMD(Date.now());
			const [monthKey, setMonthKey] = useState(today.slice(0, 7));
			const [daily, setDaily] = useState(null);
			const [scanning, setScanning] = useState(false);
			const [note, setNote] = useState(null);
			const [error, setError] = useState(null);
			const bodyRef = useRef(null);
			const lastDateRef = useRef("");
			if (daily !== null) {
				let last = "";
				for (const date of Object.keys(daily)) if (date > last) last = date;
				lastDateRef.current = last;
			}
			// Shown once the snapshot says at least one provider is enabled. Every
			// hook runs before this guard so the hook order never changes.
			// Unknown/pending snapshot keeps the section visible (it has its own data
			// and loading state); only a confirmed "both providers off" hides it.
			const hidden = bothDisabled;
			useEffect(() => {
				if (hidden) return undefined;
				let alive = true;
				act(sessionId, { action: "dailyUsage" })
					.then((data) => {
						if (alive) setDaily(data.days ?? {});
					})
					.catch((failure) => {
						if (alive) setError(errorText(tr, failure));
					});
				return () => {
					alive = false;
				};
			}, [sessionId, hidden]);
			// Automatic refresh every minute: ask the Host only for days from the
			// newest day already held. The Host filters its in-memory aggregate
			// (live session events keep it current) — no scan, no API call, and the
			// payload is one day (plus a new day when it rolls over) at most.
			useEffect(() => {
				if (hidden) return undefined;
				const timer = setInterval(() => {
					request({ action: "dailyUsage", sessionId, since: lastDateRef.current || undefined })
						.then((data) => {
							if (data && data.days && Object.keys(data.days).length > 0) setDaily((previous) => ({ ...(previous ?? {}), ...data.days }));
						})
						.catch(() => {});
				}, DAILY_REFRESH_MS);
				return () => clearInterval(timer);
			}, [sessionId, hidden]);
			// Adaptive compact mode for a squeezed panel: the shipped max-height is
			// derived from the composer seat height (tall draft, attachments, queue or
			// notices shrink the panel). Only a panel that really overflows enters
			// compact; it stays compact while the panel is squeezed (max-height < 950)
			// and returns to the normal sizes once there is room again.
			useEffect(() => {
				const element = bodyRef.current;
				const panel = element === null ? null : element.closest("[data-session-panel]");
				if (panel === null) return undefined;
				const readLevel = () => Number(panel.dataset.usageMeterCompact || "0");
				const writeLevel = (level) => {
					if (level > 0) panel.dataset.usageMeterCompact = String(level);
					else delete panel.dataset.usageMeterCompact;
				};
				const nextFrame = () => {
					if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply);
				};
				const apply = () => {
					const level = readLevel();
					const overflowing = panel.scrollHeight > panel.clientHeight + 1;
					if (overflowing) {
						if (level < 2) {
							writeLevel(level + 1);
							nextFrame(); // re-check at once: the panel box may not resize
						}
						return;
					}
					if (level === 0) return;
					// Room may have returned: try the roomier layout for a moment and
					// keep it only when it really fits, so the levels never flap.
					writeLevel(level - 1);
					if (panel.scrollHeight > panel.clientHeight + 1) {
						writeLevel(level);
						return;
					}
					if (level - 1 > 0) nextFrame();
				};
				apply();
				const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
				observer?.observe(panel);
				const timer = setInterval(apply, 1500);
				window.addEventListener("resize", apply);
				return () => {
					observer?.disconnect();
					clearInterval(timer);
					window.removeEventListener("resize", apply);
					delete panel.dataset.usageMeterCompact;
				};
			}, []);
			if (hidden) return null;

			const totalOf = (day) => {
				const models = daily?.[day];
				if (!models) return 0;
				let sum = 0;
				for (const bucket of Object.values(models)) sum += (bucket.inputTokens ?? 0) + (bucket.outputTokens ?? 0) + (bucket.cacheReadTokens ?? 0) + (bucket.cacheWriteTokens ?? 0);
				return sum;
			};
			const dayBefore = (key) => {
				const date = new Date(key + "T00:00:00Z");
				date.setUTCDate(date.getUTCDate() - 1);
				return date.toISOString().slice(0, 10);
			};
			const active = new Set(Object.keys(daily ?? {}).filter((date) => totalOf(date) > 0));
			let currentStreak = 0;
			for (let date = today; active.has(date); date = dayBefore(date)) currentStreak += 1;
			let longestStreak = 0;
			let run = 0;
			let previous = null;
			for (const date of [...active].sort()) {
				run = previous !== null && dayBefore(date) === previous ? run + 1 : 1;
				longestStreak = Math.max(longestStreak, run);
				previous = date;
			}
			let peakDate = null;
			for (const date of Object.keys(daily ?? {})) if (peakDate === null || totalOf(date) > totalOf(peakDate)) peakDate = date;

			const days = daysOfMonth(monthKey);
			const byDate = new Map(Object.keys(daily ?? {}).map((date) => [date, { tokens: totalOf(date) }]));
			const monthModelTotals = new Map();
			let totalTokens = 0;
			let usedDays = 0;
			let maxTokens = 0;
			for (const date of days) {
				const models = daily?.[date] ?? null;
				if (models === null) continue;
				let dayTotal = 0;
				for (const [key, bucket] of Object.entries(models)) {
					const tokens = (bucket.inputTokens ?? 0) + (bucket.outputTokens ?? 0) + (bucket.cacheReadTokens ?? 0) + (bucket.cacheWriteTokens ?? 0);
					if (tokens > 0) monthModelTotals.set(key, (monthModelTotals.get(key) ?? 0) + tokens);
					dayTotal += tokens;
				}
				totalTokens += dayTotal;
				usedDays += dayTotal > 0 ? 1 : 0;
				maxTokens = Math.max(maxTokens, dayTotal);
			}
			const models = [...monthModelTotals.entries()]
				.filter(([, tokens]) => tokens > 0)
				.sort((left, right) => right[1] - left[1])
				.map(([code, tokens]) => ({ code, name: modelNameOf(code), tokens, provider: code.includes("/") ? code.slice(0, code.lastIndexOf("/")) : null }));
			const nameCounts = new Map();
			for (const model of models) nameCounts.set(model.name, (nameCounts.get(model.name) ?? 0) + 1);
			const canNext = monthKey < today.slice(0, 7);
			const todayTokens = totalOf(today);
			const meta = [fill(tr("daily.monthTotal"), { tokens: fmtCompact(totalTokens) }), fill(tr("daily.today"), { tokens: fmtCompact(todayTokens) }), usedDays > 0 ? fill(tr("daily.dailyAvg"), { tokens: fmtCompact(totalTokens / usedDays) }) : null, models.length > 0 ? fill(tr("daily.models"), { count: String(models.length) }) : null].filter(Boolean).join(" · ");

			const scan = async () => {
				setScanning(true);
				setError(null);
				setNote(null);
				try {
					const result = await act(sessionId, { action: "scanDailyHistory" });
					const fresh = await act(sessionId, { action: "dailyUsage" });
					setDaily(fresh.days ?? {});
					setNote(result.found === 0 ? tr("daily.scanNone") : fill(tr("daily.scanned"), { scanned: String(result.scanned ?? 0), skipped: String(result.skipped ?? 0) }));
				} catch (failure) {
					setError(errorText(tr, failure));
				} finally {
					setScanning(false);
				}
			};

			return [
				h("div", { key: "body", ref: bodyRef, className: "dum-sec dum-day", "data-usage-meter": "daily", "data-usage-meter-section": "" },
					h(
						"div",
						{ className: "dum-dayHead" },
						h("span", { className: "dum-dayTitle" }, monthTitle(monthKey)),
						h(
							"span",
							{ className: "dum-dayNav", role: "group", "aria-label": tr("daily.nav") },
							h("button", { type: "button", className: "dum-dayBtn", onClick: () => setMonthKey((key) => shiftMonth(key, -1)), "aria-label": tr("daily.prev"), "data-usage-meter-action": "prev-month" }, "‹"),
							h("button", { type: "button", className: "dum-dayBtn", disabled: !canNext, onClick: () => setMonthKey((key) => shiftMonth(key, 1)), "aria-label": tr("daily.next"), "data-usage-meter-action": "next-month" }, "›"),
						),
					),
					h("p", { className: "dum-daySummary", "data-usage-meter-meta": "" }, daily === null ? tr("quota.loadingShort") : meta || tr("daily.noUsage")),
					h(
						"div",
						{ className: "dum-donutRow" },
						h(Donut, { models, total: totalTokens, size: 58, label: tr("daily.donutLabel"), unit: tr("daily.tokensUnit") }),
						models.length > 0
							? h(
									"div",
									{ className: "dum-legend", role: "list" },
									models.map((item, index) => {
										const pct = totalTokens > 0 ? Math.round((item.tokens / totalTokens) * 100) : 0;
										return h(
											"div",
											{ key: item.code, className: "dum-legendRow", role: "listitem", "data-usage-meter-legend": item.code },
											h("span", { className: "dum-legendDot", style: { background: DONUT_COLORS[index % DONUT_COLORS.length] } }),
											h(
												"span",
												{ className: "dum-legendName", title: item.code },
												h("span", { className: "dum-legendModel", "data-usage-meter-model": item.name }, item.name),
												(nameCounts.get(item.name) ?? 0) > 1 && item.provider !== null ? h("span", { className: "dum-legendProvider" }, item.provider) : null,
											),
											h("span", { className: "dum-legendPct" }, String(pct) + "%"),
											h("span", { className: "dum-legendVal" }, fmtCompact(item.tokens)),
										);
									}),
								)
							: h("p", { className: "dum-legendEmpty" }, daily === null ? tr("quota.loadingShort") : tr("daily.noUsage")),
					),
					h(Calendar, { days, byDate, dayModels: daily, today, maxTokens, tr }),
					h(
						"div",
						{ className: "dum-dayFoot" },
						h("span", { className: "dum-dayScale", "aria-hidden": "true" }, tr("daily.legendLess"), [0, 1, 2, 3, 4].map((level) => h("i", { key: level, "data-level": String(level) })), tr("daily.legendMore")),
						h(
							"span",
							{ className: "dum-dayFootRight" },
							h("span", { className: "dum-dayStreak", "data-usage-meter-meta": "streak" }, active.size > 0 ? fill(tr("daily.streak"), { current: String(currentStreak), longest: String(longestStreak) }) + (peakDate !== null ? " · " + fill(tr("daily.peak"), { date: peakDate.slice(5) }) : "") : null),
							h("button", { type: "button", className: "dum-secBtn", disabled: scanning, onClick: () => void scan(), "data-usage-meter-action": "scan-daily" }, scanning ? tr("daily.scanning") : tr("daily.scan")),
						),
					),
					note === null ? null : h("p", { className: "dum-dayNote", role: "status" }, note),
					error === null ? null : h("p", { className: "dum-hint dum-error dum-dayError", role: "alert" }, fill(tr("daily.error"), { message: error })),
				),
			];
		}

		/* plugin                                                            */
		/* ---------------------------------------------------------------- */

		const inject = ["slots", "locale"];

		function apply(ctx) {
			console.info("[usage-meter] client bundle " + BUILD);
			// A page can materialize the same plugin bundle for more than one Host
			// row; a second registration with the same cell id would throw.
			if (globalThis.__DSH_USAGE_METER_APPLIED__ === true) return;
			globalThis.__DSH_USAGE_METER_APPLIED__ = true;
			ctx.effect(() => () => {
				globalThis.__DSH_USAGE_METER_APPLIED__ = false;
			}, "usage-meter: release the apply guard");
			ensureStyle();
			ctx.effect(() => () => removeStyle(), "usage-meter: styles");
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "usage-meter: dictionaries");
			// Fresh ids sit BESIDE the shipped `activity` / `usage` cells; the plan
			// and balance reading is a Session-panel section under "Environment"
			// (the built-in section is order 0, so 100 sorts right after it).
			ctx.slots.inject("conversation.composer.dock", function* () {
				yield ctx.slots.register({ name: "conversation.composer.dock", id: "usage-meter-peak", order: 2, locale: NS }, PeakPill);
				yield ctx.slots.register({ name: "conversation.composer.dock", id: "usage-meter-project", order: 3, locale: NS }, ProjectPill);
			});
			ctx.slots.inject("conversation.session.panel.section", function* () {
				yield ctx.slots.register({ name: "conversation.session.panel.section", id: "usage-meter-quota", order: 100, locale: NS, label: quotaSectionLabel }, QuotaSection);
				yield ctx.slots.register({ name: "conversation.session.panel.section", id: "usage-meter-daily", order: 101, locale: NS, label: dailySectionLabel }, DailySection);
			});
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.BUILD = BUILD;
		exports.ROUTE = ROUTE;
		exports.fmtCompact = fmtCompact;
		exports.fmtTps = fmtTps;
		exports.fmtMoney = fmtMoney;
		exports.fmtPath = fmtPath;
		exports.quotaSectionLabel = quotaSectionLabel;
		exports.dailySectionLabel = dailySectionLabel;
		exports.translator = translator;
		exports.errorText = errorText;
		return module.exports;
	},
});
