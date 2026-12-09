// 白板資料儲存：全部只寫在 SKETCHPAD_HOME（預設 ~/.sketchpad）底下。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Annotation,
  ArchModel,
  BoardMeta,
  BoardSource,
  CanvasView,
  Draft,
  RoundMeta,
  SubmitPayload,
} from "../../shared/types";

/** 帶 HTTP 狀態碼的錯誤：使用者輸入有誤（400）或找不到（404） */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export const badInput = (m: string) => new HttpError(400, m);
export const notFound = (m: string) => new HttpError(404, m);

export function sketchpadHome(): string {
  return path.resolve(process.env.SKETCHPAD_HOME || path.join(os.homedir(), ".sketchpad"));
}

const NAME_RE = /^[\w\-\u3400-\u9fff]{1,64}$/;

export function assertBoardName(name: string): string {
  if (typeof name !== "string" || !NAME_RE.test(name)) throw badInput(`白板名稱只能用英數、底線、連字號或中文（1–64 字）：${name}`);
  return name;
}

function assertCanvas(canvas: string): string {
  if (typeof canvas !== "string" || !/^[\w\-.\u3400-\u9fff]{1,64}$/.test(canvas) || /^\.+$/.test(canvas)) {
    throw badInput(`畫布名稱不合法：${canvas}`);
  }
  return canvas;
}

export class Store {
  readonly home: string;

  constructor(home = sketchpadHome()) {
    this.home = path.resolve(home);
  }

  // ---- 低階讀寫（寫入前一律檢查路徑在 home 底下） ----

  private guard(p: string): string {
    const abs = path.resolve(p);
    if (abs !== this.home && !abs.startsWith(this.home + path.sep)) {
      throw new Error(`拒絕寫入 sketchpad 資料夾以外的路徑：${abs}`);
    }
    return abs;
  }

  writeFile(p: string, data: string | Buffer, mode?: number) {
    const abs = this.guard(p);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
    fs.renameSync(tmp, abs);
  }

  writeJson(p: string, v: unknown, mode?: number) {
    this.writeFile(p, JSON.stringify(v, null, 2) + "\n", mode);
  }

  readJson<T>(p: string): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8")) as T;
    } catch {
      return undefined;
    }
  }

  remove(p: string) {
    fs.rmSync(this.guard(p), { force: true, recursive: true });
  }

  // ---- 路徑 ----

  boardDir(name: string) {
    return path.join(this.home, "boards", assertBoardName(name));
  }
  roundDir(name: string, round: number) {
    return path.join(this.boardDir(name), "rounds", `R${String(round).padStart(4, "0")}`);
  }
  exportsDir(name: string) {
    return path.join(this.home, "exports", assertBoardName(name));
  }

  // ---- 白板 ----

  listBoards(): BoardMeta[] {
    const dir = path.join(this.home, "boards");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .map((n) => this.readJson<BoardMeta>(path.join(dir, n, "board.json")))
      .filter((m): m is BoardMeta => !!m)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  hasBoard(name: string) {
    return fs.existsSync(path.join(this.boardDir(name), "board.json"));
  }

  getMeta(name: string): BoardMeta {
    const m = this.readJson<BoardMeta>(path.join(this.boardDir(name), "board.json"));
    if (!m) throw notFound(`找不到白板：${name}`);
    return m;
  }

  private saveMeta(meta: BoardMeta) {
    this.writeJson(path.join(this.boardDir(meta.name), "board.json"), meta);
  }

  touch(name: string, patch: Partial<BoardMeta> = {}) {
    const meta = { ...this.getMeta(name), ...patch, updatedAt: new Date().toISOString() };
    this.saveMeta(meta);
    this.setLastBoard(name);
    return meta;
  }

  /** 建立白板，或替換既有白板的架構模型（標註、草稿、回合都保留） */
  putBoard(name: string, model: ArchModel, source?: BoardSource, title?: string): BoardMeta {
    const now = new Date().toISOString();
    const existing = this.hasBoard(name) ? this.getMeta(name) : undefined;
    const meta: BoardMeta = existing
      ? { ...existing, source: source ?? existing.source, title: title ?? existing.title, updatedAt: now }
      : { name, title, createdAt: now, updatedAt: now, source, lastCanvas: "main", rounds: 0 };
    this.writeJson(path.join(this.boardDir(name), "model.json"), model);
    this.saveMeta(meta);
    this.setLastBoard(name);
    return meta;
  }

  getModel(name: string): ArchModel {
    const m = this.readJson<ArchModel>(path.join(this.boardDir(name), "model.json"));
    if (!m) throw new Error(`白板 ${name} 還沒有架構模型`);
    return m;
  }

  getLastBoard(): string | undefined {
    const s = this.readJson<{ lastBoard?: string }>(path.join(this.home, "state.json"));
    if (s?.lastBoard && this.hasBoard(s.lastBoard)) return s.lastBoard;
    return this.listBoards()[0]?.name;
  }

  setLastBoard(name: string) {
    this.writeJson(path.join(this.home, "state.json"), { lastBoard: name });
  }

  // ---- 草稿 ----

  getDraft(name: string, canvas: string): Draft | undefined {
    return this.readJson<Draft>(path.join(this.boardDir(name), "drafts", `${assertCanvas(canvas)}.json`));
  }

  saveDraft(name: string, draft: Draft): Draft {
    assertCanvas(draft.canvas);
    const d: Draft = { ...draft, savedAt: draft.savedAt || new Date().toISOString() };
    this.writeJson(path.join(this.boardDir(name), "drafts", `${draft.canvas}.json`), d);
    this.touch(name, { lastCanvas: draft.canvas });
    return d;
  }

  // ---- 回合 ----

  addRound(name: string, payload: SubmitPayload): RoundMeta {
    assertCanvas(payload.canvas);
    const meta0 = this.getMeta(name);
    const round = meta0.rounds + 1;
    const dir = this.roundDir(name, round);
    // 先驗證並解碼所有圖片，任何一張無效就整輪拒絕
    const full = payload.fullPng ? decodePng(payload.fullPng) : undefined;
    const ids = new Set(payload.annotations.map((a) => a.id));
    const crops = (payload.crops ?? [])
      .filter((c) => ids.has(c.annotationId) && /^[\w\-:.]+$/.test(c.annotationId) && !/^\.+$/.test(c.annotationId))
      .map((c) => ({ id: c.annotationId, buf: decodePng(c.png) }));
    const rm: RoundMeta = {
      round,
      canvas: payload.canvas,
      submittedAt: new Date().toISOString(),
      annotationCount: payload.annotations.length,
      newAnnotationCount: payload.annotations.filter((a) => a.isNew).length,
      readByClaude: false,
    };
    // 寫進暫存資料夾，完成後一次改名，不會留下半寫入的回合
    const tmp = path.join(path.dirname(dir), `.tmp-${path.basename(dir)}-${process.pid}-${Date.now()}`);
    try {
      this.writeJson(path.join(tmp, "scene.json"), { elements: payload.elements, view: payload.view });
      this.writeJson(path.join(tmp, "annotations.json"), payload.annotations);
      this.writeJson(path.join(tmp, "versions.json"), payload.versions ?? {});
      if (full) this.writeFile(path.join(tmp, "full.png"), full);
      for (const c of crops) this.writeFile(path.join(tmp, "crops", `${c.id}.png`), c.buf);
      this.writeJson(path.join(tmp, "meta.json"), rm);
      this.remove(dir);
      fs.renameSync(tmp, dir);
    } catch (e) {
      this.remove(tmp);
      throw e;
    }
    // 送出也代表草稿已定版
    this.saveDraft(name, {
      canvas: payload.canvas,
      elements: payload.elements,
      view: payload.view,
      savedAt: rm.submittedAt,
    });
    this.touch(name, { rounds: round, lastCanvas: payload.canvas });
    return rm;
  }

  listRounds(name: string): RoundMeta[] {
    const dir = path.join(this.boardDir(name), "rounds");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((d) => /^R\d+$/.test(d))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
      .map((d) => this.readJson<RoundMeta>(path.join(dir, d, "meta.json")))
      .filter((m): m is RoundMeta => !!m);
  }

  getRound(name: string, round: number) {
    const dir = this.roundDir(name, round);
    const meta = this.readJson<RoundMeta>(path.join(dir, "meta.json"));
    if (!meta) throw new Error(`找不到 ${name} 的第 ${round} 輪`);
    const annotations = this.readJson<Annotation[]>(path.join(dir, "annotations.json")) ?? [];
    const scene = this.readJson<{ elements: unknown[]; view?: CanvasView }>(path.join(dir, "scene.json"));
    const versions = this.readJson<Record<string, number>>(path.join(dir, "versions.json")) ?? {};
    const fullPng = path.join(dir, "full.png");
    const cropDir = path.join(dir, "crops");
    const crops = fs.existsSync(cropDir)
      ? Object.fromEntries(
          fs.readdirSync(cropDir).map((f) => [f.replace(/\.png$/, ""), path.join(cropDir, f)]),
        )
      : {};
    return {
      meta,
      annotations,
      elements: scene?.elements ?? [],
      view: scene?.view,
      versions,
      fullPng: fs.existsSync(fullPng) ? fullPng : undefined,
      crops: crops as Record<string, string>,
    };
  }

  /** 最後一次送出的版本表，給網頁判斷哪些標註是新的 */
  lastVersions(name: string, canvas: string): Record<string, number> | undefined {
    const rounds = this.listRounds(name).filter((r) => r.canvas === canvas);
    const last = rounds[rounds.length - 1];
    if (!last) return undefined;
    return this.readJson<Record<string, number>>(path.join(this.roundDir(name, last.round), "versions.json"));
  }

  markRead(name: string, round: number) {
    const p = path.join(this.roundDir(name, round), "meta.json");
    const m = this.readJson<RoundMeta>(p);
    if (!m || m.readByClaude) return;
    this.writeJson(p, { ...m, readByClaude: true, readAt: new Date().toISOString() });
  }
}

function decodePng(dataUrl: string): Buffer {
  const m = typeof dataUrl === "string" ? /^data:image\/png;base64,(.+)$/s.exec(dataUrl) : null;
  if (!m) throw badInput("圖片必須是 PNG data URL");
  const buf = Buffer.from(m[1], "base64");
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw badInput("不是有效的 PNG");
  }
  return buf;
}
