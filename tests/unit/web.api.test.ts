// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft, SubmitPayload } from "../../shared/types";

type ApiModule = typeof import("../../web/src/api");
const load = async (search = "?t=a%20b%2F%3F") => {
  window.history.replaceState({}, "", `/${search}`);
  vi.resetModules();
  return import("../../web/src/api");
};
const response = (status = 200, data: unknown = { ok: true }) => ({
  status, ok: status >= 200 && status < 300, json: vi.fn().mockResolvedValue(data),
}) as unknown as Response;
const fetchMock = vi.fn();

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockResolvedValue(response());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("API token and requests", () => {
  it("reads and decodes the token at import time", async () => expect((await load()).token).toBe("a b/?"));
  it("uses an empty token when absent", async () => expect((await load("")).token).toBe(""));
  it("holds the imported token after the URL changes", async () => {
    const api = await load("?t=first");
    window.history.replaceState({}, "", "/?t=second");
    expect(api.token).toBe("first");
  });

  it.each([
    ["session", "/api/session"], ["connect", "/api/connect"],
  ] as const)("%s sends GET to %s", async (name, path) => {
    const mod = await load();
    await mod.api[name]();
    expect(fetchMock).toHaveBeenCalledWith(path, expect.objectContaining({ method: "GET", cache: "no-store", body: undefined,
      headers: { "content-type": "application/json", "x-sketchpad-token": "a b/?" } }));
  });

  it("URL-encodes the canvas query", async () => {
    const { api } = await load();
    await api.session("child / 中文?&");
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/session?canvas=${encodeURIComponent("child / 中文?&")}`);
  });

  it("omits a canvas query for an empty canvas", async () => {
    const { api } = await load();
    await api.session("");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/session");
  });

  it("draft sends POST JSON with board", async () => {
    const { api } = await load();
    const draft: Draft = { canvas: "main", elements: [{ id: "x" }], savedAt: "2026-01-01" };
    await api.draft("board-A", draft);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/draft");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ ...draft, board: "board-A" });
  });

  it("submit sends POST JSON with board", async () => {
    const { api } = await load();
    const payload: SubmitPayload = { canvas: "main", elements: [], annotations: [], crops: [], versions: {} };
    await api.submit("board-B", payload);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/submit");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ ...payload, board: "board-B" });
  });

  it.each(["session", "connect"] as const)("%s returns parsed JSON", async name => {
    const data = { answer: 42 };
    fetchMock.mockResolvedValueOnce(response(200, data));
    const mod = await load();
    expect(await mod.api[name]()).toEqual(data);
  });

  it.each(["session", "connect"] as const)("%s maps 401 to ExpiredError", async name => {
    fetchMock.mockResolvedValueOnce(response(401, { error: "expired" }));
    const mod = await load();
    await expect(mod.api[name]()).rejects.toBeInstanceOf(mod.ExpiredError);
  });

  it("maps fetch rejection to OfflineError", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network"));
    const mod = await load();
    await expect(mod.api.session()).rejects.toBeInstanceOf(mod.OfflineError);
  });

  it("reports the server error message", async () => {
    fetchMock.mockResolvedValueOnce(response(409, { error: "conflict" }));
    const mod = await load();
    await expect(mod.api.session()).rejects.toThrow("conflict");
  });

  it("falls back to HTTP status for non-JSON errors", async () => {
    fetchMock.mockResolvedValueOnce({ status: 503, ok: false, json: vi.fn().mockRejectedValue(new SyntaxError("bad JSON")) });
    const mod = await load();
    await expect(mod.api.session()).rejects.toThrow("HTTP 503");
  });
});

describe("local drafts", () => {
  it("round trips a draft", async () => {
    const { saveLocal, loadLocal } = await load();
    const draft = { elements: [{ id: "x" }], savedAt: "today", synced: false, view: { scrollX: 1, scrollY: 2, zoom: 0.5 } };
    saveLocal("board", "main", draft);
    expect(loadLocal("board", "main")).toEqual(draft);
  });
  it("uses a key for each board and canvas pair", async () => {
    const { saveLocal, loadLocal } = await load();
    const draft = { elements: [], savedAt: "today", synced: true };
    saveLocal("a", "main", draft);
    expect(loadLocal("a", "main")).toEqual(draft);
    expect(loadLocal("b", "main")).toBeUndefined();
    expect(loadLocal("a", "child")).toBeUndefined();
  });
  it("returns undefined for corrupt JSON", async () => {
    const { loadLocal } = await load();
    localStorage.setItem("sketchpad:a:main", "{");
    expect(loadLocal("a", "main")).toBeUndefined();
  });
  it("returns undefined for a missing key", async () => expect((await load()).loadLocal("none", "none")).toBeUndefined());
  it("does not throw on storage quota failure", async () => {
    const { saveLocal } = await load();
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("quota", "QuotaExceededError"); });
    expect(() => saveLocal("a", "main", { elements: [], savedAt: "now", synced: false })).not.toThrow();
    vi.restoreAllMocks();
  });
});

class FakeSocket {
  static instances: FakeSocket[] = [];
  static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = FakeSocket.CLOSED; this.onclose?.(); });
  constructor(public url: string) { FakeSocket.instances.push(this); }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  message(data: string) { this.onmessage?.({ data }); }
  closed() { this.readyState = FakeSocket.CLOSED; this.onclose?.(); }
}

describe("connectSocket", () => {
  let mod: ApiModule;
  let onEvent: ReturnType<typeof vi.fn<(e: unknown) => void>>;
  let onState: ReturnType<typeof vi.fn<(open: boolean) => void>>;
  beforeEach(async () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    mod = await load();
    onEvent = vi.fn<(e: unknown) => void>(); onState = vi.fn<(open: boolean) => void>();
  });
  it("opens a socket with the encoded token", () => {
    const stop = mod.connectSocket(onEvent, onState);
    expect(FakeSocket.instances[0].url).toBe(`ws://${location.host}/ws?t=${encodeURIComponent("a b/?")}`);
    stop();
  });
  it("announces open state", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].open();
    expect(onState).toHaveBeenCalledWith(true);
    stop();
  });
  it("parses and forwards server events", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].message('{"type":"hello","board":"a"}');
    expect(onEvent).toHaveBeenCalledWith({ type: "hello", board: "a" });
    stop();
  });
  it("ignores malformed JSON events", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].message("{");
    expect(onEvent).not.toHaveBeenCalled();
    stop();
  });
  it("pings every 25 seconds while open", () => {
    const stop = mod.connectSocket(onEvent, onState);
    const ws = FakeSocket.instances[0]; ws.open();
    vi.advanceTimersByTime(50_000);
    expect(ws.send).toHaveBeenCalledTimes(2);
    expect(ws.send).toHaveBeenCalledWith('{"type":"ping"}');
    stop();
  });
  it("does not ping a closed socket", () => {
    const stop = mod.connectSocket(onEvent, onState);
    const ws = FakeSocket.instances[0]; ws.open(); ws.readyState = FakeSocket.CLOSED;
    vi.advanceTimersByTime(25_000);
    expect(ws.send).not.toHaveBeenCalled();
    stop();
  });
  it("announces close and reconnects after three seconds", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].closed();
    expect(onState).toHaveBeenCalledWith(false);
    vi.advanceTimersByTime(2999);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    stop();
  });
  it("stop closes the socket and prevents a retry", () => {
    const stop = mod.connectSocket(onEvent, onState);
    const ws = FakeSocket.instances[0];
    stop(); vi.advanceTimersByTime(3000);
    expect(ws.close).toHaveBeenCalledOnce();
    expect(FakeSocket.instances).toHaveLength(1);
  });
  it("stop cancels an already scheduled retry", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].closed();
    stop(); vi.advanceTimersByTime(3000);
    expect(FakeSocket.instances).toHaveLength(1);
  });
  it("reconnects immediately when the page becomes visible and socket is closed", () => {
    const stop = mod.connectSocket(onEvent, onState);
    FakeSocket.instances[0].closed();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(3000);
    expect(FakeSocket.instances).toHaveLength(2);
    stop();
  });
});
