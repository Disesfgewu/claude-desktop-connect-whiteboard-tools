import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Session, type LockInfo } from "../../mcp/src/session";
import { Store } from "../../mcp/src/store";
import { fakeWebDir, tmpDir } from "../helpers/app";

const sessions: Session[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.shutdown().catch(() => {});
});

function make(home = tmpDir(), opts: { port?: number; idleMinutes?: number; tokenReuseHours?: number } = {}) {
  const store = new Store(home);
  for (const b of ["b", "c"]) if (!store.hasBoard(b)) store.putBoard(b, { bands: [], nodes: [], edges: [] });
  const s = new Session(store, { port: opts.port ?? 0, idleMinutes: opts.idleMinutes ?? 30, webDir: fakeWebDir(), tokenReuseHours: opts.tokenReuseHours });
  sessions.push(s);
  return { s, store, home };
}

const tokenOf = (url: string) => new URL(url).searchParams.get("t");

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const p = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(p));
    });
  });
}

describe("Session", () => {
  it("does not listen before open and writes a 0600 lock while open", async () => {
    const { s, home } = make();
    expect(s.server).toBeUndefined();
    expect(fs.existsSync(path.join(home, "server.lock"))).toBe(false);
    const r = await s.open("b");
    expect(r.owner).toBe("self");
    const lock = s.readLock()!;
    expect(lock).toMatchObject({ pid: process.pid, port: r.port, board: "b", state: "running" });
    expect(tokenOf(r.localUrl)).toBe(lock.token);
    expect(fs.statSync(s.lockPath).mode & 0o777).toBe(0o600);
  });

  it("opening again switches the board without restarting or changing the token", async () => {
    const { s } = make();
    const a = await s.open("b");
    const startedAt = s.readLock()!.startedAt;
    const b = await s.open("c");
    expect(b.port).toBe(a.port);
    expect(tokenOf(b.localUrl)).toBe(tokenOf(a.localUrl));
    expect(s.readLock()).toMatchObject({ board: "c", startedAt });
    expect(s.server!.board).toBe("c");
  });

  it("close removes the lock and the next open gets a new token", async () => {
    const { s } = make();
    const a = await s.open("b");
    expect(await s.close()).toContain("已關閉");
    expect(s.readLock()).toBeUndefined();
    expect(s.lastStop?.reason).toBe("close");
    expect(await s.close()).toContain("沒有開啟");
    const b = await s.open("b");
    expect(tokenOf(b.localUrl)).not.toBe(tokenOf(a.localUrl));
  });

  it("after the conversation exits, a new session reuses the token (tablet URL keeps working)", async () => {
    const home = tmpDir();
    const port = await freePort();
    const one = make(home, { port });
    const a = await one.s.open("b");
    await one.s.shutdown();
    expect(one.s.readLock()).toMatchObject({ state: "exited" });
    const two = make(home, { port });
    const b = await two.s.open("b");
    expect(b.localUrl).toBe(a.localUrl);
  });

  it("does not reuse an exited token after the reuse window", async () => {
    const home = tmpDir();
    const one = make(home);
    const a = await one.s.open("b");
    await one.s.shutdown();
    const lock = one.s.readLock()!;
    one.store.writeJson(one.s.lockPath, { ...lock, exitedAt: new Date(Date.now() - 13 * 3_600_000).toISOString() });
    const two = make(home);
    const b = await two.s.open("b");
    expect(tokenOf(b.localUrl)).not.toBe(tokenOf(a.localUrl));
  });

  it("honours a custom reuse window (0 = never reuse)", async () => {
    const home = tmpDir();
    const one = make(home);
    const a = await one.s.open("b");
    await one.s.shutdown();
    const two = make(home, { tokenReuseHours: 0 });
    const b = await two.s.open("b");
    expect(tokenOf(b.localUrl)).not.toBe(tokenOf(a.localUrl));
  });

  it("idle shutdown removes the lock (no token reuse)", async () => {
    const { s } = make(tmpDir(), { idleMinutes: 0.003 });
    const a = await s.open("b");
    await new Promise((r) => setTimeout(r, 600));
    expect(s.server).toBeUndefined();
    expect(s.lastStop?.reason).toBe("idle");
    expect(s.readLock()).toBeUndefined();
    const b = await s.open("b");
    expect(tokenOf(b.localUrl)).not.toBe(tokenOf(a.localUrl));
  });

  it("treats a lock from a dead process as a crash and takes over", async () => {
    const { s, store } = make();
    const stale: LockInfo = { pid: 2 ** 22 + 12345, port: 1, token: "stale-token-abcdefghijkl", board: "b", startedAt: new Date().toISOString(), state: "running" };
    store.writeJson(s.lockPath, stale);
    const r = await s.open("b");
    expect(r.owner).toBe("self");
    expect(s.readLock()!.pid).toBe(process.pid);
    // 當機視同對話意外結束：沿用 token
    expect(tokenOf(r.localUrl)).toBe(stale.token);
  });

  it("ignores a lock whose live process does not answer health checks", async () => {
    const { s, store } = make();
    const port = await freePort();
    store.writeJson(s.lockPath, { pid: process.ppid, port, token: "other-token-abcdefghijk", board: "b", startedAt: new Date().toISOString(), state: "running" });
    const r = await s.open("b");
    expect(r.owner).toBe("self");
    expect(tokenOf(r.localUrl)).not.toBe("other-token-abcdefghijk");
  });

  it("ignores a lock pointing at a port served by a different process id", async () => {
    const { s, store } = make();
    const other = make();
    const o = await other.s.open("b");
    // 偽造：pid 是活著的父程序，但那個連接埠上的伺服器回報的是本程序的 pid
    store.writeJson(s.lockPath, { pid: process.ppid, port: o.port, token: other.s.readLock()!.token, board: "b", startedAt: new Date().toISOString(), state: "running" });
    const r = await s.open("b");
    expect(r.owner).toBe("self");
    expect(r.port).not.toBe(o.port);
  });

  it("survives a corrupted lock file", async () => {
    const { s } = make();
    fs.mkdirSync(path.dirname(s.lockPath), { recursive: true });
    fs.writeFileSync(s.lockPath, "{{{");
    expect(s.readLock()).toBeUndefined();
    const r = await s.open("b");
    expect(r.owner).toBe("self");
  });

  it("reports a busy port clearly and stays closed", async () => {
    const port = await freePort();
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(port, "0.0.0.0", r));
    try {
      const { s } = make(tmpDir(), { port });
      await expect(s.open("b")).rejects.toThrow(/SKETCHPAD_PORT/);
      expect(s.server).toBeUndefined();
      expect(s.readLock()).toBeUndefined();
      expect((await s.status()).open).toBe(false);
    } finally {
      blocker.close();
    }
  });

  it("status reflects the running server and connected clients", async () => {
    const { s } = make();
    expect(await s.status()).toEqual({ open: false });
    const r = await s.open("c");
    expect(await s.status()).toMatchObject({ open: true, owner: "self", board: "c", clients: 0, localUrl: r.localUrl });
  });

  it("notifyModelUpdated is a no-op when nothing is open", async () => {
    const { s } = make();
    await expect(s.notifyModelUpdated()).resolves.toBeUndefined();
  });

  it("shutdown without a server is harmless", async () => {
    const { s } = make();
    await expect(s.shutdown()).resolves.toBeUndefined();
    expect(s.readLock()).toBeUndefined();
  });
});
