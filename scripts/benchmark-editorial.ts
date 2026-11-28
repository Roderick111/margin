import { mkdir } from "node:fs/promises";
import cases from "../tests/fixtures/editorial/cases.json";
import { prepareReview, reviewSchema, validateReview, type Prepared } from "../src/core/review";
import { proseRegions, type Span } from "../src/core/markdown";
import { attachCoverage, LocalAnalysis } from "../src/core/local";
import { defaultSettings } from "../src/core/store";
import { detect } from "../src/local/detector";
import { createEngine } from "../src/local/harper";
import { openAI } from "../src/providers/openai";

const live = process.argv.includes("--live");
const key = process.env.OPENAI_API_KEY;
if (live && !key) throw new Error("Set OPENAI_API_KEY to run the live benchmark.");
const model = process.env.MARGIN_MODEL ?? defaultSettings.model;
const batch = process.env.MARGIN_EDITORIAL_CASES
  ? await Bun.file(process.env.MARGIN_EDITORIAL_CASES).json() as typeof cases : cases;
const output = process.env.MARGIN_EDITORIAL_OUTPUT ?? "dist/editorial-benchmark.json";

async function prompt(directory: string, suffix = "") {
  const [system, review] = await Promise.all(["system", "review"].map(file =>
    Bun.file(directory + "/" + file + suffix + ".md").text()));
  return system + "\n\n" + review;
}

function legacyContext(input: Prepared, source: string, selection: Span, expanded: boolean) {
  const regions = proseRegions(source);
  if (!expanded) input.targets.forEach((target, index) => {
    const i = regions.findIndex(region => region.from === target.basis.from && region.to === target.basis.to);
    const previous = regions[i - 1], next = regions[i + 1];
    input.input.blocks[index].before = (source.slice(target.basis.from, target.from).trim() ||
      (previous?.to <= selection.from ? previous.text : "")).slice(-240);
    input.input.blocks[index].after = (source.slice(target.to, target.basis.to).trim() ||
      (next?.from >= selection.to ? next.text : "")).slice(0, 240);
  });
  const words = input.targets.reduce((total, region) =>
    total + (region.text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  input.input.budget = words < 100 ? 6 : words <= 500 ? 10 : 16;
  input.input.ceilings = words < 100
    ? { coveredMechanical: 2, uncoveredMechanical: 4, lexical: 4, clarity: 4, style: 2 }
    : words <= 500
      ? { coveredMechanical: 4, uncoveredMechanical: 10, lexical: 6, clarity: 6, style: 4 }
      : { coveredMechanical: 6, uncoveredMechanical: 12, lexical: 8, clarity: 8, style: 6 };
}

const baseline = await prompt("tests/fixtures/editorial", "-0.4.2");
const revised = await Bun.file("src/prompts/legacy-system.md").text() + "\n\n" + await Bun.file("src/prompts/review.md").text();
const local = new LocalAnalysis(async () => detect, async () => createEngine());
const rows: unknown[] = [];
try {
  for (const sample of batch) {
    const from = sample.text.indexOf(sample.selection);
    if (from < 0 || !sample.selection) throw new Error("Invalid selection for " + sample.id);
    const selection = { from, to: from + sample.selection.length };
    const coverage = await local.analyze(sample.text, defaultSettings);
    for (const variant of ["A", "B", "C"] as const) {
      const prepared = prepareReview(sample.text, {
        ...defaultSettings, model,
        writingContext: variant === "C" ? {
          genre: sample.genre, audience: sample.audience, purpose: sample.purpose, includeSurrounding: true,
        } : undefined,
      }, selection);
      // Keep the historical context and caps constant for A and B. C adds document context.
      legacyContext(prepared, sample.text, selection, variant === "C");
      attachCoverage(prepared, coverage);
      const row = { id: sample.id, variant, expected: sample.expected };
      let request: unknown;
      let raw: unknown;
      const analyze = openAI(async (body, secret) => {
        const payload = JSON.parse(body);
        if (variant === "A") {
          const { lens, writingContext, ...legacy } = prepared.input;
          payload.input = JSON.stringify({ ...legacy, lenses: ["language", "expression"] });
          const schema = structuredClone(reviewSchema) as {
            properties?: { observations?: { items?: { properties?: Record<string, unknown>; required?: string[] } } };
          };
          const observation = schema.properties?.observations?.items;
          if (observation && !Array.isArray(observation)) {
            delete observation.properties?.scope;
            delete observation.properties?.resources;
            observation.required = observation.required?.filter(field => field !== "scope" && field !== "resources");
          }
          payload.text.format.schema = schema;
          payload.max_output_tokens = 320 + prepared.input.budget * 320 + (payload.reasoning ? 4096 : 0);
        }
        request = payload;
        if (!live) return { status: 200, body: { status: "completed", output: [
          { type: "message", content: [{ type: "output_text", text: '{"observations":[]}' }] },
        ] } };
        const response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(90_000),
        });
        raw = await response.json();
        return { status: response.status, body: raw };
      }, variant === "A" ? baseline : revised);
      try {
        const response = await analyze(prepared, key ?? "");
        rows.push({ ...row, request, raw, result: live ? validateReview(response.result, prepared) : undefined });
      } catch (error) {
        rows.push({ ...row, request, raw, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
} finally {
  await local.dispose();
}

await mkdir(new URL(".", Bun.pathToFileURL(output)), { recursive: true });
await Bun.write(output, JSON.stringify({ live, model, rows }, null, 2));
console.log(`${rows.length} ${live ? "live" : "dry-run"} cases written to ${output}.`);
