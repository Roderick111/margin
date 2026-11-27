import { z } from "zod";
import { proseRegions, reviewTargets, type Span, type Target } from "./markdown";

const observationSchema = z.strictObject({
  blockId: z.string(),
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
export const { $schema: _schemaDialect, ...reviewSchema } = z.toJSONSchema(
  z.strictObject({ observations: z.array(observationSchema) }),
);

export type Observation = z.infer<typeof observationSchema>;
export type Lifecycle = "open" | "dismissed" | "resolved" | "outdated";
export type Anchor = Span & { basis: string; uniqueBasis: boolean; relativeFrom: number; quote: string };
export type Finding = Observation & { anchor: Anchor };
export type Card = Finding & { id: string; state: Lifecycle };
export type Scope = "selection" | "note";
export type ReviewOptions = {
  model: string;
  language: "auto" | "en" | "fr";
  feedbackLanguage: "same" | "en" | "fr";
  charter: string;
};

export function prepareReview(source: string, options: ReviewOptions, selection?: Span) {
  const targets = reviewTargets(source, selection);
  const count = targets.reduce((sum, { text }) =>
    sum + (text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  if (!count) throw new Error(selection ? "Select some prose to review." : "This note contains no prose to review.");
  const blocks = targets.map(({ id, text, before, after }) => ({ id, text, before, after }));
  if (count > 1500 || JSON.stringify(blocks).length > 24000) {
    throw new Error("This passage is too long for one review. Select a shorter section.");
  }
  const input = {
    language: options.language,
    feedbackLanguage: options.feedbackLanguage,
    charter: options.charter,
    lenses: ["language", "expression"],
    budget: count < 100 ? 3 : count <= 500 ? 5 : 8,
    blocks,
  };
  return { targets, input, model: options.model };
}
export type Prepared = ReturnType<typeof prepareReview>;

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

export function cacheKey(prepared: Prepared, promptVersion: string) {
  return digest(canonical({
    task: "review",
    schema: 1,
    promptVersion,
    model: prepared.model,
    input: prepared.input,
  }));
}

function locate(observation: Observation, target: Target): Anchor | null {
  const { quote, contextPrefix, contextSuffix } = observation;
  if (!quote.trim()) return null;
  let found = -1;
  for (let offset = target.text.indexOf(quote); offset !== -1; offset = target.text.indexOf(quote, offset + 1)) {
    if (contextPrefix && !target.text.slice(0, offset).endsWith(contextPrefix)) continue;
    if (contextSuffix && !target.text.startsWith(contextSuffix, offset + quote.length)) continue;
    if (found !== -1) return null;
    found = offset;
  }
  if (found === -1) return null;
  const from = target.from + found;
  return { from, to: from + quote.length, basis: target.basis.text, uniqueBasis: target.uniqueBasis, relativeFrom: from - target.basis.from, quote };
}

export function validateReview(raw: unknown, prepared: Prepared) {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw new Error("OpenAI returned an invalid review.");
  const findings: Finding[] = [];
  let rejected = 0;
  for (const item of parsed.data.observations) {
    const parsedItem = observationSchema.safeParse(item);
    if (!parsedItem.success) {
      rejected++;
      continue;
    }
    const observation = parsedItem.data;
    const target = prepared.targets.find(block => block.id === observation.blockId);
    const anchor = target && locate(observation, target);
    const correction = observation.correction;
    if (!anchor || !observation.observation.trim() || observation.ruleId !== null ||
      observation.category === "reasoning" || findings.length >= prepared.input.budget ||
      (correction && (!correction.original.trim() || !observation.quote.includes(correction.original) ||
        !(observation.category === "error" || observation.category === "usage") ||
        observation.intervention === "optional" || observation.certainty !== "high"))) {
      rejected++;
      continue;
    }
    const previous = findings.find(entry => entry.anchor.from === anchor.from && entry.anchor.to === anchor.to &&
      entry.category === observation.category);
    if (previous) {
      rejected++;
      continue;
    }
    findings.push({ ...observation, anchor });
  }
  if (rejected && !findings.length) throw new Error("OpenAI returned no observations that Margin could validate.");
  return { findings, rejected };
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
