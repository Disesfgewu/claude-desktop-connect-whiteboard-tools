// 組裝 MCP server（index.ts 與測試共用）
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Session } from "./session";
import { Store } from "./store";
import { registerTools } from "./tools";

export const VERSION = "0.1.0";

export interface AppOptions {
  home?: string;
  port?: number;
  idleMinutes?: number;
  webDir?: string;
}

export function createApp(opts: AppOptions = {}) {
  const store = new Store(opts.home);
  const session = new Session(store, {
    port: opts.port ?? Number(process.env.SKETCHPAD_PORT || 8790),
    idleMinutes: opts.idleMinutes ?? Number(process.env.SKETCHPAD_IDLE_MINUTES || 30),
    webDir: opts.webDir,
  });
  const mcp = new McpServer(
    { name: "sketchpad", version: VERSION },
    {
      instructions:
        "Sketchpad：使用者在平板白板上手繪、圈選架構圖並按「送出」，你用 board_get_feedback 讀取標註，" +
        "用 node_context＋board_source_read 查專案報告（唯讀）後討論。你不在白板上作畫；整理好的精美版另外寫成 HTML。" +
        "新對話接續舊白板時先呼叫 board_resume。",
    },
  );
  registerTools(mcp, store, session, { idleMinutes: session.idleMinutes });
  return { store, session, mcp };
}
