import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE } from "../src/worker/ui.ts";

// The page script lives inside a template literal, where "\s" or "\n" silently lose their
// backslash. Parse it so an escaping slip fails here instead of blanking the live page.
test("page script parses", () => {
  const js = PAGE.match(/<script>([\s\S]*)<\/script>/)?.[1];
  assert.ok(js);
  assert.doesNotThrow(() => new Function(js));
  assert.match(js, /replace\(\/\^\\s\*\(fwd\?\|fw\)/);
});
