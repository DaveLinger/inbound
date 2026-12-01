// Print the text Inbound sees in an email, around regex matches.
//   node src/cli/peek-email.ts message.eml "track" "deliver"
import { readFile } from "node:fs/promises";
import PostalMime from "postal-mime";
import { bodyText } from "../ingest/parse.ts";
const [file, ...pats] = process.argv.slice(2);
const m = await PostalMime.parse(await readFile(file!));
const t = bodyText({ text: m.text ?? "", html: m.html ?? "" } as any);
console.log(`== ${file} from=${m.from?.address} len=${t.length}`);
for (const p of pats) {
  const re = new RegExp(p, "gi"); let k = 0, r;
  while ((r = re.exec(t)) && k++ < 4) console.log(`[${p}] …${t.slice(Math.max(0, r.index - 150), r.index + 200).replace(/\s+/g, " ")}…`);
}
