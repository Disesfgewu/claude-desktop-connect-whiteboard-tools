#!/usr/bin/env node
// Sketchpad MCP server（stdio）。由 Claude Code Desktop 啟動；
// 白板網頁伺服器只在呼叫 board_open 後才啟動。
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createApp } from "./app";

async function main() {
  const { session, mcp } = createApp();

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
