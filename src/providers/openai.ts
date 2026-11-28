import { z } from "zod";
import { isPass, passReviewSchema, providerLimits, requestInput, reviewSchema, type Prepared } from "../core/review";
import { passInstructions } from "../core/passes";
import { ReviewRateLimit } from "../core/workshop";
import type { Usage } from "../core/store";

const usageSchema = z.object({
  input_tokens: z.number(),
  input_tokens_details: z.object({ cached_tokens: z.number() }).optional(),
  output_tokens: z.number(),
  output_tokens_details: z.object({ reasoning_tokens: z.number() }).optional(),
});
const responseSchema = z.object({
  status: z.string(),
  output: z.array(z.object({
    type: z.string(),
    phase: z.string().nullish(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })),
  usage: usageSchema.optional().nullable(),
});
type Transport = (body: string, secret: string, signal?: AbortSignal) => Promise<{ status: number; body: unknown }>;

export function openAI(transport: Transport, instructions = "") {
  return async (prepared: Prepared, secret: string, signal?: AbortSignal): Promise<{ result: unknown; usage?: Usage; latencyMs?: number }> => {
    const workshop = isPass(prepared);
    const started = performance.now();
    const response = await transport(JSON.stringify({
      model: prepared.model,
      store: false,
      instructions: workshop ? passInstructions(prepared.passId) : instructions,
      input: JSON.stringify(requestInput(prepared)),
      ...providerLimits(prepared),
      text: { format: { type: "json_schema", name: "margin_review", strict: true, schema: workshop ? passReviewSchema : reviewSchema } },
    }), secret, signal);
    const latencyMs = Math.round(performance.now() - started);
    if (response.status === 401 || response.status === 403) throw new Error("OpenAI denied access. Check the selected API key and model.");
    if (response.status === 429) throw new ReviewRateLimit("OpenAI rate limit or quota reached. Check your API account before retrying.");
    if (response.status >= 400) throw new Error(`OpenAI returned HTTP ${response.status}. Check the model or retry.`);

    const payload = responseSchema.safeParse(response.body);
    if (!payload.success) throw new Error("OpenAI returned an invalid response. You can retry the review.");
    if (payload.data.status !== "completed") throw new Error("OpenAI did not finish the review. Try a shorter selection.");
    const content = payload.data.output.filter(item => item.type === "message" && item.phase !== "commentary").flatMap(item => item.content ?? []);
    if (content.some(part => part.type === "refusal")) throw new Error("OpenAI declined this review.");
    const text = content.filter(part => part.type === "output_text").map(part => part.text ?? "").join("");
    try {
      return { result: JSON.parse(text), usage: payload.data.usage ?? undefined, latencyMs };
    } catch {
      throw new Error("OpenAI returned unreadable feedback. You can retry the review.");
    }
  };
}
