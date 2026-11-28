# Editorial feedback comparison

Run a dry run with `~/.bun/bin/bun scripts/benchmark-editorial.ts`. It records the 12 request payloads in the ignored `dist/editorial-benchmark.json` and makes no network request.

For a live comparison, supply `OPENAI_API_KEY` and run the same command with `--live`. Set `MARGIN_MODEL` to choose one model for all three variants. Set `MARGIN_EDITORIAL_CASES` to a JSON file shaped like `cases.json` to use your own writing without adding it to source control. The output contains submitted text and raw API responses. Keep it local unless you mean to share it.

- A uses the frozen 0.4.2 prompts, schema fields, context and caps.
- B uses the new prompts and schema with historical context and caps to isolate the methodology.
- C uses the new methodology, document intent, surrounding paragraphs. All three variants use the same historical caps so the comparison isolates editorial changes.

Rendered findings are represented by the current validator’s output. Use raw responses to separate model omissions from what validation removes. For each passage and variant, score specificity, depth, learning value, linguistic accuracy, actionability and voice preservation from 1 to 5. Count useful observations independently of volume. Use the expected behavior as a guide, not a required answer.

## Workshop comparison

Run `~/.bun/bin/bun scripts/benchmark-workshop.ts` to assemble and record both requests for each fixture without using OpenAI. Add `--live` with `OPENAI_API_KEY` set to collect real outputs. Both variants use the same model, text, scope, intent, reasoning effort, and historical local coverage (Harper for English). The JSON report contains request payloads, raw provider responses, validated card content, validation counts, usage, and latency where available.

`workshop.json` contains 16 French and English cases, split across all eight passes. It includes excerpts adapted from the Camille scenario plus synthetic test and counterexample passages. To evaluate the writer’s actual use, set `MARGIN_EDITORIAL_CASES` to a JSON file in the same format with 12–20 consented excerpts. A fixture can specify a literal `selection` within its `text`. Live evaluation sends the target and bounded contextual prose to OpenAI and saves both locally in the benchmark report.

Score linguistic accuracy, specificity, editorial depth, transferable value, usefulness for independent revision, and voice preservation. Record false positives, invalid anchors, duplicates, useful findings per pass, and appropriate abstentions. Check linguistic judgments independently of schema and anchor validation. Compare the two outputs against the same intended task.
