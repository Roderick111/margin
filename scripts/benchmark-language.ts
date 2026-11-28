import { detectAll } from "tinyld";
import { proseRegions } from "../src/core/markdown";
import { languageRouter, type Language } from "../src/core/language";

const cases = process.argv.slice(2);
if (!cases.length) throw new Error("Pass labeled inputs as en:path.md, fr:path.md, or other:path.md.");
const route = languageRouter(detectAll);
const totals = { correct: 0, abstained: 0, wrong: 0, falseEnglish: 0 };
const started = performance.now();
for (const entry of cases) {
  const split = entry.indexOf(":");
  const expected = entry.slice(0, split) as Language;
  if (!["en", "fr", "other"].includes(expected)) throw new Error("Each input needs an en, fr, or other label.");
  const text = await Bun.file(entry.slice(split + 1)).text();
  const prose = proseRegions(text).map(region => region.text);
  const decisions = route(prose.join("\n\n"), prose);
  for (const { language, source } of decisions) {
    if (source === "inherited") continue;
    if (language === expected) totals.correct++;
    else if (language === "unknown") totals.abstained++;
    else totals.wrong++;
    if (language === "en" && expected !== "en") totals.falseEnglish++;
  }
}
console.log({ ...totals, milliseconds: Math.round(performance.now() - started) });
