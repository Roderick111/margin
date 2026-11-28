import system from "../prompts/system.md";
import contract from "../prompts/review-contract.md";
import grammar from "../prompts/passes/grammar.md";
import lexical from "../prompts/passes/lexical.md";
import agency from "../prompts/passes/agency.md";
import flow from "../prompts/passes/flow.md";
import concision from "../prompts/passes/concision.md";
import emphasis from "../prompts/passes/emphasis.md";
import repetition from "../prompts/passes/repetition.md";
import structure from "../prompts/passes/structure.md";

export const sharedInstructions = system + "\n\n" + contract;
export const passIds = ["grammar", "lexical", "agency", "flow", "concision", "emphasis", "repetition", "structure"] as const;
export type PassId = typeof passIds[number];

export const passes = {
  grammar: define("Grammar", "Is the language correct?", 1, grammar,
    "spelling", "agreement", "verb_form", "syntax", "determiner", "preposition", "punctuation", "typography", "other_mechanics"),
  lexical: define("Vocabulary & idiom", "Does the wording express the intended meaning naturally and precisely?", 1, lexical,
    "semantic_scope", "collocation", "idiom", "connotation", "register", "cross_language_interference"),
  agency: define("Characters & actions", "Do subjects and verbs reveal who does what?", 1, agency,
    "subject_actor", "nominalization", "light_verb", "voice", "syntactic_distance"),
  flow: define("Information flow", "Can the reader follow the progression of ideas?", 1, flow,
    "given_new", "topic_progression", "reference", "logical_connection", "premature_information"),
  concision: define("Concision", "Which words contribute little or duplicate meaning?", 1, concision,
    "semantic_redundancy", "empty_qualification", "metadiscourse", "periphrasis", "unnecessary_detail"),
  emphasis: define("Emphasis & rhythm", "Does syntax direct the reader's attention appropriately?", 1, emphasis,
    "end_focus", "clause_weight", "syntactic_balance", "cadence", "perspective"),
  repetition: define("Repetition & cohesion", "Does recurrence help continuity or become distracting?", 1, repetition,
    "lexical_recurrence", "syntactic_recurrence", "motif", "terminological_consistency", "semantic_recurrence"),
  structure: define("Structure & coherence", "Do the parts work together toward the purpose?", 1, structure,
    "paragraph_function", "progression", "missing_bridge", "misplaced_material", "proportionality"),
} satisfies Record<PassId, ReturnType<typeof define>>;

function define(label: string, question: string, version: number, prompt: string, ...techniques: string[]) {
  return { label, question, version, prompt, techniques };
}

export function passInstructions(id: PassId) {
  const { prompt, techniques } = passes[id];
  return sharedInstructions + "\n\n" + prompt + "\n\nAllowed techniqueId values: " + techniques.join(", ") + ".";
}
