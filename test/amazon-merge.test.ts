// One Amazon order, two rows: the "Ordered" email's and the "Shipped" email's. Reading each one's
// Amazon page finds the same carrier number, and the two become one package.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import { d1 } from "./helpers/d1.ts";
import { prepare } from "../src/worker/settings.ts";
import { applyClientUpdate, createShipment, getShipment, OWNER } from "../src/worker/db.ts";
import { parseClientUpdate } from "../src/worker/client-update.ts";
import type { Env } from "../src/worker/env.ts";

const { db } = d1();
const env = { DB: db, APP_PASSWORD: "owner-test-password", TIMEZONE: "America/New_York" } as unknown as Env;
before(() => prepare(env));

const NUMBER = "9200190111222333444557"; // made up, valid check digit
const ORDER = "111-0000000-0000001";
const read = (b: Record<string, unknown>) => {
  const p = parseClientUpdate({ source: "amazon", events: [], ...b });
  if ("errors" in p) throw new Error(p.errors.join("; "));
  return p.update;
};

test("merging the Shipped email's row into the Ordered one keeps the item's name", async () => {
  const ordered = await createShipment(db, OWNER, { title: "Amazon.com", merchant: "Amazon.com", orderNumber: ORDER, createdVia: "email" });
  const shipped = await createShipment(db, OWNER, {
    title: "Industrial & Scientific", merchant: "Amazon", orderNumber: ORDER, createdVia: "email",
    carrierUrl: `https://www.amazon.com/progress-tracker/package?orderId=${ORDER}&shipmentId=AbCdEfGhI&packageIndex=0`,
  });
  const items = [{ name: "Test Filament 1.75mm, 1kg | Black, Tough", quantity: 1 }];

  // The order page: the number and what's in the box.
  await applyClientUpdate(db, ordered, read({ tracking_number: NUMBER, carrier: "usps", items }));
  assert.equal((await getShipment(db, OWNER, ordered.id))!.title, "Test Filament 1.75mm");

  // The shipment's own page: the same number, so it folds into the row already tracking it.
  const note = await applyClientUpdate(db, (await getShipment(db, OWNER, shipped.id))!, read({ tracking_number: NUMBER, carrier: "usps", status: "in_transit" }));
  assert.equal(note.merged, ordered.id);
  const kept = (await getShipment(db, OWNER, ordered.id))!;
  assert.equal(kept.title, "Test Filament 1.75mm");
  assert.equal(await getShipment(db, OWNER, shipped.id), null);
});

test("a name typed by hand still wins a merge", async () => {
  const order = "111-0000000-0000002";
  const n = "9200190111222333444564";
  const keep = await createShipment(db, OWNER, { title: "Carrier row", carrier: "usps", trackingNumber: n, createdVia: "email" });
  await db.prepare("UPDATE shipments SET items = ? WHERE id = ?").bind(JSON.stringify([{ name: "Widget", quantity: 1 }]), keep.id).run();
  const dup = await createShipment(db, OWNER, {
    title: "My printer stuff", merchant: "Amazon", orderNumber: order, createdVia: "email",
    carrierUrl: `https://www.amazon.com/progress-tracker/package?orderId=${order}&shipmentId=XyZ&packageIndex=0`,
  });
  await db.prepare("UPDATE shipments SET title_locked = 1 WHERE id = ?").bind(dup.id).run();
  await applyClientUpdate(db, (await getShipment(db, OWNER, dup.id))!, read({ tracking_number: n, carrier: "usps" }));
  assert.equal((await getShipment(db, OWNER, keep.id))!.title, "My printer stuff");
});
