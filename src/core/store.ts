import type { LocalOptions } from "./local";
import type { Card, Lens, ReviewOptions, Scope, WritingContext } from "./review";
import type { PassOrigin } from "./workshop";
import type { FindingType } from "./ignored-findings";


export type Settings = Omit<ReviewOptions, "lens" | "writingContext" | "contextWords"> & Omit<LocalOptions, "override"> & { secretId: string; localHighlights: boolean; localHighlightsConfigured: boolean; selectionContextWords: number };
export const defaultSettings: Settings = {
  model: "gpt-5.4-mini",
  selectionContextWords: 600,
  language: "auto",
  feedbackLanguage: "same",
  charter: "",
  secretId: "",
  localEnabled: true,
  detectorEnabled: true,
  localHighlights: true,
  localHighlightsConfigured: true,
  dialect: "American",
  dictionary: [],
};

export type Review = {
  id: string;
  snapshot: string;
  scope: Scope;
  lens?: Lens;
  cards: Card[];
  rejected: number;
  origin?: PassOrigin;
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
type UsageTotal = { requests: number; input: number; cached: number; output: number; reasoning: number; latencyMs?: number };
export type MarginData = {
  settings: Settings;
  documents: Record<string, Document>;
  cache: Record<string, unknown>;
  usage: Record<string, UsageTotal>;
  writingContexts: Record<string, WritingContext>;
  overrides: Record<string, "auto" | "en" | "fr">;
  localStates: Record<string, Record<string, "dismissed" | "resolved">>;
  ignoredFindingTypes: FindingType[];
};

export function load(saved?: Partial<MarginData> | null): MarginData {
  return {
    settings: {
      ...defaultSettings,
      ...saved?.settings,
      localHighlights: saved?.settings?.localHighlightsConfigured
        ? saved.settings.localHighlights
        : defaultSettings.localHighlights,
    },
    documents: saved?.documents ?? {},
    cache: saved?.cache ?? {},
    usage: saved?.usage ?? {},
    writingContexts: saved?.writingContexts ?? {},
    overrides: saved?.overrides ?? {},
    localStates: saved?.localStates ?? {},
    ignoredFindingTypes: saved?.ignoredFindingTypes ?? [],
  };
}

export function latestReview(data: MarginData, path: string | null): Review | undefined {
  const document = path ? data.documents[path] : undefined;
  return document?.reviews[document.latest];
}

export function trackUsage(data: MarginData, model: string, usage: Usage, pass?: string, latencyMs?: number) {
  const key = (pass ?? "review") + " · " + model;
  const total = data.usage[key] ??= { requests: 0, input: 0, cached: 0, output: 0, reasoning: 0 };
  total.requests++;
  total.input += usage.input_tokens;
  total.cached += usage.input_tokens_details?.cached_tokens ?? 0;
  total.output += usage.output_tokens;
  total.reasoning += usage.output_tokens_details?.reasoning_tokens ?? 0;
  if (latencyMs !== undefined) total.latencyMs = (total.latencyMs ?? 0) + latencyMs;
}
