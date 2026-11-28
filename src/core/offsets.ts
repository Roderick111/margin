import type { Span } from "./markdown";

export function scalarOffsets(text: string) {
  const offsets = [0];
  for (const scalar of text) offsets.push(offsets[offsets.length - 1] + scalar.length);
  return offsets;
}

export function diagnosticSpan(text: string, offsets: readonly number[], start: number, end: number, quote: string): Span | null {
  // Harper's JS build can expose UTF-16 offsets even though its Rust spans use scalars.
  if (quote && start < end && start >= 0 && end <= text.length && text.slice(start, end) === quote) {
    return { from: start, to: end };
  }
  const from = offsets[start], to = offsets[end];
  return quote && from !== undefined && to !== undefined && from < to && text.slice(from, to) === quote
    ? { from, to } : null;
}
