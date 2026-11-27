import { MarkdownView, Notice, Plugin, requestUrl, type Editor, type TFile, type RequestUrlParam } from "obsidian";
import { digest, prepareReview, reanchor, type Lifecycle, type Scope } from "../core/review";
import type { Span } from "../core/markdown";
import { latestReview, load, type MarginData } from "../core/store";
import { recordReview, requestReview } from "../core/session";
import { openAI } from "../providers/openai";
import system from "../prompts/system.md";
import review from "../prompts/review.md";
import { highlightEvents, highlights, HighlightSync } from "./highlights";
import { MarginSettings } from "./settings";
import { MarginView, sidebarType, type Job, type SidebarProps } from "./sidebar";

const instructions = system + "\n\n" + review;
const promptVersion = "openai-responses-review-v1\n" + instructions;
async function openAIRequest(path: "responses" | "models", secret: string, body?: string) {
  const options: RequestUrlParam = {
    url: "https://api.openai.com/v1/" + path,
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + secret },
    ...(body === undefined ? {} : { contentType: "application/json", body }),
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
const provider = openAI((body, secret) => openAIRequest("responses", secret, body), instructions);

type Active = { file: TFile; scope: Scope; source: string; fresh: boolean; range?: string; controller: AbortController };

export default class MarginPlugin extends Plugin {
  data: MarginData = load();
  private active?: Active;
  private failure?: { file: TFile; job: Job; source: string; selection?: Span };
  private writes = Promise.resolve();
  private readonly highlightSync = new HighlightSync();
  private revealing?: Promise<void>;
  private selected?: { path: string; id: string; serial: number };

  async onload() {
    this.data = load(await this.loadData());
    this.registerEditorExtension([highlights, ...highlightEvents(
      (view, id) => { void this.selectCard(view, id); },
      view => { if (this.currentView() === view) this.refreshSidebar(); },
    )]);
    this.app.workspace.onLayoutReady(() => this.refresh());
    this.registerView(sidebarType, leaf => new MarginView(leaf, () => this.sidebarProps()));
    this.addSettingTab(new MarginSettings(this));
    this.addRibbonIcon("notebook-pen", "Open Margin feedback", () => this.showSidebar());
    this.addCommand({ id: "open-feedback", name: "Open feedback", callback: () => this.showSidebar() });
    for (const scope of ["selection", "note"] as const) {
      this.addCommand({
        id: "review-" + scope,
        name: "Review " + scope,
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== "source") return false;
          if (scope === "selection" && !editor.somethingSelected()) return false;
          if (!checking) void this.startReview(view, scope);
          return true;
        },
      });
    }
    this.addCommand({
      id: "refresh-review",
      name: "Review again without cache",
      editorCheckCallback: (checking, editor, view) => {
        if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== "source") return false;
        if (!checking) void this.startReview(view, editor.somethingSelected() ? "selection" : "note", true);
        return true;
      },
    });
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refresh()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.refresh()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.refresh()));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      let changed = false;
      for (const path of Object.keys(this.data.documents)) {
        if (path !== oldPath && !path.startsWith(oldPath + "/")) continue;
        const newPath = file.path + path.slice(oldPath.length);
        this.data.documents[newPath] = this.data.documents[path];
        delete this.data.documents[path];
        changed = true;
      }
      if (changed) this.persist();
      this.refresh();
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (this.active?.file === file) this.cancel();
      if (this.failure?.file === file) this.failure = undefined;
      let changed = false;
      for (const path of Object.keys(this.data.documents)) {
        if (path !== file.path && !path.startsWith(file.path + "/")) continue;
        delete this.data.documents[path];
        changed = true;
      }
      if (changed) this.persist();
      this.refresh();
    }));
  }

  onunload() {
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
    const response = await openAIRequest("models", secret);
    if (response.status >= 400) throw new Error(`Could not list OpenAI models (HTTP ${response.status}).`);
    return response.body;
  }

  clearFeedback() {
    this.cancel();
    this.failure = undefined;
    this.data.documents = {};
    this.data.cache = {};
    this.data.usage = {};
    return this.persist();
  }

  private currentView() {
    const workspace = this.app.workspace;
    const view = workspace.getActiveViewOfType(MarkdownView) ?? workspace.getMostRecentLeaf()?.view;
    return view instanceof MarkdownView ? view : undefined;
  }

  private sidebarProps(): SidebarProps {
    const view = this.currentView();
    const file = view?.file;
    const review = latestReview(this.data, file?.path ?? null);
    const editorReady = !!file && view?.getMode() === "source";
    const changed = review && view ? review.cards
      .filter(card => this.highlightSync.tracked(view, review, card.id) === null)
      .map(card => card.id) : [];
    const pending = this.active;
    const failure = this.failure;
    const job = pending && pending.file === file
      ? { status: "working" as const, message: "Reviewing " + pending.scope + "…", scope: pending.scope, fresh: pending.fresh }
      : failure && failure.file === file ? failure.job : undefined;
    return {
      title: file?.basename ?? null,
      editorReady,
      hasSelection: editorReady && !!view?.editor.somethingSelected(),
      review,
      changed,
      selected: this.selected?.path === file?.path ? this.selected : undefined,
      reviewSelection: () => {
        if (file && view?.file === file && view.editor.somethingSelected()) void this.startReview(view, "selection");
      },
      job,
      reviewNote: () => { if (file && view?.file === file) void this.startReview(view, "note"); },
      retry: () => {
        if (!file || view?.file !== file || !failure || failure.file !== file) return;
        if (failure.job.scope === "selection" && view.editor.getValue() !== failure.source) {
          new Notice("Select the revised passage and run Review selection again.");
          return;
        }
        void this.startReview(view, failure.job.scope, failure.job.fresh, failure.selection);
      },
      cancel: () => this.cancel(),
      jump: id => { if (file && view?.file === file) void this.jump(view, id); },
      update: (id, state) => { if (file) this.update(file.path, id, state); },
    };
  }

  private refresh() {
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      if (view instanceof MarkdownView) this.highlightSync.refresh(view, latestReview(this.data, view.file?.path ?? null));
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
    if (!path || !latestReview(this.data, path)?.cards.some(card => card.id === id && card.state === "open")) return;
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
    this.refresh();
  }

  private selection(editor: Editor) {
    return { from: editor.posToOffset(editor.getCursor("from")), to: editor.posToOffset(editor.getCursor("to")) };
  }

  private async startReview(view: MarkdownView, scope: Scope, fresh = false, retrySelection?: Span) {
    const file = view.file;
    if (!file || view.getMode() !== "source") return;
    const source = view.editor.getValue();
    const selection = scope === "selection" ? retrySelection ?? this.selection(view.editor) : undefined;
    const range = selection && selection.from + ":" + selection.to;
    const previous = this.active;
    if (previous && previous.file === file && previous.scope === scope && previous.source === source &&
      previous.range === range && previous.fresh === fresh) return;

    this.cancel();
    this.failure = undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const job: Active = { file, scope, source, range, fresh, controller };
    this.active = job;
    const settings = { ...this.data.settings };
    void this.showSidebar();
    this.refresh();

    try {
      const prepared = prepareReview(source, settings, selection);
      const snapshot = await digest(source);
      const result = await requestReview(this.data, prepared, promptVersion, input => {
        const secret = settings.secretId && this.app.secretStorage.getSecret(settings.secretId);
        if (!secret) throw new Error("Choose an OpenAI API key in Margin settings.");
        return provider(input, secret);
      }, signal, fresh);
      signal.throwIfAborted();
      const stillOpen = this.app.workspace.getLeavesOfType("markdown").some(leaf => leaf.view === view);
      const current = stillOpen && view.file === file ? view.editor.getValue() : null;
      recordReview(this.data, file.path, snapshot, scope, result,
        anchor => current === null || (current !== source && !reanchor(current, anchor, false)));
      void this.persist();
    } catch (error) {
      if (!signal.aborted) {
        this.failure = { file, source, selection, job: {
          status: "failed", message: error instanceof Error ? error.message : "Review failed.", scope, fresh,
        } };
        void this.persist();
      }
    } finally {
      if (this.active === job) {
        this.active = undefined;
        this.refresh();
      }
    }
  }

  private update(path: string, id: string, state: Lifecycle) {
    const card = latestReview(this.data, path)?.cards.find(item => item.id === id);
    if (card) {
      card.state = state;
      void this.persist();
    }
  }

  private async jump(view: MarkdownView, id: string) {
    const file = view.file;
    if (view.getMode() !== "source" || !file) {
      new Notice("Switch to editing mode to select the source passage.");
      return;
    }
    const review = latestReview(this.data, file.path);
    const card = review?.cards.find(item => item.id === id);
    if (!review || !card || card.state === "outdated") return;
    const source = view.editor.getValue();
    const tracked = this.highlightSync.tracked(view, review, id);
    const sameSnapshot = tracked === undefined && await digest(source) === review.snapshot;
    if (view.file !== file || view.editor.getValue() !== source || latestReview(this.data, file.path) !== review) return;
    const anchor = tracked === undefined ? reanchor(source, card.anchor, sameSnapshot) : tracked;
    if (!anchor) {
      new Notice("Margin could not match this passage. Review the current text again.");
      return;
    }
    this.app.workspace.setActiveLeaf(view.leaf);
    const start = view.editor.offsetToPos(anchor.from);
    const end = view.editor.offsetToPos(anchor.to);
    view.editor.setSelection(start, end);
    view.editor.scrollIntoView({ from: start, to: end }, true);
    view.editor.focus();
  }
}
