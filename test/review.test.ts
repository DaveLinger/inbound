import assert from "node:assert/strict";
import { test } from "node:test";
import { needsReview } from "../src/worker/email.ts";

test("only a guessed tracking number asks for review, not a missing one", () => {
  assert.equal(needsReview({ confidence: "low" }), false); // e.g. Amazon "Shipped" with no number
  assert.equal(needsReview({ confidence: "low", trackingNumber: "1ZCF88J90351794276" }), true);
  assert.equal(needsReview({ confidence: "medium", trackingNumber: "1ZCF88J90351794276" }), false);
  assert.equal(needsReview({ confidence: "high", trackingNumber: "1ZCF88J90351794276" }), false);
});
