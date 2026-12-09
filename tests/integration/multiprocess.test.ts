// 跨程序：用真正的 dist/mcp/index.js 子程序模擬多個 Claude 對話（需要先 npm run build）
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { DEMO_FIXTURE, ROOT, startMcp, tempHome, urlsFrom, type McpHandle } from "../helpers/mcp";

const DEMO_JSON = fs.readFileSync(path.join(DEMO_FIXTURE, "docs/architecture/nodes.json"), "utf8");
let nextPort = 19790 + Math.floor(Math.random() * 400);
const handles: McpHandle[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close().catch(() => {});
});

async function conv(home: string, port: number) {
  const h = await startMcp({ home, port });
  handles.push(h);
  return h;
}

async function alive(port: number) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    return ((await r.json()) as { pid: number }).pid;
  } catch {
    return 0;
  }
}

async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 6000): Promise<T> {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t > ms) throw new Error(`timeout, last=${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const lockOf = (home: string) => JSON.parse(fs.readFileSync(path.join(home, "server.lock"), "utf8"));

describe.skipIf(!fs.existsSync(path.join(ROOT, "dist/mcp/index.js")))("multiple conversations", () => {
  it("share one server; an import in conversation B refreshes tablets connected through conversation A", async () => {
    const home = tempHome();
    const port = ++nextPort;
    const a = await conv(home, port);
    const b = await conv(home, port);
    await a.call("board_import", { board: "demo", json: DEMO_JSON });
    const ua = urlsFrom((await a.call("board_open", { board: "demo" })).text);
    const ub = await b.call("board_open", { board: "demo" });
    expect(ub.text).toContain("沿用另一個對話");
    expect(urlsFrom(ub.text).local).toBe(ua.local);

    const token = new URL(ua.local).searchParams.get("t")!;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?t=${token}`);
    const msgs: { type: string }[] = [];
    ws.on("message", (m) => msgs.push(JSON.parse(String(m))));
    await new Promise((r) => ws.on("open", r));
    await b.call("board_import", { board: "demo", mermaid: "flowchart LR\nA1-->Q" });
    await waitFor(async () => msgs.map((m) => m.type), (t) => t.includes("model-updated"));
    const st = await b.call("board_list");
    expect(st.text).toContain("1 台裝置");
    ws.close();
  });

  it("a crashed conversation (SIGKILL) frees the port; the next conversation takes over with the same token", async () => {
    const home = tempHome();
    const port = ++nextPort;
    const child = spawn(process.execPath, [path.join(ROOT, "dist/mcp/index.js")], {
      env: { ...process.env, SKETCHPAD_HOME: home, SKETCHPAD_PORT: String(port) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    const out: string[] = [];
    child.stdout.on("data", (d) => out.push(String(d)));
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "board_import", arguments: { board: "demo", json: DEMO_JSON } } });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "board_open", arguments: { board: "demo" } } });
    await waitFor(async () => out.join(""), (s) => s.includes('"id":3'));
    const oldToken = lockOf(home).token;
    expect(await alive(port)).toBe(child.pid);
    child.kill("SIGKILL");
    await waitFor(() => alive(port), (p) => p === 0);
    expect(lockOf(home).state).toBe("running"); // 來不及改，留下過期的鎖

    const b = await conv(home, port);
    const r = await b.call("board_open", {});
    expect(r.text).toContain("由這個對話啟動");
    expect(new URL(urlsFrom(r.text).local).searchParams.get("t")).toBe(oldToken);
  });

  it("closing the conversation (stdin end) frees the port and keeps the token for the next one", async () => {
    const home = tempHome();
    const port = ++nextPort;
    const a = await startMcp({ home, port });
    await a.call("board_import", { board: "demo", json: DEMO_JSON });
    const u = urlsFrom((await a.call("board_open", { board: "demo" })).text);
    await a.close();
    await waitFor(() => alive(port), (p) => p === 0);
    expect(lockOf(home).state).toBe("exited");
    const b = await conv(home, port);
    expect(urlsFrom((await b.call("board_open", {})).text).local).toBe(u.local);
  });

  it("SIGTERM shuts the server down", async () => {
    const home = tempHome();
    const port = ++nextPort;
    const child = spawn(process.execPath, [path.join(ROOT, "dist/mcp/index.js")], {
      env: { ...process.env, SKETCHPAD_HOME: home, SKETCHPAD_PORT: String(port) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    const out: string[] = [];
    child.stdout.on("data", (d) => out.push(String(d)));
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "board_open", arguments: { board: "x" } } });
    await waitFor(async () => out.join(""), (s) => s.includes('"id":2'));
    expect(await alive(port)).toBe(child.pid);
    const exited = new Promise((r) => child.on("exit", r));
    child.kill("SIGTERM");
    await exited;
    expect(await alive(port)).toBe(0);
    expect(lockOf(home).state).toBe("exited");
  });

  it("closing from conversation B stops the server owned by conversation A; A can reopen", async () => {
    const home = tempHome();
    const port = ++nextPort;
    const a = await conv(home, port);
    const b = await conv(home, port);
    await a.call("board_open", { board: "x" });
    expect((await b.call("board_close")).text).toContain("另一個 Claude 對話");
    await waitFor(() => alive(port), (p) => p === 0);
    const again = await a.call("board_open", { board: "x" });
    expect(again.text).toContain("由這個對話啟動");
  });
});
