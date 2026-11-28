import type { Card } from "./review";

export type FindingType = { key: string; label: string };

export function findingType(card: Card): FindingType | undefined {
  const correction = card.correction;
  const apostropheRule = card.ruleId === "apostrophe_typographique" && card.engineId === "gramfr";
  const apostropheCorrection = correction && correction.original.includes("'") &&
    correction.original.replaceAll("'", "’") === correction.replacement;
  if (apostropheRule || apostropheCorrection) {
    return { key: "typographic-apostrophe", label: "Typographic apostrophes" };
  }
  if (card.source === "local" && card.engineId && card.ruleId) {
    const engine = card.engineId === "gramfr" ? "Gramfr" : "Harper";
    const label = card.engineId === "gramfr" ? card.observation : card.ruleId.replace(/([a-z])([A-Z])/g, "$1 $2");
    return { key: card.engineId + ":" + card.ruleId, label: label + " (" + engine + ")" };
  }
  if (card.techniqueId && (card.category === "error" || card.category === "usage")) {
    return { key: "ai:" + card.techniqueId, label: card.techniqueId.replaceAll("_", " ") + " (AI)" };
  }
}

export function visibleFindings(cards: Card[], ignored: readonly FindingType[]) {
  if (!ignored.length) return cards;
  const keys = new Set(ignored.map(type => type.key));
  const visible = cards.filter(card => !keys.has(findingType(card)?.key ?? ""));
  return visible.length === cards.length ? cards : visible;
}
