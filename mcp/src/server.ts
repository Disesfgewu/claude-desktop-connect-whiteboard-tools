// 需要時才啟動的白板網頁伺服器：靜態網頁 + REST + WebSocket。
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import { WebSocketServer, type WebSocket } from "ws";
import type { Draft, SubmitPayload } from "../../shared/types";
import { badInput, HttpError, notFound, type Store } from "./store";

export interface ServerOptions {
  port: number;
  host?: string;
  idleMinutes: number;
  token?: string;
  webDir?: string;
  onStopped?: (reason: StopReason) => void;
}

export type StopReason = "close" | "idle" | "exit";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const MAX_BODY = 40 * 1024 * 1024;

export function lanAddress(): string | undefined {
  const ifs = os.networkInterfaces();
  const order = ["en0", "en1", ...Object.keys(ifs)];
  for (const name of order) {
    for (const a of ifs[name] ?? []) {
      if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) return a.address;
    }
  }
  return undefined;
}

export function findWebDir(explicit?: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicit,
    process.env.SKETCHPAD_WEB_DIR,
    path.join(here, "../web"), // dist/mcp → dist/web
    path.join(here, "../../dist/web"), // mcp/src → dist/web
  ].filter(Boolean) as string[];
  for (const c of candidates) if (fs.existsSync(path.join(c, "index.html"))) return path.resolve(c);
  throw new Error("找不到白板網頁，請先執行 npm run build");
}

export class BoardServer {
  readonly token: string;
  readonly webDir: string;
  board: string;
  private http?: http.Server;
  private wss?: WebSocketServer;
  private clients = new Set<WebSocket>();
  private idleTimer?: NodeJS.Timeout;
  private stopped = false;
  port = 0;

  constructor(
    private store: Store,
    board: string,
    private opts: ServerOptions,
  ) {
    this.board = board;
    this.token = opts.token ?? crypto.randomBytes(18).toString("base64url");
    this.webDir = findWebDir(opts.webDir);
  }

  get clientCount() {
    return this.clients.size;
  }

  urls() {
    const lan = lanAddress();
    const q = `?t=${encodeURIComponent(this.token)}`;
    const localUrl = `http://localhost:${this.port}/${q}`;
    return { lanUrl: lan ? `http://${lan}:${this.port}/${q}` : localUrl, localUrl, lanAvailable: !!lan };
  }

  async start(): Promise<void> {
    this.http = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        const status = err instanceof HttpError ? err.status : 500;
        sendJson(res, status, { error: String(err?.message ?? err) });
      });
    });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
    this.http.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname !== "/ws" || !this.checkToken(url.searchParams.get("t"))) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws));
    });
    await new Promise<void>((resolve, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(this.opts.port, this.opts.host ?? "0.0.0.0", () => resolve());
    });
    const addr = this.http.address();
    this.port = typeof addr === "object" && addr ? addr.port : this.opts.port;
    this.armIdle();
  }

  async stop(reason: StopReason = "close"): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.idleTimer);
    this.broadcast({ type: "closing", reason });
    for (const c of this.clients) c.terminate();
    this.clients.clear();
    this.wss?.close();
    await new Promise<void>((resolve) => {
      if (!this.http) return resolve();
      this.http.close(() => resolve());
      this.http.closeAllConnections?.();
    });
    this.opts.onStopped?.(reason);
  }

  setBoard(name: string) {
    this.board = name;
    this.broadcast({ type: "board-changed", board: name });
  }

  notifyModelUpdated() {
    this.broadcast({ type: "model-updated", board: this.board });
  }

  private broadcast(msg: unknown) {
    const s = JSON.stringify(msg);
    for (const c of this.clients) if (c.readyState === c.OPEN) c.send(s);
  }

  private armIdle() {
    clearTimeout(this.idleTimer);
    if (this.clients.size > 0 || this.stopped) return;
    const ms = this.opts.idleMinutes * 60_000;
    if (!(ms > 0)) return;
    this.idleTimer = setTimeout(() => void this.stop("idle"), ms);
    this.idleTimer.unref?.();
  }

  private onSocket(ws: WebSocket) {
    this.clients.add(ws);
    clearTimeout(this.idleTimer);
    ws.send(JSON.stringify({ type: "hello", board: this.board }));
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch {
        /* 忽略 */
      }
    });
    ws.on("close", () => {
      this.clients.delete(ws);
      this.armIdle();
    });
  }

  private checkToken(t: string | null | undefined): boolean {
    if (!t) return false;
    const a = Buffer.from(t);
    const b = Buffer.from(this.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://x");
    let p: string;
    let rawPath: string;
    try {
      p = decodeURIComponent(url.pathname);
      rawPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    } catch {
      throw badInput("網址編碼錯誤");
    }
    // 用原始網址檢查（URL 解析器會先把 %2e%2e 正規化掉）
    if ([p, rawPath].some((x) => x.includes("\0") || x.split(/[\\/]/).includes(".."))) throw badInput("不允許的路徑");

    if (p === "/api/health") return sendJson(res, 200, { ok: true, app: "sketchpad", pid: process.pid });

    if (p.startsWith("/api/")) {
      const t = (req.headers["x-sketchpad-token"] as string | undefined) ?? url.searchParams.get("t");
      if (!this.checkToken(t)) return sendJson(res, 401, { error: "token 無效或已過期，請在 Claude Desktop 重新開啟白板並掃描新的 QR code" });
      return this.api(req, res, p, url);
    }

    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "method not allowed" });
    return this.serveStatic(res, p);
  }

  private async api(req: http.IncomingMessage, res: http.ServerResponse, p: string, url: URL) {
    const s = this.store;
    const board = this.board;
    if (req.method === "GET" && p === "/api/session") {
      const meta = s.getMeta(board);
      const canvas = url.searchParams.get("canvas") || meta.lastCanvas || "main";
      return sendJson(res, 200, {
        board: meta,
        model: s.getModel(board),
        canvas,
        draft: s.getDraft(board, canvas) ?? null,
        lastVersions: s.lastVersions(board, canvas) ?? null,
        rounds: s.listRounds(board).slice(-5),
      });
    }
    if (req.method === "GET" && p === "/api/connect") {
      const u = this.urls();
      const qr = await QRCode.toDataURL(u.lanUrl, { margin: 1, width: 360 });
      return sendJson(res, 200, { ...u, qr });
    }
    if (req.method === "POST" && p === "/api/draft") {
      const body = (await readJson(req)) as Draft & { board?: string };
      if (body.board && body.board !== board) return sendJson(res, 409, { error: "board-changed", board });
      if (!Array.isArray(body.elements)) throw badInput("elements 必須是陣列");
      const d = s.saveDraft(board, {
        canvas: String(body.canvas || "main"),
        elements: body.elements,
        view: body.view,
        savedAt: body.savedAt || new Date().toISOString(),
      });
      return sendJson(res, 200, { ok: true, savedAt: d.savedAt });
    }
    if (req.method === "POST" && p === "/api/submit") {
      const body = (await readJson(req)) as SubmitPayload & { board?: string };
      if (body.board && body.board !== board) return sendJson(res, 409, { error: "board-changed", board });
      if (!Array.isArray(body.elements) || !Array.isArray(body.annotations)) throw badInput("送出內容格式錯誤");
      if (body.crops !== undefined && !Array.isArray(body.crops)) throw badInput("crops 必須是陣列");
      const rm = s.addRound(board, {
        canvas: String(body.canvas || "main"),
        elements: body.elements,
        annotations: body.annotations,
        fullPng: body.fullPng,
        crops: Array.isArray(body.crops) ? body.crops : [],
        versions: body.versions ?? {},
        view: body.view,
      });
      return sendJson(res, 200, { ok: true, round: rm.round, submittedAt: rm.submittedAt });
    }
    // 給其他 Claude 對話的控制端點（共用同一個伺服器時）
    if (req.method === "POST" && p === "/api/control/open") {
      const body = (await readJson(req)) as { board: string };
      if (!s.hasBoard(body.board)) throw notFound(`找不到白板：${body.board}`);
      this.setBoard(body.board);
      return sendJson(res, 200, { ok: true, ...this.urls(), clients: this.clientCount });
    }
    if (req.method === "POST" && p === "/api/control/model-updated") {
      this.notifyModelUpdated();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "POST" && p === "/api/control/close") {
      sendJson(res, 200, { ok: true });
      setImmediate(() => void this.stop("close"));
      return;
    }
    if (req.method === "GET" && p === "/api/control/status") {
      return sendJson(res, 200, { board: this.board, clients: this.clientCount, ...this.urls() });
    }
    return sendJson(res, 404, { error: "not found" });
  }

  private serveStatic(res: http.ServerResponse, p: string) {
    let rel = p;
    if (rel === "/" || !path.extname(rel)) rel = "/index.html";
    const abs = path.resolve(this.webDir, "." + rel);
    if (!abs.startsWith(this.webDir + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end("not found");
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": rel === "/index.html" ? "no-cache" : "public, max-age=31536000, immutable",
    });
    fs.createReadStream(abs).pipe(res);
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tooBig = () => new HttpError(413, `內容超過 ${MAX_BODY / 1024 / 1024} MB 上限`);
    // 超過上限時不保存內容，但把剩下的讀完再回 413，客戶端才不會遇到連線重設
    let over = Number(req.headers["content-length"] ?? 0) > MAX_BODY;
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return reject(tooBig());
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
        resolve(v);
      } catch {
        reject(badInput("內容不是有效的 JSON 物件"));
      }
    });
    req.on("error", reject);
  });
}
