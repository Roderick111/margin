import type { DataAdapter } from "obsidian";
import type { Detector } from "../core/language";
import type { LocalGrammarEngine } from "../core/local";
import { createGramfrEngine } from "../local/gramfr";

async function loadModule(adapter: DataAdapter, directory: string, file: string) {
  const code = await adapter.read(directory + "/" + file);
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadDetector(adapter: DataAdapter, directory: string): Promise<Detector> {
  const module = await loadModule(adapter, directory, "detector.mjs");
  return module.detect;
}

export async function loadEngine(adapter: DataAdapter, directory: string, language: "en" | "fr"): Promise<LocalGrammarEngine> {
  if (language === "fr") {
    const [script, bytes] = await Promise.all([
      adapter.read(directory + "/gramfr-worker.mjs"),
      adapter.readBinary(directory + "/gramfr_bg.wasm"),
    ]);
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    try {
      return createGramfrEngine(new Worker(url, { type: "module" }), bytes);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const module = await loadModule(adapter, directory, "harper.mjs");
  return module.createEngine();
}
