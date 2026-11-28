import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import cases from "../tests/fixtures/editorial/workshop.json";
import legacySystem from "../src/prompts/legacy-system.md";
import legacyReview from "../src/prompts/review.md";
import { prepareReview, validateReview, type ReviewOptions } from "../src/core/review";
import { defaultSettings } from "../src/core/store";
import { passIds, type PassId } from "../src/core/passes";
import { prepareWorkshop } from "../src/core/workshop";
import { LocalAnalysis, attachCoverage, type LocalOptions } from "../src/core/local";
import { detect } from "../src/local/detector";
import { createEngine } from "../src/local/harper";
import { openAI } from "../src/providers/openai";

type Sample = {
  id: string;
  pass: string;
  language: string;
  text: string;
  selection?: string;
  genre?: string;
  audience?: string;
  purpose?: string;
  expected: string;
};
const live = process.argv.includes("--live");
const key = process.env.OPENAI_API_KEY;
if (live && !key) throw new Error("Set OPENAI_API_KEY to run the live comparison.");
const model = process.env.MARGIN_MODEL ?? defaultSettings.model;
const samples: Sample[] = process.env.MARGIN_EDITORIAL_CASES
  ? await Bun.file(process.env.MARGIN_EDITORIAL_CASES).json() : cases;
const output = process.env.MARGIN_EDITORIAL_OUTPUT ?? "dist/workshop-benchmark.json";
const local = new LocalAnalysis(async () => detect, async language => {
  // Both variants use the same local coverage as the historical baseline.
  if (language === "fr") throw new Error("French local coverage is disabled for this comparison.");
  return createEngine();
});
const rows: unknown[] = [];

try {
  for (const sample of samples) {
    const selection = sample.selection ?? sample.text;
    const from = sample.text.indexOf(selection);
    if ((!passIds.some(id => id === sample.pass)) || !selection || from < 0 ||
      (sample.language !== "en" && sample.language !== "fr")) throw new Error("Invalid sample " + sample.id);
    const language = sample.language;
    const range = { from, to: from + selection.length };
    const writingContext = {
      genre: sample.genre ?? "", audience: sample.audience ?? "", purpose: sample.purpose ?? "",
      includeSurrounding: true,
    };
    const localOptions: LocalOptions = { ...defaultSettings, override: language };
    const options: ReviewOptions = { ...defaultSettings, model, language, writingContext };
    const coverage = await local.analyze(sample.text, localOptions);
    const legacy = prepareReview(sample.text, options, range);
    attachCoverage(legacy, coverage);
    const workshop = await prepareWorkshop(sample.text, options, "selection", range, coverage, defaultSettings.dialect);
    const focused = workshop.tasks[sample.pass as PassId]?.prepared;
    if (!focused) throw new Error("Ineligible pass for sample " + sample.id);
    for (const [variant, prepared] of [["balanced-0.5.1", legacy], [sample.pass, focused]] as const) {
      let request: unknown;
      let raw: unknown;
      const analyze = openAI(async (body, secret) => {
        request = JSON.parse(body);
        if (!live) return { status: 200, body: { status: "completed", output: [
          { type: "message", content: [{ type: "output_text", text: '{"observations":[]}' }] },
        ] } };
        const response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(90_000),
        });
        raw = await response.json();
        return { status: response.status, body: raw };
      }, legacySystem + "\n\n" + legacyReview);
      const row = { id: sample.id, variant, expected: sample.expected };
      let usage, latencyMs;
      try {
        const response = await analyze(prepared, key ?? "");
        usage = response.usage;
        latencyMs = response.latencyMs;
        const validated = live ? validateReview(response.result, prepared) : undefined;
        rows.push({
          ...row, request, raw, usage, latencyMs,
          cards: validated?.findings, rejected: validated?.rejected,
        });
      } catch (error) {
        rows.push({ ...row, request, raw, usage, latencyMs, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
} finally {
  await local.dispose();
}
await mkdir(dirname(output), { recursive: true });
await Bun.write(output, JSON.stringify({ live, model, rows }, null, 2));
console.log(`${rows.length} ${live ? "live" : "dry-run"} cases written to ${output}.`);
