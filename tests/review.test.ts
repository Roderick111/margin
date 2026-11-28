import { expect, test } from "bun:test";
import { prepareReview, digest, reanchor, validateReview, type Observation } from "../src/core/review";
import { recordReview, requestReview } from "../src/core/session";
import { defaultSettings, latestReview, load } from "../src/core/store";

const source = "These results suggests a different interpretation.";
const observation: Observation = {
  blockId: "p1",
  quote: "suggests",
  contextPrefix: null,
  contextSuffix: null,
  category: "error",
  intervention: "required",
  certainty: "high",
  observation: "Check whether the verb agrees with its plural subject.",
  hint: "Identify the subject first.",
  explanation: null,
  ruleId: null,
  correction: { original: "suggests", replacement: "suggest" },
  pattern: "Subject–verb agreement",
};

test("sends only bounded target prose and clips context to a selection", () => {
  const note = [
    "---", "private: FRONTMATTER", "---", "# Heading", "",
    "Only these results suggests a change beside `INLINE` and $FORMULA$.", "",
    "> QUOTATION", "", "```text", "FENCED", "```", "",
    "%% Hidden COMMENT", "MULTILINE %%", "", "$$", "DISPLAY", "$$", "",
    "Review this ![[EMBED|alias]] [LINK](https://hidden.example) https://bare.example.",
  ].join("\n");
  const all = JSON.stringify(prepareReview(note, defaultSettings).input);
  for (const hidden of ["FRONTMATTER", "INLINE", "FORMULA", "QUOTATION", "FENCED",
    "COMMENT", "MULTILINE", "DISPLAY", "EMBED", "LINK", "hidden.example", "bare.example"]) {
    expect(all).not.toContain(hidden);
  }

  const from = note.indexOf("these results");
  const selection = { from, to: from + "these results suggests".length };
  const prepared = prepareReview(note, { ...defaultSettings, writingContext: { genre: "", audience: "", purpose: "", includeSurrounding: true } }, selection);
  expect(prepared.input.blocks).toMatchObject([
    { id: "p1", text: "these results suggests", before: "Only", after: "a change beside and\n\nReview this", language: "unknown", localCoverage: "none", findings: [] },
  ]);
  expect(() => validateReview({ observations: [{ ...observation, quote: "Only" }] }, prepared)).toThrow();
  expect(() => prepareReview("word ".repeat(1501), defaultSettings)).toThrow(/shorter section/);
});

test("drops bad feedback while keeping independently valid observations", () => {
  const prepared = prepareReview(source, defaultSettings);
  const raw = { observations: [
    { ...observation, blockId: "p2" }, observation, { ...observation, ruleId: "unknown" },
    { ...observation, quote: "invented" }, { ...observation, certainty: "uncertain" },
  ] };
  const result = validateReview(raw, prepared);
  expect(result.rejected).toBe(4);
  expect(result.findings[0].anchor.from).toBe(source.indexOf("suggests"));
});

test("requires exact context to disambiguate a repeated phrase", () => {
  const raw = "First suggests. Second suggests.";
  const prepared = prepareReview(raw, defaultSettings);
  expect(() => validateReview({ observations: [observation] }, prepared)).toThrow();
  const result = validateReview({ observations: [{ ...observation, contextPrefix: "Second " }] }, prepared);
  expect(result.findings[0].anchor.from).toBe(raw.lastIndexOf("suggests"));
});

test("re-anchors matching prose after an insertion and refuses changed or ambiguous prose", () => {
  const review = validateReview({ observations: [observation] }, prepareReview(source, defaultSettings));
  const anchor = review.findings[0].anchor;
  const changed = "New paragraph.\n\n" + source;
  const from = changed.indexOf("suggests");
  expect(reanchor(changed, anchor, false)).toEqual({ from, to: from + 8 });
  expect(reanchor("These results suggest a different interpretation.", anchor, false)).toBeNull();
  expect(reanchor(source + "\n\n" + source, anchor, false)).toBeNull();
});

test("an unchanged review survives reload with no provider call and retains its state", async () => {
  const prepared = prepareReview(source, defaultSettings);
  const signal = new AbortController().signal;
  const snapshot = await digest(source);
  let calls = 0;
  const provider = async () => {
    calls++;
    return { result: { observations: [observation] } };
  };
  const data = load();
  const result = await requestReview(data, prepared, "v1", provider, signal);
  recordReview(data, "note.md", snapshot, "note", result, false);
  latestReview(data, "note.md")!.cards[0].state = "dismissed";
  const restored = load(JSON.parse(JSON.stringify(data)));
  const cached = await requestReview(restored, prepared, "v1", provider, signal);
  recordReview(restored, "note.md", snapshot, "note", cached, false);
  expect(calls).toBe(1);
  expect(latestReview(restored, "note.md")?.cards[0].state).toBe("dismissed");
  await requestReview(restored, prepared, "v1", provider, signal, true);
  expect(calls).toBe(2);
});

test("zero findings cache cleanly and partial responses only persist as visible feedback", async () => {
  const prepared = prepareReview(source, defaultSettings);
  const signal = new AbortController().signal;
  const data = load();
  const partial = await requestReview(data, prepared, "v1", async () => ({
    result: { observations: [{ ...observation, quote: "invented" }, observation] },
  }), signal);
  expect(data.cache[partial.key]).toBeUndefined();
  const empty = await requestReview(data, prepared, "v1", async () => ({
    result: { observations: [] },
  }), signal);
  expect(data.cache[empty.key]).toEqual({ observations: [] });
});

test("aborted requests cannot write cache or replace stored reviews", async () => {
  const data = load();
  const prepared = prepareReview(source, defaultSettings);
  const controller = new AbortController();
  let started!: () => void;
  const starting = new Promise<void>(resolve => { started = resolve; });
  let finish!: (result: { result: unknown }) => void;
  const pending = requestReview(data, prepared, "v1", () => new Promise(resolve => {
    finish = resolve;
    started();
  }), controller.signal);
  await starting;
  controller.abort();
  finish({ result: { observations: [observation] } });
  await expect(pending).rejects.toThrow();
  expect(Object.keys(data.cache)).toHaveLength(0);
});

test("feedback from an edited snapshot is recorded as outdated", async () => {
  const data = load();
  const prepared = prepareReview(source, defaultSettings);
  const result = await requestReview(data, prepared, "v1", async () => ({
    result: { observations: [observation] },
  }), new AbortController().signal);
  recordReview(data, "note.md", await digest(source), "note", result, true);
  expect(latestReview(data, "note.md")?.cards[0].state).toBe("outdated");
});

test("recovers a quote after nearby edits when its surviving context identifies one match", () => {
  const anchor = validateReview({ observations: [observation] }, prepareReview(source, defaultSettings)).findings[0].anchor;
  const changed = "Those results suggests a different interpretation.";
  const from = changed.indexOf("suggests");
  expect(reanchor(changed, anchor, false)).toEqual({ from, to: from + anchor.quote.length });
  expect(reanchor(changed + "\n\n" + changed, anchor, false)).toBeNull();
});

test("increased caps still preserve distinct feedback categories at the overall limit", () => {
  const mechanical = Array.from({ length: 11 }, (_, i) => "mechanic" + String(i).padStart(2, "0"));
  const lexical = Array.from({ length: 6 }, (_, i) => "lexical" + i);
  const prepared = prepareReview([...mechanical, ...lexical, "vague", "repetitive"].join(" "), defaultSettings);
  expect(prepared.input.lens).toBe("balanced");
  expect(prepared.input.budget).toBe(12);
  expect(prepared.input.ceilings).toEqual({
    coveredMechanical: 5, uncoveredMechanical: 10, lexical: 6, clarity: 6, style: 3,
  });
  const entry = (category: Observation["category"], quote: string) => ({
    ...observation, category, quote, correction: null,
  });
  const reply = validateReview({ observations: [
    ...mechanical.map(quote => entry("error", quote)),
    ...lexical.map(quote => entry("usage", quote)),
    entry("clarity", "vague"),
    entry("style", "repetitive"),
  ] }, prepared);
  expect(reply.findings).toHaveLength(12);
  expect(reply.rejected).toBe(0);
  expect(new Set(reply.findings.map(item => item.category))).toEqual(new Set(["error", "usage", "clarity", "style"]));
});

test("medium and long reviews use the higher editorial and proofreading caps", () => {
  for (const [words, total, mechanics, proofreading] of [[100, 21, 15, 60], [501, 30, 20, 90]]) {
    const text = "word ".repeat(words);
    const balanced = prepareReview(text, defaultSettings);
    expect(balanced.input.budget).toBe(total);
    expect(balanced.input.ceilings.uncoveredMechanical).toBe(mechanics);
    const proofread = prepareReview(text, { ...defaultSettings, lens: "proofreading" });
    expect(proofread.input.budget).toBe(proofreading);
    expect(proofread.input.ceilings.coveredMechanical).toBe(proofreading);
  }
});

test("offline highlights default on and respect opt-outs saved after the migration", () => {
  expect(load().settings.localHighlights).toBe(true);
  expect(load({ settings: { ...defaultSettings, localHighlights: false, localHighlightsConfigured: false } })
    .settings.localHighlights).toBe(true);
  expect(load({ settings: { ...defaultSettings, localHighlights: false, localHighlightsConfigured: true } })
    .settings.localHighlights).toBe(false);
});

test("selection context is opt-in, paragraph-aware, bounded, and cannot be anchored", () => {
  const source = "The first paragraph sets expectations.\n\nTarget paragraph discusses access.\n\nFollowing prose names a constraint.";
  const text = "Target paragraph discusses access.";
  const from = source.indexOf(text);
  const selected = { from, to: from + text.length };
  const without = prepareReview(source, defaultSettings, selected);
  expect(without.input.blocks[0]).toMatchObject({ before: "", after: "" });
  const writingContext = { genre: "Design scenario", audience: "Colleagues", purpose: "Show access friction", includeSurrounding: true };
  const withContext = prepareReview(source, { ...defaultSettings, writingContext, contextWords: 12 }, selected);
  expect(withContext.input.blocks[0]).toMatchObject({
    text, before: "The first paragraph sets expectations.", after: "Following prose names a constraint.",
  });
  expect(withContext.input.writingContext).toEqual({
    genre: "Design scenario", audience: "Colleagues", purpose: "Show access friction",
  });
  expect(prepareReview(source, { ...defaultSettings, writingContext, contextWords: 4 }, selected).input.blocks[0])
    .toMatchObject({ before: "", after: "" });
  expect(() => validateReview({ observations: [{ ...observation, quote: "Following prose" }] }, withContext)).toThrow();
});

test("lenses filter feedback and paragraph observations can retain three resources", async () => {
  const text = "The team transferred control to the volunteers while keeping approval rights.";
  const options = { ...defaultSettings, lens: "expression" as const };
  const prepared = prepareReview(text, options);
  const resource = { expression: "delegate", distinction: "Confer a task while retaining accountability.", example: null };
  const raw = { observations: [
    { ...observation, quote: "team", correction: null },
    { ...observation, category: "usage", scope: "paragraph", quote: text, correction: null, resources: Array(4).fill(resource) },
  ] };
  const findings = validateReview(raw, prepared).findings;
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ category: "usage", scope: "paragraph", quote: text });
  expect(findings[0].resources).toHaveLength(3);
  expect(validateReview(raw, prepareReview(text, { ...options, lens: "critical" })).findings).toHaveLength(0);
  expect(validateReview(raw, prepareReview(text, { ...options, lens: "proofreading" })).findings[0].category).toBe("error");

  const data = load();
  const signal = new AbortController().signal;
  const provider = async () => ({ result: { observations: [] } });
  const first = await requestReview(data, prepared, "v4", provider, signal);
  const second = await requestReview(data, prepareReview(text, defaultSettings), "v4", provider, signal);
  expect(first.key).not.toBe(second.key);
  const contextual = prepareReview(text, {
    ...options, writingContext: { genre: "", audience: "", purpose: "Clarify accountability", includeSurrounding: false },
  });
  expect((await requestReview(data, contextual, "v4", provider, signal)).key).not.toBe(first.key);
});
