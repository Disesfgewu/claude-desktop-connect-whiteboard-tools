// 測試輔助：用真正的 MCP 客戶端啟動建置好的 dist/mcp/index.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
export const DEMO_FIXTURE = path.join(ROOT, "tests/fixtures/demo-repo");

/** 把示範專案複製到暫存資料夾並建立 git（含一個 feature 分支），回傳路徑 */
export function makeDemoRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sketchpad-repo-"));
  fs.cpSync(DEMO_FIXTURE, dir, { recursive: true });
  const g = (...a: string[]) =>
    execFileSync("git", ["-C", dir, ...a], {
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
      stdio: "pipe",
    });
  g("init", "-q", "-b", "main");
  g("add", ".");
  g("commit", "-q", "-m", "init");
  g("branch", "feat/survey");
  return dir;
}

export function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sketchpad-home-"));
}

export interface McpHandle {
  client: Client;
  home: string;
  call: (name: string, args?: Record<string, unknown>) => Promise<{ text: string; images: string[]; isError: boolean }>;
  close: () => Promise<void>;
}

export async function startMcp(opts: { home?: string; port?: number; idleMinutes?: number } = {}): Promise<McpHandle> {
  const home = opts.home ?? tempHome();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, "dist/mcp/index.js")],
    env: {
      ...(process.env as Record<string, string>),
      SKETCHPAD_HOME: home,
      SKETCHPAD_PORT: String(opts.port ?? 0),
      SKETCHPAD_IDLE_MINUTES: String(opts.idleMinutes ?? 30),
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "sketchpad-test", version: "0.0.0" });
  await client.connect(transport);
  return {
    client,
    home,
    async call(name, args = {}) {
      const r = (await client.callTool({ name, arguments: args })) as {
        content: { type: string; text?: string; data?: string }[];
        isError?: boolean;
      };
      return {
        text: r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"),
        images: r.content.filter((c) => c.type === "image").map((c) => c.data!),
        isError: !!r.isError,
      };
    },
    close: () => client.close(),
  };
}

export function urlsFrom(text: string): { lan: string; local: string } {
  const lan = /平板網址[^：]*：(\S+)/.exec(text)?.[1];
  const local = /Mac 本機[^：]*：(\S+)/.exec(text)?.[1];
  if (!lan || !local) throw new Error(`無法從回應找到網址：${text}`);
  return { lan, local };
}
