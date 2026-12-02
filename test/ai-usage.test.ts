import assert from "node:assert/strict";
import { test } from "node:test";
import { usageCost } from "../src/ingest/llm.ts";

const usage = (input: number, output: number, read = 0, write = 0) =>
  ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write }) as never;

test("Haiku 5.5 cost: $0.10 in, $0.50 out per million", () => {
  const u = usageCost("claude-haiku-5-5", usage(10_000, 600));
  assert.equal(u.inputTokens, 10_000);
  assert.equal(u.outputTokens, 600);
  assert.ok(Math.abs(u.costUsd - (10_000 * 0.1 + 600 * 0.5) / 1e6) < 1e-12);
});

test("cache reads cost a tenth, writes a quarter more", () => {
  const u = usageCost("claude-haiku-5-5", usage(0, 0, 10_000, 10_000));
  assert.ok(Math.abs(u.costUsd - (10_000 * 0.1 * 0.1 + 10_000 * 0.1 * 1.25) / 1e6) < 1e-12);
});

test("prompts past 100K tokens use the long-context rates", () => {
  const u = usageCost("claude-haiku-5-5", usage(200_000, 1_000));
  assert.ok(Math.abs(u.costUsd - (200_000 * 0.5 + 1_000 * 2.5) / 1e6) < 1e-12);
});
