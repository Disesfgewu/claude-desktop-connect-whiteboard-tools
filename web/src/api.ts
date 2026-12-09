// 與 Mac 上的 sketchpad 伺服器溝通
import type { ArchModel, BoardMeta, CanvasView, Draft, RoundMeta, SubmitPayload } from "../../shared/types";

export const token = new URLSearchParams(location.search).get("t") ?? "";

export class ExpiredError extends Error {}
export class OfflineError extends Error {}

export interface SessionData {
  board: BoardMeta;
  model: ArchModel;
  canvas: string;
  draft: Draft | null;
  lastVersions: Record<string, number> | null;
  rounds: RoundMeta[];
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { "content-type": "application/json", "x-sketchpad-token": token },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new OfflineError("無法連線到 Mac");
  }
  if (res.status === 401) throw new ExpiredError("token 已過期");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  session: (canvas?: string) => call<SessionData>("GET", `/api/session${canvas ? `?canvas=${encodeURIComponent(canvas)}` : ""}`),
  connect: () => call<{ lanUrl: string; localUrl: string; qr: string }>("GET", "/api/connect"),
  draft: (board: string, d: Draft) => call<{ ok: boolean; savedAt: string }>("POST", "/api/draft", { ...d, board }),
  submit: (board: string, p: SubmitPayload) =>
    call<{ ok: boolean; round: number; submittedAt: string }>("POST", "/api/submit", { ...p, board }),
};

// ---------- 本機備份（伺服器斷線時筆跡不會遺失） ----------

export interface LocalDraft {
  elements: unknown[];
  view?: CanvasView;
  savedAt: string;
  synced: boolean;
}

const key = (board: string, canvas: string) => `sketchpad:${board}:${canvas}`;

export function loadLocal(board: string, canvas: string): LocalDraft | undefined {
  try {
    const s = localStorage.getItem(key(board, canvas));
    return s ? (JSON.parse(s) as LocalDraft) : undefined;
  } catch {
    return undefined;
  }
}

export function saveLocal(board: string, canvas: string, d: LocalDraft) {
  try {
    localStorage.setItem(key(board, canvas), JSON.stringify(d));
  } catch {
    /* 空間不足時忽略，伺服器仍有存檔 */
  }
}

// ---------- WebSocket：接收伺服器通知，並讓伺服器知道有裝置在線 ----------

export type ServerEvent =
  | { type: "hello"; board: string }
  | { type: "board-changed"; board: string }
  | { type: "model-updated"; board: string }
  | { type: "closing"; reason: string }
  | { type: "pong" };

export function connectSocket(onEvent: (e: ServerEvent) => void, onState: (open: boolean) => void): () => void {
  let ws: WebSocket | undefined;
  let stopped = false;
  let retry: number | undefined;
  let ping: number | undefined;
  const open = () => {
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws?t=${encodeURIComponent(token)}`);
    ws.onopen = () => {
      onState(true);
      ping = window.setInterval(() => ws?.readyState === 1 && ws.send('{"type":"ping"}'), 25_000);
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(String(m.data)) as ServerEvent);
      } catch {
        /* 忽略 */
      }
    };
    ws.onclose = () => {
      clearInterval(ping);
      onState(false);
      if (!stopped) retry = window.setTimeout(open, 3000);
    };
  };
  open();
  // Safari 從背景回來時立刻重連
  const vis = () => {
    if (document.visibilityState === "visible" && (!ws || ws.readyState > 1)) {
      clearTimeout(retry);
      open();
    }
  };
  document.addEventListener("visibilitychange", vis);
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(ping);
    document.removeEventListener("visibilitychange", vis);
    ws?.close();
  };
}
