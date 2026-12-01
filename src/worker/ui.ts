// Interim web UI until the SwiftUI apps exist. One static page, plain JS.
export const PAGE = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inbound</title>
<style>
:root {
  --bg: #f6f5f2; --panel: #ffffff; --ink: #1d1c1a; --muted: #6b6862; --line: #e4e1db;
  --ups: #7a4a1e; --ups-bg: #f5ece2; --fedex: #4d148c; --fedex-bg: #efe7fa;
  --usps: #1f4f9c; --usps-bg: #e6eefb; --out: #2f7d4f; --out-bg: #e5f4ea; --other: #4a4842; --other-bg: #efede8;
  --ok: #2f7d4f; --warn: #b3261e; --accent: #1d1c1a;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #141312; --panel: #1e1d1b; --ink: #f1efea; --muted: #a29e96; --line: #2f2d2a;
    --ups: #d9a877; --ups-bg: #33251a; --fedex: #b99cf0; --fedex-bg: #2a1f40;
    --usps: #8fb4f2; --usps-bg: #18243a; --out: #7fd3a0; --out-bg: #16301f; --other: #c9c5bd; --other-bg: #262422;
    --ok: #6fcf97; --warn: #ff8a80; --accent: #f1efea;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
header { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); z-index: 2; }
header h1 { font-size: 20px; margin: 0; flex: 1; letter-spacing: -0.01em; }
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
#detail { padding: 20px 24px; }
#detail h2 { margin: 0 0 4px; font-size: 24px; }
.muted { color: var(--muted); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
.actions button, .actions a { border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 8px; padding: 6px 10px; font: inherit; text-decoration: none; cursor: pointer; }
.events { list-style: none; padding: 0; margin: 16px 0; border-left: 2px solid var(--line); }
.events li { padding: 6px 0 6px 14px; position: relative; }
.events li::before { content: ""; position: absolute; left: -6px; top: 12px; width: 10px; height: 10px; border-radius: 50%; background: var(--line); }
.events li:first-child::before { background: var(--accent); }
.err { color: var(--warn); }
form.add { display: grid; gap: 8px; max-width: 420px; }
form.add input, form.add select { padding: 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); font: inherit; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
td, th { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.empty { padding: 32px 16px; color: var(--muted); }
@media (max-width: 760px) {
  main { grid-template-columns: 1fr; }
  #list { border-right: 0; }
  #detail { border-top: 1px solid var(--line); padding: 16px; }
}
</style>
</head>
<body>
<header>
  <h1>Inbound</h1>
  <div class="seg" id="dir">
    <button data-v="all" class="on">All</button><button data-v="inbound">In</button><button data-v="outbound">Out</button>
  </div>
  <div class="seg" id="view"><button data-v="list" class="on">Packages</button><button data-v="archive">Archive</button><button data-v="emails">Emails</button></div>
  <button class="primary" id="addBtn">+ Add</button>
</header>
<main>
  <section id="list"></section>
  <section id="detail"><p class="muted">Select a package.</p></section>
</main>
<script>
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let shipments = [], selected = null, dir = "all", view = "list";

async function api(path, opts = {}) {
  // location.origin never carries user:pass, which fetch() rejects in relative URLs.
  const r = await fetch(location.origin + path, { headers: { "content-type": "application/json" }, credentials: "same-origin", ...opts });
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
  if (s.status === "delivered") return "Delivered";
  if (s.status === "out_for_delivery") return "Out for delivery";
  if (s.eta_date) return (s.direction === "outbound" ? "Arrives " : "Delivered by ") + dayName(s.eta_date);
  return "Delivery date unknown";
}

async function load() {
  shipments = await api("/api/shipments" + (view === "archive" ? "?archived=1" : ""));
  renderList();
  if (selected) showDetail(selected);
}

function renderList() {
  const rows = shipments.filter((s) => dir === "all" || s.direction === dir);
  if (!rows.length) { $("#list").innerHTML = view === "archive" ? '<p class="empty">Nothing archived.</p>' : '<p class="empty">No packages yet. Forward a shipping email or add a tracking number.</p>'; return; }
  $("#list").innerHTML = rows.map((s) => {
    const d = daysUntil(s.eta_date);
    const badge = s.status === "delivered" ? "<b>✓</b>" : d === null ? "<b>–</b>" : d <= 0 ? "<b>" + (d === 0 ? "0" : "!") + "</b><small>TODAY</small>" : "<b>" + d + "</b><small>DAY" + (d === 1 ? "" : "S") + "</small>";
    return '<div class="row ' + esc(s.direction) + " c-" + esc(s.carrier || "other") + (s.status === "delivered" ? " delivered" : "") + (s.id === selected ? " sel" : "") + '" data-id="' + esc(s.id) + '">' +
      '<div class="days">' + badge + '</div><div>' +
      '<div class="t"><span class="tt" title="' + esc(s.title) + '">' + esc(s.title) + "</span>" + (s.direction === "outbound" ? '<span class="tag">outgoing</span>' : "") + (s.needs_review ? '<span class="tag">review</span>' : "") + "</div>" +
      '<div class="s">' + esc(statusLine(s)) + "</div>" +
      '<div class="s">' + esc(s.last_location || s.status_text || "No additional information") + "</div>" +
      "</div></div>";
  }).join("");
}

async function showDetail(id) {
  selected = id;
  renderList();
  const s = await api("/api/shipments/" + id);
  const eta = s.eta_date ? (s.eta_date + (s.eta_window ? " · " + s.eta_window : "") + " (" + (s.eta_source || "?") + ")") : "unknown";
  $("#detail").innerHTML =
    "<h2>" + esc(s.title) + "</h2>" +
    '<div class="muted">' + esc([s.merchant, s.direction, s.category].filter(Boolean).join(" · ")) + "</div>" +
    "<p><b>" + esc(statusLine(s)) + "</b><br>" + esc(s.status_text || "") + "</p>" +
    '<div class="actions">' +
      '<button data-act="delivered">Mark delivered</button>' +
      '<button data-act="refresh">Refresh</button>' +
      '<button data-act="edit">Edit</button>' +
      '<button data-act="archive">Archive</button>' +
      (s.carrier_url || s.tracking_number ? '<a target="_blank" rel="noopener" href="' + esc(s.carrier_url || "#") + '">View online</a>' : "") +
    "</div>" +
    "<table>" +
      "<tr><th>Tracking</th><td>" + esc((s.carrier || "?").toUpperCase() + " " + (s.tracking_number || "—")) + "</td></tr>" +
      "<tr><th>ETA</th><td>" + esc(eta) + "</td></tr>" +
      "<tr><th>Last checked</th><td>" + esc(s.last_polled_at ? new Date(s.last_polled_at).toLocaleString() : "never") + (s.last_poll_error ? ' <span class="err">' + esc(s.last_poll_error) + "</span>" : "") + "</td></tr>" +
    "</table>" +
    '<ul class="events">' + (s.events.length ? s.events.map((e) =>
      "<li><b>" + esc(e.description) + "</b><br><span class=\\"muted\\">" + esc(new Date(e.timestamp).toLocaleString()) + (e.location ? " · " + esc(e.location) : "") + (e.source === "email" ? " · from email" : "") + "</span></li>").join("") : "<li class=\\"muted\\">No tracking events yet.</li>") + "</ul>";
  $("#detail").querySelectorAll("[data-act]").forEach((b) => b.onclick = () => act(s, b.dataset.act));
}

async function act(s, a) {
  try {
    if (a === "delivered") await api("/api/shipments/" + s.id + "/delivered", { method: "POST" });
    if (a === "refresh") await api("/api/shipments/" + s.id + "/refresh", { method: "POST" });
    if (a === "archive") { await api("/api/shipments/" + s.id + "/archive", { method: "POST" }); selected = null; $("#detail").innerHTML = '<p class="muted">Archived.</p>'; }
    if (a === "edit") {
      const title = prompt("Name", s.title); if (title === null) return;
      const eta = prompt("Expected delivery (YYYY-MM-DD, blank to clear)", s.eta_date || ""); if (eta === null) return;
      const direction = prompt("Direction (inbound/outbound)", s.direction); if (direction === null) return;
      await api("/api/shipments/" + s.id, { method: "PATCH", body: JSON.stringify({ title, eta_date: eta || null, direction, needs_review: 0 }) });
    }
  } catch (e) { alert(e.message); }
  await load();
}

function showAdd() {
  selected = null; renderList();
  $("#detail").innerHTML = "<h2>Add a package</h2>" +
    '<form class="add" id="addForm">' +
    '<input name="tracking_number" placeholder="Tracking number" autocomplete="off">' +
    '<input name="title" placeholder="Name (e.g. Drill bits)">' +
    '<select name="direction"><option value="inbound">Coming to me</option><option value="outbound">Sent by me</option></select>' +
    '<select name="category"><option value="">Category (optional)</option><option>return</option><option>sale</option><option>gift</option><option>warranty</option><option>personal</option><option>other</option></select>' +
    '<button class="primary">Add</button><p class="err" id="addErr"></p></form>' +
    '<h2>Import from Deliveries</h2><p class="muted">Choose a .deliveries export. Archived packages are stored as history and only looked up when you open one; re-importing the same file skips packages already here.</p>' +
    '<input type="file" id="importFile" accept=".deliveries,application/json"><p id="importMsg"></p>';
  $("#addForm").onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target)); if (!body.category) delete body.category;
    try { const r = await api("/api/shipments", { method: "POST", body: JSON.stringify(body) }); selected = r.shipment.id; await load(); }
    catch (err) { $("#addErr").textContent = err.message; }
  };
  $("#importFile").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $("#importMsg").textContent = "Importing…";
    try {
      const r = await api("/api/import", { method: "POST", body: await f.text() });
      $("#importMsg").textContent = "Imported " + r.imported + " of " + r.total + " (" + r.skipped + " already here, " + r.archived + " archived, " + r.polling + " still tracking).";
      await load();
    } catch (err) { $("#importMsg").innerHTML = '<span class="err">' + esc(err.message) + "</span>"; }
  };
}

async function showEmails() {
  const rows = await api("/api/emails");
  $("#list").innerHTML = '<p class="empty">Recent forwarded emails. Gmail confirmation codes show up here.</p>';
  $("#detail").innerHTML = "<h2>Emails</h2><table><tr><th>When</th><th>From / subject</th><th>Outcome</th></tr>" + rows.map((r) => {
    let extra = "";
    try { const p = JSON.parse(r.parse_result || "null"); if (p && p.verification) extra = "<br><b>Gmail code: " + esc(p.verification.code || "?") + "</b>" + (p.verification.link ? ' · <a target="_blank" rel="noopener" href="' + esc(p.verification.link) + '">confirm link</a>' : ""); else if (p && p.shipments) extra = "<br>" + p.shipments.map((x) => esc((x.title || "?") + " " + (x.trackingNumber || ""))).join("<br>"); } catch {}
    return "<tr><td>" + esc(new Date(r.received_at).toLocaleString()) + "</td><td>" + esc(r.from_header) + "<br>" + esc(r.subject) + "</td><td>" + esc(r.outcome) + " <span class=\\"muted\\">" + esc(r.parse_kind || "") + "</span>" + extra + "</td></tr>";
  }).join("") + "</table>";
}

function seg(el, cb) { el.querySelectorAll("button").forEach((b) => b.onclick = () => { el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); cb(b.dataset.v); }); }
seg($("#dir"), (v) => { dir = v; renderList(); });
seg($("#view"), (v) => { view = v; selected = null; if (v === "emails") showEmails(); else { $("#detail").innerHTML = '<p class="muted">Select a package.</p>'; load(); } });
$("#addBtn").onclick = showAdd;
$("#list").onclick = (e) => { const r = e.target.closest(".row"); if (r) showDetail(r.dataset.id); };
load().catch((e) => { $("#list").innerHTML = '<p class="empty err">' + esc(e.message) + "</p>"; });
setInterval(() => { if (view !== "emails") load(); }, 60000);
</script>
</body>
</html>`;
