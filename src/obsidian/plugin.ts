import { MarkdownView, Notice, Plugin, requestUrl, TFile, type Editor, type RequestUrlParam } from "obsidian";
import { digest, emptyWritingContext, placeAnchors, reanchor, type Lifecycle, type ReviewOptions, type Scope } from "../core/review";
import { reviewTargets, type Span } from "../core/markdown";
import { findingType, visibleFindings, type FindingType } from "../core/ignored-findings";
import { load, type MarginData, type Review } from "../core/store";
import { localCards, LocalAnalysis, type LocalOptions, type LocalResult } from "../core/local";
import { loadDetector, loadEngine } from "./local-assets";
import { recordReview, requestReview } from "../core/session";
import { openAI } from "../providers/openai";
import { passIds, passes, type PassId } from "../core/passes";
import { passOrigin, passReviews, pendingPlan, prepareWorkshop, runPassQueue, samePlacement, type PassInput, type Workshop } from "../core/workshop";
import { sendReview } from "./review-transport";
import { highlightEvents, highlights, HighlightSync, pinReviewedSelection, readReviewedSelection, reviewedSelection } from "./highlights";
import { selectionTarget } from "./review-selection";
import { MarginSettings } from "./settings";
import { MarginView, sidebarType, type PassRow, type SidebarProps } from "./sidebar";

async function listOpenAIModels(secret: string) {
  const options: RequestUrlParam = {
    url: "https://api.openai.com/v1/models",
    method: "GET",
    headers: { Authorization: "Bearer " + secret },
    throw: false,
  };
  let timer: number | undefined;
  try {
    const response = await Promise.race([
      requestUrl(options),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Request timed out.")), 45_000);
      }),
    ]);
    return { status: response.status, body: response.status < 400 ? response.json : null };
  } catch {
    throw new Error("Could not read a response from OpenAI. Check your connection and retry.");
  } finally {
    window.clearTimeout(timer);
  }
}
const provider = openAI(sendReview);

type Offline = {
  path: string;
  source: string;
  key: string;
  pending: Promise<LocalResult>;
  result?: LocalResult;
  review?: Review;
};

type ScopePreview = {
  view: MarkdownView;
  file: TFile;
  path: string;
  source: string;
  signature: string;
  coverage?: LocalResult;
  pending: Promise<Workshop | undefined>;
  workshop?: Workshop;
  error?: string;
};
type Active = {
  preview: ScopePreview;
  workshop: Workshop;
  tasks: PassInput[];
  running?: PassId;
  controller: AbortController;
};
type Failure = { workshop: Workshop; message: string };

function failureKey(workshop: Workshop, task: PassInput) {
  return workshop.scope.scope + ":" + workshop.scope.boundaries[0].from + ":" + task.key;
}

export default class MarginPlugin extends Plugin {
  data: MarginData = load();
  private active?: Active;
  private starting?: { preview: ScopePreview };
  private scope: Scope = "selection";
  private pass: PassId = "grammar";
  private preview?: ScopePreview;
  private matched?: { preview: ScopePreview; results: ReturnType<typeof passReviews> };
  private recentEditor?: MarkdownView;
  private local?: LocalAnalysis;
  private offline?: Offline;
  private positioned?: { review: Review; preview: ScopePreview; states: string; result: Review };
  private readonly visibleReviews = new WeakMap<Review, { ignored: FindingType[]; review: Review }>();
  private combined?: { base?: Review; local: Review; result: Review };
  private timer?: number;
  private cancelLocal?: () => void;
  private stopped = false;
  private readonly failures = new Map<TFile, Map<string, Failure>>();
  private writes = Promise.resolve();
  private readonly highlightSync = new HighlightSync();
  private revealing?: Promise<void>;
  private selected?: { path: string; id: string; serial: number };

  async onload() {
    this.data = load(await this.loadData());
    const directory = this.manifest.dir ?? this.app.vault.configDir + "/plugins/margin";
    const adapter = this.app.vault.adapter;
    this.local = new LocalAnalysis(
      () => loadDetector(adapter, directory),
      language => loadEngine(adapter, directory, language),
    );
    this.registerEditorExtension([highlights, reviewedSelection, ...highlightEvents(
      (view, id) => { void this.selectCard(view, id); },
      view => { if (this.currentView() === view) this.refresh(); },
    )]);
    this.app.workspace.onLayoutReady(() => { this.scheduleCurrent(); this.refresh(); });
    this.registerView(sidebarType, leaf => new MarginView(leaf, () => this.sidebarProps()));
    this.addSettingTab(new MarginSettings(this));
    this.addRibbonIcon("notebook-pen", "Open Margin feedback", () => this.showSidebar());
    this.addCommand({ id: "open-feedback", name: "Open feedback", callback: () => this.showSidebar() });
    for (const scope of ["selection", "note"] as const) {
      this.addCommand({
        id: "review-" + scope,
        name: "Run selected editing pass on " + scope,
        editorCheckCallback: (checking, _editor, view) => {
          if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== "source") return false;
          if (scope === "selection" && !this.selectionTarget(view)) return false;
          if (!checking) {
            this.scope = scope;
            void this.start(view, this.pass);
          }
          return true;
        },
      });
    }
    this.addCommand({
      id: "refresh-review",
      name: "Run selected editing pass again without cache",
      editorCheckCallback: (checking, editor, view) => {
        if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== "source") return false;
        if (!checking) void this.start(view, this.pass, true);
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => { this.scheduleCurrent(); this.refresh(); }));
    this.registerEvent(this.app.workspace.on("editor-change", (_editor, view) => {
      if (view instanceof MarkdownView && view === this.currentView()) { this.scheduleCurrent(); this.refresh(); }
    }));
    this.registerEvent(this.app.workspace.on("file-open", () => { this.scheduleCurrent(); this.refresh(); }));
    this.registerEvent(this.app.workspace.on("layout-change", () => { this.scheduleCurrent(); this.refresh(); }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      let changed = false;
      for (const path of new Set([...Object.keys(this.data.documents), ...Object.keys(this.data.overrides), ...Object.keys(this.data.localStates), ...Object.keys(this.data.writingContexts)])) {
        if (path !== oldPath && !path.startsWith(oldPath + "/")) continue;
        const newPath = file.path + path.slice(oldPath.length);
        const move = <T,>(items: Record<string, T>) => {
          if (Object.prototype.hasOwnProperty.call(items, path)) items[newPath] = items[path];
          delete items[path];
        };
        move(this.data.documents);
        move(this.data.overrides);
        move(this.data.localStates);
        move(this.data.writingContexts);
        changed = true;
      }
      if (changed) this.persist();
      this.scheduleCurrent();
      this.refresh();
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (this.active?.preview.file === file || this.starting?.preview.file === file) this.cancel();
      if (file instanceof TFile) this.failures.delete(file);
      let changed = false;
      for (const path of new Set([...Object.keys(this.data.documents), ...Object.keys(this.data.overrides), ...Object.keys(this.data.localStates), ...Object.keys(this.data.writingContexts)])) {
        if (path !== file.path && !path.startsWith(file.path + "/")) continue;
        delete this.data.documents[path];
        delete this.data.overrides[path];
        delete this.data.localStates[path];
        delete this.data.writingContexts[path];
        changed = true;
      }
      if (changed) this.persist();
      this.scheduleCurrent();
      this.refresh();
    }));
  }

  onunload() {
    this.stopped = true;
    this.cancelLocal?.();
    void this.local?.dispose();
    this.highlightSync.stop();
    this.active?.controller.abort();
  }

  persist() {
    this.writes = this.writes.then(() => this.saveData(this.data)).catch(() => {
      new Notice("Margin could not save local feedback or settings.");
    });
    this.refresh();
    return this.writes;
  }

  async listModels() {
    const id = this.data.settings.secretId;
    const secret = id && this.app.secretStorage.getSecret(id);
    if (!secret) throw new Error("Choose an OpenAI API key in Margin settings.");
    const response = await listOpenAIModels(secret);
    if (response.status >= 400) throw new Error(`Could not list OpenAI models (HTTP ${response.status}).`);
    return response.body;
  }

  clearFeedback() {
    this.cancel();
    this.failures.clear();
    this.data.documents = {};
    this.matched = undefined;
    this.data.cache = {};
    this.data.usage = {};
    this.data.localStates = {};
    this.resetLocal();
    return this.persist();
  }

  resetLocal() {
    if (this.active || this.starting) this.cancel();
    this.local?.invalidate();
    this.cancelLocal?.();
    this.offline = undefined;
    this.scheduleCurrent();
    this.refresh();
  }

  restoreFindingType(key: string) {
    this.data.ignoredFindingTypes = this.data.ignoredFindingTypes.filter(type => type.key !== key);
    return this.persist();
  }

  private visibleReview(review: Review) {
    const ignored = this.data.ignoredFindingTypes;
    const cached = this.visibleReviews.get(review);
    if (cached?.ignored === ignored) return cached.review;
    const cards = visibleFindings(review.cards, ignored);
    const visible = cards === review.cards ? review : { ...review, cards };
    this.visibleReviews.set(review, { ignored, review: visible });
    return visible;
  }

  private localOptions(path: string): LocalOptions {
    const { localEnabled, detectorEnabled, dialect, dictionary } = this.data.settings;
    const selected = this.data.overrides[path];
    return { localEnabled, detectorEnabled, dialect, dictionary, override: selected === "auto" ? undefined : selected };
  }

  private scheduleCurrent() {
    const view = this.currentView();
    if (view?.file && view.getMode() === "source") {
      this.scheduleLocal(view.file.path, view.editor.getValue());
    }
  }

  private scheduleLocal(path: string, source: string) {
    const options = this.localOptions(path);
    const key = JSON.stringify(options);
    const previous = this.offline;
    if (previous?.path === path && previous.source === source && previous.key === key) return previous.pending;
    this.cancelLocal?.();
    const pending = new Promise<LocalResult>(resolve => {
      this.cancelLocal = () => {
        window.clearTimeout(this.timer);
        resolve({ regions: [], unavailable: false });
      };
      this.timer = window.setTimeout(() => {
        const obsolete = () => this.stopped || this.offline?.pending !== pending;
        void this.local?.analyze(source, options, obsolete, path)
          .then(result => { if (!obsolete()) resolve(result); })
          .catch(() => resolve({ regions: [], unavailable: true }));
      }, 0);
    });
    // Suppress the previous local report until the edited note is classified again.
    const offline: Offline = { path, source, key, pending };
    this.offline = offline;
    void pending.then(async result => {
      const snapshot = await digest(source);
      if (this.stopped || this.offline !== offline) return;
      offline.result = result;
      const cards = localCards(result, snapshot, this.data.localStates[path] ?? {});
      cards.forEach(card => { card.hideHighlight = !this.data.settings.localHighlights; });
      offline.review = { id: "local:" + path, snapshot, scope: "note", cards, rejected: 0 };
      this.refresh();
    });
    return pending;
  }

  private currentView() {
    const workspace = this.app.workspace;
    const view = workspace.getActiveViewOfType(MarkdownView) ?? workspace.getMostRecentLeaf()?.view;
    if (view instanceof MarkdownView) return this.recentEditor = view;
    return workspace.getLeavesOfType("markdown").some(leaf => leaf.view === this.recentEditor) ? this.recentEditor : undefined;
  }

  private currentPreview(view: MarkdownView): ScopePreview | undefined {
    const file = view.file;
    if (!file || view.getMode() !== "source") return;
    const source = view.editor.getValue();
    const target = this.scope === "selection" ? this.selectionTarget(view) : undefined;
    const range = target?.range;
    const settings = this.data.settings;
    const writingContext = this.data.writingContexts[file.path];
    const localOptions = this.localOptions(file.path);
    const language = localOptions.override ?? "auto";
    const scope = this.scope;
    const signature = JSON.stringify([scope, range, target?.id, settings.model, settings.feedbackLanguage, settings.charter,
      writingContext, settings.selectionContextWords, localOptions]);
    const offline = this.offline;
    const matching = offline?.path === file.path && offline.source === source
      && offline.key === JSON.stringify(localOptions) ? offline : undefined;
    const coverage = matching?.result;
    const previous = this.preview;
    if (previous?.view === view && previous.path === file.path && previous.source === source
      && previous.signature === signature && previous.coverage === coverage) return previous;

    // Capture exactly what is in the editor. A later selection or settings change creates a different preview.
    const preview: ScopePreview = { view, file, path: file.path, source, signature, coverage, pending: Promise.resolve(undefined) };
    this.preview = preview;
    const options: ReviewOptions = {
      ...settings, language, writingContext, contextWords: settings.selectionContextWords,
    };
    preview.pending = (async () => {
      let settled = coverage;
      if (!settled && matching && (scope === "note" || (range && range.to > range.from))) {
        let timer: number | undefined;
        try {
          settled = await Promise.race([
            matching.pending,
            new Promise<undefined>(resolve => { timer = window.setTimeout(resolve, 2500); }),
          ]);
        } finally {
          window.clearTimeout(timer);
        }
      }
      if (settled && this.offline === matching) preview.coverage = settled;
      return prepareWorkshop(source, options, scope, range, settled, settings.dialect, target?.id);
    })().then(workshop => {
      preview.workshop = workshop;
      return workshop;
    }).catch(error => {
      preview.error = error instanceof Error ? error.message : "Could not prepare this passage.";
      return undefined;
    }).finally(() => {
      if (!this.stopped && this.preview === preview) this.refresh();
    });
    return preview;
  }

  private currentPasses(preview: ScopePreview) {
    if (!preview.workshop) return {};
    if (this.matched?.preview === preview) return this.matched.results;
    const results = passReviews(this.data, preview.file.path, preview.workshop, preview.source);
    this.matched = { preview, results };
    return results;
  }

  private displayReview(view: MarkdownView): Review | undefined {
    const path = view.file?.path;
    if (!path || view.getMode() !== "source") return;
    const preview = this.currentView() === view ? this.currentPreview(view) : undefined;
    const current = preview && this.currentPasses(preview)[this.pass];
    let base = current?.fresh ? this.visibleReview(current.review) : undefined;
    const workshop = preview?.workshop;
    const task = workshop?.tasks[this.pass];
    if (base && preview && workshop && task && base.snapshot !== workshop.scope.snapshot) {
      const states = base.cards.map(card => card.state).join(",");
      if (this.positioned?.review === base && this.positioned.preview === preview && this.positioned.states === states) {
        base = this.positioned.result;
      } else {
        const result = { ...base, cards: base.cards.map(card => placeAnchors(card, task.prepared, workshop.scope.snapshot)) };
        this.positioned = { review: base, preview, states, result };
        base = result;
      }
    }
    const offline = this.offline?.path === path && this.offline.source === view.editor.getValue() ? this.offline.review : undefined;
    const local = offline && this.visibleReview(offline);
    if (!local?.cards.length) return base;
    if (!base) return local;
    if (this.combined?.local === local && this.combined.base === base) return this.combined.result;
    const result = { ...base, cards: [...base.cards, ...local.cards] };
    this.combined = { base, local, result };
    return result;
  }

  private sidebarProps(): SidebarProps {
    const view = this.currentView();
    const file = view?.file;
    const path = file?.path;
    const preview = view && this.currentPreview(view);
    const workshop = preview?.workshop;
    const results = preview ? this.currentPasses(preview) : {};
    const plan = workshop && pendingPlan(this.data, workshop.tasks, results);
    const active = this.active?.preview.file === file ? this.active : undefined;
    const sameActiveScope = active && workshop && !!preview && samePlacement(active.workshop.scope, workshop.scope, preview.source);
    const rows: PassRow[] = passIds.map(id => {
      const task = workshop?.tasks[id];
      const result = results[id];
      const failure = task && file && workshop && this.failures.get(file)?.get(failureKey(workshop, task));
      const failed = failure && preview?.workshop && samePlacement(failure.workshop.scope, preview.workshop.scope, preview.source);
      const queued = sameActiveScope && active.tasks.some(queued => queued.id === id && queued.key === task?.key);
      const count = result ? this.visibleReview(result.review).cards.filter(card => card.state === "open").length : 0;
      const status = queued ? active.running === id ? "running" : "queued"
        : failed ? "failed"
        : result ? !result.fresh ? "stale" : result.review.origin?.status === "partial" ? "partial" : result.review.cards.length ? "complete" : "empty"
        : "pending";
      return { id, status, count, disabled: !task || !!this.active || !!this.starting,
        reason: failed ? failure.message : workshop?.disabled[id] ?? preview?.error };
    });
    const display = view && this.displayReview(view);
    const local = display?.cards.filter(card => card.source === "local") ?? [];
    const original = results[this.pass]?.review;
    const review = original && this.visibleReview(original);
    const changed = display && view ? display.cards
      .filter(card => this.highlightSync.tracked(view, display, card.id) === null)
      .map(card => card.id) : [];
    const current = new Set(Object.values(results).filter(result => result.fresh).map(result => result.review.id));
    // Every prior run remains inspectable, including reviews created before pass provenance existed.
    const history = path ? Object.values(this.data.documents[path]?.reviews ?? {}).reverse()
      .filter(item => item.id !== review?.id && !current.has(item.id)).map(item => this.visibleReview(item)) : [];
    return {
      notePath: path,
      scope: this.scope,
      setScope: scope => { this.scope = scope; this.selected = undefined; this.refresh(); },
      pass: this.pass,
      selectPass: id => { this.pass = id; this.selected = undefined; this.refresh(); },
      rows,
      complete: Object.values(results).filter(({ fresh, review }) => fresh && review.origin?.status === "complete").length,
      words: workshop?.words,
      retainedSelection: this.scope === "selection" && !!view && !!this.selectionTarget(view)?.retained,
      languages: workshop?.languages ?? [],
      covered: workshop?.covered ?? 0,
      regions: workshop?.regions ?? 0,
      scopeMessage: preview?.error ?? (preview && !workshop ? "Checking scope…" : undefined),
      writingContext: (path && this.data.writingContexts[path]) || emptyWritingContext,
      contextWords: this.data.settings.selectionContextWords,
      setWritingContext: update => {
        if (!file || view?.file !== file) return;
        const next = { ...emptyWritingContext, ...this.data.writingContexts[file.path], ...update };
        if (next.genre || next.audience || next.register || next.purpose || next.includeSurrounding) {
          this.data.writingContexts[file.path] = next;
        } else {
          delete this.data.writingContexts[file.path];
        }
        void this.persist();
      },
      language: path ? this.data.overrides[path] ?? "auto" : "auto",
      setLanguage: language => {
        if (!file || view?.file !== file) return;
        if (language === "auto") delete this.data.overrides[file.path];
        else this.data.overrides[file.path] = language;
        this.resetLocal();
        void this.persist();
      },
      localStatus: this.offline?.path === path && this.offline?.result?.unavailable
        ? "Local proofreading unavailable" : undefined,
      editorReady: !!preview,
      review,
      ignoredCount: (original?.cards.length ?? 0) - (review?.cards.length ?? 0),
      stale: !!results[this.pass] && !results[this.pass]?.fresh,
      local,
      history,
      changed,
      selected: this.selected?.path === path ? this.selected : undefined,
      run: id => { if (view && file && view.file === file) void this.start(view, id); },
      runAll: () => { if (view && file && view.file === file) void this.start(view, "all"); },
      calls: plan?.calls ?? 0,
      canRunAll: !!plan?.tasks.length && !this.active && !this.starting,
      activity: this.active ? {
        label: (this.active.running ? passes[this.active.running].label : "Preparing review") +
          " · " + (!sameActiveScope || this.active.preview.source !== preview?.source ? "original " : "") + this.active.workshop.scope +
          (active ? "" : " · " + this.active.preview.file.basename),
        remaining: this.active.tasks.length,
      } : this.starting && { label: "Preparing review…", remaining: 0 },
      cancel: () => this.cancel(),
      jump: (id, evidence) => { if (file && view?.file === file) void this.jump(view, id, evidence); },
      update: (id, state) => { if (file) this.update(file.path, id, state); },
      ignoreType: id => { if (file) this.ignoreType(file.path, id); },
    };
  }

  private refresh() {
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      if (view instanceof MarkdownView) this.highlightSync.refresh(view, this.displayReview(view));
    }
    this.refreshSidebar();
  }

  private refreshSidebar() {
    for (const leaf of this.app.workspace.getLeavesOfType(sidebarType)) {
      if (leaf.view instanceof MarginView) leaf.view.refresh();
    }
  }

  private async selectCard(view: MarkdownView, id: string) {
    const path = view.file?.path;
    if (!path || !this.displayReview(view)?.cards.some(card => card.id === id && card.state === "open")) return;
    if (this.currentView() !== view) this.app.workspace.setActiveLeaf(view.leaf);
    await this.showSidebar();
    if (this.currentView() !== view || view.file?.path !== path) return;
    this.selected = { path, id, serial: (this.selected?.serial ?? 0) + 1 };
    this.refreshSidebar();
  }

  private showSidebar() {
    this.revealing ??= this.reveal().catch(() => {
      new Notice("Could not open the Margin sidebar.");
    }).finally(() => { this.revealing = undefined; });
    return this.revealing;
  }

  private async reveal() {
    await this.app.workspace.ensureSideLeaf(sidebarType, "right", { active: false });
    this.refresh();
  }

  private cancel() {
    this.active?.controller.abort();
    this.active = undefined;
    this.starting = undefined;
    this.refresh();
  }

  private selection(editor: Editor) {
    return { from: editor.posToOffset(editor.getCursor("from")), to: editor.posToOffset(editor.getCursor("to")) };
  }

  private selectionTarget(view: MarkdownView) {
    return selectionTarget(this.selection(view.editor), readReviewedSelection(view));
  }

  private async start(view: MarkdownView, requested: PassId | "all", fresh = false) {
    if (this.active || this.starting || this.stopped) return;
    const target = this.scope === "selection" ? this.selectionTarget(view) : undefined;
    if (target && !target.id && reviewTargets(view.editor.getValue(), target.range).length) {
      pinReviewedSelection(view, target.range);
    }
    const preview = this.currentPreview(view);
    if (!preview) return;
    const { file } = preview;
    const secretId = this.data.settings.secretId;
    const starting = { preview };
    this.starting = starting;
    if (!preview.workshop) this.refresh();
    const workshop = await preview.pending;
    if (this.starting !== starting) return;
    this.starting = undefined;
    if (this.stopped) return;
    if (view.file !== file || view.getMode() !== "source") { this.refresh(); return; }
    if (!workshop) {
      if (preview.error) new Notice(preview.error);
      this.refresh();
      return;
    }
    const results = passReviews(this.data, file.path, workshop, preview.source);
    const single = requested === "all" ? undefined : workshop.tasks[requested];
    if (requested !== "all" && !single) {
      new Notice(workshop.disabled[requested] ?? "Select a passage for this editing pass.");
      this.refresh();
      return;
    }
    const selectionId = workshop.scope.selectionId;
    if (selectionId) {
      const restored = Object.values(results).filter(({ fresh, review }) =>
        fresh && review.origin && review.origin.selectionId !== selectionId);
      for (const { review } of restored) review.origin!.selectionId = selectionId;
      if (restored.length) void this.persist();
    }
    if (single) {
      this.pass = single.id;
      this.selected = undefined;
    }
    void this.showSidebar();
    const tasks = single ? [single] : pendingPlan(this.data, workshop.tasks, results).tasks;
    const toRun = tasks.filter(task => fresh || !results[task.id]?.fresh || results[task.id]?.review.origin?.status !== "complete");
    if (!toRun.length) { this.refresh(); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const active: Active = { preview, workshop, tasks: [...toRun], controller };
    this.active = active;
    const secret = secretId && this.app.secretStorage.getSecret(secretId);
    const failures = this.failures.get(file) ?? new Map<string, Failure>();
    this.failures.set(file, failures);
    const settle = (task: PassInput) => {
      active.tasks = active.tasks.filter(item => item !== task);
      active.running = undefined;
    };
    this.refresh();
    try {
      await runPassQueue(toRun, signal, async task => {
        active.running = task.id;
        failures.delete(failureKey(workshop, task));
        this.refresh();
        const result = await requestReview(this.data, task.prepared, "", prepared => {
          if (!secret) throw new Error("Choose an OpenAI API key in Margin settings.");
          return provider(prepared, secret, signal);
        }, signal, fresh);
        signal.throwIfAborted();
        const origin = passOrigin(workshop.scope, task, task.prepared.model, result.rejected, result.latencyMs);
        const previous = results[task.id];
        recordReview(this.data, file.path, workshop.scope.snapshot, workshop.scope.scope, result, false,
          origin, previous?.fresh ? previous.review : undefined);
        this.matched = undefined;
        settle(task);
        void this.persist();
      }, (task, error) => {
        const message = error instanceof Error ? error.message : "Review failed.";
        failures.set(failureKey(workshop, task), { workshop, message });
        if (failures.size > 32) failures.delete(failures.keys().next().value!);
        settle(task);
        void this.persist();
      }, task => !fresh && this.data.cache[task.key] !== undefined);
    } finally {
      if (this.active === active) {
        this.active = undefined;
        this.refresh();
      }
    }
  }

  private findCard(path: string, id: string) {
    const local = this.offline?.path === path ? this.offline.review?.cards : undefined;
    return local?.find(item => item.id === id) ??
      Object.values(this.data.documents[path]?.reviews ?? {}).flatMap(review => review.cards).find(item => item.id === id);
  }

  private ignoreType(path: string, id: string) {
    const card = this.findCard(path, id);
    const type = card && findingType(card);
    if (!type || this.data.ignoredFindingTypes.some(item => item.key === type.key)) return;
    this.data.ignoredFindingTypes = [...this.data.ignoredFindingTypes, type];
    void this.persist();
  }

  private update(path: string, id: string, state: Lifecycle) {
    const card = this.findCard(path, id);
    if (!card) return;
    card.state = state;
    if (card.localKey) {
      const dismissed = this.data.localStates[path] ??= {};
      if (state === "dismissed" || state === "resolved") dismissed[card.localKey] = state;
      else delete dismissed[card.localKey];
    }
    void this.persist();
  }

  private async jump(view: MarkdownView, id: string, evidence = 0) {
    const file = view.file;
    if (view.getMode() !== "source" || !file) return;
    const review = this.displayReview(view);
    const card = review?.cards.find(item => item.id === id);
    if (!review || !card || card.state === "outdated") return;
    const stored = evidence ? card.evidence?.[evidence - 1] : card.anchor;
    if (!stored) return;
    const source = view.editor.getValue();
    const tracked = this.highlightSync.tracked(view, review, id, evidence);
    const sameSnapshot = tracked === undefined && await digest(source) === (card.snapshotId ?? review.snapshot);
    if (view.file !== file || view.editor.getValue() !== source || this.displayReview(view) !== review) return;
    const anchor = tracked === undefined ? reanchor(source, stored, sameSnapshot) : tracked;
    if (!anchor) {
      new Notice("Margin could not match this passage. Run the pass on the current text.");
      return;
    }
    this.app.workspace.setActiveLeaf(view.leaf);
    const start = view.editor.offsetToPos(anchor.from);
    const end = view.editor.offsetToPos(anchor.to);
    if (this.scope === "note") view.editor.setSelection(start, end);
    view.editor.scrollIntoView({ from: start, to: end }, true);
    view.editor.focus();
  }
}
