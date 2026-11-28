import { hasForeignSentence, languageRouter, type Detector, type LanguageDecision, type PreviousLanguage } from "./language";
import { proseRegions, type Prose, type Span } from "./markdown";
import type { Card, Prepared } from "./review";

export type LocalOptions = {
  localEnabled: boolean;
  detectorEnabled: boolean;
  dialect: "American" | "British" | "Canadian" | "Australian";
  dictionary: string[];
  override?: "en" | "fr";
};
export type Diagnostic = Span & { quote: string; ruleId: string; kind: string; message: string; explanation?: string; replacement?: string };
export interface LocalGrammarEngine {
  id: string;
  supportedLanguages: readonly string[];
  initialize(): Promise<void>;
  analyze(region: Prose, options: LocalOptions): Promise<Diagnostic[]>;
  dispose(): Promise<void>;
}
export type Region = { prose: Prose; decision: LanguageDecision; coverage: string | null; findings: Diagnostic[] };
export type LocalResult = { regions: Region[]; unavailable: boolean };
const unknown: LanguageDecision = { language: "unknown", source: "automatic" };

export class LocalAnalysis {
  private route?: ReturnType<typeof languageRouter>;
  private detector?: Detector;
  private loadDetector?: Promise<void>;
  private engines = new Map<"en" | "fr", Promise<LocalGrammarEngine>>();
  private history = new Map<string, PreviousLanguage[]>();
  private cache = new Map<string, Promise<Diagnostic[]>>();
  private revision = 0;
  private stopped = false;
  private queue = Promise.resolve<unknown>(undefined);

  constructor(
    private readonly getDetector: () => Promise<Detector>,
    private readonly getEngine: (language: "en" | "fr") => Promise<LocalGrammarEngine>,
  ) {}

  async analyze(source: string, options: LocalOptions, obsolete = () => false, documentId?: string): Promise<LocalResult> {
    if (this.stopped || source.length > 100_000) return { regions: [], unavailable: false };
    const pieces = proseRegions(source);
    if (!pieces.length) return { regions: [], unavailable: false };
    const paragraphs: Prose[][] = [];
    for (const piece of pieces) {
      const previous = paragraphs[paragraphs.length - 1];
      const end = previous?.[previous.length - 1].to;
      if (previous && !source.slice(end, piece.from).includes("\n")) previous.push(piece);
      else paragraphs.push([piece]);
    }
    const texts = paragraphs.map(parts => parts.map(part => part.text).join(" "));
    let unavailable = false;
    if (!options.override && options.detectorEnabled) {
      try {
        this.loadDetector ??= this.getDetector().then(detect => {
          this.detector = detect;
          this.route = languageRouter(detect);
        });
        await this.loadDetector;
      } catch { unavailable = true; }
    }
    const decisions = options.override
      ? paragraphs.map((): LanguageDecision => ({ language: options.override!, source: "manual" }))
      : texts.map(() => unknown);
    if (!options.override && options.detectorEnabled && this.route) {
      try {
        const previous = documentId ? this.history.get(documentId) : undefined;
        const routed = this.route(texts.join("\n\n"), texts, undefined, previous);
        routed.forEach((decision, i) => { decisions[i] = decision; });
        if (documentId && !obsolete()) {
          this.history.delete(documentId);
          this.history.set(documentId, texts.map((text, i) => ({ text, decision: decisions[i] })));
          if (this.history.size > 12) this.history.delete(this.history.keys().next().value!);
        }
      }
      catch { unavailable = true; }
    }
    const regions: Region[] = [];
    for (const [index, parts] of paragraphs.entries()) {
      if (obsolete() || this.stopped) break;
      const decision = decisions[index];
      const { language } = decision;
      const supported = language === "en" || language === "fr";
      const mixed = supported && !options.override && options.detectorEnabled && this.detector
        && hasForeignSentence(texts[index], this.detector, language);
      for (const prose of parts) {
        const region: Region = { prose, decision, coverage: null, findings: [] };
        regions.push(region);
        if (!options.localEnabled || !supported || mixed || obsolete()) continue;
        if (prose.text.length > 12_000) continue;
        try {
          let promise = this.engines.get(language);
          if (!promise) {
            promise = this.getEngine(language).then(async engine => {
              try {
                if (!this.stopped) await engine.initialize();
                return engine;
              } catch (error) {
                await engine.dispose();
                throw error;
              }
            });
            this.engines.set(language, promise);
          }
          const engine = await promise;
          if (obsolete() || this.stopped || !engine.supportedLanguages.includes(decision.language)) continue;
          const key = JSON.stringify([this.revision, engine.id, options.dialect, options.dictionary, prose.text]);
          let diagnostics = this.cache.get(key);
          if (!diagnostics) {
            diagnostics = this.queue.then(() => {
              if (this.stopped) return [];
              return engine.analyze(prose, options);
            });
            this.queue = diagnostics.catch(() => {});
            this.cache.set(key, diagnostics);
            if (this.cache.size > 128) this.cache.delete(this.cache.keys().next().value!);
          }
          const found = await diagnostics;
          if (obsolete() || this.stopped) return { regions: [], unavailable: false };
          region.findings = found.filter(finding => finding.from >= 0 && finding.to > finding.from
            && finding.to <= prose.text.length && prose.text.slice(finding.from, finding.to) === finding.quote);
          region.coverage = engine.id;
        } catch { unavailable = true; }
      }
    }
    return { regions, unavailable };
  }

  invalidate() { this.revision++; this.cache.clear(); this.history.clear(); }

  async dispose() {
    this.stopped = true;
    await this.queue;
    await Promise.allSettled([...this.engines.values()].map(promise => promise.then(engine => engine.dispose())));
  }
}

export function localCards(analysis: LocalResult, snapshot: string, states: Record<string, string>): Card[] {
  const counts = new Map<string, number>();
  for (const { prose } of analysis.regions) counts.set(prose.text, (counts.get(prose.text) ?? 0) + 1);
  const cards: Card[] = [];
  for (const { prose, findings, coverage, decision } of analysis.regions) {
    for (const finding of findings) {
      const before = prose.text.slice(Math.max(0, finding.from - 32), finding.from);
      const after = prose.text.slice(finding.to, finding.to + 32);
      const key = JSON.stringify([finding.ruleId, before, finding.quote, after]);
      const id = "local:" + prose.from + ":" + finding.from + ":" + finding.ruleId;
      const state = states[key];
      cards.push({
        id, state: state === "resolved" || state === "dismissed" ? state : "open",
        source: "local", engineId: coverage ?? undefined, language: decision.language, snapshotId: snapshot, localKey: key,
        blockId: "", quote: finding.quote, contextPrefix: null, contextSuffix: null,
        category: finding.kind === "usage" || finding.kind === "style" ? finding.kind : "error", intervention: "recommended",
        certainty: "context_dependent", observation: finding.message, hint: null,
        explanation: finding.explanation ?? null, ruleId: finding.ruleId, pattern: null,
        correction: finding.replacement === undefined ? null : { original: finding.quote, replacement: finding.replacement },
        anchor: {
          from: prose.from + finding.from, to: prose.from + finding.to, quote: finding.quote,
          relativeFrom: finding.from, basis: prose.text, uniqueBasis: counts.get(prose.text) === 1,
        },
      });
    }
  }
  return cards;
}

export function attachCoverage(prepared: Prepared, analysis: LocalResult) {
  for (const [index, target] of prepared.targets.entries()) {
    const region = analysis.regions.find(({ prose }) => prose.from === target.basis.from && prose.to === target.basis.to);
    if (!region) continue;
    const block = prepared.input.blocks[index];
    block.language = region.decision.language;
    block.localCoverage = region.coverage ?? "none";
    const local = region.findings.filter(finding =>
      target.from <= region.prose.from + finding.from && target.to >= region.prose.from + finding.to)
      .slice(0, 8);
    prepared.localCorrections.set(target.id, local.flatMap(finding =>
      finding.replacement === undefined ? [] : [{ quote: finding.quote, replacement: finding.replacement }]));
    block.findings = local.map((finding, i) => ({
        id: target.id + "-l" + (i + 1), quote: finding.quote, kind: finding.kind,
      }));
  }
}
