#!/usr/bin/env node
// Sketchpad MCP server（stdio）。由 Claude Code Desktop 啟動；
// 白板網頁伺服器只在呼叫 board_open 後才啟動。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Session } from "./session";
import { Store } from "./store";
import { registerTools } from "./tools";

const VERSION = "0.1.0";

async function main() {
  const store = new Store();
  const session = new Session(store, {
    port: Number(process.env.SKETCHPAD_PORT || 8790),
    idleMinutes: Number(process.env.SKETCHPAD_IDLE_MINUTES || 30),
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
  registerTools(mcp, store, session);

  let exiting = false;
  const shutdown = async () => {
    if (exiting) return;
    exiting = true;
    try {
      await session.shutdown();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);
  process.stdin.on("close", shutdown);
  process.stdin.on("end", shutdown);

  await mcp.connect(new StdioServerTransport());
}

main().catch((e) => {
  process.stderr.write(`sketchpad 啟動失敗：${(e as Error).stack ?? e}\n`);
  process.exit(1);
});
