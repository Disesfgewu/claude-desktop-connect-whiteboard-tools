import { CaptureUpdateAction, Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, NonDeletedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { interpret } from "../../shared/interpret";
import type { Annotation, ArchModel, CanvasView, Layout } from "../../shared/types";
import { api, connectSocket, ExpiredError, loadLocal, OfflineError, saveLocal, token, type SessionData } from "./api";
import { buildArch, HELVETICA, isArch } from "./arch";
import { snapshot, toInk, versionsOf } from "./ink";

type Phase = { kind: "loading" } | { kind: "offline" } | { kind: "expired" } | { kind: "error"; message: string } | { kind: "ready"; data: SessionData };

export default function App() {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });

  const load = useCallback(async () => {
    try {
      const data = await api.session();
      setPhase({ kind: "ready", data });
    } catch (e) {
      if (e instanceof ExpiredError) setPhase({ kind: "expired" });
      else if (e instanceof OfflineError) setPhase({ kind: "offline" });
      else setPhase({ kind: "error", message: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setPhase({ kind: "expired" });
      return;
    }
    void load();
  }, [load]);

  // 伺服器還沒開：每 3 秒重試
  useEffect(() => {
    if (phase.kind !== "offline") return;
    const t = window.setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [phase.kind, load]);

  if (phase.kind === "ready") return <Board initial={phase.data} onExpired={() => setPhase({ kind: "expired" })} />;
  return <Gate phase={phase} />;
}

function Gate({ phase }: { phase: Phase }) {
  return (
    <div className="gate" data-testid={`gate-${phase.kind}`}>
      {phase.kind === "loading" && <p>載入白板中…</p>}
      {phase.kind === "offline" && (
        <>
          <h1>白板未開啟</h1>
          <p>請在 Claude Desktop 說「開白板」。開啟後這個頁面會自動連上。</p>
          <p className="muted">正在重試…</p>
        </>
      )}
      {phase.kind === "expired" && (
        <>
          <h1>這個網址已失效</h1>
          <p>白板重新開啟時會換一組新的網址。請掃描 Claude Desktop 給的新 QR code，或輸入新網址。</p>
          <p className="muted">還沒送出的筆跡保存在這台裝置上，用新網址開啟後會自動補傳。</p>
        </>
      )}
      {phase.kind === "error" && (
        <>
          <h1>發生錯誤</h1>
          <p>{phase.message}</p>
        </>
      )}
    </div>
  );
}

interface Toast {
  id: number;
  text: string;
  tone?: "ok" | "warn";
}

function viewOf(s: Pick<AppState, "scrollX" | "scrollY" | "zoom">): CanvasView {
  return { scrollX: Math.round(s.scrollX), scrollY: Math.round(s.scrollY), zoom: Math.round(s.zoom.value * 1000) / 1000 };
}

function Board({ initial, onExpired }: { initial: SessionData; onExpired: () => void }) {
  const boardName = initial.board.name;
  const canvas = initial.canvas;
  const [model, setModel] = useState<ArchModel>(initial.model);
  const arch = useMemo(() => buildArch(model), [model]);
  const layoutRef = useRef<Layout>(arch.layout);
  layoutRef.current = arch.layout;
  const lastVersionsRef = useRef<Record<string, number> | undefined>(initial.lastVersions ?? undefined);
  const [round, setRound] = useState(initial.board.rounds);
  const [online, setOnline] = useState(true);
  const [apiRef, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [connectInfo, setConnectInfo] = useState<{ lanUrl: string; localUrl: string; qr: string } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);

  const toast = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  // ---- 初始內容：伺服器草稿與本機備份取較新的 ----
  const pendingLocalPush = useRef(false);
  const initialHasView = useRef(false);
  const initialData = useMemo(() => {
    const local = loadLocal(boardName, canvas);
    const server = initial.draft;
    const useLocal = local && !local.synced && local.savedAt > (server?.savedAt ?? "");
    const userEls = ((useLocal ? local!.elements : server?.elements) ?? []) as ExcalidrawElement[];
    const view = (useLocal ? local!.view : server?.view) ?? undefined;
    pendingLocalPush.current = !!useLocal;
    initialHasView.current = !!view;
    return {
      elements: [...arch.elements, ...userEls.filter((e) => !isArch(e))],
      appState: {
        viewBackgroundColor: "#fcfcfa",
        currentItemStrokeColor: "#e03131",
        currentItemFontFamily: HELVETICA,
        currentItemStrokeWidth: 1,
        currentItemRoughness: 0,
        ...(view ? { scrollX: view.scrollX, scrollY: view.scrollY, zoom: { value: view.zoom } } : {}),
      },
    } as ExcalidrawInitialDataState;
    // 只在掛載時計算一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- 草稿：本機立即備份，1.5 秒後同步到 Mac ----
  const lastSig = useRef("");
  const saveTimer = useRef<number | undefined>(undefined);
  const dirty = useRef(false);

  const flush = useCallback(async () => {
    const a = apiRef;
    if (!a) return;
    const user = a.getSceneElements().filter((e) => !isArch(e));
    const view = viewOf(a.getAppState());
    const savedAt = new Date().toISOString();
    saveLocal(boardName, canvas, { elements: user, view, savedAt, synced: false });
    try {
      await api.draft(boardName, { canvas, elements: user, view, savedAt });
      saveLocal(boardName, canvas, { elements: user, view, savedAt, synced: true });
      dirty.current = false;
    } catch (e) {
      dirty.current = true;
      if (e instanceof ExpiredError) onExpired();
    }
  }, [apiRef, boardName, canvas, onExpired]);

  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      const v = viewOf(appState);
      const sig =
        elements
          .filter((e) => !isArch(e) && !e.isDeleted)
          .map((e) => `${e.id}:${e.version}`)
          .join(",") + `|${Math.round(v.scrollX / 50)},${Math.round(v.scrollY / 50)},${v.zoom}`;
      if (sig === lastSig.current) return;
      const first = lastSig.current === "";
      lastSig.current = sig;
      if (first && !pendingLocalPush.current) return;
      pendingLocalPush.current = false;
      clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void flush(), 1500);
    },
    [flush],
  );

  // ---- WebSocket ----
  const reloadModel = useCallback(async () => {
    const a = apiRef;
    try {
      const data = await api.session(canvas);
      setModel(data.model);
      const next = buildArch(data.model);
      if (a) {
        const user = a.getSceneElements().filter((e) => !isArch(e));
        a.updateScene({ elements: [...next.elements, ...user], captureUpdate: CaptureUpdateAction.NEVER });
      }
      toast("架構已更新");
    } catch (e) {
      if (e instanceof ExpiredError) onExpired();
    }
  }, [apiRef, canvas, onExpired, toast]);

  useEffect(() => {
    return connectSocket(
      (ev) => {
        if (ev.type === "hello" && ev.board !== boardName) location.reload();
        if (ev.type === "board-changed" && ev.board !== boardName) location.reload();
        if (ev.type === "model-updated" && ev.board === boardName) void reloadModel();
        if (ev.type === "closing") setClosed(true);
      },
      (open) => {
        setOnline(open);
        if (open) {
          setClosed(false);
          if (dirty.current) void flush();
          // 伺服器重開後 token 可能已換，順便檢查
          api.session(canvas).catch((e) => e instanceof ExpiredError && onExpired());
        }
      },
    );
  }, [boardName, canvas, flush, onExpired, reloadModel]);

  // ---- 離線時每 3 秒探一次：伺服器若已用新 token 重開，提示使用者換網址 ----
  useEffect(() => {
    if (online && !closed) return;
    const t = window.setInterval(() => {
      api.session(canvas).catch((e) => e instanceof ExpiredError && onExpired());
    }, 3000);
    return () => clearInterval(t);
  }, [online, closed, canvas, onExpired]);

  // ---- 點節點開細節面板（選取／平移工具，或手指輕點） ----
  useEffect(() => {
    if (!apiRef) return;
    let down: { x: number; y: number; cx: number; cy: number; t: number; pointer: string; tool: string } | null = null;
    const offDown = apiRef.onPointerDown((tool, state, event) => {
      down = {
        x: state.origin.x,
        y: state.origin.y,
        cx: event.clientX,
        cy: event.clientY,
        t: performance.now(),
        pointer: event.pointerType,
        tool: tool.type,
      };
    });
    const offUp = apiRef.onPointerUp((_tool, _state, event) => {
      const d = down;
      down = null;
      if (!d) return;
      const moved = Math.hypot(event.clientX - d.cx, event.clientY - d.cy);
      const quick = performance.now() - d.t < 450;
      const tapTool = d.tool === "selection" || d.tool === "hand" || d.pointer === "touch";
      if (!tapTool || moved > 8 || !quick) return;
      const hit = layoutRef.current.nodes.find(
        (n) => d.x >= n.rect.x && d.x <= n.rect.x + n.rect.w && d.y >= n.rect.y && d.y <= n.rect.y + n.rect.h,
      );
      setSelected(hit ? hit.id : null);
    });
    // 等 Excalidraw 初始化完成：預設用筆，第一次開啟時縮放到整張圖
    const raf = requestAnimationFrame(() => {
      apiRef.setActiveTool({ type: "freedraw" });
      if (!initialHasView.current) apiRef.scrollToContent(undefined, { fitToContent: true });
    });
    return () => {
      cancelAnimationFrame(raf);
      offDown();
      offUp();
    };
  }, [apiRef]);

  // ---- 送出 ----
  const submit = useCallback(async () => {
    const a = apiRef;
    if (!a || busy) return;
    setBusy(true);
    try {
      const all = a.getSceneElements() as readonly NonDeletedExcalidrawElement[];
      const user = all.filter((e) => !isArch(e));
      const annotations = interpret(toInk(user), layoutRef.current, { previousVersions: lastVersionsRef.current });
      const snap = await snapshot(all, a.getAppState(), a.getFiles(), annotations);
      const versions = versionsOf(user);
      const view = viewOf(a.getAppState());
      const r = await api.submit(boardName, {
        canvas,
        elements: user,
        annotations,
        fullPng: snap.fullPng || undefined,
        crops: snap.crops,
        versions,
        view,
      });
      lastVersionsRef.current = versions;
      setRound(r.round);
      saveLocal(boardName, canvas, { elements: user, view, savedAt: r.submittedAt, synced: true });
      dirty.current = false;
      const fresh = annotations.filter((x) => x.isNew);
      toast(`已送出 R${r.round}：${annotations.length} 項標註（新 ${fresh.length}）${summary(fresh)}`);
      (window as unknown as { __lastSubmit?: unknown }).__lastSubmit = { round: r.round, annotations };
    } catch (e) {
      if (e instanceof ExpiredError) onExpired();
      else if (e instanceof OfflineError) toast("離線中，無法送出。筆跡已保存在這台裝置，連上後再送出。", "warn");
      else toast(`送出失敗：${(e as Error).message}`, "warn");
    } finally {
      setBusy(false);
    }
  }, [apiRef, boardName, busy, canvas, onExpired, toast]);

  const openConnect = useCallback(async () => {
    try {
      setConnectInfo(await api.connect());
    } catch (e) {
      toast(`無法取得連線資訊：${(e as Error).message}`, "warn");
    }
  }, [toast]);

  // e2e 測試與除錯用
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__sketchpad = { api: apiRef, layout: arch.layout, model, submit, flush };
  }, [apiRef, arch.layout, model, submit, flush]);

  const focusNode = useCallback(
    (id: string) => {
      const el = apiRef?.getSceneElements().find((e) => e.id === `arch:node:${id}`);
      if (el && apiRef) apiRef.scrollToContent(el, { animate: true, fitToViewport: false });
      setSelected(id);
    },
    [apiRef],
  );

  return (
    <div className="board">
      <Excalidraw
        excalidrawAPI={setApi}
        initialData={initialData}
        onChange={onChange}
        langCode="zh-TW"
        UIOptions={{
          canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, clearCanvas: false },
          tools: { image: false },
        }}
        renderTopRightUI={() => (
          <div className="sp-bar">
            <span className={`sp-dot ${online && !closed ? "on" : "off"}`} title={online ? "已連線" : "離線"} />
            <span className="sp-board" title={boardName}>
              {initial.board.title || boardName}
              {round ? ` · R${round}` : ""}
            </span>
            <button className="sp-btn" onClick={openConnect} data-testid="btn-connect">
              連線其他裝置
            </button>
            <button className="sp-btn primary" onClick={submit} disabled={busy} data-testid="btn-submit">
              {busy ? "送出中…" : "送出"}
            </button>
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.DefaultItems.Help />
        </MainMenu>
      </Excalidraw>

      {selected && <NodePanel model={model} id={selected} onClose={() => setSelected(null)} onJump={focusNode} />}

      {(closed || !online) && (
        <div className="sp-banner" data-testid="banner-offline">
          {closed ? "白板已在 Mac 上關閉。" : "與 Mac 的連線中斷，正在重試…"}筆跡會先保存在這台裝置。
        </div>
      )}

      {connectInfo && (
        <div className="sp-modal" onClick={() => setConnectInfo(null)}>
          <div className="sp-modal-body" onClick={(e) => e.stopPropagation()}>
            <h2>用其他裝置連線</h2>
            <img src={connectInfo.qr} alt="QR code" width={260} height={260} />
            <p className="sp-url">{connectInfo.lanUrl}</p>
            <p className="muted">同一個 Wi-Fi 下的 iPad 或三星平板掃描即可。</p>
            <button className="sp-btn" onClick={() => setConnectInfo(null)}>
              關閉
            </button>
          </div>
        </div>
      )}

      <div className="sp-toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`sp-toast ${t.tone ?? "ok"}`} data-testid="toast">
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function summary(anns: Annotation[]): string {
  if (!anns.length) return "";
  const parts = anns.slice(0, 3).map((a) => {
    if (a.kind === "connect") return `${a.from}→${a.to}`;
    if (a.kind === "new-node") return "新節點";
    if (a.nodes.length) return `${a.kind === "strike" ? "劃掉" : a.kind === "circle" ? "圈" : "標"} ${a.nodes.join("、")}`;
    return "註解";
  });
  return `：${parts.join("；")}${anns.length > 3 ? "…" : ""}`;
}

const FIELD_LABEL: Record<string, string> = {
  tag: "標籤",
  owner: "負責",
  kind: "類型",
  band: "帶狀區",
  packages: "套件",
  in: "輸入",
  out: "輸出",
  need: "需要",
  branch: "分支",
};
const KIND_NAME: Record<string, string> = {
  process: "處理",
  decision: "決策",
  terminal: "終點",
  prefetch: "預跑",
  secure: "安全",
};

function NodePanel({ model, id, onClose, onJump }: { model: ArchModel; id: string; onClose: () => void; onJump: (id: string) => void }) {
  const n = model.nodes.find((x) => x.id === id);
  if (!n) return null;
  const band = model.bands.find((b) => b.id === n.band);
  const title = (nid: string) => model.nodes.find((x) => x.id === nid)?.title ?? nid;
  const incoming = model.edges.filter((e) => e.to === id);
  const outgoing = model.edges.filter((e) => e.from === id);
  const fields = (["tag", "owner", "kind", "band", "packages", "in", "out", "need", "branch"] as const)
    .map((k) => {
      let v = n[k] as unknown;
      if (k === "kind" && typeof v === "string") v = KIND_NAME[v] ?? v;
      if (k === "band" && band) v = `${band.id} ${band.name}`;
      if (Array.isArray(v)) v = v.join("、");
      return v ? ([FIELD_LABEL[k], String(v)] as const) : null;
    })
    .filter(Boolean) as (readonly [string, string])[];
  return (
    <aside className="sp-panel" data-testid="node-panel">
      <header>
        <div>
          <div className="sp-panel-id">{n.id}</div>
          <h2>{n.title}</h2>
        </div>
        <button className="sp-close" onClick={onClose} aria-label="關閉">
          ×
        </button>
      </header>
      <dl>
        {fields.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {(incoming.length > 0 || outgoing.length > 0) && (
        <section>
          <h3>上下游</h3>
          <ul className="sp-links">
            {incoming.map((e, i) => (
              <li key={`i${i}`}>
                <button onClick={() => onJump(e.from)}>
                  ← {e.from} {title(e.from)}
                </button>
                {e.label && <span className="muted">（{e.label}）</span>}
              </li>
            ))}
            {outgoing.map((e, i) => (
              <li key={`o${i}`}>
                <button onClick={() => onJump(e.to)}>
                  → {e.to} {title(e.to)}
                </button>
                {e.label && <span className="muted">（{e.label}）</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3>討論紀錄</h3>
        <p className="muted">Claude 整理的候選方法、選定方案與待決問題會顯示在這裡（下一階段）。</p>
      </section>
    </aside>
  );
}
