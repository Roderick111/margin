import { cacheKey, validateReview, type Anchor, type Prepared, type Scope } from "./review";
import { trackUsage, type MarginData, type Review, type Usage } from "./store";

type Provider = (prepared: Prepared) => Promise<{ result: unknown; usage?: Usage }>;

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
  if (response.usage) trackUsage(data, prepared.model, response.usage);
  const validated = validateReview(response.result, prepared);
  if (cached === undefined && !validated.rejected) data.cache[key] = response.result;
  return { ...validated, key, reused: cached !== undefined };
}

export function recordReview(
  data: MarginData,
  path: string,
  snapshot: string,
  scope: Scope,
  result: Awaited<ReturnType<typeof requestReview>>,
  stale: boolean | ((anchor: Anchor) => boolean),
) {
  const id = scope + ":" + result.key;
  const document = data.documents[path] ??= { latest: id, reviews: {} };
  const previous = result.reused ? document.reviews[id] : undefined;
  const review: Review = {
    id,
    scope,
    snapshot,
    rejected: result.rejected,
    cards: result.findings.map((item, index) => {
      const prior = previous?.cards[index];
      const sameFinding = prior?.quote === item.quote && prior.blockId === item.blockId &&
        prior.category === item.category && prior.observation === item.observation &&
        prior.contextPrefix === item.contextPrefix && prior.contextSuffix === item.contextSuffix;
      const outdated = typeof stale === "function" ? stale(item.anchor) : stale;
      const state = sameFinding && (prior.state === "resolved" || prior.state === "dismissed")
        ? prior.state : outdated ? "outdated" : "open";
      return { ...item, id: sameFinding ? prior.id : crypto.randomUUID(), state };
    }),
  };
  document.reviews[id] = review;
  document.latest = id;
}
