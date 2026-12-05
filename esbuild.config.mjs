import esbuild from "esbuild";
import builtins from "builtin-modules";
const prod = process.argv[2] === "production";
await esbuild.build({
  entryPoints: ["src/main.ts"], bundle: true, outfile: "dist/main.js",
  format: "cjs", target: "es2020", platform: "browser",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
  sourcemap: prod ? false : "inline", minify: prod, logLevel: "info",
  banner: { js: "/* FlowKit — personal workflow plugin */" },
});
