import { expect, test } from "bun:test";
import { LocalAnalysis, localCards } from "../src/core/local";
import { defaultSettings, load } from "../src/core/store";
import { createGramfrEngine } from "../src/local/gramfr";
import { findingType, visibleFindings } from "../src/core/ignored-findings";

const worker = new URL("../dist/margin/gramfr-worker.mjs", import.meta.url);
const wasm = Bun.file(new URL("../dist/margin/gramfr_bg.wasm", import.meta.url));

test.skipIf(!await wasm.exists())("Gramfr worker checks French prose and keeps Obsidian offsets", async () => {
  const local = new LocalAnalysis(
    async () => { throw new Error("Manual French does not need detection"); },
    async language => {
      expect(language).toBe("fr");
      return createGramfrEngine(new Worker(worker, { type: "module" }), await wasm.arrayBuffer());
    },
  );
  try {
    const text = "📝 Ils crurent avoir été trompés et volé.\n\n`Elle était venu.`";
    const first = await local.analyze(text, { ...defaultSettings, override: "fr" });
    expect(first.unavailable).toBe(false);
    expect(first.regions).toHaveLength(1);
    expect(first.regions[0].coverage).toBe("gramfr");
    const correction = localCards(first, "test", {}).find(card => card.quote === "volé");
    expect(correction?.language).toBe("fr");
    expect(correction?.correction?.replacement).toBe("volés");
    expect(correction?.anchor.from).toBe(text.indexOf("volé"));
    const updated = await local.analyze(text.replace("volé", "volés"), { ...defaultSettings, override: "fr" });
    expect(updated.regions[0].findings.some(finding => finding.quote === "volé")).toBe(false);

    const withApostrophes = "Camille n'est pas d'accord et son mari l'aide. Je le prends tout les jours.";
    const proofread = await local.analyze(withApostrophes, { ...defaultSettings, override: "fr" });
    const cards = localCards(proofread, "apostrophes", {});
    const apostrophe = cards.find(card => card.ruleId === "apostrophe_typographique")!;
    const ignored = load(JSON.parse(JSON.stringify({ ignoredFindingTypes: [findingType(apostrophe)] })));
    const visible = visibleFindings(cards, ignored.ignoredFindingTypes);
    expect(cards.filter(card => card.ruleId === apostrophe.ruleId)).toHaveLength(3);
    expect(visible.map(card => card.quote)).toEqual(["tout"]);
    expect(visibleFindings(cards, [])).toBe(cards);
  } finally {
    await local.dispose();
  }
}, 20_000);
