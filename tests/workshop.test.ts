import { expect, test } from "bun:test";
import { detect } from "../src/local/detector";
import { LocalAnalysis } from "../src/core/local";
import { passIds, passes } from "../src/core/passes";
import { placeAnchors, reanchor, requestInput, validateReview, type Card } from "../src/core/review";
import { recordReview, requestReview } from "../src/core/session";
import { defaultSettings, load } from "../src/core/store";
import { passOrigin, passReviews, pendingPlan, prepareWorkshop, ReviewRateLimit, runPassQueue, type PassInput } from "../src/core/workshop";
import { openAI } from "../src/providers/openai";
import { EditorState } from "@codemirror/state";
import { mapReviewedSelection, selectionTarget } from "../src/obsidian/review-selection";
import { findingType, visibleFindings } from "../src/core/ignored-findings";

const signal = () => new AbortController().signal;
const en = "These results suggests that the two measurements are different. We repeated the tests under the same conditions.";
const fr = "La chercheuse présente les résultats de son enquête et explique comment elle a recueilli les données.";
const correction = {
  techniqueId: "agreement", relatedAnchors: null, blockId: "p1", quote: "suggests",
  contextPrefix: null, contextSuffix: null, category: "error", intervention: "required", certainty: "high",
  observation: "The plural subject requires a plural verb form.", hint: null, explanation: null, ruleId: null,
  correction: { original: "suggests", replacement: "suggest" }, pattern: null,
};
const context = { genre: "Study report", audience: "Researchers", purpose: "Explain the result", register: "formal", includeSurrounding: true };

test("eight focused passes share the contract and send only the requested prompt and data", async () => {
  const workshop = await prepareWorkshop(en + "\n\n" + fr, { ...defaultSettings, writingContext: context }, "note", undefined, undefined, "British");
  expect(Object.keys(workshop.tasks).sort()).toEqual([...passIds].sort());
  let requests = 0;
  const provider = openAI(async body => {
    requests++;
    const payload = JSON.parse(body);
    const input = JSON.parse(payload.input);
    expect(payload.instructions).toContain(passes.agency.prompt.trim());
    expect(payload.instructions).not.toContain(passes.lexical.prompt.trim());
    expect(payload.text.format.schema.properties.observations.items.required).toContain("techniqueId");
    expect(input.passId).toBe("agency");
    expect(input.lens).toBeUndefined();
    expect(input.englishDialect).toBeUndefined();
    expect(input.writingContext.register).toBe("formal");
    expect(input.blocks[0].localCoverage).toBeUndefined();
    expect(input.blocks[0].findings).toBeUndefined();
    return { status: 200, body: { status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text: '{"observations":[]}' }] },
    ] } };
  });
  const data = load();
  const { prepared } = workshop.tasks.agency!;
  expect(requests).toBe(0);
  await requestReview(data, prepared, "", input => provider(input, ""), signal());
  await requestReview(data, prepared, "", input => provider(input, ""), signal());
  expect(requests).toBe(1);
});

test("ineligible scopes make no tasks, and balanced-era data stays legacy", async () => {
  const source = "# Heading\n\nA single sentence with some text.";
  await expect(prepareWorkshop(source, defaultSettings, "selection", { from: 0, to: 0 }, undefined, "American")).rejects.toThrow(/select/i);
  const workshop = await prepareWorkshop(source, defaultSettings, "note", undefined, undefined, "American");
  expect(workshop.tasks.structure).toBeUndefined();
  expect(workshop.tasks.flow).toBeUndefined();
  const input = requestInput(workshop.tasks.grammar!.prepared);
  expect(input.blocks[0]).toMatchObject({ kind: "heading", unit: 1 });
  const data = load({ documents: { "note.md": { latest: "old", reviews: {
    old: { id: "old", lens: "balanced", scope: "note", snapshot: "", cards: [], rejected: 0 },
  } } } });
  expect(passReviews(data, "note.md", workshop, source)).toEqual({});
  expect(data.documents["note.md"].reviews.old.lens).toBe("balanced");
});

test("exact Harper coverage changes grammar budget and routing without leaking into editorial input", async () => {
  const english = en + " Our team was looking for a link between what people remember and where they were when they heard the news.";
  const source = fr + "\n\n" + english;
  const local = new LocalAnalysis(async () => detect, async () => ({
    id: "harper", supportedLanguages: ["en"], initialize: async () => {}, dispose: async () => {},
    analyze: async region => [{
      quote: "suggests", from: region.text.indexOf("suggests"), to: region.text.indexOf("suggests") + "suggests".length,
      ruleId: "mock-agreement", kind: "agreement", message: "Agreement", replacement: "suggest",
    }],
  }));
  try {
    const coverage = await local.analyze(source, defaultSettings);
    const from = source.indexOf(english);
    const workshop = await prepareWorkshop(source, defaultSettings, "selection", { from, to: source.length }, coverage, "American");
    const grammar = workshop.tasks.grammar!;
    expect(workshop.languages).toEqual(["en"]);
    expect(grammar.prepared.input.budget).toBe(2);
    const localInput = requestInput(grammar.prepared);
    expect(localInput.blocks[0]).toMatchObject({
      localCoverage: "harper", findings: [{ id: "p1-l1", quote: "suggests", kind: "agreement" }],
    });
    expect(validateReview({ observations: [correction] }, grammar.prepared).findings).toEqual([]);
    const disagreement = { ...correction, localReference: { id: "p1-l1", relationship: "disagreement" } };
    expect(validateReview({ observations: [disagreement] }, grammar.prepared).findings).toHaveLength(1);
    const french = await prepareWorkshop(source, defaultSettings, "selection", { from: 0, to: fr.length }, coverage, "American");
    expect(french.languages).toEqual(["fr"]);
    expect(french.covered).toBe(0);
    expect(french.tasks.grammar!.prepared.input.budget).toBe(6);
    const unavailable = { ...coverage, regions: coverage.regions.map(region => ({ ...region, coverage: null, findings: [] })) };
    const fallback = await prepareWorkshop(source, defaultSettings, "selection", { from, to: source.length }, unavailable, "American");
    expect(fallback.tasks.grammar!.key).not.toBe(grammar.key);
    expect(fallback.tasks.grammar!.prepared.input.budget).toBe(6);
    expect(fallback.tasks.agency!.key).toBe(workshop.tasks.agency!.key);
  } finally { await local.dispose(); }
});

test("related evidence maps literal UTF-16 offsets and invalid evidence makes a review partial", async () => {
  const source = "😶 Camille dit qu’elle est prête. Elle précise le calendrier.\n\nL’évaluation est ensuite reportée.";
  const workshop = await prepareWorkshop(source, defaultSettings, "note", undefined, undefined, "American");
  const flow = workshop.tasks.flow!.prepared;
  const first = {
    ...correction, techniqueId: "reference", quote: "Elle", contextPrefix: "prête. ",
    category: "clarity", correction: null,
    relatedAnchors: [
      { blockId: "p2", quote: "L’évaluation", contextPrefix: null, contextSuffix: null },
      { blockId: "p2", quote: "L'évaluation", contextPrefix: null, contextSuffix: null },
    ],
  };
  const distinct = { ...first, techniqueId: "logical_connection", observation: "Delay changes the relationship between the two events.", relatedAnchors: null };
  const result = validateReview({ observations: [first, distinct, distinct, { ...first, techniqueId: "agreement" }] }, flow);
  expect(result.rejected).toBe(2);
  expect(result.findings).toHaveLength(2);
  expect(result.findings[0].anchor.from).toBe(source.indexOf("Elle"));
  const [evidence] = result.findings[0].evidence!;
  expect(source.slice(evidence.from, evidence.to)).toBe("L’évaluation");
  expect(reanchor("A preface.\n\n" + source, evidence, false)?.from).toBe(evidence.from + "A preface.\n\n".length);
  expect(() => validateReview({ observations: [correction] }, flow)).toThrow(/validate/);
  const grammar = workshop.tasks.grammar!.prepared;
  const noop = { ...correction, quote: "prête", correction: { original: "prête", replacement: "prête" } };
  expect(() => validateReview({ observations: [noop] }, grammar)).toThrow(/validate/);
});

test("cached empty passes survive reload; independently validated findings survive a partial run", async () => {
  const workshop = await prepareWorkshop(en, defaultSettings, "note", undefined, undefined, "American");
  const data = load();
  const grammar = workshop.tasks.grammar!;
  const lexical = workshop.tasks.lexical!;
  const partial = await requestReview(data, grammar.prepared, "", async () => ({
    result: { observations: [correction, { ...correction, quote: "invented phrase" }] },
  }), signal());
  recordReview(data, "note.md", workshop.scope.snapshot, "note", partial, false, passOrigin(workshop.scope, grammar, defaultSettings.model, partial.rejected));
  const empty = await requestReview(data, lexical.prepared, "", async () => ({ result: { observations: [] } }), signal());
  recordReview(data, "note.md", workshop.scope.snapshot, "note", empty, false, passOrigin(workshop.scope, lexical, defaultSettings.model, 0));
  const restored = load(JSON.parse(JSON.stringify(data)));
  const matches = passReviews(restored, "note.md", workshop, en);
  expect(matches.grammar?.review.origin?.status).toBe("partial");
  expect(matches.grammar?.review.cards).toHaveLength(1);
  expect(restored.cache[grammar.key]).toBeUndefined();
  expect(matches.lexical?.review.origin?.status).toBe("complete");
  expect(matches.lexical?.review.cards).toEqual([]);
  const otherPath = pendingPlan(restored, workshop.tasks, {});
  expect(otherPath.calls).toBe(otherPath.tasks.length - 1);
  expect(pendingPlan(restored, workshop.tasks, matches).tasks.map(task => task.id)).not.toContain("lexical");
});

test("grammar accepts exact whitespace and a fresh request repositions related marks in repeated blocks", async () => {
  const source = "One sentence. The test  starts.\n\nOne sentence. The test  starts.";
  const original = await prepareWorkshop(source, defaultSettings, "note", undefined, undefined, "American");
  const whitespace = {
    ...correction, techniqueId: "typography", quote: "  ", contextPrefix: "The test", contextSuffix: "starts.",
    correction: { original: "  ", replacement: " " },
    relatedAnchors: [{ blockId: "p2", quote: "starts", contextPrefix: null, contextSuffix: null }],
  };
  const { findings } = validateReview({ observations: [whitespace] }, original.tasks.grammar!.prepared);
  const card: Card = { ...findings[0], id: "whitespace", state: "open", snapshotId: original.scope.snapshot };
  const excluded = "---\nprivate: a longer heading\n---\n\n";
  const shifted = await prepareWorkshop(excluded + source, defaultSettings, "note", undefined, undefined, "American");
  expect(shifted.tasks.grammar!.key).toBe(original.tasks.grammar!.key);
  const moved = placeAnchors(card, shifted.tasks.grammar!.prepared, shifted.scope.snapshot);
  expect(moved.anchor.from).toBe(card.anchor.from + excluded.length);
  expect(moved.evidence?.[0].from).toBe(card.evidence![0].from + excluded.length);
  expect(moved.snapshotId).toBe(shifted.scope.snapshot);
});

test("deselecting keeps the reviewed pass, and edits track its range while making the result stale", async () => {
  const source = "Opening notes.\n\n" + en + "\n\nClosing notes.";
  const from = source.indexOf(en);
  const pinned = { from, to: from + en.length, id: "reviewed-selection" };
  const live = selectionTarget(pinned, pinned)!;
  const workshop = await prepareWorkshop(source, defaultSettings, "selection", live.range, undefined, "American", live.id);
  const task = workshop.tasks.grammar!;
  const data = load();
  const result = await requestReview(data, task.prepared, "", async () => ({ result: { observations: [correction] } }), signal());
  recordReview(data, "note.md", workshop.scope.snapshot, "selection", result, false, passOrigin(workshop.scope, task, defaultSettings.model, 0));
  const saved = selectionTarget({ from: 0, to: 0 }, pinned)!;
  expect(saved.retained).toBe(true);
  const deselected = await prepareWorkshop(source, defaultSettings, "selection", saved.range, undefined, "American", saved.id);
  expect(passReviews(data, "note.md", deselected, source).grammar?.fresh).toBe(true);
  expect(passReviews(data, "note.md", deselected, source).grammar?.review.cards).toHaveLength(1);
  const draftSelection = selectionTarget({ from: 0, to: 13 }, pinned)!;
  expect(draftSelection.id).toBeUndefined();
  const other = await prepareWorkshop(source, defaultSettings, "selection", draftSelection.range, undefined, "American");
  expect(passReviews(data, "note.md", other, source).grammar).toBeUndefined();

  const state = EditorState.create({ doc: source });
  const prefix = state.update({ changes: { from: 0, insert: "Header.\n\n" } });
  const mapped = mapReviewedSelection(pinned, prefix.changes);
  const shifted = await prepareWorkshop(prefix.newDoc.toString(), defaultSettings, "selection", mapped, undefined, "American", mapped.id);
  expect(passReviews(data, "note.md", shifted, prefix.newDoc.toString()).grammar?.fresh).toBe(true);
  const edited = prefix.state.update({ changes: { from: mapped.from, to: mapped.from + "These".length, insert: "Those two" } });
  const editedPin = mapReviewedSelection(mapped, edited.changes);
  const changed = await prepareWorkshop(edited.newDoc.toString(), defaultSettings, "selection", editedPin, undefined, "American", editedPin.id);
  expect(passReviews(data, "note.md", changed, edited.newDoc.toString()).grammar?.fresh).toBe(false);
});

test("ignoring typographic apostrophes hides AI replacements of straight apostrophes and keeps other typography", () => {
  const anchor = { from: 0, to: 2, quote: "l'", basis: "l'aide", relativeFrom: 0, uniqueBasis: true };
  const apostrophe: Card = {
    ...correction, id: "apostrophe", state: "open", source: "llm", anchor,
    category: "error", intervention: "required", certainty: "high",
    techniqueId: "typography", quote: "l'", correction: { original: "l'", replacement: "l’" },
  };
  const punctuation = { ...apostrophe, id: "punctuation", correction: { original: " ?", replacement: " ?" } };
  const elision = { ...apostrophe, id: "elision", correction: { original: "le homme", replacement: "l’homme" } };
  const ignored = [findingType(apostrophe)!];
  expect(visibleFindings([apostrophe, punctuation, elision], ignored)).toEqual([punctuation, elision]);
});

test("freshness follows actual sent context and never borrows an identical selection's lifecycle", async () => {
  const prefix = "A nearby paragraph provides the example.\n\n";
  const suffix = "\n\nThe follow-up clarifies what we measured.";
  const source = prefix + en + suffix;
  const options = { ...defaultSettings, writingContext: context };
  const range = { from: prefix.length, to: prefix.length + en.length };
  const old = await prepareWorkshop(source, options, "selection", range, undefined, "American");
  const flow = old.tasks.flow!;
  const data = load();
  const result = await requestReview(data, flow.prepared, "", async () => ({ result: { observations: [] } }), signal());
  recordReview(data, "note.md", old.scope.snapshot, "selection", result, false, passOrigin(old.scope, flow, defaultSettings.model, 0));
  const insertion = "A distant paragraph outside the context window.\n\n";
  const shifted = { from: range.from + insertion.length, to: range.to + insertion.length };
  const distant = await prepareWorkshop(insertion + source, options, "selection", shifted, undefined, "American");
  expect(passReviews(data, "note.md", distant, insertion + source).flow?.fresh).toBe(true);
  const changed = source.replace("follow-up clarifies", "next paragraph clarifies");
  const nearby = await prepareWorkshop(changed, options, "selection", range, undefined, "American");
  expect(passReviews(data, "note.md", nearby, changed).flow?.fresh).toBe(false);
  const duplicate = source + "\n\n" + en;
  const repeated = await prepareWorkshop(duplicate, options, "selection", { from: duplicate.lastIndexOf(en), to: duplicate.length }, undefined, "American");
  expect(passReviews(data, "note.md", repeated, duplicate).flow).toBeUndefined();
});

test("queue keeps order and existing success, pauses network after rate limit and stops on cancellation", async () => {
  const workshop = await prepareWorkshop(en, defaultSettings, "note", undefined, undefined, "American");
  const tasks = (["grammar", "lexical", "agency", "flow"] as const).map(id => workshop.tasks[id] as PassInput);
  const ran: string[] = [];
  const failed: string[] = [];
  await runPassQueue(tasks, signal(), async task => {
    ran.push(task.id);
    if (task.id === "lexical") throw new ReviewRateLimit("Slow down");
  }, task => failed.push(task.id), task => task.id === "flow");
  expect(ran).toEqual(["grammar", "lexical", "flow"]);
  expect(failed).toEqual(["lexical", "agency"]);
  const controller = new AbortController();
  const sent: string[] = [];
  await runPassQueue(tasks, controller.signal, async task => {
    sent.push(task.id);
    controller.abort();
    throw new Error("aborted");
  }, () => { throw new Error("Cancelled tasks should never fail a row."); });
  expect(sent).toEqual(["grammar"]);
});
