export type Language = "en" | "fr" | "other" | "unknown";
export type LanguageDecision = { language: Language; score?: number; source: "automatic" | "inherited" | "manual" };
export type Candidate = { lang: string; accuracy: number };
export type Detector = (text: string) => readonly Candidate[];
export type PreviousLanguage = { text: string; decision: LanguageDecision };
export const thresholds = { letters: 50, score: .70, gap: .20 };

const letters = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;
const languageOf = (lang: string): Language => lang === "en" || lang === "fr" ? lang : lang ? "other" : "unknown";

export function languageRouter(detect: Detector) {
  const cache = new Map<string, { top?: Candidate; next?: Candidate }>();
  function rank(text: string) {
    const cached = cache.get(text);
    if (cached) return cached;
    const [top, next] = [...detect(text)].sort((a, b) => b.accuracy - a.accuracy);
    const result = { top, next };
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(text, result);
    return result;
  }
  function strong(text: string): LanguageDecision {
    const { top, next } = rank(text);
    const score = top?.accuracy;
    const reliable = top && top.accuracy >= thresholds.score && top.accuracy - (next?.accuracy ?? 0) >= thresholds.gap;
    return { language: reliable ? languageOf(top.lang) : "unknown", score, source: "automatic" };
  }
  function stabilize(text: string, decision: LanguageDecision, previous?: PreviousLanguage): LanguageDecision {
    if (decision.language !== "unknown" || !previous || previous.text === text ||
      !["en", "fr"].includes(previous.decision.language)) return decision;
    const { top } = rank(text);
    if (top && languageOf(top.lang) !== previous.decision.language) return decision;
    let left = 0, right = 0;
    const limit = Math.min(text.length, previous.text.length);
    while (left < limit && text[left] === previous.text[left]) left++;
    while (left + right < limit && text[text.length - right - 1] === previous.text[previous.text.length - right - 1]) right++;
    return Math.max(text.length, previous.text.length) - left - right <= 4 && left + right >= 40
      ? { ...previous.decision, source: "inherited" } : decision;
  }
  return (document: string, paragraphs: string[], override?: "en" | "fr", previous: PreviousLanguage[] = []) => {
    if (override) return paragraphs.map((): LanguageDecision => ({ language: override, source: "manual" }));
    const prior = letters(document) >= thresholds.letters ? strong(document).language : "unknown";
    return paragraphs.map((text, i): LanguageDecision => {
      const length = letters(text);
      if (length >= thresholds.letters) return stabilize(text, strong(text), previous[i]);
      const { top } = rank(text);
      if (length >= 16 && top && top.accuracy >= .45 && languageOf(top.lang) !== prior) {
        const decision = strong(text);
        return decision.language === "en" && (length < 25 || top.accuracy < .85)
          ? { language: "unknown", source: "automatic" } : decision;
      }
      return { language: prior, source: prior === "unknown" ? "automatic" : "inherited" };
    });
  };
}

export function hasForeignSentence(text: string, detect: Detector, language: "en" | "fr") {
  return text.split(/(?<=[.!?])\s+/).some(sentence => {
    if (letters(sentence) < 24) return false;
    const [top, next] = [...detect(sentence)].sort((a, b) => b.accuracy - a.accuracy);
    return top && top.lang !== language && top.accuracy >= thresholds.score &&
      top.accuracy - (next?.accuracy ?? 0) >= thresholds.gap;
  });
}
