# Margin

Margin is a private Obsidian desktop plugin for deliberate editorial review. Writing stays quiet. Review runs only when requested, and the writer makes every edit.

## Install privately

Use Obsidian 1.11.5 or later. Copy the built `margin` directory into your vault’s `.obsidian/plugins/` folder, then enable **Margin** under **Settings → Community plugins**. The directory must contain `main.js`, `manifest.json`, and `styles.css`.

In **Settings → Margin**, select or create an OpenAI API key using the key picker. The default model is `gpt-5.4-mini`. Select **Refresh models** for up to ten recent compatible models available to your API key, or enter a model ID manually. You can switch the writing and feedback languages and supply an optional writing charter.

Use **Analyze selection** or **Review note** in the sidebar. From a Markdown editor you can also run **Margin: Review selection** or **Margin: Review note**. Open observations get a subtle underline in the editor. Click an underline to find its observation. Marks move with unrelated edits, even within the same paragraph. If the quote changes, its card stays readable. Use the sidebar to reveal assistance, select source text, dismiss an observation, or mark it addressed. For notes over 1,500 words, select a shorter section. Use **Margin: Review again without cache** to request new feedback.

Refreshing models sends your key to OpenAI to list available models and sends no note text. An explicit review sends the target prose, limited nearby context for selections, and your review preferences to OpenAI. Feedback and usage totals are stored in the vault’s plugin data. Use **Clear stored feedback** to delete these records. Cancel stops Margin from using a pending result. A request already sent can still finish at the provider.

## Develop

```sh
~/.bun/bin/bun install
~/.bun/bin/bun test
~/.bun/bin/bun run build
```

The packaged plugin is in `dist/margin`. Run `~/.bun/bin/bun run dev` to rebuild when source files change. Reload the plugin in Obsidian to pick up changes in the vault’s installed copy.

The TypeScript review core handles prose extraction, validation, caching and source anchors. Obsidian provides the editor, local persistence, credentials, and transport. React renders the sidebar. Unit tests use fake providers and make no network requests.

Use the [English and French review cases](tests/fixtures/pedagogy.md) to check feedback quality with the chosen model. Use Margin in ten writing sessions before expanding the prototype.
