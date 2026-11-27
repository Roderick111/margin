import { ItemView, type WorkspaceLeaf } from "obsidian";
import { useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Card, Lifecycle, Scope } from "../core/review";
import type { Review } from "../core/store";

export const sidebarType = "margin-review";
export type Job = { status: "working" | "failed"; message: string; scope: Scope; fresh: boolean };
export type SidebarProps = {
  title: string | null;
  review?: Review;
  job?: Job;
  editorReady: boolean;
  hasSelection: boolean;
  changed: string[];
  selected?: { id: string; serial: number };
  reviewSelection: () => void;
  reviewNote: () => void;
  retry: () => void;
  cancel: () => void;
  jump: (id: string) => void;
  update: (id: string, state: Lifecycle) => void;
};

const categoryLabel = { error: "Language error", usage: "Usage", clarity: "Clarity", style: "Style", reasoning: "Reasoning" };

function ObservationCard({ card, selection, changed, jump, update }: {
  card: Card;
  selection?: number;
  changed: boolean;
} & Pick<SidebarProps, "jump" | "update">) {
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selection !== undefined) article.current?.scrollIntoView({ block: "nearest" });
  }, [selection]);
  const closed = card.state === "resolved" || card.state === "dismissed";
  const unavailable = changed || card.state === "outdated";
  const label = closed ? card.state === "resolved" ? "Addressed" : "Dismissed" : unavailable ? "Source changed" : "";
  return <article ref={article} className="margin-card" data-category={card.category} data-selected={selection !== undefined}>
    <header className="margin-card-header">
      <div className="margin-meta">
        <span className="margin-category">{categoryLabel[card.category]}</span>
        <span>{card.intervention}</span>
        {card.certainty !== "high" && <span>{card.certainty === "uncertain" ? "Uncertain" : "Context dependent"}</span>}
        {label && <span>{label}</span>}
      </div>
      {!closed && <button type="button" className="margin-dismiss" aria-label="Dismiss observation" title="Dismiss observation"
        onClick={() => update(card.id, "dismissed")}>×</button>}
    </header>
    {unavailable ? <p className="margin-quote">{card.anchor.quote}</p> :
      <button type="button" className="margin-quote" onClick={() => jump(card.id)} title="Select source passage">{card.anchor.quote}</button>}
    <p className="margin-observation">{card.observation}</p>
    {!closed && <div className="margin-details">
      {card.hint && <details className="margin-hint"><summary>Show hint</summary><p>{card.hint}</p></details>}
      {card.explanation && <details><summary>Show explanation</summary><p>{card.explanation}</p></details>}
      {card.correction && <details><summary>Reveal correction</summary>
        <p><del>{card.correction.original}</del>{card.correction.replacement && <> → <ins>{card.correction.replacement}</ins></>}</p>
      </details>}
    </div>}
    <div className="margin-actions">
      {closed ? <button type="button" onClick={() => update(card.id, "open")}>Reopen</button> :
        <button type="button" onClick={() => update(card.id, "resolved")}>Mark addressed</button>}
    </div>
  </article>;
}

function Sidebar(props: SidebarProps) {
  const { title, review, job, selected, changed } = props;
  const active = review?.cards.filter(card => card.state !== "resolved" && card.state !== "dismissed") ?? [];
  const closed = review?.cards.filter(card => card.state === "resolved" || card.state === "dismissed") ?? [];
  const card = (item: Card) => <ObservationCard key={item.id} card={item}
    selection={selected?.id === item.id && item.state === "open" ? selected.serial : undefined}
    changed={changed.includes(item.id)} jump={props.jump} update={props.update} />;
  return <section className="margin-sidebar" aria-label="Writing feedback">
    <div className="margin-header">
      <button type="button" className="margin-primary" disabled={!props.hasSelection || job?.status === "working"}
        onClick={props.reviewSelection}>Analyze selection</button>
      <button type="button" disabled={!props.editorReady || job?.status === "working"} onClick={props.reviewNote}>Review note</button>
    </div>
    {job && <div className="margin-job" role={job.status === "failed" ? "alert" : "status"}>
      <p>{job.message}</p>
      {job.status === "working"
        ? <button type="button" onClick={props.cancel}>Cancel</button>
        : <button type="button" disabled={!props.editorReady} onClick={props.retry}>Retry</button>}
    </div>}
    {!review && !job && <p className="margin-muted">{props.editorReady
      ? "Select text or review the whole note."
      : "Open a Markdown note in editing mode."}</p>}
    {review && <div key={review.id} className="margin-feed">
      <p className="margin-muted" title={title ?? undefined}>
        {review.scope === "selection" ? "Selection" : "Note"}
        {" · "}{active.length} {active.length === 1 ? "observation" : "observations"}
      </p>
      {!review.cards.length && <p>No observations for this passage.</p>}
      {!!review.rejected && <p className="margin-muted">Some feedback could not be matched to the source.</p>}
      {active.map(card)}
      {!!closed.length && <details className="margin-closed">
        <summary>Past observations ({closed.length})</summary>
        {closed.map(card)}
      </details>}
    </div>}
  </section>;
}

export class MarginView extends ItemView {
  private root?: Root;
  constructor(leaf: WorkspaceLeaf, private readonly state: () => SidebarProps) {
    super(leaf);
  }
  getViewType() { return sidebarType; }
  getDisplayText() { return "Writing feedback"; }
  getIcon() { return "notebook-pen"; }
  async onOpen() {
    this.root = createRoot(this.contentEl);
    this.refresh();
  }
  refresh() {
    this.root?.render(<Sidebar {...this.state()} />);
  }
  async onClose() {
    this.root?.unmount();
    this.root = undefined;
  }
}
