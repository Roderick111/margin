import { editorInfoField, MarkdownView } from "obsidian";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { digest, reanchor, type Card } from "../core/review";
import type { Review } from "../core/store";
import type { Span } from "../core/markdown";
import { mapReviewedSelection, type ReviewedSelection } from "./review-selection";

type Mark = Span & { id: string; evidence: number; quote: string; category: Card["category"] };
type Marks = {
  path: string;
  review?: Review;
  items: Mark[];
  decorations: ReturnType<typeof Decoration.set>;
};

const replaceMarks = StateEffect.define<Omit<Marks, "decorations">>();
const empty: Marks = { path: "", items: [], decorations: Decoration.none };

function render(path: string, review: Review | undefined, items: Mark[]): Marks {
  const open = new Set(review?.cards.filter(card => card.state === "open" && !card.hideHighlight).map(card => card.id));
  return {
    path, review, items,
    decorations: Decoration.set(items.filter(item => open.has(item.id)).map(({ from, to, category, id }) =>
      Decoration.mark({ class: "margin-mark", attributes: { "data-category": category, "data-margin-id": id } })
        .range(from, to)), true),
  };
}

export const highlights = StateField.define<Marks>({
  create: () => empty,
  update(previous, transaction) {
    const path = transaction.state.field(editorInfoField, false)?.file?.path;
    let next = previous.path === path ? previous : empty;
    if (next.items.length && transaction.docChanged) {
      const { changes, newDoc, startState } = transaction;
      const touched = new Set<Mark>();
      changes.iterChangedRanges((from, to) => {
        for (const mark of next.items) {
          if (from < mark.to && to > mark.from) touched.add(mark);
        }
      });
      const items = next.items.flatMap(mark => {
        if (touched.has(mark)) return [];
        const from = changes.mapPos(mark.from, 1);
        const to = changes.mapPos(mark.to, -1);
        const matches = newDoc.sliceString(from, to) === mark.quote;
        const joinsWord = (before: string, after: string, edge: string) =>
          /[\p{L}\p{N}\p{M}]/u.test(edge) && !/[\p{L}\p{N}\p{M}]/u.test(before) && /[\p{L}\p{N}\p{M}]/u.test(after);
        const joinsLeft = joinsWord(
          startState.doc.sliceString(Math.max(0, mark.from - 1), mark.from),
          newDoc.sliceString(Math.max(0, from - 1), from), mark.quote[0],
        );
        const joinsRight = joinsWord(
          startState.doc.sliceString(mark.to, Math.min(startState.doc.length, mark.to + 1)),
          newDoc.sliceString(to, Math.min(newDoc.length, to + 1)), mark.quote.slice(-1),
        );
        return matches && !joinsLeft && !joinsRight ? [{ ...mark, from, to }] : [];
      });
      next = render(next.path, next.review, items);
    }
    for (const effect of transaction.effects) {
      if (effect.is(replaceMarks)) {
        const value = effect.value;
        next = value.path === path ? render(value.path, value.review, value.items) : empty;
      }
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field, state => state.decorations),
});

function editorView(view: MarkdownView) {
  return (view.editor as typeof view.editor & { cm?: EditorView })?.cm;
}

type NoteSelection = ReviewedSelection & { path: string };
const rememberSelection = StateEffect.define<NoteSelection>();

export const reviewedSelection = StateField.define<NoteSelection | undefined>({
  create: () => undefined,
  update(previous, transaction) {
    const path = transaction.state.field(editorInfoField, false)?.file?.path;
    const pinned = transaction.effects.find(effect => effect.is(rememberSelection));
    if (pinned && pinned.value.path === path) return pinned.value;
    if (!previous || previous.path !== path) return undefined;
    return transaction.docChanged ? mapReviewedSelection(previous, transaction.changes) : previous;
  },
});

export function readReviewedSelection(view: MarkdownView) {
  const pinned = editorView(view)?.state.field(reviewedSelection, false);
  return pinned?.path === view.file?.path ? pinned : undefined;
}

export function pinReviewedSelection(view: MarkdownView, range: Span) {
  const cm = editorView(view);
  const path = view.file?.path;
  if (cm && path) cm.dispatch({ effects: rememberSelection.of({ ...range, path, id: crypto.randomUUID() }) });
}

export function highlightEvents(
  select: (view: MarkdownView, id: string) => void,
  changed: (view: MarkdownView) => void,
) {
  return [
    EditorView.domEventHandlers({
      click(event, cm) {
        const target = event.target as HTMLElement | null;
        const id = target?.closest?.("[data-margin-id]")?.getAttribute("data-margin-id");
        const view = cm.state.field(editorInfoField, false);
        if (id && view instanceof MarkdownView) select(view, id);
        return false;
      },
    }),
    EditorView.updateListener.of(update => {
      const before = update.startState.field(highlights, false);
      const after = update.state.field(highlights, false);
      const view = update.state.field(editorInfoField, false);
      if ((before !== after || update.selectionSet) && view instanceof MarkdownView) {
        queueMicrotask(() => changed(view));
      }
    }),
  ];
}

type Pending = { path: string; review?: Review; states?: string };

export class HighlightSync {
  private requests = new WeakMap<EditorView, Pending>();
  private stopped = false;

  stop() { this.stopped = true; }

  tracked(view: MarkdownView, review: Review, id: string, evidence = 0): Span | null | undefined {
    const state = editorView(view)?.state.field(highlights, false);
    if (state?.review !== review || state.path !== view.file?.path) return undefined;
    return state.items.find(item => item.id === id && item.evidence === evidence) ?? null;
  }

  refresh(view: MarkdownView, review?: Review) {
    const cm = editorView(view);
    const path = view.file?.path;
    if (!cm || !path || view.getMode() !== "source" || !cm.state.field(highlights, false)) return;

    const states = review?.cards.map(card => card.state).join(",");
    const previous = this.requests.get(cm);
    if (previous && previous.path === path && previous.review === review && previous.states === states) return;

    const pending: Pending = { path, review, states };
    this.requests.set(cm, pending);
    queueMicrotask(() => { void this.apply(view, cm, pending); });
  }

  private async apply(view: MarkdownView, cm: EditorView, pending: Pending) {
    const { path, review } = pending;
    const isCurrent = () => !this.stopped && this.requests.get(cm) === pending && view.file?.path === path
      && view.getMode() === "source" && editorView(view) === cm && !!cm.state.field(highlights, false);
    if (!isCurrent()) return;
    const current = cm.state.field(highlights);
    const replace = (items: Mark[], nextReview?: Review) =>
      cm.dispatch({ effects: replaceMarks.of({ path, review: nextReview, items }) });
    if (current.path === path && current.review === review) {
      replace(current.items, review);
      return;
    }
    if (current.items.length) replace([]);
    if (!review?.cards.length) return;

    const doc = cm.state.doc;
    const source = doc.toString();
    const snapshot = await digest(source);
    if (!isCurrent()) return;
    if (doc !== cm.state.doc) {
      this.requests.delete(cm);
      this.refresh(view, review);
      return;
    }
    const items = review.cards.flatMap(({ anchor, evidence, category, id, state, snapshotId }) =>
      state === "outdated" ? [] : [anchor, ...evidence ?? []].flatMap((entry, index) => {
        const range = reanchor(source, entry, snapshot === (snapshotId ?? review.snapshot));
        return range ? [{ ...range, category, id, evidence: index, quote: entry.quote }] : [];
      }));
    replace(items, review);
  }
}
