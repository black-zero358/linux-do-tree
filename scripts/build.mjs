import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const banner = [
  "// ==UserScript==",
  "// @name         LINUX DO 树形评论列表",
  "// @namespace    https://linux.do/",
  `// @version      ${pkg.version}`,
  `// @description  ${pkg.description}`,
  `// @author       ${pkg.author}`,
  `// @license      ${pkg.license}`,
  "// @match        https://linux.do/*",
  "// @run-at       document-start",
  "// @grant        unsafeWindow",
  "// @downloadURL  https://update.greasyfork.org/scripts/606354/LINUX%20DO%20%E6%A0%91%E5%BD%A2%E8%AF%84%E8%AE%BA%E5%88%97%E8%A1%A8.user.js",
  "// @updateURL    https://update.greasyfork.org/scripts/606354/LINUX%20DO%20%E6%A0%91%E5%BD%A2%E8%AF%84%E8%AE%BA%E5%88%97%E8%A1%A8.meta.js",
  "// ==/UserScript=="
].join("\n");

await esbuild.build({
  entryPoints: [path.join(root, "src/main.js")],
  outfile: path.join(root, "dist/LINUX-DO-Tree.user.js"),
  bundle: true,
  format: "iife",
  minify: false,
  charset: "utf8",
  target: "es2022",
  loader: { ".css": "text" },
  define: { __VERSION__: JSON.stringify(pkg.version) },
  banner: { js: banner }
});
