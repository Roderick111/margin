import { z } from "zod";

// The list endpoint has no capability metadata. Use documented general-purpose aliases
// that support Responses and Structured Outputs, and rank them by the API's timestamps.
const reviewModels = new Set([
  "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna",
  "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna",
  "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.2", "gpt-4.1-mini",
]);

const model = z.object({
  id: z.string(),
  created: z.number(),
  shutdown_date: z.string().nullish(),
});
const catalog = z.object({ data: z.array(z.unknown()) });

export function suggestModels(raw: unknown, today = new Date().toISOString().slice(0, 10)): string[] {
  return [...new Set(catalog.parse(raw).data.flatMap(item => {
    const parsed = model.safeParse(item);
    if (!parsed.success) return [];
    const entry = parsed.data;
    return reviewModels.has(entry.id) && (!entry.shutdown_date || entry.shutdown_date > today) ? [entry] : [];
  }).sort((a, b) => b.created - a.created || a.id.localeCompare(b.id)).map(item => item.id))].slice(0, 10);
}

export function needsReasoningBudget(id: string) {
  return /^gpt-(?:6|5\.[56])(?:[.-]|$)/.test(id);
}
