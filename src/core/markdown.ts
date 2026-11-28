import { fromMarkdown } from "mdast-util-from-markdown";

export type Span = { from: number; to: number };
export type Prose = Span & { text: string; blockFrom?: number; blockType?: string };
export type Target = Prose & { id: string; basis: Prose; uniqueBasis: boolean; before: string; after: string };

type Node = {
  type: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
const excluded = new Set([
  "blockquote", "code", "definition", "footnoteDefinition", "footnoteReference",
  "html", "image", "imageReference", "inlineCode", "inlineMath", "math", "yaml",
  "linkReference",
]);
const prose = new Set(["heading", "paragraph", "tableCell"]);
// CommonMark supplies the structural ranges. Obsidian-only syntax is masked separately.
const privateSyntax = [
  /(?<![^])\uFEFF?---[ \t]*\r?\n[^]*?(?:^(?:---|\.\.\.)[ \t]*\r?$|$(?![^]))/gm,
  /%%[^]*?(?:%%|$(?![^]))/g,
  /!?\[\[[^\n]*?(?:\]\]|$)/gm,
  /(?<!\S)\^[\w-]+(?=\s*$)/gm,
  /\$\$[^]*?(?:\$\$|$(?![^]))/g,
  /(?<!\\)\$(?!\s)(?:\\.|[^$\n\\])+?\$/g,
  /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>"`]+/gi,
];

function span(node: Node): Span | null {
  const from = node.position?.start.offset;
  const to = node.position?.end.offset;
  return from === undefined || to === undefined ? null : { from, to };
}

export function proseRegions(source: string): Prose[] {
  const tree = fromMarkdown(source);
  const result: Prose[] = [];
  const pluginSyntax = privateSyntax.flatMap(pattern => Array.from(source.matchAll(pattern), match => ({
    from: match.index,
    to: match.index + match[0].length,
  }))).sort((a, b) => a.from - b.from);
  let syntaxIndex = 0;

  function add(from: number, to: number, blockFrom: number, blockType: string) {
    if (from >= to) return;
    const raw = source.slice(from, to);
    const text = raw.trim();
    if (!/\p{L}/u.test(text)) return;
    const start = from + raw.length - raw.trimStart().length;
    result.push({ from: start, to: start + text.length, text, blockFrom, blockType });
  }

  function visit(node: Node) {
    if (excluded.has(node.type)) return;
    if (!prose.has(node.type)) {
      node.children?.forEach(visit);
      return;
    }
    const range = span(node);
    if (!range) return;
    const cuts: Span[] = [];
    function collect(child: Node) {
      // Exclude complete links so raw URLs and vault paths never enter the request.
      if (excluded.has(child.type) || child.type === "link") {
        const cut = span(child);
        if (cut) cuts.push(cut);
      } else {
        child.children?.forEach(collect);
      }
    }
    node.children?.forEach(collect);
    while (pluginSyntax[syntaxIndex]?.to <= range.from) syntaxIndex++;
    for (let i = syntaxIndex; pluginSyntax[i]?.from < range.to; i++) cuts.push(pluginSyntax[i]);
    let cursor = range.from;
    for (const cut of cuts.sort((a, b) => a.from - b.from)) {
      add(cursor, Math.min(cut.from, range.to), range.from, node.type);
      cursor = Math.max(cursor, cut.to);
    }
    add(cursor, range.to, range.from, node.type);
  }

  tree.children.forEach(visit);
  return result;
}

export function reviewTargets(source: string, selection?: Span, contextWords = 0): Target[] {
  const regions = proseRegions(source);
  const frequencies = new Map<string, number>();
  for (const { text } of regions) frequencies.set(text, (frequencies.get(text) ?? 0) + 1);
  const targets = regions.flatMap(basis => {
    const from = Math.max(basis.from, selection?.from ?? basis.from);
    const to = Math.min(basis.to, selection?.to ?? basis.to);
    const text = from < to ? source.slice(from, to) : "";
    if (!/\p{L}/u.test(text)) return [];
    return [{ from, to, text, basis, uniqueBasis: frequencies.get(basis.text) === 1, before: "", after: "" }];
  }).map((block, index) => ({ ...block, id: `p${index + 1}` }));
  if (!selection || !targets.length || contextWords <= 0) return targets;

  const first = targets[0], last = targets[targets.length - 1];
  const start = first.basis.blockFrom, end = last.basis.blockFrom;
  const preceding = regions.filter(region => region.blockType === "paragraph" && region.to <= selection.from && region.blockFrom !== start);
  const prior = preceding[preceding.length - 1];
  const next = regions.find(region => region.blockType === "paragraph" && region.from >= selection.to && region.blockFrom !== end);
  let remaining = contextWords;
  function take(parts: string[]) {
    const text = parts.map(part => part.trim()).filter(Boolean).join(" ");
    const words = text.match(/\S+/gu)?.length ?? 0;
    if (words > remaining || text.length > 12000) return "";
    remaining -= words;
    return text;
  }
  const beforeSame = take(regions.filter(region => region.blockFrom === start && region.from < first.from)
    .map(region => source.slice(region.from, Math.min(region.to, first.from))));
  const afterSame = take(regions.filter(region => region.blockFrom === end && region.to > last.to)
    .map(region => source.slice(Math.max(region.from, last.to), region.to)));
  const before = prior ? take(regions.filter(region => region.blockFrom === prior.blockFrom).map(region => region.text)) : "";
  const after = next ? take(regions.filter(region => region.blockFrom === next.blockFrom).map(region => region.text)) : "";
  first.before = [before, beforeSame].filter(Boolean).join("\n\n");
  last.after = [afterSame, after].filter(Boolean).join("\n\n");
  return targets;
}
