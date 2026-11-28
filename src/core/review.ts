import { z } from "zod";
import { proseRegions, reviewTargets, type Span, type Target } from "./markdown";
import { passes, passInstructions, type PassId } from "./passes";
import { needsReasoningBudget } from "../providers/models";

const resourceSchema = z.strictObject({
  expression: z.string(), distinction: z.string(), example: z.string().nullable(),
});
const scopeSchema = z.enum(["word", "sentence", "paragraph", "discourse"]);

const observationSchema = z.strictObject({
  blockId: z.string(),
  scope: scopeSchema.nullable(),
  resources: z.array(resourceSchema).nullable(),
  localReference: z.object({
    id: z.string(), relationship: z.enum(["duplicate", "disagreement"]),
  }).nullable(),
  quote: z.string(),
  contextPrefix: z.string().nullable(),
  contextSuffix: z.string().nullable(),
  category: z.enum(["error", "usage", "clarity", "style", "reasoning"]),
  intervention: z.enum(["required", "recommended", "optional"]),
  certainty: z.enum(["high", "context_dependent", "uncertain"]),
  observation: z.string(),
  hint: z.string().nullable(),
  explanation: z.string().nullable(),
  ruleId: z.string().nullable(),
  correction: z.strictObject({ original: z.string(), replacement: z.string() }).nullable(),
  pattern: z.string().nullable(),
});
const envelope = z.strictObject({ observations: z.array(z.unknown()) });
const evidenceSchema = z.strictObject({
  blockId: z.string(), quote: z.string(), contextPrefix: z.string().nullable(), contextSuffix: z.string().nullable(),
});
const passObservationSchema = observationSchema.extend({
  techniqueId: z.string(), relatedAnchors: z.array(evidenceSchema).nullable(),
});
export const { $schema: _schemaDialect, ...reviewSchema } = z.toJSONSchema(
  z.strictObject({ observations: z.array(observationSchema) }),
);
export const { $schema: _passSchemaDialect, ...passReviewSchema } = z.toJSONSchema(
  z.strictObject({ observations: z.array(passObservationSchema) }),
);

export type Observation = Omit<z.infer<typeof observationSchema>, "localReference" | "scope" | "resources">
  & Partial<Pick<z.infer<typeof observationSchema>, "localReference" | "scope" | "resources">>;
export type Lifecycle = "open" | "dismissed" | "resolved" | "outdated";
export type Anchor = Span & {
  basis: string; uniqueBasis: boolean; relativeFrom: number; quote: string;
  targetId?: string; targetOffset?: number;
};
export type Finding = Observation & {
  anchor: Anchor;
  evidence?: Anchor[];
  techniqueId?: string;
  language?: "en" | "fr" | "other" | "unknown";
};
export type Card = Finding & {
  id: string;
  state: Lifecycle;
  source?: "local" | "llm";
  engineId?: string;
  snapshotId?: string;
  localKey?: string;
  hideHighlight?: boolean;
};
export type Scope = "selection" | "note";
export type Lens = "balanced" | "expression" | "critical" | "proofreading";
export type WritingContext = { genre: string; audience: string; register?: string; purpose: string; includeSurrounding: boolean };
export const emptyWritingContext: WritingContext = { genre: "", audience: "", purpose: "", includeSurrounding: false };
export const lensLabels: Record<Lens, string> = {
  balanced: "Balanced", expression: "Expression & vocabulary", critical: "Critical reader", proofreading: "Proofreading",
};
export type ReviewOptions = {
  model: string;
  language: "auto" | "en" | "fr";
  feedbackLanguage: "same" | "en" | "fr";
  charter: string;
  lens?: Lens;
  writingContext?: WritingContext;
  contextWords?: number;
};

export function prepareReview(source: string, options: ReviewOptions, selection?: Span) {
  const context = options.writingContext;
  const contextWords = context?.includeSurrounding ? Math.min(1200, Math.max(0, options.contextWords ?? 600)) : 0;
  const targets = reviewTargets(source, selection, contextWords);
  const count = targets.reduce((sum, { text }) =>
    sum + (text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  if (!count) throw new Error(selection ? "Select some prose to review." : "This note contains no prose to review.");
  const blocks = targets.map(({ id, text, before, after }) => ({
    id, text, before, after,
    language: (options.language === "auto" ? "unknown" : options.language) as NonNullable<Card["language"]>,
    localCoverage: "none",
    findings: [] as { id: string; quote: string; kind: string }[],
  }));
  if (count > 1500 || JSON.stringify(blocks).length > 24000) {
    throw new Error("This passage is too long for one review. Select a shorter section.");
  }
  const lens = options.lens ?? "balanced";
  const tier = count < 100 ? 0 : count <= 500 ? 1 : 2;
  const budget = (lens === "proofreading" ? [30, 60, 90] : [12, 21, 30])[tier];
  const ceilings = [
    { coveredMechanical: 5, uncoveredMechanical: 10, lexical: 6, clarity: 6, style: 3 },
    { coveredMechanical: 10, uncoveredMechanical: 15, lexical: 9, clarity: 9, style: 6 },
    { coveredMechanical: 15, uncoveredMechanical: 20, lexical: 12, clarity: 12, style: 9 },
  ][tier];
  if (lens === "expression" || lens === "critical") {
    ceilings.coveredMechanical = 0;
    ceilings.uncoveredMechanical = 0;
  }
  if (lens === "critical" || lens === "proofreading") ceilings.lexical = 0;
  if (lens === "proofreading") {
    ceilings.coveredMechanical = budget;
    ceilings.uncoveredMechanical = budget;
    ceilings.clarity = 0;
    ceilings.style = 0;
  }
  const writingContext: Omit<WritingContext, "includeSurrounding"> | null = context ? {
    genre: context.genre.trim(), audience: context.audience.trim(), purpose: context.purpose.trim(),
  } : null;
  const input = {
    language: options.language,
    feedbackLanguage: options.feedbackLanguage,
    charter: options.charter,
    lens,
    writingContext,
    budget,
    ceilings,
    blocks,
  };
  return {
    targets, input, model: options.model,
    localCorrections: new Map<string, { quote: string; replacement: string }[]>(),
  };
}
export type Prepared = ReturnType<typeof prepareReview>;

export type PreparedPass = Prepared & { passId: PassId; reviewScope: Scope; localDialect?: string };

export function isPass(prepared: Prepared | PreparedPass): prepared is PreparedPass {
  return "passId" in prepared;
}

export function requestInput(prepared: Prepared | PreparedPass) {
  if (!isPass(prepared)) return prepared.input;
  const { lens: _lens, ceilings, blocks, ...input } = prepared.input;
  const grammar = prepared.passId === "grammar";
  const units = new Map<number, number>();
  return {
    ...input, passId: prepared.passId, passVersion: passes[prepared.passId].version, reviewScope: prepared.reviewScope,
    ...(grammar ? {
      ceilings: { coveredMechanical: ceilings.coveredMechanical, uncoveredMechanical: ceilings.uncoveredMechanical },
      englishDialect: prepared.localDialect ?? "American",
    } : {}),
    blocks: blocks.map(({ localCoverage, findings, ...block }, index) => {
      const basis = prepared.targets[index].basis;
      const offset = basis.blockFrom ?? basis.from;
      if (!units.has(offset)) units.set(offset, units.size + 1);
      return { ...block, kind: basis.blockType ?? "paragraph", unit: units.get(offset), ...(grammar ? { localCoverage, findings } : {}) };
    }),
  };
}

export function providerLimits(prepared: Prepared | PreparedPass) {
  const reasoning = needsReasoningBudget(prepared.model);
  const perFinding = isPass(prepared)
    ? prepared.passId === "grammar" ? 320 : 720
    : prepared.input.lens === "proofreading" ? 280 : 460;
  return {
    max_output_tokens: 320 + prepared.input.budget * perFinding + (reasoning ? 4096 : 0),
    ...(reasoning ? { reasoning: { effort: "low" } } : {}),
  };
}

export async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function cacheKey(prepared: Prepared | PreparedPass, promptVersion = "") {
  if (isPass(prepared)) return digest(canonical({
    task: "workshop", schema: 3, provider: "openai-responses",
    instructions: passInstructions(prepared.passId),
    model: prepared.model, ...providerLimits(prepared), input: requestInput(prepared),
    ...(prepared.passId === "grammar" ? { localCorrections: [...prepared.localCorrections] } : {}),
  }));
  return digest(canonical({
    task: "review",
    schema: 2,
    promptVersion,
    model: prepared.model,
    input: prepared.input,
  }));
}

function locate(
  observation: Pick<Observation, "quote" | "contextPrefix" | "contextSuffix">,
  target: Target,
  allowWhitespace = false,
): Anchor | null {
  const { quote, contextPrefix, contextSuffix } = observation;
  if (!quote.length || (!quote.trim() && !(allowWhitespace && (contextPrefix?.trim() || contextSuffix?.trim())))) return null;
  let found = -1;
  for (let offset = target.text.indexOf(quote); offset !== -1; offset = target.text.indexOf(quote, offset + 1)) {
    if (contextPrefix && !target.text.slice(0, offset).endsWith(contextPrefix)) continue;
    if (contextSuffix && !target.text.startsWith(contextSuffix, offset + quote.length)) continue;
    if (found !== -1) return null;
    found = offset;
  }
  if (found === -1) return null;
  const from = target.from + found;
  return {
    from, to: from + quote.length, basis: target.basis.text, uniqueBasis: target.uniqueBasis,
    relativeFrom: from - target.basis.from, quote, targetId: target.id, targetOffset: found,
  };
}

export function placeAnchors(card: Card, prepared: PreparedPass, snapshot: string): Card {
  const place = (anchor: Anchor): Anchor | null => {
    const target = prepared.targets.find(item => item.id === anchor.targetId);
    const offset = anchor.targetOffset;
    if (!target || offset === undefined || target.text.slice(offset, offset + anchor.quote.length) !== anchor.quote) return null;
    const from = target.from + offset;
    return { ...anchor, from, to: from + anchor.quote.length, basis: target.basis.text,
      uniqueBasis: target.uniqueBasis, relativeFrom: from - target.basis.from };
  };
  const anchor = place(card.anchor);
  const evidence = card.evidence?.map(place);
  if (!anchor || evidence?.some(item => !item)) return card;
  return { ...card, anchor, evidence: evidence?.filter(item => item !== null), snapshotId: snapshot };
}

export function validateReview(raw: unknown, prepared: Prepared | PreparedPass) {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw new Error("OpenAI returned an invalid review.");
  const findings: Finding[] = [];
  const passId = isPass(prepared) ? prepared.passId : undefined;
  let rejected = 0;
  const totals = { coveredMechanical: 0, uncoveredMechanical: 0, lexical: 0, clarity: 0, style: 0 };
  for (const item of parsed.data.observations) {
    const candidate = { localReference: null, scope: null, resources: null, ...item as object };
    const { techniqueId, relatedAnchors, ...fields } = candidate as typeof candidate & {
      techniqueId?: unknown; relatedAnchors?: unknown;
    };
    const parsedItem = observationSchema.safeParse(passId ? fields : candidate);
    if (!parsedItem.success) {
      rejected++;
      continue;
    }
    const observation = parsedItem.data;
    const target = prepared.targets.find(block => block.id === observation.blockId);
    const anchor = target && locate(observation, target, passId === "grammar");
    const correction = observation.correction;
    const eligible = !passId || (
      typeof techniqueId === "string" && passes[passId].techniques.includes(techniqueId) &&
      (passId === "grammar" ? observation.category === "error"
        : passId === "lexical" ? observation.category === "usage"
        : observation.category === "clarity" || observation.category === "style") &&
      (!correction || ((passId === "grammar" ? correction.original === observation.quote : passId === "lexical")
        && correction.original !== correction.replacement))
    );
    if (!eligible || !anchor || !observation.observation.trim() || observation.ruleId !== null ||
      observation.category === "reasoning" ||
      (correction && (!(passId === "grammar" ? correction.original.length : correction.original.trim()) ||
        !observation.quote.includes(correction.original) ||
        !(observation.category === "error" || observation.category === "usage") ||
        observation.intervention === "optional" || observation.certainty !== "high"))) {
      rejected++;
      continue;
    }
    const block = prepared.input.blocks.find(block => block.id === observation.blockId);
    const reference = observation.localReference;
    if (reference && ((passId && passId !== "grammar") || !block?.findings.some(finding => finding.id === reference.id))) {
      rejected++;
      continue;
    }
    if (reference?.relationship === "duplicate" && (passId || block?.findings.some(finding =>
      finding.id === reference.id && finding.quote === observation.quote))) continue;
    if ((!passId || passId === "grammar") && reference?.relationship !== "disagreement" && correction &&
      correction.original === observation.quote &&
      prepared.localCorrections.get(observation.blockId)?.some(local =>
        local.quote === correction.original && local.replacement === correction.replacement)) continue;
    const group = observation.category === "error"
      ? block?.localCoverage === "none" ? "uncoveredMechanical" : "coveredMechanical"
      : observation.category === "usage" ? "lexical"
      : observation.category === "clarity" ? "clarity" : "style";
    if (totals[group] >= prepared.input.ceilings[group]) continue;
    const evidence: Anchor[] = [];
    if (passId && relatedAnchors != null) {
      if (!Array.isArray(relatedAnchors) || relatedAnchors.length > 2) rejected++;
      if (Array.isArray(relatedAnchors)) for (const related of relatedAnchors.slice(0, 2)) {
        const parsed = evidenceSchema.safeParse(related);
        const target = parsed.success && prepared.targets.find(block => block.id === parsed.data.blockId);
        const located = parsed.success && target && locate(parsed.data, target);
        if (!located) rejected++;
        else if (![anchor, ...evidence].some(item => item.from === located.from && item.to === located.to)) evidence.push(located);
      }
    }
    const previous = findings.find(entry => entry.anchor.from === anchor.from && entry.anchor.to === anchor.to &&
      entry.category === observation.category && (!passId || (entry.techniqueId === techniqueId &&
        entry.observation === observation.observation)));
    if (previous) {
      if (!passId) rejected++;
      continue;
    }
    totals[group]++;
    findings.push({
      ...observation,
      resources: !passId || passId === "lexical"
        ? observation.resources?.filter(resource => resource.expression.trim() && resource.distinction.trim()).slice(0, 3) ?? null : null,
      ...(passId ? { techniqueId: techniqueId as string, evidence } : {}),
      anchor,
      language: block?.language,
    });
  }
  if (rejected && !findings.length) throw new Error("OpenAI returned no observations that Margin could validate.");
  // Reserve space for each applicable category returned by the reviewer, then fill by priority.
  if (passId || findings.length <= prepared.input.budget) return { findings: findings.slice(0, prepared.input.budget), rejected };
  const firstByCategory = new Map<Finding["category"], Finding>();
  for (const finding of findings) {
    if (!firstByCategory.has(finding.category)) firstByCategory.set(finding.category, finding);
  }
  const selected = new Set(firstByCategory.values());
  for (const finding of findings) {
    if (selected.size >= prepared.input.budget) break;
    selected.add(finding);
  }
  return { findings: findings.filter(finding => selected.has(finding)), rejected };
}

export function reanchor(source: string, anchor: Anchor, sameSnapshot: boolean): Span | null {
  let from = anchor.from;
  if (!sameSnapshot) {
    if (!anchor.uniqueBasis) return null;
    const regions = proseRegions(source);
    const matches = regions.filter(region => region.text === anchor.basis);
    if (matches.length > 1) return null;
    if (matches.length === 1) {
      from = matches[0].from + anchor.relativeFrom;
    } else {
      const before = anchor.basis.slice(Math.max(0, anchor.relativeFrom - 24), anchor.relativeFrom);
      const end = anchor.relativeFrom + anchor.quote.length;
      const after = anchor.basis.slice(end, end + 24);
      const candidates: number[] = [];
      for (const region of regions) {
        for (let offset = region.text.indexOf(anchor.quote); offset !== -1; offset = region.text.indexOf(anchor.quote, offset + 1)) {
          const left = before.trim().length >= 6 && region.text.slice(0, offset).endsWith(before);
          const right = after.trim().length >= 6 && region.text.startsWith(after, offset + anchor.quote.length);
          if (left || right) candidates.push(region.from + offset);
        }
      }
      if (candidates.length !== 1) return null;
      from = candidates[0];
    }
  }
  const to = from + anchor.quote.length;
  return source.slice(from, to) === anchor.quote ? { from, to } : null;
}
