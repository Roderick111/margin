import { attachCoverage, type LocalResult } from "./local";
import type { Span, Target } from "./markdown";
import { passIds, passes, type PassId } from "./passes";
import { cacheKey, digest, prepareReview, providerLimits, reanchor, type Anchor, type PreparedPass, type ReviewOptions, type Scope } from "./review";
import type { MarginData, Review } from "./store";

export type WorkshopScope = {
  scope: Scope;
  snapshot: string;
  range?: Span;
  selectionId?: string;
  boundaries: Anchor[];
};
export type PassOrigin = WorkshopScope & {
  passId: PassId;
  passVersion: number;
  runId: string;
  requestKey: string;
  provider: "openai";
  model: string;
  configuration: ReturnType<typeof providerLimits>;
  status: "complete" | "partial";
  latencyMs?: number;
};
export type PassInput = { id: PassId; prepared: PreparedPass; key: string };
export type Workshop = {
  scope: WorkshopScope;
  words: number;
  languages: string[];
  covered: number;
  regions: number;
  tasks: Partial<Record<PassId, PassInput>>;
  disabled: Partial<Record<PassId, string>>;
};

function boundary(target: Target): Anchor {
  return {
    from: target.from, to: target.to, quote: target.text, basis: target.basis.text,
    relativeFrom: target.from - target.basis.from, uniqueBasis: target.uniqueBasis,
  };
}

export async function prepareWorkshop(
  source: string,
  options: ReviewOptions,
  scope: Scope,
  range: Span | undefined,
  coverage: LocalResult | undefined,
  englishDialect: string,
  selectionId?: string,
): Promise<Workshop> {
  if (scope === "selection" && (!range || range.from === range.to)) throw new Error("Select prose in the editor.");
  const base = prepareReview(source, options, scope === "selection" ? range : undefined);
  if (coverage) attachCoverage(base, {
    ...coverage,
    regions: coverage.regions.map(region => ({ ...region, findings: region.findings.filter(finding => finding.kind !== "style") })),
  });
  const covered = base.input.blocks.filter(block => block.localCoverage !== "none").length;
  const words = base.targets.reduce((sum, target) =>
    sum + (target.text.match(/[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  const tier = words < 250 ? 0 : words <= 500 ? 1 : 2;
  const mechanics = { coveredMechanical: [2, 3, 5][tier], uncoveredMechanical: [6, 10, 14][tier] };
  const prose = base.targets.filter(target => target.basis.blockType !== "heading");
  const units = new Set(prose.map(target => target.basis.blockFrom ?? target.from)).size;
  const sentenceBoundary = /[.!?…][”’"»)]*\s+[^\s.!?…]/u;
  const multipleSentences = units > 1 || prose.some(target => sentenceBoundary.test(target.text));
  const disabled: Workshop["disabled"] = {};
  if (units < 2) disabled.structure = "Select at least two prose paragraphs or list items.";
  if (!multipleSentences) disabled.flow = "Select at least two sentences.";
  const snapshot = await digest(source);
  const bounds = base.targets.length === 1 ? base.targets : [base.targets[0], base.targets[base.targets.length - 1]];
  const tasks: Workshop["tasks"] = {};
  await Promise.all(passIds.map(async id => {
    if (disabled[id]) return;
    const grammar = id === "grammar";
    const budget = grammar
      ? covered === base.targets.length ? mechanics.coveredMechanical : mechanics.uncoveredMechanical
      : (id === "structure" ? [1, 2, 3] : [2, 3, 4])[tier];
    const prepared: PreparedPass = {
      ...base, passId: id, reviewScope: scope, localDialect: englishDialect,
      input: {
        ...base.input, budget,
        writingContext: options.writingContext && base.input.writingContext
          ? { ...base.input.writingContext, register: options.writingContext.register?.trim() ?? "" }
          : null,
        ceilings: grammar
          ? { ...mechanics, lexical: 0, clarity: 0, style: 0 }
          : { coveredMechanical: 0, uncoveredMechanical: 0, lexical: budget, clarity: budget, style: budget },
      },
    };
    tasks[id] = { id, prepared, key: await cacheKey(prepared) };
  }));
  const languages = [...new Set(base.input.blocks.map(block => block.language))];
  return { scope: { scope, snapshot, range, selectionId, boundaries: bounds.map(boundary) },
    words, languages, covered, regions: base.targets.length, tasks, disabled };
}

export function samePlacement(previous: WorkshopScope, current: WorkshopScope, source: string) {
  if (previous.scope !== current.scope) return false;
  if (current.scope === "note") return true;
  if (previous.selectionId && previous.selectionId === current.selectionId) return true;
  if (previous.snapshot === current.snapshot) {
    return previous.boundaries.length === current.boundaries.length &&
      previous.boundaries.every((anchor, index) => anchor.from === current.boundaries[index].from &&
        anchor.to === current.boundaries[index].to);
  }
  return previous.boundaries.length === current.boundaries.length && previous.boundaries.every((anchor, index) => {
    const next = current.boundaries[index];
    if (anchor.quote !== next.quote || !anchor.uniqueBasis) return false;
    if (anchor.basis === next.basis) return next.uniqueBasis && anchor.relativeFrom === next.relativeFrom;
    const mapped = reanchor(source, anchor, false);
    return !!mapped && mapped.from === next.from && mapped.to === next.to;
  });
}

export function passReviews(data: MarginData, path: string, workshop: Workshop, source: string) {
  const reviews = Object.values(data.documents[path]?.reviews ?? {}).reverse();
  const placed = reviews.filter(review => review.origin && samePlacement(review.origin, workshop.scope, source));
  return Object.fromEntries(passIds.flatMap(id => {
    const matches = placed.filter(review => review.origin?.passId === id);
    const fresh = matches.find(review => review.origin?.requestKey === workshop.tasks[id]?.key);
    const review = fresh ?? matches[0];
    return review ? [[id, { review, fresh: !!fresh }]] : [];
  })) as Partial<Record<PassId, { review: Review; fresh: boolean }>>;
}

export function pendingPlan(data: MarginData, tasks: Workshop["tasks"], completed: ReturnType<typeof passReviews>) {
  const pending = passIds.flatMap(id => {
    const task = tasks[id];
    const match = completed[id];
    return task && !(match?.fresh && match.review.origin?.status === "complete") ? [task] : [];
  });
  return { tasks: pending, calls: pending.filter(task => data.cache[task.key] === undefined).length };
}

export class ReviewRateLimit extends Error {}

export async function runPassQueue(
  tasks: PassInput[],
  signal: AbortSignal,
  run: (task: PassInput) => Promise<void>,
  fail: (task: PassInput, error: unknown) => void,
  canReuse = (_task: PassInput) => false,
) {
  let rateLimited = false;
  for (const task of tasks) {
    if (signal.aborted) break;
    if (rateLimited && !canReuse(task)) {
      fail(task, new Error("Paused after OpenAI rate limit."));
      continue;
    }
    try {
      await run(task);
    } catch (error) {
      if (signal.aborted) break;
      fail(task, error);
      if (error instanceof ReviewRateLimit) rateLimited = true;
    }
  }
}

export function passOrigin(scope: WorkshopScope, task: PassInput, model: string, rejected: number, latencyMs?: number): PassOrigin {
  return {
    ...scope, passId: task.id, passVersion: passes[task.id].version, runId: crypto.randomUUID(), requestKey: task.key,
    provider: "openai", model, configuration: providerLimits(task.prepared),
    status: rejected ? "partial" : "complete", latencyMs,
  };
}
