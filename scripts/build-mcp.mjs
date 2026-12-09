// 把 MCP server 打包成單一 ESM 檔：dist/mcp/index.js
import { build } from "esbuild";

await build({
  entryPoints: ["mcp/src/index.ts"],
  outfile: "dist/mcp/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // ws 的選用原生加速套件不存在時會自動退回純 JS
  external: ["bufferutil", "utf-8-validate"],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: "info",
});
