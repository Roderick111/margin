import { expect, test } from "bun:test";
import { suggestModels } from "../src/providers/models";
import { openAI } from "../src/providers/openai";
import { prepareReview } from "../src/core/review";
import { defaultSettings } from "../src/core/store";

test("suggests up to ten available compatible aliases, newest first", () => {
  const ranked = [
    "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.1-sol",
    "gpt-6-sol", "gpt-6-astra", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.4-mini",
  ];
  const data = ranked.map((id, i) => ({ id, created: 90 - i })).reverse();
  expect(suggestModels({ data: [
    ...data,
    { id: "gpt-5.2", created: 100, shutdown_date: "2026-11-27" },
    { id: "gpt-6.2-sol-2026-11-01", created: 100 },
    { id: "gpt-realtime-2", created: 100 },
    { id: "gpt-6-luna", created: 1 },
    { id: "gpt-5.5" },
  ] }, "2026-11-27")).toEqual(ranked.slice(0, 10));
});

test("gives a newer reasoning model room to return final structured feedback", async () => {
  const transport = openAI(async body => {
    const request = JSON.parse(body);
    expect(request.reasoning).toEqual({ effort: "low" });
    expect(request.max_output_tokens).toBeGreaterThan(4000);
    return {
      status: 200,
      body: {
        status: "completed",
        output: [
          { type: "message", phase: "commentary", content: [{ type: "output_text", text: "Reviewing." }] },
          { type: "message", phase: "final_answer", content: [{ type: "output_text", text: '{"observations":[]}' }] },
        ],
      },
    };
  }, "Review this passage.");
  const input = prepareReview("A complete sentence.", { ...defaultSettings, model: "gpt-6.2-sol" });
  expect((await transport(input, "test key")).result).toEqual({ observations: [] });
});
