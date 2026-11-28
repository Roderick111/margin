import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { build, context } from "esbuild";

const withoutLocal = process.argv.includes("--without-local");
const watch = process.argv.includes("--watch");
const output = "dist/margin";
await mkdir(output, { recursive: true });

const options = {
  entryPoints: ["src/obsidian/plugin.ts"],
  bundle: true,
  external: ["node:*", "obsidian", "@codemirror/state", "@codemirror/view"],
  format: "cjs",
  target: "es2021",
  outfile: output + "/main.js",
  loader: { ".md": "text" },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
  plugins: [{
    name: "plugin-assets",
    setup(builder) {
      builder.onLoad({ filter: /[\\/]obsidian[\\/]plugin\.ts$/ }, async ({ path }) => ({
        contents: await readFile(path, "utf8"),
        loader: "ts",
        resolveDir: dirname(path),
        watchFiles: ["manifest.json", "styles.css"],
      }));
      builder.onLoad({ filter: /[\\/]core[\\/]passes\.ts$/ }, async ({ path }) => ({
        contents: (await readFile(path, "utf8")).replace(/(\.md") with \{ type: "text" \};/g, "$1;"),
        loader: "ts",
        resolveDir: dirname(path),
      }));
      builder.onEnd(async ({ errors }) => {
        if (!errors.length) {
          await Promise.all(["manifest.json", "styles.css"].map(file => copyFile(file, output + "/" + file)));
        }
      });
    },
  }],
};

const localOptions = {
  entryPoints: ["src/local/detector.ts", "src/local/harper.ts"],
  outdir: output,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  external: ["node:*", "fs"],
  target: "es2021",
  minify: !watch,
};

if (!withoutLocal) {
  const gramfr = resolve(process.env.GRAMFR_WASM_DIR ?? "../gramfr/target/wasm");
  const gramfrOptions = {
    ...localOptions,
    entryPoints: ["src/local/gramfr-worker.ts"],
    alias: { "gramfr-wasm": resolve(gramfr, "gramfr.js") },
  };
  await Promise.all([
    copyFile("node_modules/harper.js/LICENSE", output + "/LICENSE-harper.txt"),
    copyFile("node_modules/tinyld/license", output + "/LICENSE-tinyld.txt"),
    ...["gramfr_bg.wasm", "NOTICE-gramfr.md", "Grammalecte-GPL-3.0.txt", "MPL-2.0.txt"].map(file =>
      copyFile(resolve(gramfr, file), output + "/" + file)),
  ]);
  if (watch) await Promise.all([localOptions, gramfrOptions].map(async options => (await context(options)).watch()));
  else await Promise.all([build(localOptions), build(gramfrOptions)]);
}

if (watch) {
  const builder = await context(options);
  await builder.watch();
} else {
  await build(options);
}
