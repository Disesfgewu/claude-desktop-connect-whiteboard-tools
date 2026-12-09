// 多個 Claude 對話共用同一個白板伺服器：用 ~/.sketchpad/server.lock 協調。
import fs from "node:fs";
import path from "node:path";
import { BoardServer, type StopReason } from "./server";
import type { Store } from "./store";

export interface LockInfo {
  pid: number;
  port: number;
  token: string;
  board: string;
  startedAt: string;
  state: "running" | "exited";
  exitedAt?: string;
}

export interface OpenResult {
  lanUrl: string;
  localUrl: string;
  lanAvailable: boolean;
  port: number;
  owner: "self" | "other";
  clients: number;
}

export interface SessionOptions {
  port: number;
  idleMinutes: number;
  webDir?: string;
  /** 對話意外結束後，這段時間內重開沿用舊 token，平板不用重新掃描 */
  tokenReuseHours?: number;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function http<T>(port: number, method: string, p: string, token?: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-sketchpad-token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(2000),
  });
  if (!res.ok) throw new Error(`${p} → ${res.status}`);
  return (await res.json()) as T;
}

export class Session {
  server?: BoardServer;
  lastStop?: { reason: StopReason; at: string };

  constructor(
    private store: Store,
    private opts: SessionOptions,
  ) {}

  get idleMinutes() {
    return this.opts.idleMinutes;
  }

  get lockPath() {
    return path.join(this.store.home, "server.lock");
  }

  readLock(): LockInfo | undefined {
    return this.store.readJson<LockInfo>(this.lockPath);
  }

  /** 其他對話正在跑、而且回應正常的伺服器 */
  private async liveForeign(): Promise<LockInfo | undefined> {
    const lock = this.readLock();
    if (!lock || lock.state !== "running" || lock.pid === process.pid || !pidAlive(lock.pid)) return undefined;
    try {
      const h = await http<{ ok: boolean; pid: number }>(lock.port, "GET", "/api/health");
      return h.ok && h.pid === lock.pid ? lock : undefined;
    } catch {
      return undefined;
    }
  }

  async open(board: string): Promise<OpenResult> {
    if (this.server) {
      this.server.setBoard(board);
      this.writeLock("running");
      return { ...this.server.urls(), port: this.server.port, owner: "self", clients: this.server.clientCount };
    }
    const foreign = await this.liveForeign();
    if (foreign) {
      const r = await http<{ lanUrl: string; localUrl: string; lanAvailable: boolean; clients: number }>(
        foreign.port,
        "POST",
        "/api/control/open",
        foreign.token,
        { board },
      );
      return { ...r, port: foreign.port, owner: "other" };
    }

    // 上一個伺服器是因為對話結束（不是使用者關閉或閒置）才停的：沿用 token
    const prev = this.readLock();
    const reuseMs = (this.opts.tokenReuseHours ?? 12) * 3_600_000;
    const since = prev ? Date.parse(prev.exitedAt ?? prev.startedAt) : 0;
    const reuse = prev && (prev.state === "exited" || !pidAlive(prev.pid)) && Date.now() - since < reuseMs;

    const server = new BoardServer(this.store, board, {
      port: this.opts.port,
      idleMinutes: this.opts.idleMinutes,
      webDir: this.opts.webDir,
      token: reuse ? prev!.token : undefined,
      onStopped: (reason) => this.onStopped(server, reason),
    });
    try {
      await server.start();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
        throw new Error(`連接埠 ${this.opts.port} 已被其他程式占用，可用環境變數 SKETCHPAD_PORT 換一個`);
      }
      throw e;
    }
    this.server = server;
    this.writeLock("running");
    return { ...server.urls(), port: server.port, owner: "self", clients: 0 };
  }

  private writeLock(state: LockInfo["state"]) {
    const s = this.server;
    if (!s) return;
    const prev = this.readLock();
    const info: LockInfo = {
      pid: process.pid,
      port: s.port,
      token: s.token,
      board: s.board,
      startedAt: prev?.pid === process.pid && prev.startedAt ? prev.startedAt : new Date().toISOString(),
      state,
      ...(state === "exited" ? { exitedAt: new Date().toISOString() } : {}),
    };
    this.store.writeJson(this.lockPath, info, 0o600);
  }

  private onStopped(server: BoardServer, reason: StopReason) {
    if (this.server !== server) return;
    if (reason === "exit") {
      this.writeLock("exited");
    } else {
      const lock = this.readLock();
      if (lock?.pid === process.pid && fs.existsSync(this.lockPath)) this.store.remove(this.lockPath);
    }
    this.server = undefined;
    this.lastStop = { reason, at: new Date().toISOString() };
  }

  async close(): Promise<string> {
    if (this.server) {
      await this.server.stop("close");
      return "白板已關閉，連接埠已釋放。";
    }
    const foreign = await this.liveForeign();
    if (foreign) {
      await http(foreign.port, "POST", "/api/control/close", foreign.token);
      return "白板已關閉（由另一個 Claude 對話開啟的伺服器）。";
    }
    return "白板目前沒有開啟。";
  }

  async notifyModelUpdated(): Promise<void> {
    if (this.server) return this.server.notifyModelUpdated();
    const foreign = await this.liveForeign();
    if (foreign) await http(foreign.port, "POST", "/api/control/model-updated", foreign.token).catch(() => {});
  }

  async status(): Promise<{ open: boolean; owner?: "self" | "other"; board?: string; clients?: number; lanUrl?: string; localUrl?: string }> {
    if (this.server) {
      return { open: true, owner: "self", board: this.server.board, clients: this.server.clientCount, ...this.server.urls() };
    }
    const foreign = await this.liveForeign();
    if (!foreign) return { open: false };
    try {
      const st = await http<{ board: string; clients: number; lanUrl: string; localUrl: string }>(
        foreign.port,
        "GET",
        "/api/control/status",
        foreign.token,
      );
      return { open: true, owner: "other", ...st };
    } catch {
      return { open: false };
    }
  }

  /** 程序結束（對話關閉）時呼叫 */
  async shutdown(): Promise<void> {
    if (this.server) await this.server.stop("exit");
  }
}
