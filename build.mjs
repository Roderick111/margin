import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const output = "dist/margin";
await mkdir(output, { recursive: true });

const options = {
  entryPoints: ["src/obsidian/plugin.ts"],
  bundle: true,
  external: ["obsidian", "@codemirror/state", "@codemirror/view"],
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
      builder.onEnd(async ({ errors }) => {
        if (!errors.length) {
          await Promise.all(["manifest.json", "styles.css"].map(file => copyFile(file, output + "/" + file)));
        }
      });
    },
  }],
};

if (watch) {
  const builder = await context(options);
  await builder.watch();
} else {
  await build(options);
}
