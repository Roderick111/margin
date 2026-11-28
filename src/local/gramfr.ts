import type { Diagnostic, LocalGrammarEngine } from "../core/local";

export type GramfrDiagnostic = {
  rule_id: string;
  category: "grammar" | "spelling" | "typography" | "style";
  span: { start: number; end: number };
  message: string;
  suggestions: string[];
};
type Task = { wasm: ArrayBuffer } | { text: string };
export type GramfrRequest = Task & { id: number };
export type GramfrReply = { id: number } & ({ result: GramfrDiagnostic[] } | { error: string });

function utf16Offsets(text: string) {
  const offsets = new Map([[0, 0]]);
  let byte = 0, index = 0;
  for (const scalar of text) {
    const value = scalar.codePointAt(0)!;
    byte += value < 0x80 ? 1 : value < 0x800 ? 2 : value < 0x10000 ? 3 : 4;
    index += scalar.length;
    offsets.set(byte, index);
  }
  return offsets;
}

export function createGramfrEngine(worker: Worker, wasm: ArrayBuffer): LocalGrammarEngine {
  type Pending = { resolve: (result: GramfrDiagnostic[]) => void; reject: (error: Error) => void };
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let failure: Error | undefined;
  function stop(error: Error) {
    failure = error;
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    worker.terminate();
  }
  worker.onmessage = ({ data }: MessageEvent<GramfrReply>) => {
    const task = pending.get(data.id);
    if (!task) return;
    pending.delete(data.id);
    if ("error" in data) task.reject(new Error(data.error));
    else task.resolve(data.result);
  };
  worker.onerror = event => {
    event.preventDefault();
    stop(new Error(event.message || "French proofreading worker failed"));
  };
  worker.onmessageerror = () => stop(new Error("Could not read French proofreading results"));

  function request(task: Task): Promise<GramfrDiagnostic[]> {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, ...task } satisfies GramfrRequest, "wasm" in task ? [task.wasm] : []);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }
  const canonicalWord = (word: string) => word.normalize("NFC").toLowerCase().replace(/['ʼ]/g, "’");
  return {
    id: "gramfr",
    supportedLanguages: ["fr"],
    async initialize() { await request({ wasm }); },
    async analyze({ text }, { dictionary }) {
      const results = await request({ text });
      if (!results.length) return [];
      const offsets = utf16Offsets(text);
      const personal = new Set(dictionary.map(canonicalWord));
      const findings: Diagnostic[] = [];
      for (const result of results) {
        const from = offsets.get(result.span.start), to = offsets.get(result.span.end);
        if (from === undefined || to === undefined || from >= to) continue;
        const quote = text.slice(from, to);
        if (result.category === "spelling" && personal.has(canonicalWord(quote))) continue;
        const replacement = result.suggestions.length === 1 ? result.suggestions[0] : undefined;
        findings.push({
          from, to, quote, ruleId: result.rule_id, kind: result.category,
          message: result.message, replacement: replacement === quote ? undefined : replacement,
        });
      }
      return findings.slice(0, 25);
    },
    async dispose() { stop(new Error("French proofreading worker disposed")); },
  };
}
