import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const fontsSrc = path.resolve(root, "../node_modules/@excalidraw/excalidraw/dist/prod/fonts");

/** 把 Excalidraw 字型複製到輸出目錄，平板不需要連外部 CDN */
function excalidrawFonts(): Plugin {
  return {
    name: "excalidraw-fonts",
    configureServer(server) {
      server.middlewares.use("/fonts", (req, res, next) => {
        const file = path.join(fontsSrc, decodeURIComponent((req.url ?? "").split("?")[0]));
        if (!file.startsWith(fontsSrc) || !fs.existsSync(file)) return next();
        res.setHeader("content-type", "font/woff2");
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      fs.cpSync(fontsSrc, path.resolve(root, "../dist/web/fonts"), { recursive: true });
    },
  };
}

export default defineConfig({
  root,
  base: "/",
  plugins: [react(), excalidrawFonts()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  build: {
    outDir: path.resolve(root, "../dist/web"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
  server: {
    proxy: {
      "/api": "http://localhost:8790",
      "/ws": { target: "ws://localhost:8790", ws: true },
    },
  },
});
