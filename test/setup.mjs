// Loads files the Worker bundle imports without import attributes (.sql migrations as text,
// .json as data), so tests can import the Worker's modules directly, as wrangler bundles them.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  load(url, context, next) {
    if (url.endsWith(".sql")) {
      return { format: "module", source: `export default ${JSON.stringify(readFileSync(fileURLToPath(url), "utf8"))};`, shortCircuit: true };
    }
    if (url.endsWith(".json") && !context.importAttributes?.type) {
      return { format: "module", source: `export default ${readFileSync(fileURLToPath(url), "utf8")};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
