import { ItemView, type WorkspaceLeaf } from "obsidian";
import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { lensLabels, type Card, type Lifecycle, type Scope, type WritingContext } from "../core/review";
import { passes, type PassId } from "../core/passes";
import type { Review } from "../core/store";
import { findingType } from "../core/ignored-findings";

export const sidebarType = "margin-review";
export type PassRow = {
  id: PassId;
  status: "pending" | "queued" | "running" | "complete" | "empty" | "stale" | "partial" | "failed";
  count: number;
  disabled: boolean;
  reason?: string;
};
export type SidebarProps = {
  notePath?: string;
  scope: Scope;
  setScope: (scope: Scope) => void;
  pass: PassId;
  selectPass: (id: PassId) => void;
  rows: PassRow[];
  complete: number;
  words?: number;
  retainedSelection: boolean;
  languages: string[];
  covered: number;
  regions: number;
  scopeMessage?: string;
  writingContext: WritingContext;
  contextWords: number;
  setWritingContext: (context: Partial<WritingContext>) => void;
  language: "auto" | "en" | "fr";
  setLanguage: (language: "auto" | "en" | "fr") => void;
  localStatus?: string;
  review?: Review;
  ignoredCount: number;
  stale: boolean;
  local: Card[];
  history: Review[];
  editorReady: boolean;
  changed: string[];
  selected?: { id: string; serial: number };
  run: (id: PassId) => void;
  runAll: () => void;
  calls: number;
  canRunAll: boolean;
  activity?: { label: string; remaining: number };
  cancel: () => void;
  jump: (id: string, evidence?: number) => void;
  update: (id: string, state: Lifecycle) => void;
  ignoreType: (id: string) => void;
};

const categoryLabel = { error: "Language error", usage: "Usage", clarity: "Clarity", style: "Style", reasoning: "Reasoning" };

function ObservationCard({ card, selection, changed, stale = false, jump, update, ignoreType }: {
  card: Card;
  selection?: number;
  changed: boolean;
  stale?: boolean;
} & Pick<SidebarProps, "jump" | "update" | "ignoreType">) {
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    if (selection !== undefined) article.current?.scrollIntoView({ block: "nearest" });
  }, [selection]);
  const local = card.source === "local";
  const type = findingType(card);
  const quote = excerpt(card.anchor.quote);
  const closed = card.state === "resolved" || card.state === "dismissed";
  const unavailable = stale || changed || card.state === "outdated";
  const label = closed ? card.state === "resolved" ? "Addressed" : "Dismissed" : unavailable ? "Source changed" : "";
  return <article ref={article} className="margin-card" data-category={card.category} data-selected={selection !== undefined}>
    <header className="margin-card-header">
      <div className="margin-meta">
        <span className="margin-category">{card.source === "local" ? card.engineId === "gramfr" ? "Gramfr" : "Harper" : card.techniqueId?.replaceAll("_", " ") ?? categoryLabel[card.category]}</span>
        {card.localReference?.relationship === "disagreement" && <span>Disagrees with local proofreading</span>}
        {card.source !== "local" && <span>{card.intervention}</span>}
        {card.source !== "local" && card.certainty !== "high" && <span>{card.certainty === "uncertain" ? "Uncertain" : "Context dependent"}</span>}
        {(card.scope === "paragraph" || card.scope === "discourse") && <span>{card.scope}</span>}
        {label && <span>{label}</span>}
      </div>
      {!closed && <button type="button" className="margin-dismiss" aria-label="Dismiss observation" title="Dismiss observation"
        onClick={() => update(card.id, "dismissed")}>×</button>}
    </header>
    {unavailable ? <p className="margin-quote">{quote}</p> :
      <button type="button" className="margin-quote" onClick={() => jump(card.id)} title="Select source passage">{quote}</button>}
    {!unavailable && !!card.evidence?.length && <div className="margin-evidence">
      {card.evidence.map((anchor, i) => <button type="button" key={i} className="margin-quote"
        onClick={() => jump(card.id, i + 1)} title="Go to related passage">{excerpt(anchor.quote)}</button>)}
    </div>}
    <p className="margin-observation">{card.observation}</p>
    {!closed && local && card.correction?.replacement.trim() && <p className="margin-local-suggestion">
      Suggestion: <strong>{card.correction.replacement}</strong>
    </p>}
    {!closed && !local && <div className="margin-details">
      {card.hint && <details className="margin-hint"><summary>Show hint</summary><p>{card.hint}</p></details>}
      {card.explanation && <details><summary>Show explanation</summary><p>{card.explanation}</p></details>}
      {!!card.resources?.length && <details><summary>Linguistic resources</summary>
        <dl className="margin-resources">{card.resources.map((resource, i) => <div key={i}>
          <dt>{resource.expression}</dt><dd>{resource.distinction}
            {resource.example && <span className="margin-resource-example">{resource.example}</span>}
          </dd>
        </div>)}</dl>
      </details>}
      {card.correction && <details><summary>Reveal correction</summary>
        <p><del>{card.correction.original}</del>{card.correction.replacement && <> → <ins>{card.correction.replacement}</ins></>}</p>
      </details>}
    </div>}
    <div className="margin-actions">
      {closed ? <button type="button" onClick={() => update(card.id, "open")}>Reopen</button> :
        <button type="button" onClick={() => update(card.id, "resolved")}>Mark addressed</button>}
      {!closed && type && <button type="button" title={"Ignore " + type.label}
        aria-label={"Ignore type: " + type.label} onClick={() => ignoreType(card.id)}>Ignore type</button>}
    </div>
  </article>;
}

function excerpt(quote: string) {
  return quote.length > 150 ? quote.slice(0, 147) + "…" : quote.trim() ? quote : "Extra space";
}

const statusText: Record<PassRow["status"], string> = {
  pending: "—", queued: "Queued", running: "Running", complete: "Done", empty: "Clear",
  stale: "Stale", partial: "Partial", failed: "Failed",
};
const languageNames: Record<string, string> = { en: "EN", fr: "FR", other: "other", unknown: "undetermined" };
const scopeName = { selection: "selection", note: "note" };
const closedCard = (card: Card) => card.state === "resolved" || card.state === "dismissed";

function PassResults({ props }: { props: SidebarProps }) {
  const { pass, review, rows, stale, selected } = props;
  const cards = review?.cards.filter(card => !closedCard(card)) ?? [];
  const row = rows.find(row => row.id === pass)!;
  const [position, setPosition] = useState(0);
  useEffect(() => {
    if (!selected) return;
    const index = cards.findIndex(item => item.id === selected.id);
    if (index >= 0) setPosition(index);
  }, [selected?.serial, selected?.id]);
  const index = Math.min(position, cards.length - 1);
  const card = cards[index];
  return <section className="margin-feed margin-pass-results" aria-label={passes[pass].label}>
    <div className="margin-result-header">
      <strong>{passes[pass].label}</strong>
      {cards.length > 1 && <div className="margin-pagination">
        <button type="button" aria-label="Previous finding" disabled={index <= 0}
          onClick={() => setPosition(index - 1)}>‹</button>
        <span aria-live="polite">{index + 1} of {cards.length}</span>
        <button type="button" aria-label="Next finding" disabled={index >= cards.length - 1}
          onClick={() => setPosition(index + 1)}>›</button>
      </div>}
    </div>
    {row.status === "failed" && <p className="margin-muted" role="alert">{row.reason}</p>}
    {stale && <p className="margin-muted">Source or settings changed. Run this pass again on the current {scopeName[props.scope]}.</p>}
    {!!review?.rejected && <p className="margin-muted">
      Partial review · {review.rejected} {review.rejected === 1 ? "finding or reference" : "findings or references"} could not be validated.
    </p>}
    {!review && row.status === "pending" && <p className="margin-muted">{row.reason ?? "Run this pass to review the current text."}</p>}
    {review && !stale && !review.cards.length && <p className="margin-muted">{props.ignoredCount
      ? "All findings in this pass are ignored." : "No consequential issues found in this pass."}</p>}
    {review && !stale && !!review.cards.length && !cards.length && <p className="margin-muted">All findings are addressed or dismissed.</p>}
    {card && <ObservationCard key={card.id} card={card} stale={stale}
      selection={selected?.id === card.id ? selected.serial : undefined}
      changed={props.changed.includes(card.id)} jump={props.jump} update={props.update} ignoreType={props.ignoreType} />}
  </section>;
}

function PastRun({ review, update, ignoreType }: { review: Review } & Pick<SidebarProps, "update" | "ignoreType">) {
  const [open, setOpen] = useState(false);
  const label = review.origin ? passes[review.origin.passId].label : "Legacy review" + (review.lens ? " · " + lensLabels[review.lens] : "");
  return <details className="margin-history-run" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label} · {scopeName[review.scope]} · {review.cards.length}
      {review.origin?.status === "partial" ? " · Partial" : ""}
    </summary>
    {open && review.cards.map(card => <ObservationCard key={card.id} card={card}
      stale changed={false} jump={() => {}} update={update} ignoreType={ignoreType} />)}
  </details>;
}

function Sidebar(props: SidebarProps) {
  const { review, local, history, rows, activity, selected } = props;
  const [localOpen, setLocalOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const offline = local.filter(card => !closedCard(card));
  const closed = [...(review?.cards ?? []), ...local].filter(closedCard);
  useEffect(() => {
    if (selected?.id.startsWith("local:")) setLocalOpen(true);
  }, [selected?.serial, selected?.id]);
  const renderCard = (item: Card) => <ObservationCard key={item.id} card={item}
    selection={selected?.id === item.id && item.state === "open" ? selected.serial : undefined}
    changed={props.changed.includes(item.id)} jump={props.jump} update={props.update} ignoreType={props.ignoreType} />;
  return <section className="margin-sidebar" aria-label="Writing feedback">
    <div className="margin-workshop">
      <div className="margin-header">
        <div className="margin-scope" aria-label="Review scope" role="group">
          {(["selection", "note"] as const).map(scope => <button type="button" key={scope}
            aria-pressed={props.scope === scope} disabled={!props.editorReady}
            onMouseDown={event => event.preventDefault()} onClick={() => props.setScope(scope)}>
            {scope === "note" ? "Note" : "Selection"}
          </button>)}
        </div>
        {props.editorReady && <select className="margin-language-control" aria-label="Note language"
          title="Note language" value={props.language} onChange={event => {
            const value = event.currentTarget.value;
            if (value === "auto" || value === "en" || value === "fr") props.setLanguage(value);
          }}>
          <option value="auto">Auto</option><option value="en">Eng</option><option value="fr">Fr</option>
        </select>}
      </div>
      {props.editorReady && <details className="margin-writing-context" key={props.notePath}>
        <summary>Writing context{props.writingContext.includeSurrounding && props.contextWords > 0 && " · Surroundings on"}</summary>
        <p className="margin-muted">Optional. Saved for this note and sent with reviews.</p>
        <label>Genre<input value={props.writingContext.genre} maxLength={120}
          onChange={event => props.setWritingContext({ genre: event.currentTarget.value })} /></label>
        <label>Intended audience<input value={props.writingContext.audience} maxLength={200}
          onChange={event => props.setWritingContext({ audience: event.currentTarget.value })} /></label>
        <label>Register<input value={props.writingContext.register ?? ""} maxLength={120}
          onChange={event => props.setWritingContext({ register: event.currentTarget.value })} /></label>
        <label>Communicative purpose<textarea value={props.writingContext.purpose} maxLength={600} rows={2}
          onChange={event => props.setWritingContext({ purpose: event.currentTarget.value })} /></label>
        <label className="margin-surroundings"><input type="checkbox" checked={props.writingContext.includeSurrounding}
          onChange={event => props.setWritingContext({ includeSurrounding: event.currentTarget.checked })} />
          Send surrounding prose with selections (up to {props.contextWords} words)
        </label>
      </details>}
      <p className="margin-muted">
        {props.words !== undefined ? [
          props.words + (props.words === 1 ? " word" : " words"),
          props.retainedSelection ? "Reviewed selection" : "Current " + scopeName[props.scope],
          props.languages.map(language => languageNames[language]).join(" / "),
          props.covered > 0 ? (props.covered === props.regions ? "Offline proofreading" : "Partial offline coverage") : "No offline coverage",
        ].filter(Boolean).join(" · ") : props.scopeMessage ?? "Open a Markdown note in editing mode."}
      </p>
      <div className="margin-list-heading">
        <span>Editing passes</span><span>{props.complete}/{rows.length} reviewed</span>
      </div>
      <ul className="margin-pass-list">
        {rows.map(row => <li key={row.id} data-current={props.pass === row.id}>
          <button type="button" className="margin-pass-name" aria-pressed={props.pass === row.id}
            title={row.reason ?? passes[row.id].question} onMouseDown={event => event.preventDefault()}
            onClick={() => props.selectPass(row.id)}>{passes[row.id].label}</button>
          <span className="margin-pass-status" title={row.reason ?? statusText[row.status]}
            aria-label={row.status === "complete" ? row.count + " open findings" : row.status === "empty" ? "Complete, no findings" : undefined}>
            {row.status === "complete" ? row.count || "Done" : statusText[row.status]}
          </span>
          <button type="button" className="margin-run" disabled={row.disabled}
            aria-label={(row.status === "failed" ? "Retry " : "Run ") + passes[row.id].label}
            title={row.reason ?? "Run " + passes[row.id].label} onMouseDown={event => event.preventDefault()}
            onClick={() => props.run(row.id)}>{row.status === "failed" ? "Retry" : "Run"}</button>
        </li>)}
      </ul>
      {activity ? <div className="margin-job" role="status">
        <span>{activity.label}{activity.remaining > 1 && (" · " + activity.remaining + " remaining")}</span>
        <button type="button" onClick={props.cancel}>Cancel</button>
      </div> : <div className="margin-batch">
        <button type="button" disabled={!props.canRunAll} onMouseDown={event => event.preventDefault()}
          onClick={props.runAll}>Run all pending</button>
        {props.canRunAll && <span>{props.calls} {props.calls === 1 ? "request" : "requests"}</span>}
      </div>}
    </div>
    <div className="margin-results">
      <PassResults key={props.pass + ":" + (review?.id ?? "")} props={props} />
      {props.localStatus && <p className="margin-muted" role="status">{props.localStatus}</p>}
      {!!offline.length && <details className="margin-closed" open={localOpen}
        onToggle={event => setLocalOpen(event.currentTarget.open)}>
        <summary>Offline proofreading · {offline.length}</summary>
        {offline.map(renderCard)}
      </details>}
      {(!!closed.length || !!history.length) && <details className="margin-closed"
        onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>Past observations</summary>
        {historyOpen && closed.map(renderCard)}
        {historyOpen && history.map(item => <PastRun key={item.id} review={item} update={props.update} ignoreType={props.ignoreType} />)}
      </details>}
    </div>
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
