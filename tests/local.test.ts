import { expect, test } from "bun:test";
import { languageRouter, type Detector } from "../src/core/language";
import { attachCoverage, LocalAnalysis, localCards, type LocalGrammarEngine } from "../src/core/local";
import { diagnosticSpan, scalarOffsets } from "../src/core/offsets";
import { prepareReview, validateReview } from "../src/core/review";
import { defaultSettings } from "../src/core/store";

const en = "The results indicates a significant difference between the two mechanisms under study.";
const fr = "Camille souhaite conserver son indépendance malgré ses difficultés de mémoire et demande de l'aide à son mari.";
const es = "El método compara los resultados obtenidos en condiciones experimentales diferentes.";
const detect: Detector = text => {
  const lang = text.includes("Camille") ? "fr" : text.includes("El método") ? "es" : text.includes("mechanisms") ? "en" : "";
  return lang ? [{ lang, accuracy: .96 }, { lang: "de", accuracy: .04 }] : [];
};

test("routes substantial paragraphs independently and abstains on weak evidence", () => {
  const decisions = languageRouter(detect)([fr, en, es].join("\n\n"), [fr, en, es, "Introduction"]);
  expect(decisions.map(d => d.language)).toEqual(["fr", "en", "other", "fr"]);
  const ambiguous = languageRouter(() => [{ lang: "en", accuracy: .72 }, { lang: "fr", accuracy: .56 }])(en, [en]);
  expect(ambiguous[0].language).toBe("unknown");
});

test("one English engine, no French or mixed lint, explicit successful coverage and cache reuse", async () => {
  const calls: string[] = [];
  const fake: LocalGrammarEngine = {
    id: "harper",
    supportedLanguages: ["en"],
    initialize: async () => {},
    dispose: async () => {},
    async analyze(region) {
      calls.push(region.text);
      const from = region.text.indexOf("indicates");
      return from < 0 ? [] : [{
        from, to: from + 9, quote: "indicates", ruleId: "test-agreement",
        kind: "agreement", message: "Check agreement", replacement: "indicate",
      }];
    },
  };
  const local = new LocalAnalysis(async () => detect, async () => fake);
  const note = [fr, en, es, "The mechanisms under study explain a difference. " + fr, "```\n" + en + "\n```"].join("\n\n");
  const result = await local.analyze(note, defaultSettings);
  expect(calls).toEqual([en]);
  expect(result.regions.map(region => region.coverage)).toEqual([null, "harper", null, null]);
  const prepared = prepareReview(note, defaultSettings);
  attachCoverage(prepared, result);
  expect(prepared.input.blocks[0].language).toBe("fr");
  expect(prepared.input.blocks[0].localCoverage).toBe("none");
  expect(prepared.input.blocks[1].findings[0].quote).toBe("indicates");
  const observation = {
    blockId: "p2", quote: "indicates", contextPrefix: null, contextSuffix: null,
    category: "error", intervention: "recommended", certainty: "high", observation: "Check agreement",
    hint: null, explanation: null, ruleId: null, correction: null, pattern: null,
  };
  const feedback = validateReview({ observations: [
    { ...observation, localReference: { id: "p2-l1", relationship: "duplicate" } },
    { ...observation, category: "clarity", localReference: null },
  ] }, prepared);
  expect(feedback.findings.map(item => item.category)).toEqual(["clarity"]);
  const cards = localCards(result, "test", {});
  expect(cards).toHaveLength(1);
  expect(note.slice(cards[0].anchor.from, cards[0].anchor.to)).toBe("indicates");
  await local.analyze(note, defaultSettings);
  expect(calls).toEqual([en]);
  const manual = await local.analyze(note, { ...defaultSettings, override: "fr" });
  expect(manual.regions.every(region => !region.coverage && region.decision.source === "manual")).toBe(true);
  await local.dispose();
});

test("missing engine leaves English review uncovered, and a cancelled run does not start linting", async () => {
  const local = new LocalAnalysis(async () => detect, async () => { throw new Error("Unavailable"); });
  expect((await local.analyze(en, defaultSettings, () => true)).regions).toEqual([]);
  const result = await local.analyze(en, defaultSettings);
  expect(result.unavailable).toBe(true);
  const prepared = prepareReview(en, defaultSettings);
  attachCoverage(prepared, result);
  expect(prepared.input.blocks[0]).toMatchObject({ language: "en", localCoverage: "none", findings: [] });
  await local.dispose();
});

test("Harper UTF-16 and scalar offsets map to exact quotes after emojis and accents", () => {
  const text = "📝 Le café’s *example* indicates";
  const scalars = [...text];
  const index = scalars.indexOf("i", scalars.indexOf("*", scalars.indexOf("*") + 1));
  const quote = "indicates";
  const offsets = scalarOffsets(text);
  expect(diagnosticSpan(text, offsets, index, index + quote.length, quote))
    .toEqual({ from: text.indexOf(quote), to: text.length });
  expect(diagnosticSpan(text, offsets, text.indexOf(quote), text.length, quote))
    .toEqual({ from: text.indexOf(quote), to: text.length });
  expect(diagnosticSpan(text, offsets, index + 1, index + quote.length, quote)).toBeNull();
});

test("a late worker response does not publish stale diagnostics", async () => {
  let obsolete = false;
  let finish!: () => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const local = new LocalAnalysis(async () => detect, async () => ({
    id: "harper",
    supportedLanguages: ["en"],
    initialize: async () => {},
    dispose: async () => {},
    analyze: async () => {
      start();
      await new Promise<void>(resolve => { finish = resolve; });
      return [];
    },
  }));
  const pending = local.analyze(en, defaultSettings, () => obsolete);
  await started;
  obsolete = true;
  finish();
  expect((await pending).regions).toEqual([]);
  await local.dispose();
});
