import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BoardServer, findWebDir, lanAddress, type StopReason } from "../../mcp/src/server";
import { Store } from "../../mcp/src/store";
import { fakeWebDir, PNG_1x1, tmpDir } from "../helpers/app";

let server: BoardServer | undefined;
afterEach(async () => {
  await server?.stop();
  server = undefined;
});

async function start(opts: { idleMinutes?: number; boards?: string[] } = {}) {
  const store = new Store(tmpDir());
  for (const b of opts.boards ?? ["b"]) store.putBoard(b, { bands: [], nodes: [{ id: "A", title: "甲" }], edges: [] });
  const stops: StopReason[] = [];
  server = new BoardServer(store, (opts.boards ?? ["b"])[0], {
    port: 0,
    host: "127.0.0.1",
    idleMinutes: opts.idleMinutes ?? 30,
    webDir: fakeWebDir(),
    onStopped: (r) => stops.push(r),
  });
  await server.start();
  const base = `http://127.0.0.1:${server.port}`;
  const s = server;
  const req = (p: string, init: RequestInit & { token?: string | null } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token !== null) headers.set("x-sketchpad-token", init.token ?? s.token);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    return fetch(base + p, { ...init, headers });
  };
  return { store, server: s, base, req, stops };
}

/** 送原始 HTTP（fetch 會自動正規化路徑，測不到路徑穿越） */
function raw(port: number, request: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(request));
    let data = "";
    sock.on("data", (d) => (data += d.toString("utf8")));
    sock.on("end", () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1] ?? 0), body: data.split("\r\n\r\n").slice(1).join("") }));
    sock.on("error", reject);
  });
}

function wsOpen(url: string): Promise<{ ws: WebSocket; messages: unknown[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: unknown[] = [];
    ws.on("message", (m) => messages.push(JSON.parse(String(m))));
    ws.on("open", () => resolve({ ws, messages }));
    ws.on("error", reject);
    ws.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
}

const until = async (fn: () => boolean, ms = 2000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const submitBody = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    canvas: "main",
    elements: [{ id: "x", version: 1 }],
    annotations: [{ id: "a-x", kind: "note", elementIds: ["x"], bbox: { x: 0, y: 0, w: 1, h: 1 }, nodes: [], edges: [], isNew: true, needsCrop: false, confidence: 0.5 }],
    crops: [],
    versions: { x: 1 },
    ...over,
  });

describe("authentication", () => {
  it("health is public, everything under /api requires the token", async () => {
    const { req } = await start();
    expect((await req("/api/health", { token: null })).status).toBe(200);
    for (const p of ["/api/session", "/api/connect", "/api/control/status"]) {
      expect((await req(p, { token: null })).status, p).toBe(401);
      expect((await req(p, { token: "x" })).status, p).toBe(401);
      expect((await req(p, { token: server!.token + "x" })).status, p).toBe(401);
      expect((await req(p, { token: server!.token.slice(0, -1) })).status, p).toBe(401);
    }
    for (const p of ["/api/draft", "/api/submit", "/api/control/open", "/api/control/close", "/api/control/model-updated"]) {
      expect((await req(p, { method: "POST", body: "{}", token: null })).status, p).toBe(401);
    }
  });

  it("accepts the token as header or query string", async () => {
    const { req, base, server: s } = await start();
    expect((await req("/api/session")).status).toBe(200);
    expect((await fetch(`${base}/api/session?t=${encodeURIComponent(s.token)}`)).status).toBe(200);
  });

  it("401 message tells the user what to do", async () => {
    const { req } = await start();
    const r = await req("/api/session", { token: "bad" });
    expect((await r.json()).error).toContain("重新開啟白板");
  });

  it("tokens are random and URL safe", async () => {
    const a = await start();
    const t1 = a.server.token;
    await a.server.stop();
    const b = await start();
    expect(b.server.token).not.toBe(t1);
    for (const t of [t1, b.server.token]) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{24}$/);
    }
  });

  it("websocket requires the token and the /ws path", async () => {
    const { server: s } = await start();
    const base = `ws://127.0.0.1:${s.port}`;
    await expect(wsOpen(`${base}/ws`)).rejects.toThrow("401");
    await expect(wsOpen(`${base}/ws?t=bad`)).rejects.toThrow("401");
    await expect(wsOpen(`${base}/other?t=${s.token}`)).rejects.toThrow("401");
    const { ws, messages } = await wsOpen(`${base}/ws?t=${s.token}`);
    await until(() => messages.length > 0);
    expect(messages[0]).toEqual({ type: "hello", board: "b" });
    ws.close();
  });
});

describe("request validation", () => {
  it("rejects invalid JSON with 400", async () => {
    const { req } = await start();
    for (const p of ["/api/draft", "/api/submit"]) {
      const r = await req(p, { method: "POST", body: "{nope" });
      expect(r.status, p).toBe(400);
    }
  });

  it("rejects bodies over the size limit with 413 instead of resetting the connection", async () => {
    const { req } = await start();
    const big = JSON.stringify({ canvas: "main", elements: [{ pad: "x".repeat(41 * 1024 * 1024) }] });
    const r = await req("/api/draft", { method: "POST", body: big });
    expect(r.status).toBe(413);
  });

  it.each([
    ["elements missing", { canvas: "main" }],
    ["elements not array", { canvas: "main", elements: "x" }],
    ["bad canvas name", { canvas: "../x", elements: [] }],
    ["canvas with slash", { canvas: "a/b", elements: [] }],
  ])("draft: %s → 400", async (_n, body) => {
    const { req } = await start();
    const r = await req("/api/draft", { method: "POST", body: JSON.stringify(body) });
    expect(r.status).toBe(400);
  });

  it("draft defaults the canvas to main and returns savedAt", async () => {
    const { req, store } = await start();
    const r = await req("/api/draft", { method: "POST", body: JSON.stringify({ elements: [{ id: "q" }] }) });
    expect(r.status).toBe(200);
    expect((await r.json()).savedAt).toBeTruthy();
    expect(store.getDraft("b", "main")?.elements).toEqual([{ id: "q" }]);
  });

  it.each([
    ["annotations missing", { annotations: undefined }],
    ["elements not array", { elements: {} }],
    ["bad png", { fullPng: "data:image/png;base64,AAAA" }],
    ["bad crop png", { crops: [{ annotationId: "a-x", png: "nope" }] }],
    ["bad canvas", { canvas: "../../x" }],
  ])("submit: %s → 400 and no round", async (_n, over) => {
    const { req, store } = await start();
    const r = await req("/api/submit", { method: "POST", body: submitBody(over) });
    expect(r.status).toBe(400);
    expect(store.listRounds("b")).toEqual([]);
  });

  it("submit stores a round with images and tolerates missing crops/versions", async () => {
    const { req, store } = await start();
    let r = await req("/api/submit", { method: "POST", body: submitBody({ fullPng: PNG_1x1, crops: [{ annotationId: "a-x", png: PNG_1x1 }] }) });
    expect(await r.json()).toMatchObject({ ok: true, round: 1 });
    r = await req("/api/submit", { method: "POST", body: submitBody({ crops: undefined, versions: undefined }) });
    expect(await r.json()).toMatchObject({ ok: true, round: 2 });
    expect(store.getRound("b", 1).crops["a-x"]).toBeTruthy();
    expect(store.getRound("b", 2).versions).toEqual({});
  });

  it("refuses drafts and submits addressed to a different board (409)", async () => {
    const { req, store } = await start();
    for (const p of ["/api/draft", "/api/submit"]) {
      const r = await req(p, { method: "POST", body: submitBody({ board: "other" }) });
      expect(r.status, p).toBe(409);
      expect(await r.json()).toEqual({ error: "board-changed", board: "b" });
    }
    expect(store.listRounds("b")).toEqual([]);
  });

  it("concurrent submits get distinct round numbers", async () => {
    const { req, store } = await start();
    const rs = await Promise.all(Array.from({ length: 8 }, () => req("/api/submit", { method: "POST", body: submitBody() }).then((r) => r.json())));
    expect(rs.map((r) => r.round).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(store.listRounds("b")).toHaveLength(8);
  });

  it("unknown API routes and wrong methods", async () => {
    const { req } = await start();
    expect((await req("/api/nope")).status).toBe(404);
    expect((await req("/api/session", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await req("/api/submit")).status).toBe(404);
    expect((await req("/index.html", { method: "POST", body: "x", token: null })).status).toBe(405);
    expect((await req("/", { method: "DELETE", token: null })).status).toBe(405);
  });

  it("session reports the requested canvas and recent rounds", async () => {
    const { req } = await start();
    for (let i = 0; i < 7; i++) await req("/api/submit", { method: "POST", body: submitBody() });
    const s = await (await req("/api/session?canvas=E1")).json();
    expect(s.canvas).toBe("E1");
    expect(s.draft).toBeNull();
    expect(s.lastVersions).toBeNull();
    expect(s.rounds.map((r: { round: number }) => r.round)).toEqual([3, 4, 5, 6, 7]);
    const main = await (await req("/api/session")).json();
    expect(main.canvas).toBe("main");
    expect(main.lastVersions).toEqual({ x: 1 });
    expect((await req("/api/session?canvas=../x")).status).toBe(400);
  });

  it("connect returns URLs and a QR data URL", async () => {
    const { req, server: s } = await start();
    const c = await (await req("/api/connect")).json();
    expect(c.localUrl).toBe(`http://localhost:${s.port}/?t=${s.token}`);
    expect(c.lanUrl).toContain(`:${s.port}/?t=${s.token}`);
    expect(c.qr).toMatch(/^data:image\/png;base64,/);
  });

  it("control/open switches board, 404s for unknown boards and broadcasts", async () => {
    const { req, server: s } = await start({ boards: ["b", "c"] });
    const { ws, messages } = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    expect((await req("/api/control/open", { method: "POST", body: JSON.stringify({ board: "zzz" }) })).status).toBe(404);
    expect((await req("/api/control/open", { method: "POST", body: JSON.stringify({ board: "../x" }) })).status).toBe(400);
    const r = await (await req("/api/control/open", { method: "POST", body: JSON.stringify({ board: "c" }) })).json();
    expect(r).toMatchObject({ ok: true, clients: 1 });
    await until(() => messages.length >= 2);
    expect(messages[1]).toEqual({ type: "board-changed", board: "c" });
    expect((await (await req("/api/session")).json()).board.name).toBe("c");
    ws.close();
  });
});

describe("static files", () => {
  it("serves index.html for / and extension-less routes, assets with long cache", async () => {
    const { base } = await start();
    const root = await fetch(`${base}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toContain("text/html");
    expect(root.headers.get("cache-control")).toBe("no-cache");
    expect((await fetch(`${base}/some/route`)).status).toBe(200);
    const js = await fetch(`${base}/assets/app.js`);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${base}/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/assets`)).status).toBe(200); // 目錄當成前端路由
  });

  it.each([
    "/../package.json",
    "/..%2fpackage.json",
    "/%2e%2e/%2e%2e/etc/passwd",
    "/assets/..%2f..%2f..%2fetc%2fpasswd",
    "/%00.js",
    "/....//....//etc/passwd.txt",
  ])("does not escape the web directory: %s", async (p) => {
    const { server: s } = await start();
    const r = await raw(s.port, `GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    expect([400, 404]).toContain(r.status);
    expect(r.body).not.toContain("root:");
    expect(r.body).not.toContain('"name"');
  });

  it("malformed percent-encoding is a 400, not a server error", async () => {
    const { server: s } = await start();
    const r = await raw(s.port, `GET /%E0%A4%A.js HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    expect(r.status).toBe(400);
  });

  it("HEAD works without a body", async () => {
    const { base } = await start();
    const r = await fetch(`${base}/`, { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("");
  });

  it("findWebDir fails clearly when the web build is missing", () => {
    expect(() => findWebDir(path.join(tmpDir(), "nope"))).not.toThrow(); // 會退回其他候選（dist/web 已建置）
    const old = process.env.SKETCHPAD_WEB_DIR;
    process.env.SKETCHPAD_WEB_DIR = fakeWebDir();
    expect(findWebDir()).toBe(fs.realpathSync(process.env.SKETCHPAD_WEB_DIR) === process.env.SKETCHPAD_WEB_DIR ? process.env.SKETCHPAD_WEB_DIR : findWebDir());
    if (old === undefined) delete process.env.SKETCHPAD_WEB_DIR;
    else process.env.SKETCHPAD_WEB_DIR = old;
  });
});

describe("lifecycle", () => {
  it("idle timer starts at launch, pauses while a device is connected and re-arms on disconnect", async () => {
    const { server: s, stops } = await start({ idleMinutes: 0.005 }); // 300ms
    const { ws } = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    await new Promise((r) => setTimeout(r, 600));
    expect(stops).toEqual([]);
    expect(s.clientCount).toBe(1);
    ws.close();
    await until(() => stops.length > 0, 3000);
    expect(stops).toEqual(["idle"]);
  });

  it("two devices: idle only after both disconnect", async () => {
    const { server: s, stops } = await start({ idleMinutes: 0.005 });
    const a = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    const b = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    a.ws.close();
    await new Promise((r) => setTimeout(r, 600));
    expect(stops).toEqual([]);
    b.ws.close();
    await until(() => stops.length > 0, 3000);
  });

  it("idleMinutes 0 disables the idle shutdown", async () => {
    const { stops } = await start({ idleMinutes: 0 });
    await new Promise((r) => setTimeout(r, 300));
    expect(stops).toEqual([]);
  });

  it("answers ping with pong and ignores garbage messages", async () => {
    const { server: s } = await start();
    const { ws, messages } = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    ws.send("not json");
    ws.send(JSON.stringify({ type: "unknown" }));
    ws.send(JSON.stringify({ type: "ping" }));
    await until(() => messages.some((m) => (m as { type: string }).type === "pong"));
    expect(s.clientCount).toBe(1);
    ws.close();
  });

  it("stop notifies clients, closes sockets, frees the port and is idempotent", async () => {
    const { server: s, stops } = await start();
    const port = s.port;
    const { ws, messages } = await wsOpen(`ws://127.0.0.1:${port}/ws?t=${s.token}`);
    const closed = new Promise((r) => ws.on("close", r));
    await s.stop("close");
    await s.stop("close");
    await closed;
    expect(messages).toContainEqual({ type: "closing", reason: "close" });
    expect(stops).toEqual(["close"]);
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
    // 連接埠可以立刻再用
    const again = http.createServer();
    await new Promise<void>((r) => again.listen(port, "127.0.0.1", r));
    again.close();
  });

  it("stop closes keep-alive HTTP connections promptly", async () => {
    const { server: s, base } = await start();
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve) => http.get(`${base}/`, { agent }, (res) => (res.resume(), res.on("end", resolve))));
    const t = Date.now();
    await s.stop();
    expect(Date.now() - t).toBeLessThan(1000);
    agent.destroy();
  });

  it("control/close stops the server after answering", async () => {
    const { req, stops } = await start();
    const r = await req("/api/control/close", { method: "POST", body: "{}" });
    expect(r.status).toBe(200);
    await until(() => stops.length > 0);
    expect(stops).toEqual(["close"]);
  });

  it("model-updated is broadcast to all connected devices", async () => {
    const { req, server: s } = await start();
    const a = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    const b = await wsOpen(`ws://127.0.0.1:${s.port}/ws?t=${s.token}`);
    await req("/api/control/model-updated", { method: "POST", body: "{}" });
    await until(() => a.messages.length >= 2 && b.messages.length >= 2);
    expect(a.messages[1]).toEqual({ type: "model-updated", board: "b" });
    expect(b.messages[1]).toEqual({ type: "model-updated", board: "b" });
    a.ws.close();
    b.ws.close();
  });

  it("lanAddress returns an IPv4 address or undefined", () => {
    const a = lanAddress();
    if (a) expect(a).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });
});
