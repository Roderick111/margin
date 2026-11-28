import { cacheKey, isPass, validateReview, type Anchor, type Prepared, type Scope } from "./review";
import { trackUsage, type MarginData, type Review, type Usage } from "./store";
import type { PassOrigin } from "./workshop";

type Provider = (prepared: Prepared) => Promise<{ result: unknown; usage?: Usage; latencyMs?: number }>;

export async function requestReview(
  data: MarginData,
  prepared: Prepared,
  promptVersion: string,
  provider: Provider,
  signal: AbortSignal,
  fresh = false,
) {
  const key = await cacheKey(prepared, promptVersion);
  signal.throwIfAborted();
  const cached = fresh ? undefined : data.cache[key];
  const response = cached === undefined ? await provider(prepared) : { result: cached };
  signal.throwIfAborted();
  if (response.usage) trackUsage(data, prepared.model, response.usage, isPass(prepared) ? prepared.passId : undefined, response.latencyMs);
  const validated = validateReview(response.result, prepared);
  if (cached === undefined && !validated.rejected) {
    data.cache[key] = response.result;
    const keys = Object.keys(data.cache);
    for (const oldest of keys.slice(0, Math.max(0, keys.length - 128))) delete data.cache[oldest];
  }
  return { ...validated, key, lens: prepared.input.lens, reused: cached !== undefined, latencyMs: response.latencyMs };
}

export function recordReview(
  data: MarginData,
  path: string,
  snapshot: string,
  scope: Scope,
  result: Awaited<ReturnType<typeof requestReview>>,
  stale: boolean | ((anchor: Anchor) => boolean),
  origin?: PassOrigin,
  priorPass?: Review,
) {
  const id = origin ? origin.runId : scope + ":" + result.key;
  const document = data.documents[path] ??= { latest: id, reviews: {} };
  const previous = origin ? priorPass : result.reused ? document.reviews[id] : undefined;
  const replacesPrevious = result.reused && previous?.rejected === 0;
  const review: Review = {
    id,
    scope,
    ...(origin ? { origin } : { lens: result.lens }),
    snapshot,
    rejected: result.rejected,
    cards: result.findings.map((item, index) => {
      const prior = previous?.cards[index];
      const sameFinding = prior?.quote === item.quote && prior.blockId === item.blockId &&
        prior.category === item.category && prior.observation === item.observation &&
        prior.techniqueId === item.techniqueId &&
        prior.contextPrefix === item.contextPrefix && prior.contextSuffix === item.contextSuffix;
      const outdated = typeof stale === "function" ? stale(item.anchor) : stale;
      const state = sameFinding && (prior.state === "resolved" || prior.state === "dismissed")
        ? prior.state : outdated ? "outdated" : "open";
      return { ...item, source: "llm", snapshotId: snapshot,
        id: sameFinding && (!origin || replacesPrevious) ? prior.id : crypto.randomUUID(), state };
    }),
  };
  if (origin && replacesPrevious) delete document.reviews[previous.id];
  document.reviews[id] = review;
  document.latest = id;
  return review;
}
