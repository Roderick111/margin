import type { ChangeDesc } from "@codemirror/state";
import type { Span } from "../core/markdown";

export type ReviewedSelection = Span & { id: string };
export type SelectionTarget = { range: Span; id?: string; retained: boolean };

export function selectionTarget(live: Span, reviewed?: ReviewedSelection): SelectionTarget | undefined {
  if (live.from < live.to) {
    const sameRange = reviewed?.from === live.from && reviewed.to === live.to;
    return { range: live, id: sameRange ? reviewed.id : undefined, retained: false };
  }
  if (reviewed && reviewed.from < reviewed.to) {
    return { range: { from: reviewed.from, to: reviewed.to }, id: reviewed.id, retained: true };
  }
}

export function mapReviewedSelection<T extends ReviewedSelection>(selection: T, changes: ChangeDesc): T {
  return { ...selection, from: changes.mapPos(selection.from, -1), to: changes.mapPos(selection.to, 1) };
}
