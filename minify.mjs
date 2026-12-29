import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { build } from "esbuild"

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"))
const [script] = manifest.content_scripts

// Chromium runs these classic scripts in one shared scope, in manifest order.
const sources = script.js.map(file => readFileSync(`extension/${file}`, "utf8"))
await build({
  stdin: { contents: sources.join("\n;\n") },
  outfile: "dist/vimput.js",
  format: "iife",
  minify: true,
  logLevel: "info",
})

script.js = ["vimput.js"]
cpSync("extension/options", "dist/options", { recursive: true })
writeFileSync("dist/manifest.json", JSON.stringify(manifest))
