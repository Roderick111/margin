import { Dialect, SuggestionKind, WorkerLinter } from "harper.js";
import { binaryInlined } from "harper.js/binaryInlined";
import { diagnosticSpan, scalarOffsets } from "../core/offsets";
import type { Diagnostic, LocalGrammarEngine, LocalOptions } from "../core/local";
import type { Prose } from "../core/markdown";

const kinds = new Set(["spelling", "agreement", "grammar", "capitalization", "punctuation", "typo", "usage"]);

export function createEngine(): LocalGrammarEngine {
  const linter = new WorkerLinter({ binary: binaryInlined });
  let descriptions: Record<string, string> = {};
  let dialect: LocalOptions["dialect"] | undefined;
  let words = "";
  return {
    id: "harper",
    supportedLanguages: ["en"],
    async initialize() {
      await linter.setup();
      await linter.getDefaultLintConfig();
      descriptions = await linter.getLintDescriptions();
    },
    async analyze(region: Prose, options: LocalOptions) {
      const { text } = region;
      if (dialect !== options.dialect) {
        await linter.setDialect(Dialect[options.dialect]);
        const rules = await linter.getLintConfig();
        // The installed default misclassifies valid phrases such as "under study".
        if (Object.prototype.hasOwnProperty.call(rules, "DisjointPrefixes")) {
          await linter.setLintConfig({ ...rules, DisjointPrefixes: false });
        }
        dialect = options.dialect;
        words = "";
      }
      const dictionary = JSON.stringify(options.dictionary);
      if (words !== dictionary) {
        await linter.clearWords();
        await linter.importWords(options.dictionary);
        words = dictionary;
      }
      const groups = await linter.organizedLints(text, { language: "markdown", isolateEnglish: true });
      const offsets = scalarOffsets(text);
      const emphases = [...text.matchAll(/\*[^*\n]+\*|_[^_\n]+_/g)];
      const output: Diagnostic[] = [];
      for (const [ruleId, lints] of Object.entries(groups)) {
        for (const lint of lints) {
          try {
            const kind = lint.lint_kind().toLowerCase();
            if (!kinds.has(kind)) continue;
            const span = lint.span();
            const quote = lint.get_problem_text();
            let range;
            try { range = diagnosticSpan(text, offsets, span.start, span.end, quote); }
            finally { span.free(); }
            if (!range || (kind === "spelling" && emphases.some(match =>
              match.index < range.to && match.index + match[0].length > range.from))) continue;
            const suggestions = lint.suggestions();
            try {
              const candidate = suggestions.length === 1 ? suggestions[0] : undefined;
              const replacementText = candidate?.get_replacement_text();
              const replacement = candidate?.kind() === SuggestionKind.InsertAfter
                ? quote + replacementText : replacementText;
              if (kind === "punctuation" && replacement && /[‘’“”  –—]/u.test(replacement) &&
                replacement.replace(/[‘’“”  –—]/gu, "") === quote.replace(/['" –—-]/gu, "")) continue;
              output.push({
                ...range, quote, ruleId, kind, message: lint.message(), explanation: descriptions[ruleId],
                replacement: replacement === quote ? undefined : replacement,
              });
            } finally { for (const suggestion of suggestions) suggestion.free(); }
          } finally { lint.free(); }
        }
      }
      return output.sort((a, b) => a.from - b.from).slice(0, 25);
    },
    dispose: () => linter.dispose(),
  };
}
