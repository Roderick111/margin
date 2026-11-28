# Margin

Margin is a private Obsidian desktop plugin for deliberate editorial review. Writing stays quiet. Review runs only when requested, and the writer makes every edit.

## Install privately

Use Obsidian 1.11.5 or later. Copy the built `margin` directory into your vault’s `.obsidian/plugins/` folder, then enable **Margin** under **Settings → Community plugins**. Install the full directory to include the offline engines and their assets.

In **Settings → Margin**, select or create an OpenAI API key using the key picker. The default model is `gpt-5.4-mini`. Select **Refresh models** for up to ten recent compatible models available to your API key, or enter a model ID manually. You can switch the writing and feedback languages and supply an optional writing charter.

Choose **Selection** or **Note**, then click **Run** beside an editing pass. Clicking the pass name opens its current status and findings. **Run all pending** displays the request count and runs each eligible pending pass in order. Cancel stops queued work and aborts the connection for the active request. OpenAI may still finish work it already received.

The selected pass and offline proofreading can underline their findings in the editor. Click an underline to open its observation. Reveal hints, explanations, corrections, and resources locally. Dismiss or mark observations addressed in the sidebar. Prior runs, including Balanced reviews, are under **Past observations**. For notes over 1,500 words, select a shorter section. Use **Margin: Run selected editing pass again without cache** to request new feedback for the same scope.

Selection results stay active after you deselect the reviewed passage. Use **Ignore type** on a finding to hide it and similar findings across notes. Restore a type under **Settings → Margin → Ignored finding types**.

Refreshing models sends your key to OpenAI to list available models. An explicit pass sends the target prose and review preferences. In **Writing context**, set optional note-specific genre, audience, register, and purpose or opt in to sharing surrounding prose with selections. Only target prose can receive observations. Feedback and usage totals are stored in the vault’s plugin data. Use **Clear stored feedback** to delete these records.

## Develop

```sh
~/.bun/bin/bun install
~/.bun/bin/bun test
~/.bun/bin/bun run build
```

The packaged plugin is in `dist/margin`. Run `~/.bun/bin/bun run dev` to rebuild when source files change. Reload the plugin in Obsidian to pick up changes in the vault’s installed copy.

The TypeScript review core handles prose extraction, validation, caching and source anchors. Obsidian provides the editor, local persistence, credentials, and transport. React renders the sidebar. Unit tests use fake providers and make no network requests.

Use the [English and French review cases](tests/fixtures/pedagogy.md) to check feedback quality with the chosen model. Use Margin in ten writing sessions before expanding the prototype.

Offline proofreading uses TinyLD to route English to Harper and French to Gramfr. Margin starts each worker when it first encounters prose in that language. See **Note language** in the sidebar and **Offline proofreading** in settings for the per-note override, dialect, dictionary, and underline controls. Uncovered passages retain full contextual review when explicitly requested.

Build the Gramfr WebAssembly assets with `sh tools/build-wasm.sh` from the Gramfr checkout before building Margin. Margin reads these assets from `../gramfr/target/wasm` by default. Set `GRAMFR_WASM_DIR` to use a different build location.

A full build includes the detector, both worker modules, and Gramfr’s WASM beside the plugin files. Install the entire built directory. For development when these dependencies are unavailable, `~/.bun/bin/bun run build.mjs --without-local` builds the shell and leaves cloud review available.

To calibrate language detection, run `~/.bun/bin/bun scripts/benchmark-language.ts en:english-draft.md fr:french-draft.md other:spanish-draft.md` with labeled excerpts. Use separate labeled files for mixed-note excerpts. The script prints aggregate routing counts without uploading or printing prose.

See the [editorial benchmark and scoring rubric](tests/fixtures/editorial/README.md) to compare focused passes with Balanced and reproduce earlier prompt comparisons.
