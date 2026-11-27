import type { Card, ReviewOptions, Scope } from "./review";


export type Settings = ReviewOptions & { secretId: string };
export const defaultSettings: Settings = {
  model: "gpt-5.4-mini",
  language: "auto",
  feedbackLanguage: "same",
  charter: "",
  secretId: "",
};

export type Review = {
  id: string;
  snapshot: string;
  scope: Scope;
  cards: Card[];
  rejected: number;
};
type Document = {
  latest: string;
  reviews: Record<string, Review>;
};
export type Usage = {
  input_tokens: number;
  input_tokens_details?: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details?: { reasoning_tokens: number };
};
type UsageTotal = { requests: number; input: number; cached: number; output: number; reasoning: number };
export type MarginData = {
  settings: Settings;
  documents: Record<string, Document>;
  cache: Record<string, unknown>;
  usage: Record<string, UsageTotal>;
};

export function load(saved?: Partial<MarginData> | null): MarginData {
  return {
    settings: { ...defaultSettings, ...saved?.settings },
    documents: saved?.documents ?? {},
    cache: saved?.cache ?? {},
    usage: saved?.usage ?? {},
  };
}

export function latestReview(data: MarginData, path: string | null): Review | undefined {
  const document = path ? data.documents[path] : undefined;
  return document?.reviews[document.latest];
}

export function trackUsage(data: MarginData, model: string, usage: Usage) {
  const key = "review · " + model;
  const total = data.usage[key] ??= { requests: 0, input: 0, cached: 0, output: 0, reasoning: 0 };
  total.requests++;
  total.input += usage.input_tokens;
  total.cached += usage.input_tokens_details?.cached_tokens ?? 0;
  total.output += usage.output_tokens;
  total.reasoning += usage.output_tokens_details?.reasoning_tokens ?? 0;
}
