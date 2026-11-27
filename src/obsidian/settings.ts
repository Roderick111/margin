import { Notice, PluginSettingTab, SecretComponent, Setting, type TextComponent } from "obsidian";
import { defaultSettings } from "../core/store";
import { suggestModels } from "../providers/models";
import type MarginPlugin from "./plugin";

export class MarginSettings extends PluginSettingTab {
  constructor(private readonly margin: MarginPlugin) {
    super(margin.app, margin);
  }

  private models?: { key: string; ids: string[] };

  display() {
    const { containerEl } = this;
    const { settings, usage } = this.margin.data;
    containerEl.empty();
    new Setting(containerEl).setName("OpenAI API key")
      .setDesc("Select a key from Obsidian SecretStorage. Explicit reviews send the target prose and limited context to OpenAI.")
      .addComponent(el => new SecretComponent(this.app, el)
        .setValue(settings.secretId).onChange(value => {
          settings.secretId = value ?? "";
          this.models = undefined;
          return this.margin.persist().then(() => { if (containerEl.isConnected) this.display(); });
        }));
    let modelInput: TextComponent;
    new Setting(containerEl).setName("OpenAI model")
      .setDesc("Use a model that supports Structured Outputs in the Responses API.")
      .addText(text => {
        modelInput = text;
        text.inputEl.maxLength = 128;
        text.setValue(settings.model).onChange(async value => {
          settings.model = value.trim() || defaultSettings.model;
          await this.margin.persist();
        });
      });
    const ids = this.models?.key === settings.secretId ? this.models.ids : [];
    const suggestions = new Setting(containerEl).setName("Recent compatible models")
      .setDesc(ids.length ? "Available to your key, newest first." : "Refresh to find up to ten known compatible models available to your key.");
    if (ids.length) suggestions.addDropdown(dropdown => {
      dropdown.addOption("", "Choose a model");
      for (const id of ids) dropdown.addOption(id, id);
      dropdown.setValue(ids.includes(settings.model) ? settings.model : "").onChange(async id => {
        if (!id) return;
        settings.model = id;
        modelInput.setValue(id);
        await this.margin.persist();
      });
    });
    suggestions.addButton(button => button.setButtonText("Refresh models").onClick(async () => {
      const key = settings.secretId;
      button.setDisabled(true).setButtonText("Refreshing…");
      try {
        const ids = suggestModels(await this.margin.listModels());
        if (settings.secretId !== key || !button.buttonEl.isConnected) return;
        this.models = { key, ids };
        this.display();
        if (!ids.length) new Notice("No known compatible models found for this API key.");
      } catch (error) {
        if (button.buttonEl.isConnected) new Notice(error instanceof Error ? error.message : "Could not load OpenAI models.");
      } finally {
        button.setDisabled(false).setButtonText("Refresh models");
      }
    }));
    new Setting(containerEl).setName("Writing language").addDropdown(dropdown => dropdown
      .addOptions({ auto: "Detect", en: "English", fr: "French" })
      .setValue(settings.language).onChange(async value => {
        if (value === "auto" || value === "en" || value === "fr") settings.language = value;
        await this.margin.persist();
      }));
    new Setting(containerEl).setName("Feedback language").addDropdown(dropdown => dropdown
      .addOptions({ same: "Match the passage", en: "English", fr: "French" })
      .setValue(settings.feedbackLanguage).onChange(async value => {
        if (value === "same" || value === "en" || value === "fr") settings.feedbackLanguage = value;
        await this.margin.persist();
      }));
    new Setting(containerEl).setName("Writing charter")
      .setDesc("Optional preferences sent with each review.")
      .addTextArea(text => {
        text.inputEl.maxLength = 2000;
        return text.setValue(settings.charter).onChange(async value => {
          settings.charter = value.trim();
          await this.margin.persist();
        });
      });

    new Setting(containerEl).setName("Local token usage").setHeading();
    if (!Object.keys(usage).length) containerEl.createEl("p", { text: "No usage recorded." });
    for (const [label, total] of Object.entries(usage)) {
      new Setting(containerEl).setName(label).setDesc(
        `${total.requests} requests · ${total.input} input (${total.cached} cached) · ${total.output} output (${total.reasoning} reasoning)`,
      );
    }
    new Setting(containerEl).setName("Clear stored feedback")
      .setDesc("Delete saved observations, cached reviews, and usage totals from this vault.")
      .addButton(button => button.setButtonText("Clear…").onClick(() => {
        button.setButtonText("Confirm clear").setWarning().onClick(async () => {
          await this.margin.clearFeedback();
          this.display();
        });
      }));
  }
}
