import { expect, test } from "bun:test";
import { LocalAnalysis } from "../src/core/local";
import { defaultSettings } from "../src/core/store";
import { detect } from "../src/local/detector";
import { createEngine } from "../src/local/harper";

test("installed TinyLD and Harper route mixed prose, preserve UTF-16 anchors, and avoid the prefix false positive", async () => {
  const english = "She go to the store every morning because her younger brother needs fresh bread for breakfast.";
  const emoji = "The 📝 results indicates there are several misspeled words in the original report.";
  const french = "Camille souhaite conserver son indépendance malgré ses difficultés de mémoire et demande de l’aide à son mari.";
  const local = new LocalAnalysis(async () => detect, async () => createEngine());
  try {
    const result = await local.analyze([french, english, emoji].join("\n\n"), defaultSettings);
    const [fr, en, unicode] = result.regions;
    expect(fr.decision.language).toBe("fr");
    expect(fr.coverage).toBeNull();
    expect(en.coverage).toBe("harper");
    expect(en.findings.some(finding => finding.quote === "go" && finding.replacement === "goes")).toBe(true);
    const spelling = unicode.findings.find(finding => finding.quote === "misspeled");
    expect(spelling?.from).toBe(emoji.indexOf("misspeled"));

    const phrase = "The results indicates a significant difference between the two mechanisms under study.";
    const manual = await local.analyze(phrase, { ...defaultSettings, override: "en" });
    expect(manual.regions[0].coverage).toBe("harper");
    expect(manual.regions[0].findings.some(finding => finding.quote === "under study")).toBe(false);
  } finally {
    await local.dispose();
  }
}, 20_000);
