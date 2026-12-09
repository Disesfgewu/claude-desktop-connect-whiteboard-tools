// 在同一個程序內建立 MCP server＋客戶端（比啟動子程序快，方便測邊界情況）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createApp } from "../../mcp/src/app";

export function tmpDir(prefix = "sketchpad-t-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 最小的白板網頁目錄（只要有 index.html 伺服器就能啟動） */
export function fakeWebDir(): string {
  const d = tmpDir("sketchpad-web-");
  fs.writeFileSync(path.join(d, "index.html"), "<!doctype html><title>t</title>");
  fs.mkdirSync(path.join(d, "assets"));
  fs.writeFileSync(path.join(d, "assets/app.js"), "console.log(1)");
  return d;
}

export interface ToolResult {
  text: string;
  images: string[];
  isError: boolean;
}

export async function testApp(opts: { home?: string; port?: number; idleMinutes?: number } = {}) {
  const home = opts.home ?? tmpDir("sketchpad-home-");
  const app = createApp({ home, port: opts.port ?? 0, idleMinutes: opts.idleMinutes ?? 30, webDir: fakeWebDir() });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([app.mcp.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
    const r = (await client.callTool({ name, arguments: args })) as {
      content: { type: string; text?: string; data?: string }[];
      isError?: boolean;
    };
    return {
      text: r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"),
      images: r.content.filter((c) => c.type === "image").map((c) => c.data!),
      isError: !!r.isError,
    };
  };
  return {
    ...app,
    home,
    client,
    call,
    async close() {
      await app.session.shutdown();
      await client.close();
    },
  };
}

/** 1x1 透明 PNG */
export const PNG_1x1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
