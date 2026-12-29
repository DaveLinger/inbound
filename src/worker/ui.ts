// Interim web UI until the SwiftUI apps exist. One static page, plain JS.
import { FAVICON, MARK } from "./brand.ts";

export const PAGE = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#f6f5f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#141312" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Inbound">
<title>Inbound</title>
<link rel="icon" href="${FAVICON}">
<style>
:root {
  --bg: #f6f5f2; --panel: #ffffff; --ink: #1d1c1a; --muted: #6b6862; --line: #e4e1db;
  --ups: #7a4a1e; --ups-bg: #f5ece2; --fedex: #4d148c; --fedex-bg: #efe7fa;
  --usps: #1f4f9c; --usps-bg: #e6eefb; --out: #2f7d4f; --out-bg: #e5f4ea; --other: #4a4842; --other-bg: #efede8;
  --ok: #2f7d4f; --warn: #b3261e; --caution: #94600a; --accent: #1d1c1a;
  /* Chart marks only: carrier hues re-stepped to pass the dataviz palette checks. */
  --k-amazon: #14907f; --k-fedex: #7b3fd0; --k-ups: #b06a1f; --k-usps: #2f72d6; --k-other: #b8b4ac;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #141312; --panel: #1e1d1b; --ink: #f1efea; --muted: #a29e96; --line: #2f2d2a;
    --ups: #d9a877; --ups-bg: #33251a; --fedex: #b99cf0; --fedex-bg: #2a1f40;
    --usps: #8fb4f2; --usps-bg: #18243a; --out: #7fd3a0; --out-bg: #16301f; --other: #c9c5bd; --other-bg: #262422;
    --ok: #6fcf97; --warn: #ff8a80; --caution: #f0b85a; --accent: #f1efea;
    --k-amazon: #1fab98; --k-fedex: #9a6fe8; --k-ups: #c0812f; --k-usps: #3f8ae6; --k-other: #5d5a54;
  }
}
* { box-sizing: border-box; }
/* Settings */
.settings { max-width: 760px; display: grid; gap: 14px; }
.settings .card { scroll-margin-top: 12px; }
.settings .card h3 { margin-bottom: 6px; }
.settings .row2 { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-top: 1px solid var(--line); font-size: 14px; }
.settings .card h3 + .row2, .settings .card h3 + p + .row2 { border-top: 0; }
.settings .row2 .k { flex: 1; min-width: 0; }
.settings .row2 .k small { display: block; color: var(--muted); font-size: 12px; }
.settings .row2 .v { color: var(--muted); text-align: right; min-width: 0; overflow-wrap: anywhere; }
.settings .row2 .v.ok { color: var(--ok); }
.settings .row2 .v.bad { color: var(--warn); }
.settings .row2 .v b { color: var(--ink); font-weight: 500; }
.settings .act { border: 1px solid var(--line); background: var(--bg); color: var(--ink); border-radius: 8px; padding: 4px 10px; font: inherit; font-size: 13px; cursor: pointer; flex: none; }
.settings .act.danger { color: var(--warn); }
.settings form.inline { display: grid; gap: 8px; padding: 4px 0 12px; }
.settings form.inline input { padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--ink); font: inherit; font-size: 14px; width: 100%; }
.settings form.inline .btns { display: flex; gap: 8px; align-items: center; }
.settings form.inline .btns .msg { font-size: 13px; }
.settings form.inline .btns button[type=submit] { background: var(--ink); color: var(--bg); border-color: transparent; font-weight: 600; }
.settings .note { margin: 0 0 4px; color: var(--muted); font-size: 13px; }
.settings .spend { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-top: 4px; }
.settings .spend div { font-size: 12px; color: var(--muted); }
.settings .spend b { display: block; font-size: 20px; font-weight: 600; color: var(--ink); }
.settings .problem { padding: 9px 0; border-top: 1px solid var(--line); font-size: 14px; }
.settings .card h3 + .problem { border-top: 0; }
.settings .problem .err { display: block; font-size: 13px; }
.settings .problem small { color: var(--muted); }
.settings .card table.emails { width: 100%; }
.settings form.signout { margin: 0; }
body.v-settings #dir { display: none; }
nav.setnav { padding: 16px; display: grid; gap: 2px; }
nav.setnav a { color: var(--ink); text-decoration: none; padding: 7px 10px; border-radius: 8px; font-size: 14px; }
nav.setnav a:hover { background: var(--panel); }
@media (max-width: 760px) { .settings .spend { grid-template-columns: repeat(2, minmax(0, 1fr)); } .settings .row2 { flex-wrap: wrap; } .settings .row2 .v { text-align: left; } }
form.signout { margin: 28px 0 8px; }
form.signout button { font: inherit; font-size: 14px; color: var(--muted); background: none; border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
header { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); z-index: 2; }
header h1 { font-size: 20px; margin: 0; flex: 1; letter-spacing: -0.01em; display: flex; align-items: center; gap: 0.32em; }
header h1 .mark { height: 1.15em; width: auto; flex: none; }
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.seg button { border: 0; background: transparent; color: var(--muted); padding: 6px 10px; font: inherit; cursor: pointer; }
.seg button.on { background: var(--panel); color: var(--ink); font-weight: 600; }
button.primary { border: 0; border-radius: 8px; padding: 7px 12px; background: var(--accent); color: var(--bg); font: inherit; font-weight: 600; cursor: pointer; }
main { display: grid; grid-template-columns: minmax(280px, 420px) 1fr; min-height: calc(100vh - 60px); }
#list { border-right: 1px solid var(--line); }
.row { display: grid; grid-template-columns: 56px 1fr; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--line); cursor: pointer; background: var(--other-bg); color: var(--other); }
/* Incoming rows take their carrier's color; everything outgoing is green regardless of carrier. */
.row.c-ups { background: var(--ups-bg); color: var(--ups); }
.row.c-fedex { background: var(--fedex-bg); color: var(--fedex); }
.row.c-usps { background: var(--usps-bg); color: var(--usps); }
.row.outbound { background: var(--out-bg); color: var(--out); }
/* Outgoing rows mirror incoming ones, like sent messages: text right-aligned, day count on the right. */
.row.outbound { grid-template-columns: 1fr 56px; text-align: right; }
.row.outbound .days { order: 2; }
/* Progress fill: a stronger shade of the row's own color sweeps across as the package travels. */
.row[style*="--p"] { background-image: linear-gradient(90deg, color-mix(in srgb, currentColor 16%, transparent) var(--p), transparent var(--p)); }
.row.sel { outline: 2px solid var(--accent); outline-offset: -2px; }
.row.delivered { opacity: 0.6; }
.days { text-align: center; }
.days b { display: block; font-size: 28px; font-weight: 300; line-height: 1; }
.days small { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; }
/* Grid children default to min-width:auto and won't shrink below their text; 0 lets the ellipsis kick in. */
.row > div { min-width: 0; }
.row .s, .row .tt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The title truncates; its tags never do. */
.row .t { font-weight: 650; display: flex; align-items: center; }
.row .tt { min-width: 0; }
.row .t .tag { flex: none; }
.row.outbound .t { justify-content: flex-end; }
.row .s { font-size: 13px; }
.tag { display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 99px; border: 1px solid currentColor; margin-left: 6px; vertical-align: 1px; }
#detail { padding: 24px 28px; min-width: 0; --c: var(--ink); --c-bg: var(--panel); }
/* The list scrolls the page; the detail stays put beside it with its own scroll. */
#detail { position: sticky; top: var(--hdr, 60px); align-self: start; max-height: calc(100vh - var(--hdr, 60px)); overflow-y: auto; overscroll-behavior: contain; }
#detail.c-ups { --c: var(--ups); --c-bg: var(--ups-bg); }
#detail.c-fedex { --c: var(--fedex); --c-bg: var(--fedex-bg); }
#detail.c-usps { --c: var(--usps); --c-bg: var(--usps-bg); }
#detail.outbound { --c: var(--out); --c-bg: var(--out-bg); }
#detail h2 { margin: 0 0 8px; font-size: 26px; letter-spacing: -0.015em; line-height: 1.2; }
.muted { color: var(--muted); }
.ic { width: 16px; height: 16px; flex: none; vertical-align: -3px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 2px 9px; border-radius: 99px; background: var(--panel); color: var(--muted); border: 1px solid var(--line); }
.chip.carrier { background: var(--c-bg); color: var(--c); border-color: transparent; letter-spacing: 0.03em; }
.hero { display: flex; gap: 14px; align-items: center; margin: 20px 0 6px; padding: 16px 18px; border-radius: 14px; background: var(--c-bg); color: var(--c); }
.hero .ic { width: 30px; height: 30px; }
.hero b { display: block; font-size: 19px; letter-spacing: -0.01em; }
.hero span { font-size: 14px; opacity: 0.85; }
.hero.exception { background: color-mix(in srgb, var(--warn) 14%, transparent); color: var(--warn); }
.progress { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin: 14px 0 4px; }
.progress i { height: 4px; border-radius: 2px; background: var(--line); }
.progress i.on { background: var(--c); }
.progress i.part { background: linear-gradient(90deg, var(--c) var(--f), var(--line) var(--f)); }
.progress.exception i.on { background: var(--warn); }
.steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; font-size: 11px; color: var(--muted); }
.steps span.on { color: var(--c); font-weight: 600; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0; }
.actions button, .actions a { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 9px; padding: 7px 12px; font: inherit; font-size: 14px; text-decoration: none; cursor: pointer; }
.actions button:hover, .actions a:hover { border-color: var(--muted); }
.actions .main { background: var(--c); color: var(--bg); border-color: transparent; font-weight: 600; }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 10px 20px; margin: 4px 0 8px; padding: 14px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 14px; }
dl.facts dt { color: var(--muted); }
dl.facts dd { margin: 0; min-width: 0; }
dl.facts .src { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 13px; letter-spacing: 0.02em; }
.copy { border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0 4px; }
.copy:hover { color: var(--ink); }
.small { font-size: 12px; }
.day { margin: 20px 0 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.events { list-style: none; padding: 0; margin: 0; border-left: 2px solid var(--line); margin-left: 5px; }
.events li { padding: 6px 0 10px 18px; position: relative; color: var(--muted); }
.events li b { font-weight: 550; }
.events li::before { content: ""; position: absolute; left: -6px; top: 11px; width: 10px; height: 10px; border-radius: 50%; background: var(--line); }
.events li.latest { color: var(--ink); }
.events li.latest b { font-weight: 650; }
.events li.latest::before { background: var(--c); box-shadow: 0 0 0 4px var(--c-bg); }
.events .when { font-size: 13px; }
.err { color: var(--warn); }
.caution { color: var(--caution); }
.settings .attention { border-color: var(--caution); }
#gmail-panel { padding: 4px 0 10px; border-top: 1px solid var(--line); }
#gmail-panel .steps-list { margin: 8px 0; padding-left: 20px; font-size: 14px; line-height: 1.5; }
#gmail-panel .btns { display: flex; gap: 10px; align-items: center; margin: 6px 0; }
#gmail-panel .msg.ok { color: var(--ok); }
#gmail-panel a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
#gmail-panel pre.script { max-height: 220px; overflow: auto; font-size: 11.5px; line-height: 1.45; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 10px; margin: 8px 0; white-space: pre; }
.settings .attention h3 { color: var(--caution); }
.settings .attention .problem span { display: block; font-size: 13px; color: var(--muted); }
form.add { display: grid; gap: 8px; max-width: 420px; }
form [hidden] { display: none !important; }
form.add .other-fields { display: grid; gap: 8px; }
form.edit { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; max-width: 560px; margin-top: 18px; }
form.edit label { display: grid; gap: 5px; font-size: 12px; font-weight: 600; color: var(--muted); }
form.edit label.wide { grid-column: 1 / -1; }
form.edit input, form.edit select { padding: 9px 10px; border-radius: 9px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); font: inherit; font-size: 15px; font-weight: 400; }
form.edit input:focus, form.edit select:focus { outline: 2px solid var(--c); outline-offset: -1px; border-color: transparent; }
form.edit .buttons { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; margin-top: 4px; }
form.edit .buttons .spacer { flex: 1; }
form.edit button { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 9px; padding: 8px 14px; font: inherit; font-size: 14px; cursor: pointer; }
form.edit button.save { background: var(--c); color: var(--bg); border-color: transparent; font-weight: 600; }
form.edit button.danger { color: var(--warn); }
form.edit button.danger.armed { background: var(--warn); color: var(--bg); border-color: transparent; }
@media (max-width: 560px) { form.edit { grid-template-columns: 1fr; } }
form.add input, form.add select { padding: 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); font: inherit; }
form.add .tn { position: relative; display: grid; }
form.add .tn input { padding-right: 150px; }
form.add .tn .hint { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); pointer-events: none; }
.hint { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 2px 9px; border-radius: 99px; white-space: nowrap; }
.hint:empty { display: none; }
.hint svg { width: 12px; height: 12px; }
.hint.ups { background: var(--ups-bg); color: var(--ups); }
.hint.fedex { background: var(--fedex-bg); color: var(--fedex); }
.hint.usps { background: var(--usps-bg); color: var(--usps); }
.hint.maybe { background: var(--other-bg); color: var(--other); }
.hint.none { color: var(--warn); }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
td, th { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.empty { padding: 32px 16px; color: var(--muted); }
/* Dashboard: what the detail pane shows when no package is selected. */
.dash { max-width: 1100px; }
.dash .date { color: var(--muted); font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
#detail .dash h2.big { font-size: 32px; margin: 4px 0 2px; letter-spacing: -0.02em; }
.dash .lede { color: var(--muted); margin: 0 0 22px; }
.weekwrap { overflow-x: auto; margin: 0 0 22px; }
.week { display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: 8px; }
.wday { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 10px; min-height: 128px; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.wday.today { border-color: var(--ink); }
.wday.late { border-color: var(--warn); }
.wday .dl { display: flex; justify-content: space-between; align-items: baseline; font-size: 12px; font-weight: 700; color: var(--muted); margin-bottom: 3px; }
.wday .dl b { font-size: 20px; font-weight: 600; color: var(--ink); }
.wday.late .dl, .wday.late .dl b { color: var(--warn); }
.wday .none { margin: auto 0; text-align: center; font-size: 12px; color: var(--muted); opacity: 0.6; }
.pk { display: block; width: 100%; text-align: left; border: 0; border-radius: 7px; padding: 4px 7px; font: inherit; font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; background: var(--other-bg); color: var(--other); }
.pk.c-ups { background: var(--ups-bg); color: var(--ups); }
.pk.c-fedex { background: var(--fedex-bg); color: var(--fedex); }
.pk.c-usps { background: var(--usps-bg); color: var(--usps); }
.pk.outbound { background: var(--out-bg); color: var(--out); text-align: right; }
.pk:hover { filter: brightness(1.08); }
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 22px; }
.tile { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; display: flex; gap: 10px; align-items: center; }
.tile .ic { width: 20px; height: 20px; color: var(--muted); flex: none; }
.tile b { display: block; font-size: 26px; font-weight: 600; line-height: 1.1; letter-spacing: -0.02em; }
.tile span { color: var(--muted); font-size: 13px; }
.tile.alert .ic, .tile.alert b { color: var(--warn); }
.cards { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: 12px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; min-width: 0; }
.card h3 { margin: 0 0 10px; font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; display: flex; align-items: center; }
.card h3 .sp { flex: 1; }
.card h3 button { border: 0; background: none; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer; text-decoration: underline; text-transform: none; letter-spacing: 0; }
.feed { list-style: none; margin: 0; padding: 0; }
.feed li { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 7px 0; border-top: 1px solid var(--line); cursor: pointer; }
.feed li:first-child { border-top: 0; }
.feed .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--k-other); }
.feed .dot.fedex { background: var(--k-fedex); } .feed .dot.ups { background: var(--k-ups); } .feed .dot.usps { background: var(--k-usps); }
.feed .what { min-width: 0; font-size: 14px; }
.feed .what div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.feed .what small { color: var(--muted); font-size: 12px; }
.feed time { color: var(--muted); font-size: 12px; white-space: nowrap; }
.feed .emptyfeed { color: var(--muted); font-size: 14px; cursor: default; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--muted); margin-bottom: 10px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; }
.chart { position: relative; }
.bars { display: flex; align-items: flex-end; gap: 6px; height: 150px; border-bottom: 1px solid var(--line); }
.bar { flex: 1; height: 100%; display: flex; flex-direction: column-reverse; gap: 2px; position: relative; }
.bar i { display: block; flex: none; min-height: 2px; }
.bar i.top { border-radius: 4px 4px 0 0; }
.bar .lbl { position: absolute; left: 0; right: 0; text-align: center; font-size: 11px; color: var(--muted); font-weight: 600; }
.bars:hover .bar:not(:hover) i { opacity: 0.45; }
.months { display: flex; gap: 6px; margin-top: 5px; }
.months span { flex: 1; text-align: center; font-size: 11px; color: var(--muted); }
.chart table { font-size: 12px; }
.chart td:not(:first-child), .chart th:not(:first-child) { text-align: right; }
.hist { margin: 12px 0 0; font-size: 13px; color: var(--muted); }
.hist b { color: var(--ink); font-weight: 600; }
.items { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.items li { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 10px; align-items: center; }
.items img, .items .noimg { width: 36px; height: 36px; border-radius: 6px; object-fit: contain; background: #fff; border: 1px solid var(--line); }
.items .noimg { display: block; background: var(--other-bg); }
.items .nm { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.items a { color: inherit; text-decoration: none; }
.items a:hover { text-decoration: underline; }
.search { position: sticky; top: var(--hdr, 60px); z-index: 1; display: flex; align-items: center; gap: 8px; padding: 10px 16px; background: var(--bg); border-bottom: 1px solid var(--line); }
.search .ic { width: 16px; height: 16px; color: var(--muted); flex: none; }
.search input { flex: 1; min-width: 0; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 9px; padding: 8px 10px; font: inherit; }
.search input:focus { outline: 2px solid var(--ink); outline-offset: -1px; border-color: transparent; }
.mhead { padding: 14px 16px 6px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); border-bottom: 1px solid var(--line); background: var(--bg); }
.cards.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.cards + .cards { margin-top: 12px; }
.cards:only-of-type, .dash .cards { grid-template-columns: 1fr; }
.dash .cards.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.tile small { font-size: 11px; }
.share { display: flex; gap: 2px; height: 14px; border-radius: 4px; overflow: hidden; margin: 2px 0 12px; }
.share i { display: block; min-width: 3px; }
.sharelist { list-style: none; margin: 0; padding: 0; }
.sharelist li { display: grid; grid-template-columns: 10px 1fr auto 40px; gap: 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--line); font-size: 14px; }
.sharelist li:first-child { border-top: 0; }
.sharelist i { width: 10px; height: 10px; border-radius: 3px; }
.sharelist small { text-align: right; }
.feed .dot.amazon { background: var(--k-amazon); }
.ctable { font-size: 12px; }
.ctable td:not(:first-child), .ctable th:not(:first-child) { text-align: right; }
h3.sect { margin: 22px 0 10px; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.histdash { max-width: 1100px; }
.histdash .date { color: var(--muted); font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
#detail .histdash h2.big { font-size: 32px; margin: 4px 0 2px; letter-spacing: -0.02em; }
.histdash .lede { color: var(--muted); margin: 0 0 22px; }
.notice { display: flex; gap: 10px; align-items: flex-start; border: 1px solid var(--warn); color: var(--ink); border-radius: 12px; padding: 10px 14px; margin: -8px 0 18px; font-size: 14px; }
.notice .ic { width: 18px; height: 18px; color: var(--warn); flex: none; margin-top: 1px; }
#tip { position: fixed; z-index: 10; pointer-events: none; background: var(--ink); color: var(--bg); border-radius: 8px; padding: 7px 10px; font-size: 12px; line-height: 1.5; display: none; white-space: nowrap; }
#tip i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; }
@media (max-width: 760px) {
  .week { grid-template-columns: repeat(var(--cols), 128px); }
  .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cards, .cards.two, .dash .cards.two { grid-template-columns: 1fr; }
}

.phone-only, #back { display: none; }
/* Phones: one screen at a time (list, or a package with a Back button), tabs along the bottom. */
@media (max-width: 760px) {
  header { padding: 10px 16px; padding-top: max(10px, env(safe-area-inset-top)); gap: 10px; }
  header h1 { font-size: 22px; }
  #back { display: none; align-items: center; gap: 4px; margin-right: auto; border: 0; background: none; color: var(--ink); font: inherit; font-size: 16px; font-weight: 600; padding: 6px 4px; cursor: pointer; }
  body[data-pane="detail"] #back { display: inline-flex; }
  body[data-pane="detail"] header h1, body[data-pane="detail"] #dir, body[data-pane="tab"].v-settings #dir { display: none; }
  body.v-settings header h1, body.v-stats header h1 { flex: 1; }
  #view { position: fixed; left: 0; right: 0; bottom: 0; z-index: 5; display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; border: 0; border-top: 1px solid var(--line); border-radius: 0;
    background: color-mix(in srgb, var(--bg) 88%, transparent); -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); }
  #view button { padding: 10px 4px; border-radius: 9px; font-size: 13px; }
  #view .phone-only { display: block; }
  main { display: block; min-height: 0; padding-bottom: calc(70px + env(safe-area-inset-bottom)); }
  #list { border-right: 0; }
  body[data-pane="list"] #detail { display: none; }
  body[data-pane="detail"] #list, body[data-pane="tab"] #list { display: none; }
  #detail { padding: 16px; position: static; max-height: none; overflow: visible; }
  #detail h2 { font-size: 23px; }
  .row { padding: 12px 16px; }
  /* Compact "today" summary above the list. */
  .mdash { padding: 16px 16px 14px; border-bottom: 1px solid var(--line); }
  .mdash h2.big { font-size: 26px; margin: 2px 0 2px; letter-spacing: -0.02em; }
  .mdash .lede { margin-bottom: 14px; }
  .mdash .notice { margin: -4px 0 14px; }
  .mdash .weekwrap { margin: 0 -16px; padding: 0 16px; scrollbar-width: none; }
  .mdash .weekwrap::-webkit-scrollbar { display: none; }
  .mdash .wday { min-height: 96px; }
  .actions { flex-wrap: wrap; }
  /* iOS zooms into any field under 16px. */
  input, select, textarea { font-size: 16px !important; }
  dl.facts { gap: 8px 14px; }
  /* The email log becomes a stack of cards. */
  table.emails, table.emails tbody, table.emails tr, table.emails td { display: block; }
  table.emails tr:first-child { display: none; }
  table.emails tr { padding: 10px 0; border-bottom: 1px solid var(--line); }
  table.emails td { border: 0; padding: 2px 0; }
  table.emails td:first-child { color: var(--muted); font-size: 12px; }
}
</style>
</head>
<body>
<header>
  <button id="back" class="back" aria-label="Back">‹ <span>Packages</span></button>
  <h1>${MARK}<span>Inbound</span></h1>
  <div class="seg" id="dir">
    <button data-v="all" class="on">All</button><button data-v="inbound">In</button><button data-v="outbound">Out</button>
  </div>
  <div class="seg" id="view"><button data-v="list" class="on">Packages</button><button data-v="archive">Archive</button><button data-v="stats" class="phone-only">Stats</button><button data-v="settings">Settings</button></div>
  <button class="primary" id="addBtn">+ Add</button>
</header>
<main>
  <section id="list"></section>
  <section id="detail"></section>
</main>
<div id="tip"></div>
<script>
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let shipments = [], selected = null, dir = "all", view = "list", editing = false;

async function api(path, opts = {}) {
  // location.origin never carries user:pass, which fetch() rejects in relative URLs.
  const r = await fetch(location.origin + path, { headers: { "content-type": "application/json" }, credentials: "same-origin", ...opts });
  // Signed out (the password changed, or the cookie was cleared): back to the sign-in page.
  if (r.status === 401) { location.href = "/login"; throw new Error("Signed out"); }
  if (r.status === 204) return null;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || r.statusText);
  return body;
}

function daysUntil(eta) {
  if (!eta) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(eta + "T00:00:00");
  return Math.round((d - today) / 86400000);
}
function dayName(eta) {
  return new Date(eta + "T00:00:00").toLocaleDateString(undefined, { weekday: "long" });
}
function statusLine(s) {
  // "Delivered today", "Delivered Sat, Nov 28": relative words stay lowercase mid-sentence.
  const rel = (d) => friendlyDay(d).replace(/^(Today|Yesterday|Tomorrow)$/, (w) => w.toLowerCase());
  if (s.archived_at) return s.delivered_at ? "Delivered " + rel(s.delivered_at) : "Archived " + rel(s.archived_at);
  if (s.status === "delivered") return "Delivered";
  if (s.status === "out_for_delivery") return "Out for delivery";
  if (s.status === "ready_for_pickup") return "Ready for pickup";
  if (s.eta_date) return (s.direction === "outbound" ? "Arrives " : "Delivered by ") + dayName(s.eta_date);
  return "Delivery date unknown";
}

async function load() {
  shipments = await api("/api/shipments" + (view === "archive" ? "?archived=1" : ""));
  renderList();
  if (selected && !editing) showDetail(selected);
  else if (dashOn()) renderDashboard();
  if (!selected && !editing && (view === "archive" || view === "stats") && !hist) refreshHistory();
  if (!selected && !editing && (view === "list" || view === "stats"))
    api("/api/dashboard").then((d) => { dash = d; if (dashOn()) renderDashboard(); if (isPhone() && view === "list" && !selected) renderList(); }).catch(() => {});
}

/**
 * How far along a package is, 0–100, or null when there's no ETA to measure against.
 * Starts at the first carrier scan, or when the package arrived in Inbound (the shipping email,
 * or when you added it). Undelivered packages never pass 90%: in transit fills up to 85%, and
 * due today, out for delivery, or late is 90%. Only delivered is 100%.
 */
function progress(s, startedAt) {
  if (s.status === "delivered") return { pct: 100, transit: 1 };
  if (s.status === "out_for_delivery") return { pct: 90, transit: 1 };
  if (s.status === "ready_for_pickup") return { pct: 95, transit: 1 };
  if (!s.eta_date || s.status === "label_created" || s.status === "exception") return null;
  // Due today (or overdue): carriers don't always say "out for delivery", and manual dates never do.
  if (daysUntil(s.eta_date) <= 0) return { pct: 90, transit: 1 };
  const endClock = (String(s.eta_window || "").split(/[–-]/)[1] || "").trim();
  const end = new Date(s.eta_date + "T" + (/^[0-9]{1,2}:[0-9]{2}$/.test(endClock) ? endClock.padStart(5, "0") : "23:59") + ":00").getTime();
  const start = Date.parse(startedAt || s.created_at);
  if (!(end > start)) return null;
  const transit = Math.min(1, Math.max(0, (Date.now() - start) / (end - start)));
  return { pct: Math.round(transit * 85), transit };
}

function rowHtml(s) {
    const d = daysUntil(s.eta_date);
    const badge = s.status === "delivered" ? "<b>✓</b>" : s.status === "ready_for_pickup" ? "<b>✓</b><small>PICKUP</small>" : d === null ? "<b>–</b>" : d < 0 ? "<b>!</b><small>LATE</small>" : d === 0 ? "<b>0</b><small>TODAY</small>" : "<b>" + d + "</b><small>DAY" + (d === 1 ? "" : "S") + "</small>";
    const pr = s.status === "delivered" ? null : progress(s, s.started_at);
    return '<div class="row ' + esc(s.direction) + " c-" + esc(s.carrier || "other") + (s.status === "delivered" ? " delivered" : "") + (s.id === selected ? " sel" : "") + '" data-id="' + esc(s.id) + '"' + (pr && pr.pct > 0 ? ' style="--p:' + pr.pct + '%" title="' + pr.pct + '% of the way"' : "") + ">" +
      '<div class="days">' + badge + '</div><div>' +
      '<div class="t"><span class="tt" title="' + esc(s.title) + '">' + esc(s.title) + "</span>" + (s.direction === "outbound" ? '<span class="tag">outgoing</span>' : "") + (s.needs_review ? '<span class="tag">review</span>' : "") + "</div>" +
      '<div class="s">' + esc(statusLine(s)) + "</div>" +
      '<div class="s">' + esc(place(s.last_location) || s.status_text || (!s.carrier && s.tracking_number ? (s.carrier_name || "Other carrier") + " · not tracked" : "No additional information")) + "</div>" +
      "</div></div>";
}

let query = "";
/** Every word must appear somewhere: name, store, recipient, numbers, carrier or item names. */
function matches(s, words) {
  if (!words.length) return true;
  let items = "";
  try { items = JSON.parse(s.items || "[]").map((i) => i.name).join(" "); } catch {}
  const hay = [s.title, s.merchant, s.counterparty, s.tracking_number, s.order_number, carrierLabel(s), s.status_text, items].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

function renderList() {
  const rows = shipments.filter((s) => dir === "all" || s.direction === dir);
  if (view === "archive") return renderArchive(rows);
  const top = isPhone() && view === "list" ? '<div class="mdash">' + dashTop(dashModel()) + "</div>" : "";
  if (!rows.length) { $("#list").innerHTML = top + '<p class="empty">No packages yet. Forward a shipping email or add a tracking number.</p>'; return; }
  $("#list").innerHTML = top + rows.map(rowHtml).join("");
}

/** Archive: a search box that stays put while typing, then the matches grouped by month. */
function renderArchive(rows) {
  if (!$("#list .search")) {
    $("#list").innerHTML = '<div class="search">' + icon("search") + '<input type="search" id="q" autocomplete="off" spellcheck="false" enterkeyhint="search"></div><div id="rows"></div>';
    const q = $("#q"); q.value = query;
    let t; q.oninput = () => { clearTimeout(t); t = setTimeout(() => { query = q.value; renderList(); }, 80); };
  }
  $("#q").placeholder = "Search " + rows.length.toLocaleString() + " packages";
  const words = query.toLowerCase().split(/ +/).filter(Boolean);
  const hits = rows.filter((s) => matches(s, words));
  if (!hits.length) { $("#rows").innerHTML = '<p class="empty">' + (rows.length ? "No packages match “" + esc(query.trim()) + "”." : "Nothing archived.") + "</p>"; return; }
  let html = words.length ? '<div class="mhead">' + hits.length.toLocaleString() + " match" + (hits.length === 1 ? "" : "es") + "</div>" : "", last = "";
  for (const s of hits) {
    const d = new Date(s.delivered_at || s.archived_at);
    const key = d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (!words.length && key !== last) { html += '<div class="mhead">' + esc(key) + "</div>"; last = key; }
    html += rowHtml(s);
  }
  $("#rows").innerHTML = html;
}

const ICON = {
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 16v-4M12 16V8M17 16v-7"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  archive: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/>',
  truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62L18.3 9.38a1 1 0 0 0-.78-.38H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  done: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
};
const icon = (n) => '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[n] + "</svg>";
const CARRIER_NAME = { ups: "UPS", fedex: "FedEx", usps: "USPS" };
const TRACK_URL = {
  ups: (n) => "https://www.ups.com/track?tracknum=" + n,
  fedex: (n) => "https://www.fedex.com/fedextrack/?trknbr=" + n,
  usps: (n) => "https://tools.usps.com/go/TrackConfirmAction?tLabels=" + n,
  // Carriers Inbound can't track still get a link, by name.
  dhl: (n) => "https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=" + n,
  ontrac: (n) => "https://www.ontrac.com/tracking/?number=" + n,
};
// The carrier to show: one Inbound tracks, or the name of one it doesn't ("DHL").
const carrierLabel = (s) => CARRIER_NAME[s.carrier] || s.carrier_name || "";
const trackKey = (s) => s.carrier || (s.carrier_name || "").toLowerCase();

/** "12:00–16:00" or "12:00 PM – 4:00 PM" → "12–4pm" (same as windowText in notify-core.ts). */
function windowText(w) {
  const raw = String(w || "").trim();
  const parts = raw.split(/\\s*[–—-]\\s*/);
  if (parts.length !== 2) return raw;
  const parse = (t) => {
    const m = /^(\\d{1,2})(?::(\\d{2}))?\\s*(?:([ap])\\.?m\\.?)?$/i.exec(t);
    return m ? { h: Number(m[1]), m: Number(m[2] || 0), colon: m[2] !== undefined, ap: m[3] && m[3].toLowerCase() } : null;
  };
  const a = parse(parts[0]), b = parse(parts[1]);
  if (!a || !b || a.m > 59 || b.m > 59) return raw;
  const mins = (t, ap) => (ap ? (t.h % 12) + (ap === "p" ? 12 : 0) : t.h) * 60 + t.m;
  let start, end;
  if (!a.ap && !b.ap) {
    if (!a.colon || !b.colon || a.h > 23 || b.h > 23) return raw;
    start = mins(a); end = mins(b);
  } else {
    if (a.h > 12 || b.h > 12 || a.h === 0 || b.h === 0) return raw;
    end = mins(b, b.ap || a.ap);
    start = mins(a, a.ap || b.ap);
    if (!a.ap && start > end) start = mins(a, b.ap === "p" ? "a" : "p");
  }
  const half = (n) => (n < 720 ? "am" : "pm");
  const clock = (n) => String(Math.floor(n / 60) % 12 || 12) + (n % 60 ? ":" + String(n % 60).padStart(2, "0") : "");
  return clock(start) + (half(start) === half(end) ? "" : half(start)) + "–" + clock(end) + half(end);
}
/** "Today", "Tomorrow", "Monday", or "Mon, Dec 14". */
function friendlyDay(date) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(date); d.setHours(0, 0, 0, 0);
  const diff = Math.round((d - today) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  if (diff > 1 && diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
function clock(iso) { return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " hr ago";
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : d + " days ago";
}
/** "CITY OF INDUSTRY, CA, US" → "City of Industry, CA" */
function place(loc) {
  if (!loc) return "";
  const parts = loc.split(",").map((x) => x.trim().replace(/ (US|USA)$/, "")).filter(Boolean);
  if (parts.length > 1 && /^(US|USA)$/i.test(parts[parts.length - 1])) parts.pop();
  // "WV", "WV 26554" and "CA 91739-1234" stay as they are.
  return parts.map((p) => p.length <= 3 || /^[A-Za-z]{2}( [0-9-]+)?$/.test(p) ? p.toUpperCase() : p === p.toUpperCase()
    ? p.toLowerCase().split(" ").map((w, i) => i && ["of", "the", "and", "de"].includes(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(" ")
    : p).join(", ");
}

function hero(s) {
  const out = s.direction === "outbound";
  const win = windowText(s.eta_window);
  const detail = s.status_text && !/^(on the way|in transit|delivered)$/i.test(s.status_text) ? s.status_text : "";
  if (s.status === "delivered") {
    const when = s.delivered_at ? friendlyDay(s.delivered_at) + (s.delivered_at.slice(11, 16) !== "12:00" ? " at " + clock(s.delivered_at) : "") : "";
    return ["done", out ? "Delivered to recipient" : "Delivered", when || detail];
  }
  if (s.status === "exception") return ["alert", "Delivery exception", s.status_text || "Check the carrier for details"];
  if (s.status === "ready_for_pickup") return ["pin", "Ready for pickup", s.last_location ? place(s.last_location) : detail];
  if (s.status === "out_for_delivery") return ["pin", "Out for delivery", win ? "Expected " + win : detail || "Arriving today"];
  if (s.eta_date) {
    const d = daysUntil(s.eta_date);
    const lead = d > 1 ? "in " + d + " days" : d < 0 ? "was expected " + friendlyDay(s.eta_date + "T00:00:00").toLowerCase() : "";
    return ["truck", (out ? "Arrives " : "Arriving ") + friendlyDay(s.eta_date + "T00:00:00"), [lead, win].filter(Boolean).join(" · ") || detail];
  }
  if (s.status === "label_created") return ["box", "Label created", "Waiting for the carrier to pick it up"];
  return ["clock", "Delivery date unknown", detail || (s.status === "in_transit" ? "In transit" : "No tracking updates yet")];
}

/** Expected gaps (no API access yet) read as a note; real failures stay red. */
const WEB_ERR = { challenge: "showed a robot check. Inbound will try again later.", not_found: "doesn't know this number yet.", unreadable: "couldn't be read." };
function pollNote(s, carrier) {
  if (s.aggregator === "web") {
    const site = esc(carrier || "carrier") + "'s website";
    if (s.client_error) return '<div class="muted small">' + site + " " + (WEB_ERR[s.client_error] || esc(s.client_error)) + "</div>";
    return '<div class="muted small">' + (s.client_checked_at ? "Read from " + site + " by the Inbound app." : "The Inbound app will check " + site + ".") + "</div>";
  }
  const e = s.last_poll_error;
  if (!e) return "";
  if (/credentials not configured|17track|HTTP 40[13]|not authorized/i.test(e))
    return '<div class="muted small" title="' + esc(e) + '">Live tracking for ' + esc(carrier || "this carrier") + " isn't connected yet. Use View on " + esc(carrier || "carrier") + " for now.</div>";
  return '<div class="err small">' + esc(e) + "</div>";
}

const STAGE = { label_created: 0, in_transit: 1, exception: 1, out_for_delivery: 2, ready_for_pickup: 2, delivered: 3 };

async function showDetail(id) {
  selected = id;
  editing = false;
  enterDetail();
  renderList();
  const s = await api("/api/shipments/" + id);
  const [ic, head, sub] = hero(s);
  // An ETA with no status yet (email or import) still counts as shipped.
  const firstScan = s.events.filter((e) => e.status !== "label_created" && e.status !== "unknown").map((e) => e.timestamp).sort()[0];
  const pr = progress(s, firstScan);
  const stage = STAGE[s.status] ?? (pr ? 1 : -1);
  const exc = s.status === "exception" ? " exception" : "";
  const carrier = carrierLabel(s);
  // The carrier's own page works whether or not Inbound can track the number yet.
  const link = s.carrier_url || (s.tracking_number && TRACK_URL[trackKey(s)] ? TRACK_URL[trackKey(s)](encodeURIComponent(s.tracking_number)) : "");
  const etaFact = s.eta_date
    ? esc(new Date(s.eta_date + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })) +
      (s.eta_window ? " · " + esc(windowText(s.eta_window)) : "") +
      ' <span class="muted small">' + esc({ carrier: "from " + (carrier || "carrier"), email: "from email", manual: "set by you", import: "from Deliveries", amazon: "from Amazon" }[s.eta_source] || "") + "</span>"
    : '<span class="muted">Unknown</span>';

  // Events grouped by day; only the newest is full strength.
  let lastDay = "", evHtml = "";
  s.events.forEach((e, i) => {
    const day = friendlyDay(e.timestamp);
    if (day !== lastDay) { evHtml += (lastDay ? "</ul>" : "") + '<div class="day">' + esc(day) + '</div><ul class="events">'; lastDay = day; }
    evHtml += '<li class="' + (i === 0 ? "latest" : "") + '"><b>' + esc(e.description) + '</b><div class="when">' + esc(clock(e.timestamp)) +
      (e.location ? " · " + esc(place(e.location)) : "") + (e.source === "email" ? " · from email" : "") + "</div></li>";
  });
  evHtml = evHtml ? evHtml + "</ul>" : '<p class="muted">No tracking updates yet.</p>';

  $("#detail").className = s.direction === "outbound" ? "outbound" : s.carrier ? "c-" + s.carrier : "";
  $("#detail").innerHTML =
    "<h2>" + esc(s.title) + "</h2>" +
    '<div class="chips">' +
      (carrier ? '<span class="chip carrier">' + esc(carrier) + "</span>" : "") +
      '<span class="chip">' + (s.direction === "outbound" ? "Outgoing" : "Incoming") + "</span>" +
      (s.category ? '<span class="chip">' + esc(s.category) + "</span>" : "") +
      (s.merchant ? '<span class="chip">' + esc(s.merchant) + "</span>" : "") +
    "</div>" +
    '<div class="hero' + exc + '">' + icon(ic) + "<div><b>" + esc(head) + "</b>" + (sub ? "<span>" + esc(sub) + "</span>" : "") + "</div></div>" +
    '<div class="progress' + exc + '">' + [0, 1, 2, 3].map((k) =>
      k === 1 && stage === 1 && pr && pr.transit < 1 ? '<i class="part" style="--f:' + Math.round(pr.transit * 100) + '%"></i>' : "<i" + (k <= stage ? ' class="on"' : "") + "></i>").join("") + "</div>" +
    '<div class="steps">' + ["Label", "Shipped", s.status === "ready_for_pickup" ? "Ready for pickup" : "Out for delivery", "Delivered"].map((t, k) => "<span" + (k === stage ? ' class="on"' : "") + ">" + t + "</span>").join("") + "</div>" +
    '<div class="actions">' +
      (s.status !== "delivered" ? '<button class="main" data-act="delivered">' + icon("check") + "Mark delivered</button>" : "") +
      '<button data-act="refresh">' + icon("refresh") + "Refresh</button>" +
      '<button data-act="edit">' + icon("edit") + "Edit</button>" +
      (s.archived_at ? "" : '<button data-act="archive">' + icon("archive") + "Archive</button>") +
      (link ? '<a target="_blank" rel="noopener" href="' + esc(link) + '">' + icon("external") + "View on " + esc(carrier || (s.merchant === "Amazon" ? "Amazon" : "carrier")) + "</a>" : "") +
    "</div>" +
    '<dl class="facts">' +
      "<dt>Tracking</dt><dd>" + (s.tracking_number ? '<span class="mono">' + esc(s.tracking_number) + '</span><button class="copy" data-copy="' + esc(s.tracking_number) + '" title="Copy">' + icon("copy") + "</button>" : '<span class="muted">None yet</span>') + "</dd>" +
      itemsFact(s) +
      "<dt>Expected</dt><dd>" + etaFact + "</dd>" +
      (s.tracking ? "<dt>Updates</dt><dd>" + trackingFact(s.tracking) + "</dd>" : "<dt>Last checked</dt><dd>" + checkedFact(s) + pollNote(s, carrier) + "</dd>") +
      "<dt>Source</dt><dd>" + sourceFact(s) + "</dd>" +
    "</dl>" + evHtml;
  $("#detail").querySelectorAll("[data-act]").forEach((b) => b.onclick = () => act(s, b.dataset.act));
  $("#detail").querySelectorAll("[data-copy]").forEach((b) => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.title = "Copied"; b.style.color = "var(--ok)"; } catch {}
  });
}

// What's in the box, when an app has read it off Amazon's page.
function itemsFact(s) {
  let items = [];
  try { items = JSON.parse(s.items || "[]"); } catch {}
  if (!Array.isArray(items) || !items.length) return "";
  return "<dt>" + (items.length === 1 ? "Item" : "Items") + '</dt><dd><ul class="items">' + items.map((it) => {
    const name = esc(it.name);
    const label = it.asin ? '<a target="_blank" rel="noopener" href="https://www.amazon.com/dp/' + encodeURIComponent(it.asin) + '" title="' + name + '">' + name + "</a>" : '<span title="' + name + '">' + name + "</span>";
    return "<li>" + (it.image_url ? '<img src="' + esc(it.image_url) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility=\\\'hidden\\\'">' : '<i class="noimg"></i>') +
      '<div class="nm">' + (it.quantity > 1 ? "<b>" + esc(it.quantity) + " ×</b> " : "") + label + "</div></li>";
  }).join("") + "</ul></dd>";
}

// The carrier poll, or for Amazon orders the app's last read of Amazon's page, whichever is newer.
const CLIENT_ERROR = {
  signed_out: "Amazon needs you to sign in again in the app.",
  challenge: "Amazon showed a robot check. Open the app and sign in.",
  unreadable: "Couldn't read Amazon's page.",
  not_found: "Amazon's page didn't list this shipment.",
};
// How the package is being tracked, how recently, and what helps when it has stalled.
function trackingFact(t) {
  const when = t.at ? ' <span class="muted small" title="' + esc(new Date(t.at).toLocaleString()) + '">· ' + esc(ago(t.at)) + "</span>" : "";
  return esc(t.text) + when + (t.warn ? '<div class="caution small">' + esc(t.warn) + "</div>" : "");
}

function checkedFact(s) {
  const viaApp = s.client_checked_at && (!s.last_polled_at || s.client_checked_at > s.last_polled_at);
  const at = viaApp ? s.client_checked_at : s.last_polled_at;
  const when = at ? '<span title="' + esc(new Date(at).toLocaleString()) + '">' + esc(ago(at)) + "</span>" + (viaApp ? ' <span class="muted small">on Amazon, from the app</span>' : "") : '<span class="muted">Never</span>';
  return when + (s.client_error ? '<div class="err small">' + esc(CLIENT_ERROR[s.client_error] || s.client_error) + "</div>" : "");
}

// Where the package came from: the email (subject + sender), else how it was added.
function sourceFact(s) {
  const e = s.source_email;
  if (e) {
    const subj = (e.subject || "(no subject)").replace(/^\\s*(fwd?|fw):\\s*/i, "");
    const from = e.from_header || e.envelope_from || "";
    const name = (from.match(/^\\s*"?([^"<]+?)"?\\s*</) || [])[1] || from.replace(/[<>]/g, "");
    const tip = from + "\\n" + new Date(e.received_at).toLocaleString();
    return '<span class="src" title="' + esc(tip) + '">\u201c' + esc(subj) + '\u201d' + (name ? ' <span class="muted">from ' + esc(name) + "</span>" : "") + "</span>";
  }
  if (s.import_ref) return '<span class="muted">Imported from Deliveries</span>';
  if (s.created_via === "app") return '<span class="muted">Added by hand</span>';
  return '<span class="muted">Unknown</span>';
}

async function act(s, a) {
  try {
    if (a === "delivered") { await api("/api/shipments/" + s.id + "/delivered", { method: "POST" }); selected = null; $("#detail").className = ""; $("#detail").innerHTML = '<p class="muted">Marked delivered and moved to the Archive.</p>'; if (isPhone()) { await load(); return goBack(); } }
    if (a === "refresh") await api("/api/shipments/" + s.id + "/refresh", { method: "POST" });
    if (a === "archive") { await api("/api/shipments/" + s.id + "/archive", { method: "POST" }); selected = null; $("#detail").innerHTML = '<p class="muted">Archived.</p>'; if (isPhone()) { await load(); return goBack(); } }
    if (a === "edit") return showEdit(s);
  } catch (e) {
    const box = $("#detail .actions");
    if (box) box.insertAdjacentHTML("afterend", '<p class="err small">' + esc(e.message) + "</p>");
    return;
  }
  await load();
}

const CATEGORIES = ["return", "sale", "gift", "warranty", "personal", "other"];
const opt = (v, label, cur) => '<option value="' + esc(v) + '"' + (v === (cur ?? "") ? " selected" : "") + ">" + esc(label) + "</option>";

function showEdit(s) {
  editing = true;
  enterDetail();
  const d = $("#detail");
  d.innerHTML =
    "<h2>Edit package</h2>" +
    '<form class="edit" id="editForm" autocomplete="off">' +
      '<label class="wide">Name<input name="title" required value="' + esc(s.title) + '"></label>' +
      '<label>Direction<select name="direction">' + opt("inbound", "Coming to me", s.direction) + opt("outbound", "Sent by me", s.direction) + "</select></label>" +
      '<label>Category<select name="category">' + opt("", "None", s.category) + CATEGORIES.map((c) => opt(c, c.charAt(0).toUpperCase() + c.slice(1), s.category)).join("") + "</select></label>" +
      '<label>' + (s.direction === "outbound" ? "Recipient" : "Store or sender") + '<input name="merchant" value="' + esc(s.merchant || "") + '"></label>' +
      '<label>Expected delivery<input type="date" name="eta_date" value="' + esc(s.eta_date || "") + '"></label>' +
      '<label>Carrier<select name="carrier">' + opt("ups", "UPS", s.carrier) + opt("fedex", "FedEx", s.carrier) + opt("usps", "USPS", s.carrier) + opt("", "Other", s.carrier || "") + "</select></label>" +
      '<label data-other' + (s.carrier ? " hidden" : "") + '>Carrier name<input name="carrier_name" placeholder="e.g. DHL" value="' + esc(s.carrier_name || "") + '"></label>' +
      '<label>Tracking number<input name="tracking_number" class="mono" value="' + esc(s.tracking_number || "") + '"></label>' +
      '<div class="buttons">' +
        '<button type="submit" class="save">' + icon("check") + "Save</button>" +
        '<button type="button" data-cancel>Cancel</button>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="danger" data-delete>Delete</button>' +
      "</div>" +
      '<p class="err small" id="editErr" style="grid-column: 1 / -1; margin: 0"></p>' +
    "</form>";
  const f = $("#editForm");
  f.elements.title.focus(); f.elements.title.select();
  // The recipient/sender label follows the direction choice.
  f.elements.direction.onchange = () => { f.elements.merchant.parentElement.firstChild.textContent = f.elements.direction.value === "outbound" ? "Recipient" : "Store or sender"; };
  const cancel = () => showDetail(s.id);
  f.querySelector("[data-cancel]").onclick = cancel;
  f.onkeydown = (e) => { if (e.key === "Escape") cancel(); };
  f.elements.carrier.onchange = () => { f.querySelector("[data-other]").hidden = !!f.elements.carrier.value; };
  const del = f.querySelector("[data-delete]");
  del.onclick = async () => {
    if (!del.classList.contains("armed")) { del.classList.add("armed"); del.textContent = "Delete for good?"; return; }
    try { await api("/api/shipments/" + s.id, { method: "DELETE" }); editing = false; selected = null; d.className = ""; d.innerHTML = '<p class="muted">Deleted.</p>'; await load(); if (isPhone()) goBack(); }
    catch (err) { $("#editErr").textContent = err.message; }
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const patch = { needs_review: 0 };
    const set = (k, val) => { if ((val || null) !== (s[k] || null)) patch[k] = val || null; };
    set("title", v.title.trim()); set("direction", v.direction); set("category", v.category); set("merchant", v.merchant.trim());
    set("eta_date", v.eta_date); set("carrier", v.carrier); set("tracking_number", v.tracking_number.trim());
    if (!v.carrier) set("carrier_name", (v.carrier_name || "").trim());
    // A new number or carrier gets looked up on the next poll.
    if ("tracking_number" in patch || "carrier" in patch) patch.next_poll_at = patch.tracking_number === null ? null : new Date().toISOString();
    try { await api("/api/shipments/" + s.id, { method: "PATCH", body: JSON.stringify(patch) }); editing = false; await load(); showDetail(s.id); }
    catch (err) { $("#editErr").textContent = err.message; }
  };
}

// Shows which carrier a typed/pasted number belongs to. Check-digit match = solid
// carrier chip; shape-only match = grey "Looks like"; nothing = "Unknown carrier".
function watchCarrier(input, hint) {
  let timer, seq = 0;
  const show = (cls, html, tip) => { hint.className = "hint " + cls; hint.innerHTML = html; hint.title = tip || ""; };
  input.oninput = () => {
    clearTimeout(timer);
    const raw = input.value.trim();
    if (raw.replace(/[\\s-]/g, "").length < 8) return show("", "");
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const r = await api("/api/detect?n=" + encodeURIComponent(raw));
        if (mine !== seq) return;
        const names = r.carriers.map((k) => CARRIER_NAME[k] || k);
        if (r.verified) show(r.verified, icon("check") + esc(CARRIER_NAME[r.verified]), "Check digit matches " + CARRIER_NAME[r.verified]);
        else if (names.length) show("maybe", "Looks like " + esc(names.join(" or ")), "Number format matches, but the check digit doesn't confirm it");
        else show("none", "Unknown carrier", "Doesn't match a UPS, FedEx or USPS format");
      } catch { show("", ""); }
    }, 200);
  };
}

function showAdd() {
  editing = false; selected = null; enterDetail(); renderList(); $("#detail").className = "";
  $("#detail").innerHTML = "<h2>Add a package</h2>" +
    '<form class="add" id="addForm">' +
    '<div class="tn"><input name="tracking_number" placeholder="Tracking number or link" autocomplete="off"><span class="hint" id="tnHint"></span></div>' +
    '<input name="title" placeholder="Name (e.g. Drill bits)">' +
    '<select name="direction"><option value="inbound">Coming to me</option><option value="outbound">Sent by me</option></select>' +
    '<select name="category"><option value="">Category (optional)</option><option>return</option><option>sale</option><option>gift</option><option>warranty</option><option>personal</option><option>other</option></select>' +
    '<select name="carrier"><option value="">Carrier: from the number</option><option value="other">Other carrier (not tracked)</option></select>' +
    '<div class="other-fields" hidden><input name="carrier_name" placeholder="Carrier name (e.g. DHL)"><label class="muted small">Expected delivery <input type="date" name="eta_date"></label></div>' +
    '<button class="primary">Add</button><p class="err" id="addErr"></p></form>' +
    '<h2>Import from Deliveries</h2><p class="muted">Choose a .deliveries export. Archived packages are stored as history and only looked up when you open one; re-importing the same file skips packages already here.</p>' +
    '<input type="file" id="importFile" accept=".deliveries,application/json"><p id="importMsg"></p>';
  watchCarrier($("#addForm").elements.tracking_number, $("#tnHint"));
  const addF = $("#addForm");
  addF.elements.carrier.onchange = () => { addF.querySelector(".other-fields").hidden = addF.elements.carrier.value !== "other"; };
  $("#addForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    for (const k of ["category", "carrier", "carrier_name", "eta_date"]) if (!body[k]) delete body[k];
    try { const r = await api("/api/shipments", { method: "POST", body: JSON.stringify(body) }); selected = r.shipment.id; await load(); }
    catch (err) { $("#addErr").textContent = err.message; }
  };
  $("#importFile").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const msg = $("#importMsg");
    let items;
    try { items = JSON.parse(await f.text()); if (!Array.isArray(items)) throw new Error("not a Deliveries export"); }
    catch (err) { msg.innerHTML = '<span class="err">' + esc(err.message) + "</span>"; return; }
    // Send only the fields the importer reads, in small batches (Worker request limits).
    // Sorting by number keeps duplicate entries in the same batch so they merge.
    const slim = items.map((x) => {
      const p = (x.data && x.data.packages && x.data.packages[0]) || {};
      return { uuid: x.uuid, no: x.no, from: x.from, name: x.name, archived: x.archived, markedComplete: x.markedComplete,
        removed: x.removed, modified: x.modified, date: x.date, extra: typeof x.extra === "string" ? x.extra.slice(0, 500) : x.extra,
        source: x.source ? { type: x.source.type } : undefined,
        data: { url: x.data && x.data.url, statusChangedDate: x.data && x.data.statusChangedDate, refreshDate: x.data && x.data.refreshDate,
          packages: [{ dateString: p.dateString, deliveredDateString: p.deliveredDateString, shippedDateString: p.shippedDateString, icon: p.icon, status: p.status, name: p.name }] } };
    });
    const key = (x) => String(x.no || "").replace(/\\s/g, "").toUpperCase() || "~" + x.uuid;
    slim.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
    const batches = [];
    for (let i = 0; i < slim.length;) {
      let j = Math.min(i + 40, slim.length);
      while (j < slim.length && key(slim[j]) === key(slim[j - 1])) j++;
      batches.push(slim.slice(i, j)); i = j;
    }
    const t = { imported: 0, skipped: 0, polling: 0, archived: 0, noNumber: 0, merged: 0 };
    try {
      for (let k = 0; k < batches.length; k++) {
        msg.textContent = "Importing… " + Math.round((k / batches.length) * 100) + "%";
        const r = await api("/api/import", { method: "POST", body: JSON.stringify(batches[k]) });
        t.imported += r.imported; t.skipped += r.skipped; t.polling += r.polling; t.archived += r.archived;
        t.noNumber += r.left_out.noNumber; t.merged += r.left_out.merged;
      }
      msg.textContent = "Imported " + t.imported + " packages" + (t.polling ? " (" + t.polling + " still tracking)" : "") + ". " +
        t.skipped + " were already here, " + t.merged + " duplicates merged, " + t.noNumber + " entries without a tracking or order number left out.";
      await load();
    } catch (err) { msg.innerHTML = '<span class="err">Stopped: ' + esc(err.message) + ". Importing again resumes; finished packages are skipped.</span>"; }
  };
}

const KEY_SERVICES = [
  ["ups", "UPS", "Tracking", true], ["fedex", "FedEx", "Tracking", true], ["usps", "USPS", "Tracking", true],
  ["seventeen_track", "17TRACK", "Backup tracking", false], ["anthropic", "Anthropic", "Reads shipping emails", false],
];
const SETUP_FIELDS = [
  ["ingest_address", "Forward to", "pkg-…@yourdomain.com"], ["forwarder", "Forwarded from", "you@gmail.com"], ["owner_name", "Your name", "First Last"],
];
const SET_SECTIONS = [["s-server", "Server"], ["s-email", "Shipping emails"], ["s-keys", "Server keys"], ["s-devices", "Checks from your devices"],
  ["s-problems", "Failing lookups"], ["s-spend", "Claude spend"], ["s-emails", "Recent emails"]];
let latestVersion;

async function showSettings() {
  $("#list").innerHTML = '<nav class="setnav">' + SET_SECTIONS.map(([id, t]) => '<a href="#' + id + '" data-sec="' + id + '">' + esc(t) + "</a>").join("") + "</nav>";
  $("#list").querySelectorAll("[data-sec]").forEach((a) => a.onclick = (e) => { e.preventDefault(); const el = document.getElementById(a.dataset.sec); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); });
  $("#detail").innerHTML = '<h2>Settings</h2><p class="muted">Loading…</p>';
  let st, set, emails;
  try { [st, set, emails] = await Promise.all([api("/api/status"), api("/api/settings"), api("/api/emails")]); }
  catch (e) { $("#detail").innerHTML = '<h2>Settings</h2><p class="err">' + esc(e.message) + "</p>"; return; }
  if (latestVersion === undefined) {
    latestVersion = null;
    fetch("https://raw.githubusercontent.com/DaveLinger/inbound/main/server-version.json").then((r) => r.json()).then((j) => { latestVersion = j.version; if (view === "settings") renderServerCard(st); }).catch(() => {});
  }
  if (view !== "settings") return;
  $("#detail").innerHTML = '<h2>Settings</h2><div class="settings">' +
    attentionCard(st) + '<div class="card" id="s-server"></div>' + emailCard(set, st) + keysCard(set) + devicesCard(st) + problemsCard(st) + spendCard(st) + emailsCard(emails) +
    '<form class="signout" method="post" action="/logout"><button type="submit">Sign out of this browser</button></form></div>';
  lastSettings = set;
  renderServerCard(st);
  wireSettings(set);
}

const r2 = (k, v, cls, extra) => '<div class="row2"><div class="k">' + k + '</div><div class="v' + (cls ? " " + cls : "") + '">' + v + "</div>" + (extra || "") + "</div>";

function renderServerCard(st) {
  const el = $("#s-server"); if (!el) return;
  const v = st.server_version || 0;
  const upd = latestVersion == null ? "" : v < latestVersion
    ? r2("Update", 'Version ' + latestVersion + ' is out · <a target="_blank" rel="noopener" href="https://github.com/DaveLinger/inbound/blob/main/docs/deploy.md#updating-your-server">how to update</a>', "bad")
    : r2("Update", "Up to date", "ok");
  const devices = st.push && st.push.devices;
  el.innerHTML = "<h3>Server</h3>" + r2("Version", "<b>" + esc(v) + "</b>") + upd +
    r2("Notifications", devices ? devices + (devices === 1 ? " device" : " devices") : "No devices yet. Turn them on in the iPhone or Mac app.") +
    r2("Auto-archive", "Delivered packages after " + esc(st.auto_archive_days) + (st.auto_archive_days === 1 ? " day" : " days")) +
    pickupRow() +
    (st.carrier_env && st.carrier_env !== "production" ? r2("Carrier APIs", esc(st.carrier_env), "bad") : "");
  // Wired here: this card is drawn again when the update check comes back.
  el.querySelectorAll("[data-pickup]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await saveSetting({ pickup_is_delivered: b.dataset.pickup === "1" }); } catch (e) { b.disabled = false; b.textContent = e.message; }
  });
}

/** Waiting at a pickup point: delivered, or its own "Ready for pickup" step. */
function pickupRow() {
  const v = lastSettings && lastSettings.values.pickup_is_delivered;
  if (!v) return "";
  const on = v.value !== "0";
  const btn = v.locked ? '<span class="muted" title="Set on the server">Server</span>' : '<button class="act" data-pickup="' + (on ? "0" : "1") + '">Change</button>';
  return r2("At a pickup point", on ? "Counts as delivered" : "Shows as ready for pickup", "", btn);
}

function emailCard(set, st) {
  const last = st.gmail_script_last;
  const gmail = r2("Gmail script", last ? "Sending · last email " + '<span title="' + esc(new Date(last).toLocaleString()) + '">' + esc(ago(last)) + "</span>" : "Not set up", last ? "ok" : "",
    '<button class="act" data-gmail-script>' + (last ? "Show" : "Set up") + "</button>");
  return '<div class="card" id="s-email"><h3>Shipping emails</h3>' +
    '<p class="note">A small script in your Gmail sends shipping emails to Inbound every few minutes. Or forward them to an address on your own domain.</p>' +
    gmail + '<div id="gmail-panel" hidden></div>' +
    SETUP_FIELDS.map(([f, label]) => {
      const st = set.values[f] || {};
      const val = st.value ? "<b>" + esc(st.value) + "</b>" : "Not set";
      const copy = f === "ingest_address" && st.value ? '<button class="copy" data-copy="' + esc(st.value) + '" title="Copy">' + icon("copy") + "</button>" : "";
      const btn = st.locked ? '<span class="muted" title="Set on the server">Server</span>' : '<button class="act" data-edit-value="' + f + '">' + (st.value ? "Change" : "Add") + "</button>";
      return '<div data-slot="v-' + f + '">' + r2(esc(label), val + copy, "", btn) + "</div>";
    }).join("") + "</div>";
}

function keysCard(set) {
  return '<div class="card" id="s-keys"><h3>Server keys</h3>' + KEY_SERVICES.map(([svc, name, detail]) => {
    const k = set.keys[svc] || {};
    const status = k.error ? '<span class="bad">Enter again</span>' : k.source ? "Set" + (k.hint ? " · …" + esc(k.hint) : "") : "Not set";
    const cls = k.error ? "bad" : k.source ? "ok" : "";
    const btns = k.source === "server" ? '<span class="muted" title="A Cloudflare secret. Change it there.">Server</span>'
      : '<button class="act" data-edit-key="' + svc + '">' + (k.source ? "Change" : "Add") + "</button>" + (k.source ? '<button class="act danger" data-remove-key="' + svc + '">Remove</button>' : "");
    return '<div data-slot="k-' + svc + '">' + r2(esc(name) + "<small>" + esc(detail) + "</small>", status, cls, btns) + "</div>";
  }).join("") + '<p class="note" style="margin-top:8px">New keys are tried with the service before they are saved.</p></div>';
}

function devicesCard(st) {
  const amz = st.amazon, web = st.web;
  const AMZ = { signed_in: ["Signed in", "ok"], signed_out: ["Amazon asked to sign in again", "bad"], challenge: ["Amazon showed a robot check. Sign in again in the app.", "bad"] };
  const a = amz ? (AMZ[amz.value] || [amz.value, ""]) : ["Not signed in on any device", ""];
  const w = web ? (web.value === "ok" ? ["Working" + (web.detail ? " · last read " + esc(web.detail.toUpperCase()) : ""), "ok"] : [esc(web.value) + (web.detail ? " · " + esc(web.detail) : ""), "bad"]) : ["No reads yet", ""];
  return '<div class="card" id="s-devices"><h3>Checks from your devices</h3><p class="note">Your iPhone or Mac reads Amazon orders and carrier tracking pages while Inbound is open. The web page can’t, so it shows how they’re doing.</p>' +
    r2("Amazon", a[0] + (amz ? '<small class="muted"> · ' + esc(ago(amz.updated_at)) + "</small>" : ""), a[1]) +
    r2("Carrier pages", w[0] + (web ? '<small class="muted"> · ' + esc(ago(web.updated_at)) + "</small>" : ""), w[1]) + "</div>";
}

// Tracking that has stopped (a key turned down, 17TRACK out of credits, the apps gone quiet).
function attentionCard(st) {
  const list = st.health || [];
  if (!list.length) return "";
  return '<div class="card attention"><h3>Needs attention</h3>' + list.map((h) =>
    '<div class="problem"><b>' + esc(h.title) + '</b><span>' + esc(h.detail) + "</span></div>").join("") + "</div>";
}

function problemsCard(st) {
  const list = st.problems || [];
  return '<div class="card" id="s-problems"><h3>Failing lookups</h3>' + (list.length ? list.map((p) =>
    '<div class="problem"><b>' + esc(p.title) + '</b><span class="err">' + esc(p.last_poll_error || p.client_error || "") + "</span><small>" +
    esc([CARRIER_NAME[p.carrier] || p.carrier, p.tracking_number, (p.last_polled_at || p.client_checked_at) ? ago(p.last_polled_at || p.client_checked_at) : null].filter(Boolean).join(" · ")) + "</small></div>").join("")
    : '<p class="note">None</p>') + "</div>";
}

function spendCard(st) {
  const s = st.ai_spend; if (!s) return "";
  const usd = (n) => "$" + (n < 1 ? n.toFixed(3) : n.toFixed(2));
  const cell = (label, u, c) => "<div><b>" + usd(u || 0) + "</b>" + label + " · " + (c || 0) + (c === 1 ? " call" : " calls") + "</div>";
  return '<div class="card" id="s-spend"><h3>Claude spend</h3><div class="spend">' + cell("Today", s.today_usd, s.today_calls) + cell("7 days", s.week_usd, s.week_calls) +
    cell("This month", s.month_usd, s.month_calls) + cell("All time", s.total_usd, s.total_calls) + "</div>" +
    '<p class="note" style="margin-top:10px">' + (s.since ? Number(s.input_tokens).toLocaleString() + " tokens in, " + Number(s.output_tokens).toLocaleString() + " out, since " + esc(new Date(s.since).toLocaleDateString()) + "." : "No Claude calls yet.") + "</p></div>";
}

function emailsCard(rows) {
  return '<div class="card" id="s-emails"><h3>Recent emails</h3><p class="note">Recent forwarded emails. Gmail confirmation codes show up here.</p>' +
    "<table class='emails'><tr><th>When</th><th>From / subject</th><th>Outcome</th></tr>" + rows.map((r) => {
    let extra = "";
    try { const p = JSON.parse(r.parse_result || "null"); if (p && p.verification) extra = "<br><b>Gmail code: " + esc(p.verification.code || "?") + "</b>" + (p.verification.link ? ' · <a target="_blank" rel="noopener" href="' + esc(p.verification.link) + '">confirm link</a>' : ""); else if (p && p.shipments) extra = "<br>" + p.shipments.map((x) => esc((x.title || "?") + " " + (x.trackingNumber || ""))).join("<br>"); } catch {}
    return "<tr><td>" + esc(new Date(r.received_at).toLocaleString()) + "</td><td>" + esc(r.from_header) + "<br>" + esc(r.subject) + '</td><td>' + esc(r.outcome) + ' <span class="muted">' + esc(r.parse_kind || "") + "</span>" + extra + "</td></tr>";
  }).join("") + "</table></div>";
}

/** Saves one change; the server tries new keys first and answers with why it refused one. */
async function saveSetting(body) {
  await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
  showSettings();
}

function inlineForm(slot, fields, onSave) {
  const el = $('[data-slot="' + slot + '"]'); if (!el) return;
  const before = el.innerHTML;
  el.innerHTML = '<form class="inline">' + fields.map((f) => '<input name="' + f.name + '" placeholder="' + esc(f.placeholder) + '" value="' + esc(f.value || "") + '"' + (f.secret ? ' type="password" autocomplete="off"' : ' autocomplete="off"') + ">").join("") +
    '<div class="btns"><button class="act" type="submit">Save</button><button class="act" type="button" data-cancel>Cancel</button><span class="msg"></span></div></form>';
  const form = el.querySelector("form"), msg = el.querySelector(".msg");
  form.querySelector("input").focus();
  form.querySelector("[data-cancel]").onclick = () => { el.innerHTML = before; wireSettings(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const vals = Object.fromEntries(new FormData(form).entries());
    msg.className = "msg muted"; msg.textContent = "Checking…";
    form.querySelectorAll("button").forEach((b) => b.disabled = true);
    try { await onSave(vals); }
    catch (err) { msg.className = "msg err"; msg.textContent = err.message; form.querySelectorAll("button").forEach((b) => b.disabled = false); }
  };
}

var lastSettings;
// The Gmail script: three steps and the script itself, filled in for this server.
async function toggleGmailPanel(btn) {
  const p = $("#gmail-panel");
  if (!p.hidden) { p.hidden = true; return; }
  p.hidden = false;
  p.innerHTML = '<p class="note">Loading…</p>';
  let script;
  try {
    const r = await fetch("/api/gmail/script", { credentials: "same-origin" });
    if (!r.ok) throw new Error("Couldn’t load the script (" + r.status + ")");
    script = await r.text();
  } catch (e) { p.innerHTML = '<p class="err">' + esc(e.message) + "</p>"; return; }
  p.innerHTML = '<ol class="steps-list">' +
      '<li>Open <a target="_blank" rel="noopener" href="https://script.google.com/home/projects/create">a new Apps Script project</a>, signed in to the Gmail that gets your shipping emails.</li>' +
      "<li>Replace everything in it with the script below.</li>" +
      "<li>Pick <b>setup</b> next to Run, press <b>Run</b>, and allow access.</li>" +
    "</ol>" +
    '<div class="btns"><button class="act" data-copy-script>Copy script</button><span class="msg"></span></div>' +
    '<pre class="script">' + esc(script) + "</pre>" +
    '<p class="note">The script can only send emails in. It stops working if the server password changes; copy it again then.</p>';
  p.querySelector("[data-copy-script]").onclick = async (e) => {
    const msg = p.querySelector(".msg");
    try { await navigator.clipboard.writeText(script); msg.textContent = "Copied"; msg.className = "msg ok"; }
    catch { msg.textContent = "Select the script and copy it"; msg.className = "msg"; }
  };
}

function wireSettings(set) {
  if (set) lastSettings = set;
  set = lastSettings;
  const d = $("#detail");
  d.querySelectorAll("[data-copy]").forEach((b) => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.title = "Copied"; b.style.color = "var(--ok)"; } catch {}
  });
  d.querySelectorAll("[data-edit-value]").forEach((b) => b.onclick = () => {
    const f = b.dataset.editValue, meta = SETUP_FIELDS.find((x) => x[0] === f);
    inlineForm("v-" + f, [{ name: "value", placeholder: meta[2], value: (set.values[f] || {}).value }], (v) => saveSetting({ [f]: v.value }));
  });
  d.querySelectorAll("[data-edit-key]").forEach((b) => b.onclick = () => {
    const svc = b.dataset.editKey, meta = KEY_SERVICES.find((x) => x[0] === svc);
    const fields = meta[3] ? [{ name: "client_id", placeholder: meta[1] + " client ID" }, { name: "client_secret", placeholder: meta[1] + " client secret", secret: true }]
      : [{ name: "key", placeholder: meta[1] + " key", secret: true }];
    inlineForm("k-" + svc, fields, (v) => saveSetting({ [svc]: v }));
  });
  // Remove asks once, in place: the first press turns the button into "Remove?" for a few seconds.
  d.querySelectorAll("[data-remove-key]").forEach((b) => b.onclick = async () => {
    const svc = b.dataset.removeKey;
    if (!b.dataset.armed) {
      b.dataset.armed = "1"; b.textContent = "Remove?";
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "Remove"; } }, 4000);
      return;
    }
    b.disabled = true;
    try { await saveSetting({ [svc]: null }); } catch (e) { b.disabled = false; b.textContent = e.message; }
  });
  const gs = d.querySelector("[data-gmail-script]");
  if (gs) gs.onclick = () => toggleGmailPanel(gs);
}


// ---- Phone navigation: one screen at a time ----
const mq = matchMedia("(max-width: 760px)");
const isPhone = () => mq.matches;
let listScroll = 0;
/** "list" (package list), "detail" (a package, add or edit: has Back) or "tab" (Stats, Emails). */
function setPane(p) {
  document.body.dataset.pane = p;
  document.body.className = "v-" + view;
  $("#back span").textContent = view === "archive" ? "Archive" : "Packages";
}
/** Opening a package on a phone: remember the list position and make the back gesture work. */
function enterDetail() {
  if (isPhone() && document.body.dataset.pane === "list") { listScroll = scrollY; scrollTo(0, 0); }
  setPane("detail");
  if (!isPhone()) $("#detail").scrollTop = 0;
  if (isPhone() && !(history.state && history.state.pane === "detail")) history.pushState({ pane: "detail" }, "");
}
function leaveDetail() {
  editing = false; selected = null; $("#detail").className = "";
  if (view === "list") showDashboard();
  else { setPane("list"); renderList(); $("#detail").innerHTML = '<div class="histdash"></div>'; renderHistory(); }
  if (isPhone()) requestAnimationFrame(() => scrollTo(0, listScroll));
}
/** Back to the list: through history when we pushed an entry, so the stack stays tidy. */
function goBack() {
  if (history.state && history.state.pane === "detail") history.back();
  else leaveDetail();
}
addEventListener("popstate", () => { if (document.body.dataset.pane === "detail") leaveDetail(); });

// ---- Dashboard (detail pane with nothing selected) ----
let dash = null;
const K_ORDER = ["amazon", "fedex", "ups", "usps", "other"]; // stack order bottom-up; keeps purple and blue apart
const K_NAME = { amazon: "Amazon", fedex: "FedEx", ups: "UPS", usps: "USPS", other: "Other" };
let chartTable = false;
const dashOn = () => ((view === "list" && !selected && !editing) || view === "stats") && !!$("#detail .dash");

async function showDashboard() {
  selected = null; editing = false; $("#detail").className = ""; setPane("list"); renderList();
  if (!$("#detail .dash")) $("#detail").innerHTML = '<div class="dash"></div>';
  renderDashboard();
  try { dash = await api("/api/dashboard"); renderDashboard(); } catch {}
}

/** Day offset a package is due (0 = today), counting out-for-delivery and waiting at a pickup point as today. */
function dueIn(s) {
  if (s.status === "out_for_delivery" || s.status === "ready_for_pickup") return 0;
  return daysUntil(s.eta_date);
}

function dashModel() {
  const all = shipments.filter((s) => dir === "all" || s.direction === dir);
  const open = all.filter((s) => s.status !== "delivered");
  const late = open.filter((s) => dueIn(s) !== null && dueIn(s) < 0);
  const byDay = [0, 1, 2, 3, 4, 5, 6].map((k) => open.filter((s) => dueIn(s) === k));
  const today = byDay[0].length, week = byDay.reduce((a, d) => a + d.length, 0);
  return {
    open, late, byDay, today, week,
    later: open.filter((s) => dueIn(s) > 6).length,
    undated: open.filter((s) => dueIn(s) === null).length,
    delivered: all.filter((s) => s.status === "delivered").length,
    review: open.filter((s) => s.status === "exception" || s.needs_review || late.includes(s)),
    ofd: open.filter((s) => s.status === "out_for_delivery").length,
  };
}

/** Date, headline, Amazon notice and the week strip. */
function dashTop(m) {
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  const head = m.today ? plural(m.today, "package") + " arriving today" : m.week ? "Nothing arriving today" : m.open.length ? "Nothing due this week" : "All quiet";
  const lede = [m.week - m.today ? (m.today ? (m.week - m.today) + " more this week" : plural(m.week, "package") + " due this week") : "",
    m.later ? m.later + " later" : "", m.undated ? m.undated + " with no date yet" : "", m.late.length ? m.late.length + " late" : ""].filter(Boolean).join(" · ") ||
    (m.open.length ? "" : "Forward a shipping email or add a tracking number to get started.");
  const chip = (s) => '<button class="pk c-' + esc(s.carrier || "other") + (s.direction === "outbound" ? " outbound" : "") + '" data-open="' + esc(s.id) + '" title="' + esc(s.title + (s.carrier ? " · " + (CARRIER_NAME[s.carrier] || s.carrier) : "")) + '">' + esc(s.title) + "</button>";
  const col = (cls, label, num, list) => '<div class="wday ' + cls + '"><div class="dl"><span>' + esc(label) + "</span><b>" + esc(num) + "</b></div>" +
    (list.length ? list.map(chip).join("") : '<div class="none">—</div>') + "</div>";
  const cols = [];
  if (m.late.length) cols.push(col("late", "Late", String(m.late.length), m.late));
  m.byDay.forEach((list, k) => {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + k);
    cols.push(col(k === 0 ? "today" : "", k === 0 ? "Today" : k === 1 ? "Tomorrow" : d.toLocaleDateString(undefined, { weekday: "short" }), String(d.getDate()), list));
  });
  return '<div class="date">' + esc(new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })) + "</div>" +
    '<h2 class="big">' + esc(head) + "</h2>" + '<p class="lede">' + esc(lede) + "</p>" + amazonNotice() +
    '<div class="weekwrap"><div class="week" style="--cols:' + cols.length + '">' + cols.join("") + "</div></div>";
}

/** Tiles, recent activity and the 12-month chart. */
function dashRest(m) {
  const tile = (ic, n, label, cls) => '<div class="tile ' + (cls || "") + '">' + icon(ic) + "<div><b>" + n + "</b><span>" + esc(label) + "</span></div></div>";
  const recent = dash ? dash.recent : null;
  const feed = recent === null ? '<li class="emptyfeed">Loading…</li>' : recent.length ? recent.map((e) =>
    '<li data-open="' + esc(e.shipment_id) + '"><span class="dot ' + esc(e.carrier || "") + '"></span><div class="what"><div>' + esc(e.description) + "</div><div><small>" +
    esc(e.title) + (e.location ? " · " + esc(place(e.location)) : "") + '</small></div></div><time title="' + esc(new Date(e.timestamp).toLocaleString()) + '">' + esc(ago(e.timestamp)) + "</time></li>").join("")
    : '<li class="emptyfeed">No tracking updates yet.</li>';
  return '<div class="tiles">' + tile("truck", m.week, "Due this week") + tile("pin", m.ofd, "Out for delivery") +
      tile("alert", m.review.length, "Need a look", m.review.length ? "alert" : "") + tile("check", m.delivered, "Delivered, not archived") + "</div>" +
    '<div class="cards">' + reviewCard(m) + '<div class="card"><h3>Recent activity</h3><ul class="feed">' + feed + "</ul></div></div>";
}

/** What "Need a look" counts, one row each, with the reason. */
function reviewCard(m) {
  if (!m.review.length) return "";
  const why = (s) => s.status === "exception" ? (s.status_text || "The carrier reported a problem")
    : m.late.includes(s) ? "Late: was due " + new Date(s.eta_date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
    : s.tracking_number ? "The tracking number was a guess from the email. Check it; saving an edit clears this."
    : "Check the details from the email; saving an edit clears this.";
  return '<div class="card review"><h3>Need a look</h3><ul class="feed">' + m.review.map((s) =>
    '<li data-open="' + esc(s.id) + '"><span class="dot ' + esc(s.carrier || "") + '"></span><div class="what"><div>' + esc(s.title) + "</div><div><small>" + esc(why(s)) + "</small></div></div><span></span></li>").join("") +
    "</ul></div>";
}

function renderDashboard() {
  const box = $("#detail .dash"); if (!box) return;
  const m = dashModel();
  // The phone's Stats tab skips the headline and week strip: those sit above its package list.
  box.innerHTML = view === "stats" ? '<h2 class="big">Stats</h2>' + amazonNotice() + dashRest(m) + '<h3 class="sect">History</h3>' + historyHtml() : dashTop(m) + dashRest(m);
  wireHistory(box);
}

// Shown when the app last reported it can't read Amazon (signed out, or stuck at a bot check).
function amazonNotice() {
  const a = dash && dash.amazon;
  if (!a || a.value === "signed_in") return "";
  const msg = a.value === "challenge" ? "Amazon showed the app a robot check, so Amazon orders aren't updating. Open the app and sign in to Amazon." : "The app is signed out of Amazon, so Amazon orders aren't updating. Open the app and sign in to Amazon.";
  return '<div class="notice">' + icon("alert") + "<span>" + esc(msg) + ' <span class="muted" title="' + esc(new Date(a.updated_at).toLocaleString()) + '">Reported ' + esc(ago(a.updated_at)) + ".</span></span></div>";
}

let hist = null;
const histOn = () => view === "archive" && !selected && !editing && !!$("#detail .histdash");

/**
 * Stacked bars by carrier. buckets: [{ label, long, n: {amazon, fedex, ...}, total }].
 * Only the tallest bar and the last one get a number on top; the rest are in the tooltip/table.
 */
function stackedBars(buckets, ariaLabel, asTable) {
  if (asTable) {
    return '<table class="ctable"><tr><th></th>' + K_ORDER.map((k) => "<th>" + K_NAME[k] + "</th>").join("") + "<th>Total</th></tr>" +
      buckets.map((b) => "<tr><td>" + esc(b.long) + "</td>" + K_ORDER.map((k) => "<td>" + b.n[k] + "</td>").join("") + "<td><b>" + b.total + "</b></td></tr>").join("") + "</table>";
  }
  const max = Math.max(1, ...buckets.map((b) => b.total)) * 1.12;
  const peak = buckets.reduce((a, b) => (b.total > a.total ? b : a), buckets[0]);
  const bars = buckets.map((b, i) => {
    const segs = K_ORDER.filter((k) => b.n[k] > 0);
    const tip = "<b>" + esc(b.long) + " · " + b.total + "</b><br>" + K_ORDER.filter((k) => b.n[k]).map((k) => '<i style="background:var(--k-' + k + ')"></i>' + K_NAME[k] + " " + b.n[k]).join("<br>");
    const showLbl = b.total && (b === peak || i === buckets.length - 1);
    return '<div class="bar" data-tip="' + esc(tip) + '" aria-label="' + esc(b.long + ": " + b.total + " packages") + '">' +
      segs.map((k, j) => '<i class="' + (j === segs.length - 1 ? "top" : "") + '" style="height:' + (b.n[k] / max * 100).toFixed(2) + "%;background:var(--k-" + k + ')"></i>').join("") +
      (showLbl ? '<span class="lbl" style="bottom:calc(' + (b.total / max * 100).toFixed(2) + '% + 4px)">' + b.total + "</span>" : "") + "</div>";
  }).join("");
  return '<div class="bars" role="img" aria-label="' + esc(ariaLabel) + '">' + bars + '</div><div class="months">' + buckets.map((b) => "<span>" + esc(b.label) + "</span>").join("") + "</div>";
}

function bucketize(rows, keys) {
  const map = new Map(keys.map((k) => [k.key, { ...k, n: { amazon: 0, fedex: 0, ups: 0, usps: 0, other: 0 }, total: 0 }]));
  for (const r of rows) {
    const b = map.get(r.bucket); if (!b) continue;
    const k = K_ORDER.includes(r.kind) ? r.kind : "other";
    b.n[k] += r.n; b.total += r.n;
  }
  return [...map.values()];
}
const legendHtml = (sums) => '<div class="legend">' + K_ORDER.map((k) => '<span><i style="background:var(--k-' + k + ')"></i>' + K_NAME[k] + (sums ? " " + Number(sums[k] || 0).toLocaleString() : "") + "</span>").join("") + "</div>";

/** History cards: summary tiles, packages per year, last 12 months, recently delivered, carriers all time. */
function historyHtml() {
  if (!hist) return '<p class="muted">Loading…</p>';
  const t = hist.totals || {};
  const now = new Date();
  // Years: from the first year with a real run of packages (stray early years still show in the table).
  const years = [...new Set(hist.yearly.map((r) => r.bucket))].filter(Boolean).sort();
  const firstBusy = years.find((y) => hist.yearly.filter((r) => r.bucket === y).reduce((a, r) => a + r.n, 0) >= 20) || years[0];
  const yKeys = years.filter((y) => y >= firstBusy).map((y) => ({ key: y, label: "’" + y.slice(2), long: y === String(now.getFullYear()) ? y + " so far" : y }));
  const yearly = bucketize(hist.yearly, yKeys);
  const mKeys = [];
  for (let k = 11; k >= 0; k--) {
    const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
    mKeys.push({ key: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), label: d.toLocaleDateString(undefined, { month: "narrow" }), long: d.toLocaleDateString(undefined, { month: "long", year: "numeric" }) });
  }
  const monthly = bucketize(hist.monthly, mKeys);
  const kinds = Object.fromEntries(hist.kinds.map((r) => [K_ORDER.includes(r.kind) ? r.kind : "other", r.n]));
  const monthSums = Object.fromEntries(K_ORDER.map((k) => [k, monthly.reduce((a, b) => a + b.n[k], 0)]));

  const since = t.since ? new Date(t.since).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : "";
  const pace = t.last_year_to_date ? Math.round((t.this_year / t.last_year_to_date - 1) * 100) : null;
  const busiest = hist.busiest ? new Date(hist.busiest.month + "-01T00:00:00").toLocaleDateString(undefined, { month: "short", year: "numeric" }) : "–";
  const tile = (ic, n, label, sub) => '<div class="tile">' + icon(ic) + "<div><b>" + n + "</b><span>" + esc(label) + (sub ? '<br><small class="muted">' + esc(sub) + "</small>" : "") + "</span></div></div>";

  const totalAll = K_ORDER.reduce((a, k) => a + (kinds[k] || 0), 0) || 1;
  const share = '<div class="share" role="img" aria-label="Packages by carrier, all time">' + K_ORDER.filter((k) => kinds[k]).map((k) =>
    '<i data-tip="' + esc("<b>" + K_NAME[k] + "</b><br>" + Number(kinds[k]).toLocaleString() + " · " + Math.round(kinds[k] / totalAll * 100) + "%") + '" style="flex:' + kinds[k] + ";background:var(--k-" + k + ')"></i>').join("") + "</div>" +
    '<ul class="sharelist">' + K_ORDER.filter((k) => kinds[k]).sort((a, b) => kinds[b] - kinds[a]).map((k) =>
      '<li><i style="background:var(--k-' + k + ')"></i><span>' + K_NAME[k] + "</span><b>" + Number(kinds[k]).toLocaleString() + '</b><small class="muted">' + Math.round(kinds[k] / totalAll * 100) + "%</small></li>").join("") + "</ul>";

  const recent = hist.recent.length ? '<ul class="feed">' + hist.recent.map((r) =>
    '<li data-open="' + esc(r.id) + '"><span class="dot ' + esc(r.carrier || (/^amazon/i.test(r.merchant || "") ? "amazon" : "")) + '"></span><div class="what"><div>' + esc(r.title) + "</div><div><small>" +
    esc(CARRIER_NAME[r.carrier] || r.merchant || "Other") + '</small></div></div><time title="' + esc(new Date(r.delivered_at).toLocaleString()) + '">' + esc(friendlyDay(r.delivered_at)) + "</time></li>").join("") + "</ul>"
    : '<p class="muted">Nothing delivered yet.</p>';

  const tableBtn = '<span class="sp"></span><button data-table>' + (chartTable ? "Show charts" : "Show tables") + "</button>";
  return '<div class="tiles">' +
      tile("calendar", Number(t.this_year || 0).toLocaleString(), "This year", pace !== null ? (pace >= 0 ? "+" : "") + pace + "% vs. this time last year" : "") +
      tile("history", Number(t.last_year || 0).toLocaleString(), "Last year") +
      tile("box", Number(t.total || 0).toLocaleString(), "All time", since ? "since " + since : "") +
      tile("chart", busiest, "Busiest month", hist.busiest ? hist.busiest.n + " packages" : "") + "</div>" +
    '<div class="cards two"><div class="card"><h3>Packages per year' + tableBtn + "</h3>" + legendHtml() + '<div class="chart">' + stackedBars(yearly, "Packages per year", chartTable) + "</div></div>" +
    '<div class="card"><h3>Last 12 months</h3>' + legendHtml(monthSums) + '<div class="chart">' + stackedBars(monthly, "Packages per month, last 12 months", chartTable) + "</div></div>" +
    '<div class="card"><h3>Recently delivered</h3>' + recent + "</div>" +
    '<div class="card"><h3>By carrier, all time</h3>' + share + "</div></div>";
}

/** Archive screen with nothing selected (desktop): history. */
function renderHistory() {
  const box = $("#detail .histdash"); if (!box) return;
  box.innerHTML = '<div class="date">Archive</div><h2 class="big">History</h2>' +
    '<p class="lede">' + (hist ? Number(hist.totals.total || 0).toLocaleString() + " packages tracked. Search the list to find one." : "") + "</p>" + historyHtml();
  wireHistory(box);
}
function wireHistory(box) {
  box.querySelectorAll("[data-open]").forEach((el) => el.onclick = () => showDetail(el.dataset.open));
  box.querySelectorAll("[data-table]").forEach((tb) => tb.onclick = () => { chartTable = !chartTable; view === "stats" ? renderDashboard() : renderHistory(); });
  wireTips(box);
}
async function refreshHistory() {
  try { hist = await api("/api/history"); } catch { return; }
  if (histOn()) renderHistory();
  if (view === "stats" && $("#detail .dash")) renderDashboard();
}

function wireTips(root) {
  const tip = $("#tip");
  root.querySelectorAll("[data-tip]").forEach((el) => {
    el.onmousemove = (e) => {
      tip.innerHTML = el.dataset.tip; tip.style.display = "block";
      const w = tip.offsetWidth, h = tip.offsetHeight;
      let x = e.clientX + 14, y = e.clientY - h - 10;
      if (x + w > innerWidth - 8) x = e.clientX - w - 14;
      if (y < 8) y = e.clientY + 16;
      tip.style.left = x + "px"; tip.style.top = y + "px";
    };
    el.onmouseleave = () => { tip.style.display = "none"; };
  });
}

function seg(el, cb) { el.querySelectorAll("button").forEach((b) => b.onclick = () => { el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); cb(b.dataset.v); }); }
seg($("#dir"), (v) => { dir = v; renderList(); if (dashOn()) renderDashboard(); });
seg($("#view"), (v) => {
  view = v; selected = null; editing = false; $("#detail").className = "";
  if (history.state && history.state.pane === "detail") history.replaceState(null, "");
  if (v === "settings") { setPane("tab"); showSettings(); }
  else if (v === "stats") { setPane("tab"); $("#detail").innerHTML = '<div class="dash"></div>'; load(); refreshHistory(); }
  else if (v === "list") { setPane("list"); $("#detail").innerHTML = '<div class="dash"></div>'; load(); }
  else { setPane("list"); $("#detail").innerHTML = '<div class="histdash"></div>'; renderHistory(); load(); refreshHistory(); }
  scrollTo(0, 0);
});
$("#addBtn").onclick = showAdd;
$("#list").onclick = (e) => { const r = e.target.closest(".row, [data-open]"); if (r) showDetail(r.dataset.id || r.dataset.open); };
$("#back").onclick = goBack;
// Crossing the phone breakpoint (rotating, resizing): Stats only exists on phones.
mq.addEventListener("change", () => {
  if (!isPhone() && view === "stats") return $('#view [data-v="list"]').click();
  renderList();
  if (!isPhone() && view === "list" && !selected && !editing && !$("#detail .dash")) showDashboard();
});
setPane("list");
// The archive search sticks just under the header, whatever height the header ends up.
const setHdr = () => document.documentElement.style.setProperty("--hdr", $("header").offsetHeight + "px");
setHdr(); new ResizeObserver(setHdr).observe($("header"));
// The title goes back to the dashboard; so does Escape when a package (not a form) is open.
$("header h1").style.cursor = "pointer";
$("header h1").onclick = () => { if (view !== "list") $('#view [data-v="list"]').click(); else showDashboard(); };
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && view === "list" && selected && !editing) showDashboard(); });
$("#detail").innerHTML = '<div class="dash"></div>';
load().catch((e) => { $("#list").innerHTML = '<p class="empty err">' + esc(e.message) + "</p>"; });
setInterval(() => { if (view !== "settings") load(); }, 60000);
</script>
</body>
</html>`;
