import { Hono } from "hono";
import { basicAuth } from "hono/basic-auth";
import { detectCarriers, normalizeTrackingNumber, type CarrierId } from "../carriers/index.ts";
import { passesChecksum } from "../carriers/checksum.ts";
import {
  createShipment,
  deleteShipment,
  findByTracking,
  getEvents,
  getSourceEmail,
  dashboardStats,
  getShipment,
  insertImported,
  listShipments,
  recentEmails,
  updateShipment,
  type EditableField,
} from "./db.ts";
import { SeventeenTrackError, seventeenTrackFrom } from "../carriers/seventeentrack.ts";
import { analyzeEmail, ingestEmail, parseRawEmail } from "./email.ts";
import type { Env } from "./env.ts";
import { parseDeliveriesExport } from "../ingest/deliveries-import.ts";
import { lookupImportedOnce, pollDue, pollOne } from "./poll.ts";
import { PAGE } from "./ui.ts";

const CARRIERS: CarrierId[] = ["ups", "fedex", "usps"];

export const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.text("ok"));

// Everything else needs the app password (any username).
app.use("*", async (c, next) => {
  if (!c.env.APP_PASSWORD) return c.text("APP_PASSWORD is not configured", 503);
  return basicAuth({
    verifyUser: (_user, pass) => pass === c.env.APP_PASSWORD,
    realm: "Inbound",
  })(c, next);
});

app.get("/", (c) => c.html(PAGE));

app.get("/api/shipments", async (c) => {
  return c.json(await listShipments(c.env.DB, { archived: c.req.query("archived") === "1" }));
});

app.get("/api/shipments/:id", async (c) => {
  let s = await getShipment(c.env.DB, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  // Imported history is looked up once, when first opened, never on a schedule.
  if (await lookupImportedOnce(c.env.DB, c.env, s)) s = (await getShipment(c.env.DB, s.id))!;
  return c.json({ ...s, events: await getEvents(c.env.DB, s.id), source_email: await getSourceEmail(c.env.DB, s.source_email_id) });
});

// Live carrier hint for the add form: candidates by number shape, and which one
// (if any) the check digit confirms.
app.get("/api/detect", (c) => {
  const number = normalizeTrackingNumber(c.req.query("n") ?? "");
  const carriers = number ? detectCarriers(number) : [];
  const verified = carriers.find((k) => passesChecksum(k, number)) ?? null;
  return c.json({ number, carriers, verified });
});

app.post("/api/shipments", async (c) => {
  const body = await c.req.json<Record<string, string | undefined>>();
  const number = body.tracking_number ? normalizeTrackingNumber(body.tracking_number) : undefined;
  let carrier = body.carrier as CarrierId | undefined;
  if (carrier && !CARRIERS.includes(carrier)) return c.json({ error: "unknown carrier" }, 400);
  if (number && !carrier) {
    const candidates = detectCarriers(number);
    carrier = candidates.find((k) => passesChecksum(k, number)) ?? candidates[0];
  }
  if (number) {
    const existing = await findByTracking(c.env.DB, number);
    if (existing) return c.json({ error: "already tracked", shipment: existing }, 409);
  }
  if (!number && !body.title) return c.json({ error: "tracking_number or title required" }, 400);

  const s = await createShipment(c.env.DB, {
    title: body.title?.trim() || number || "Package",
    carrier: carrier ?? null,
    trackingNumber: number ?? null,
    direction: body.direction === "outbound" ? "outbound" : "inbound",
    category: (body.category as never) ?? null,
    merchant: body.merchant ?? null,
    counterparty: body.counterparty ?? null,
    etaDate: body.eta_date ?? null,
    etaSource: body.eta_date ? "manual" : null,
    createdVia: "app",
  });
  const poll = s.carrier && s.tracking_number ? await pollOne(c.env.DB, c.env, s) : undefined;
  return c.json({ shipment: await getShipment(c.env.DB, s.id), poll }, 201);
});

app.patch("/api/shipments/:id", async (c) => {
  const patch = await c.req.json<Partial<Record<EditableField, string | number | null>>>();
  if (patch.tracking_number) patch.tracking_number = normalizeTrackingNumber(String(patch.tracking_number));
  if (patch.eta_date !== undefined) patch.eta_source = patch.eta_date ? "manual" : null;
  const s = await updateShipment(c.env.DB, c.req.param("id"), patch);
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

// Body: a Junecloud Deliveries export (.deliveries). Re-importing the same file is safe.
app.post("/api/import", async (c) => {
  let report;
  try {
    report = parseDeliveriesExport(JSON.parse(await c.req.text()));
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "invalid file" }, 400);
  }
  const rows = report.rows;
  const summary = {
    total: rows.length,
    left_out: report.skipped,
    archived: rows.filter((r) => r.archived).length,
    delivered: rows.filter((r) => r.status === "delivered").length,
  };
  if (c.req.query("dry_run") === "1") return c.json({ ...summary, dry_run: true, rows: rows.slice(0, 50) });
  const { inserted, polling } = await insertImported(c.env.DB, rows);
  return c.json({ ...summary, imported: inserted, skipped: rows.length - inserted, polling });
});

app.post("/api/shipments/:id/delivered", async (c) => {
  const s = await updateShipment(c.env.DB, c.req.param("id"), {
    status: "delivered",
    status_text: "Marked delivered",
    delivered_at: new Date().toISOString(),
    next_poll_at: null,
    // Marking it by hand means it's done: straight to the Archive tab.
    archived_at: new Date().toISOString(),
  });
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

app.post("/api/shipments/:id/archive", async (c) => {
  const s = await updateShipment(c.env.DB, c.req.param("id"), { archived_at: new Date().toISOString(), next_poll_at: null });
  return s ? c.json(s) : c.json({ error: "not found" }, 404);
});

app.post("/api/shipments/:id/refresh", async (c) => {
  const s = await getShipment(c.env.DB, c.req.param("id"));
  if (!s) return c.json({ error: "not found" }, 404);
  return c.json(await pollOne(c.env.DB, c.env, s));
});

app.delete("/api/shipments/:id", async (c) => {
  await deleteShipment(c.env.DB, c.req.param("id"));
  return c.body(null, 204);
});

app.post("/api/poll", async (c) => c.json(await pollDue(c.env.DB, c.env)));

app.get("/api/dashboard", async (c) => c.json(await dashboardStats(c.env.DB)));
app.get("/api/emails", async (c) => c.json(await recentEmails(c.env.DB)));

/** Remaining 17TRACK credits (each fallback registration spends one). */
app.get("/api/17track/quota", async (c) => {
  const agg = seventeenTrackFrom(c.env);
  if (!agg) return c.json({ error: "SEVENTEEN_TRACK_KEY is not configured" }, 503);
  try {
    return c.json(await agg.quota());
  } catch (err) {
    const code = err instanceof SeventeenTrackError ? err.code : undefined;
    return c.json({ error: err instanceof Error ? err.message : String(err), code }, 502);
  }
});

/** Replays a raw .eml (RFC 822) through the ingest pipeline, skipping the sender check. */
app.post("/api/ingest", async (c) => {
  const raw = await c.req.text();
  if (!raw.trim()) return c.json({ error: "send the raw email as the request body" }, 400);
  const email = await parseRawEmail(raw, "replay@local", c.env.INGEST_ADDRESS ?? "replay@local");
  const dryRun = c.req.query("dry_run") === "1";
  if (dryRun) return c.json(await analyzeEmail(c.env, email));
  return c.json(await ingestEmail(c.env, email, { skipSenderCheck: true }));
});
