// MCP 工具定義
import fs from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import QRCode from "qrcode";
import { z } from "zod";
import type { Annotation, ArchModel, BoardSource } from "../../shared/types";
import { fromMermaid, fromNodesJson } from "./importers";
import { nodeContext, readLines, readSourceFile, resolveCommit, resolveRepo } from "./source";
import type { Session } from "./session";
import type { Store } from "./store";

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

const text = (t: string): Content => ({ type: "text", text: t });
const ok = (...content: Content[]) => ({ content });
const fail = (msg: string) => ({ content: [text(`錯誤：${msg}`)], isError: true });

function wrap<A>(fn: (args: A) => Promise<{ content: Content[]; isError?: boolean }>) {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (e) {
      return fail((e as Error).message);
    }
  };
}

function png(p: string): Content {
  return { type: "image", mimeType: "image/png", data: fs.readFileSync(p).toString("base64") };
}

const KIND_LABEL: Record<Annotation["kind"], string> = {
  circle: "圈選",
  strike: "劃掉",
  connect: "提議連線",
  "new-node": "提議新節點",
  mark: "標記",
  note: "註解",
};

export function describeAnnotation(a: Annotation, model: ArchModel): string {
  const t = (id: string) => {
    const n = model.nodes.find((x) => x.id === id);
    return n ? `${id}「${n.title}」` : id;
  };
  const parts: string[] = [`${a.isNew ? "［新］" : "［舊］"}${KIND_LABEL[a.kind]}`];
  if (a.kind === "connect" && a.from && a.to) parts.push(`${t(a.from)} → ${t(a.to)}`);
  else if (a.nodes.length) parts.push(a.nodes.map(t).join("、"));
  if (a.edges.length) parts.push(`連線 ${a.edges.join("、")}`);
  if (a.text) parts.push(`文字：「${a.text.replace(/\n/g, " / ")}」`);
  if (a.needsCrop) parts.push(`含手寫（局部圖 ${a.id}）`);
  parts.push(`信心 ${a.confidence.toFixed(2)}`);
  return parts.join("｜");
}

export function registerTools(mcp: McpServer, store: Store, session: Session, cfg: { idleMinutes: number } = { idleMinutes: 30 }) {
  const boardOf = (b?: string) => {
    const name = b || store.getLastBoard();
    if (!name) throw new Error("還沒有任何白板，請先用 board_import 匯入架構，或用 board_open 指定新白板名稱");
    store.getMeta(name);
    return name;
  };

  // ---------------- board_open ----------------
  mcp.registerTool(
    "board_open",
    {
      title: "開啟白板",
      description:
        "開啟（需要時才啟動）平板白板網頁伺服器，回傳網址與 QR code。iPad／三星平板掃 QR 或輸入網址；Sidecar 直接在 Mac 點網址。" +
        "不帶 board 時開最近使用的白板；白板不存在時建立一張空白板（可以從手繪開始）。開舊白板前建議先呼叫 board_resume。",
      inputSchema: {
        board: z.string().optional().describe("白板名稱，英數、底線、連字號或中文"),
      },
    },
    wrap(async ({ board }: { board?: string }) => {
      let name = board || store.getLastBoard();
      if (!name) throw new Error("還沒有任何白板。請提供白板名稱，或先用 board_import 匯入架構");
      if (!store.hasBoard(name)) store.putBoard(name, { bands: [], nodes: [], edges: [] });
      else store.touch(name);
      const r = await session.open(name);
      const qrPng = await QRCode.toBuffer(r.lanUrl, { margin: 1, width: 320 });
      const qrPath = path.join(store.home, "qr.png");
      store.writeFile(qrPath, qrPng);
      const qrText = await QRCode.toString(r.lanUrl, { type: "utf8", margin: 2 });
      const lines = [
        `白板「${name}」已開啟（${r.owner === "self" ? "由這個對話啟動" : "沿用另一個對話的伺服器"}，目前 ${r.clients} 台裝置連線）。`,
        `平板網址（iPad／三星，同一個 Wi-Fi）：${r.lanUrl}`,
        `Mac 本機（Sidecar）：${r.localUrl}`,
        r.lanAvailable ? "" : "注意：找不到區網 IP，平板可能無法連線。",
        `平板斷線閒置 ${cfg.idleMinutes} 分鐘會自動關閉；說「關白板」可立即關閉。`,
        `QR code 圖檔：${qrPath}`,
        "請把上面的網址原樣顯示給使用者，並附上下面的文字 QR code（放在程式碼區塊中）：",
        "```",
        qrText.trimEnd(),
        "```",
      ].filter(Boolean);
      return ok(text(lines.join("\n")), { type: "image", mimeType: "image/png", data: qrPng.toString("base64") });
    }),
  );

  // ---------------- board_close ----------------
  mcp.registerTool(
    "board_close",
    { title: "關閉白板", description: "關閉白板網頁伺服器並釋放連接埠。資料都會保留，下次開啟接續。", inputSchema: {} },
    wrap(async () => ok(text(await session.close()))),
  );

  // ---------------- board_list ----------------
  mcp.registerTool(
    "board_list",
    { title: "列出白板", description: "列出所有白板（最近使用的在前）與伺服器狀態。", inputSchema: {} },
    wrap(async () => {
      const boards = store.listBoards();
      const st = await session.status();
      const rows = boards.map((b) => {
        const m = store.getModel(b.name);
        return `- ${b.name}${b.title ? `（${b.title}）` : ""}：${m.nodes.length} 節點、${b.rounds} 輪、更新於 ${b.updatedAt}`;
      });
      return ok(
        text(
          [
            st.open ? `伺服器開啟中：白板 ${st.board}，${st.clients} 台裝置，${st.lanUrl}` : "伺服器未開啟。",
            boards.length ? "白板：" : "還沒有白板。",
            ...rows,
          ].join("\n"),
        ),
      );
    }),
  );

  // ---------------- board_resume ----------------
  mcp.registerTool(
    "board_resume",
    {
      title: "接續白板",
      description:
        "產生接續摘要：目前畫布、未送出的草稿、最後一輪標註與是否已回覆、報告來源是否有更新。新對話要接著上次討論時先呼叫。",
      inputSchema: { board: z.string().optional() },
    },
    wrap(async ({ board }: { board?: string }) => {
      const name = boardOf(board);
      const meta = store.getMeta(name);
      const model = store.getModel(name);
      const rounds = store.listRounds(name);
      const last = rounds[rounds.length - 1];
      const draft = store.getDraft(name, meta.lastCanvas);
      const lastVer = store.lastVersions(name, meta.lastCanvas) ?? {};
      const draftEls = ((draft?.elements ?? []) as { id: string; version?: number; isDeleted?: boolean }[]).filter(
        (e) => !e.isDeleted,
      );
      const unsent = draftEls.filter((e) => lastVer[e.id] !== e.version).length;
      const lines = [
        `白板 ${name}${meta.title ? `（${meta.title}）` : ""}｜上次更新 ${meta.updatedAt}`,
        `- 架構：${model.nodes.length} 節點、${model.edges.length} 連線、${model.bands.length} 帶狀區`,
        `- 目前畫布：${meta.lastCanvas === "main" ? "主架構" : `節點 ${meta.lastCanvas} 子流程`}；草稿 ${draftEls.length} 個筆跡元素，其中 ${unsent} 個尚未送出`,
        `- 已送出 ${rounds.length} 輪`,
      ];
      if (last) {
        const r = store.getRound(name, last.round);
        lines.push(
          `- 最後一輪 R${last.round}（${last.submittedAt}，${last.readByClaude ? "已讀" : "Claude 尚未讀取"}）：`,
          ...r.annotations.slice(0, 8).map((a) => `  · ${describeAnnotation(a, model)}`),
        );
        if (r.annotations.length > 8) lines.push(`  · …另外 ${r.annotations.length - 8} 項`);
        if (!last.readByClaude) lines.push("  → 請用 board_get_feedback 讀取這一輪（含手寫局部圖）。");
      }
      const src = meta.source;
      if (src?.repo) {
        lines.push(`- 報告來源：${src.repo}｜${src.ref ?? "工作目錄"}${src.path ? `｜${src.path}` : ""}｜匯入時 commit ${src.commit?.slice(0, 7) ?? "?"}`);
        if (src.ref) {
          try {
            const now = await resolveCommit(resolveRepo(src.repo), src.ref);
            if (src.commit && now && now !== src.commit) {
              lines.push(`  ⚠ ${src.ref} 已更新為 ${now.slice(0, 7)}，報告或架構可能有變。需要時用 board_import 重新匯入（標註會保留）。`);
            }
          } catch {
            lines.push("  ⚠ 無法解析報告來源的 ref");
          }
        }
      }
      const st = await session.status();
      lines.push(st.open ? `- 伺服器開啟中（${st.clients} 台裝置）：${st.lanUrl}` : "- 伺服器未開啟：用 board_open 開啟");
      return ok(text(lines.join("\n")));
    }),
  );

  // ---------------- board_import ----------------
  mcp.registerTool(
    "board_import",
    {
      title: "匯入架構",
      description:
        "從專案（唯讀）匯入 nodes.json 相容的架構檔或 Mermaid flowchart，建立或更新白板的架構層。重新匯入會保留標註與回合。" +
        "可指定 git ref（例如 origin/feat/survey）讀取該版本，不會 fetch 或切換分支。",
      inputSchema: {
        board: z.string().describe("白板名稱"),
        repo: z.string().optional().describe("專案資料夾（唯讀）；提供後 node_context 可查報告"),
        path: z.string().optional().describe("專案內的相對路徑：.json（nodes.json 格式）、.mmd，或含 ```mermaid 區塊的 .md"),
        ref: z.string().optional().describe("git ref；不填則讀工作目錄"),
        mermaid: z.string().optional().describe("直接提供 Mermaid flowchart 文字"),
        json: z.string().optional().describe("直接提供 nodes.json 格式的文字"),
        block: z.number().int().min(1).optional().describe(".md 中第幾個 mermaid 區塊，預設 1"),
        searchPaths: z.array(z.string()).optional().describe("node_context 的報告搜尋範圍，預設整個專案"),
        title: z.string().optional(),
      },
    },
    wrap(
      async (a: {
        board: string;
        repo?: string;
        path?: string;
        ref?: string;
        mermaid?: string;
        json?: string;
        block?: number;
        searchPaths?: string[];
        title?: string;
      }) => {
        let model: ArchModel;
        let source: BoardSource | undefined;
        const repo = a.repo ? resolveRepo(a.repo) : undefined;
        let commit: string | undefined;
        if (repo && fs.existsSync(path.join(repo, ".git"))) {
          commit = await resolveCommit(repo, a.ref ?? "HEAD").catch(() => undefined);
          if (a.ref && !commit) throw new Error(`找不到 git ref：${a.ref}（不會自動 fetch）`);
        }
        if (a.mermaid) {
          model = fromMermaid(a.mermaid);
          source = { kind: "inline", repo, ref: a.ref, commit, searchPaths: a.searchPaths };
        } else if (a.json) {
          model = fromNodesJson(JSON.parse(a.json));
          source = { kind: "inline", repo, ref: a.ref, commit, searchPaths: a.searchPaths };
        } else {
          if (!repo || !a.path) throw new Error("請提供 repo＋path，或直接提供 mermaid／json 文字");
          const raw = await readSourceFile(repo, a.path, a.ref);
          if (/\.json$/i.test(a.path)) {
            model = fromNodesJson(JSON.parse(raw));
            source = { kind: "nodes-json", repo, ref: a.ref, path: a.path, commit, searchPaths: a.searchPaths };
          } else {
            let mm = raw;
            if (/\.(md|markdown)$/i.test(a.path)) {
              const blocks = [...raw.matchAll(/```mermaid\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
              const idx = (a.block ?? 1) - 1;
              if (!blocks[idx]) throw new Error(`${a.path} 沒有第 ${idx + 1} 個 mermaid 區塊（共 ${blocks.length} 個）`);
              mm = blocks[idx];
            }
            model = fromMermaid(mm);
            source = { kind: "mermaid", repo, ref: a.ref, path: a.path, commit, searchPaths: a.searchPaths };
          }
        }
        const meta = store.putBoard(a.board, model, source, a.title ?? model.title);
        await session.notifyModelUpdated();
        return ok(
          text(
            [
              `已匯入白板 ${meta.name}：${model.nodes.length} 節點、${model.edges.length} 連線、${model.bands.length} 帶狀區。`,
              source?.repo ? `來源：${source.ref ?? "工作目錄"}${source.path ? ` ${source.path}` : ""}（commit ${commit?.slice(0, 7) ?? "?"}，唯讀）` : "",
              "用 board_open 開啟白板。",
            ]
              .filter(Boolean)
              .join("\n"),
          ),
        );
      },
    ),
  );

  // ---------------- board_get_feedback ----------------
  mcp.registerTool(
    "board_get_feedback",
    {
      title: "讀取白板標註",
      description:
        "讀取使用者某一輪送出的標註：每項標註錨定的節點／連線 id、打字文字，並附整張白板圖與手寫局部圖。不指定 round 時讀最後一輪。讀取後該輪標記為已讀。" +
        "手寫看不清楚時，請先向使用者確認，不要猜。",
      inputSchema: {
        board: z.string().optional(),
        round: z.number().int().min(1).optional(),
        onlyNew: z.boolean().optional().describe("只列出這一輪新增或修改的標註，預設 false"),
        includeFullImage: z.boolean().optional().describe("附整張白板圖，預設 true"),
        maxCrops: z.number().int().min(0).max(20).optional().describe("最多附幾張手寫局部圖，預設 8"),
      },
    },
    wrap(
      async (a: { board?: string; round?: number; onlyNew?: boolean; includeFullImage?: boolean; maxCrops?: number }) => {
        const name = boardOf(a.board);
        const rounds = store.listRounds(name);
        if (!rounds.length) return ok(text(`白板 ${name} 還沒有送出過。請使用者在平板上畫完後按「送出」。`));
        const n = a.round ?? rounds[rounds.length - 1].round;
        const r = store.getRound(name, n);
        const model = store.getModel(name);
        const anns = a.onlyNew ? r.annotations.filter((x) => x.isNew) : r.annotations;
        const content: Content[] = [];
        const header = [
          `白板 ${name}｜R${n}｜畫布 ${r.meta.canvas === "main" ? "主架構" : `節點 ${r.meta.canvas} 子流程`}｜送出於 ${r.meta.submittedAt}`,
          `標註 ${r.annotations.length} 項（新 ${r.meta.newAnnotationCount}）${a.onlyNew ? "，以下只列新的" : ""}${r.meta.readByClaude ? "；這一輪之前已讀過" : ""}`,
          "",
          ...anns.map((x, i) => `${i + 1}. ${describeAnnotation(x, model)}`),
          "",
          "結構化資料（JSON）：",
          JSON.stringify(
            anns.map(({ id, kind, nodes, edges, from, to, text: t, isNew, needsCrop, confidence, bbox }) => ({
              id, kind, nodes, edges, from, to, text: t, isNew, needsCrop, confidence,
              bbox: { x: Math.round(bbox.x), y: Math.round(bbox.y), w: Math.round(bbox.w), h: Math.round(bbox.h) },
            })),
          ),
        ];
        content.push(text(header.join("\n")));
        if (a.includeFullImage !== false && r.fullPng) {
          content.push(text("整張白板："), png(r.fullPng));
        }
        const maxCrops = a.maxCrops ?? 8;
        let shown = 0;
        for (const x of anns) {
          if (shown >= maxCrops) break;
          const c = r.crops[x.id];
          if (!c) continue;
          content.push(text(`局部圖 ${x.id}（${KIND_LABEL[x.kind]}${x.nodes.length ? ` ${x.nodes.join("、")}` : ""}）：`), png(c));
          shown++;
        }
        store.markRead(name, n);
        return { content };
      },
    ),
  );

  // ---------------- board_versions ----------------
  mcp.registerTool(
    "board_versions",
    { title: "列出回合", description: "列出白板每一輪送出的時間、畫布、標註數與是否已讀。", inputSchema: { board: z.string().optional() } },
    wrap(async ({ board }: { board?: string }) => {
      const name = boardOf(board);
      const rows = store
        .listRounds(name)
        .map(
          (r) =>
            `R${r.round}｜${r.submittedAt}｜${r.canvas}｜標註 ${r.annotationCount}（新 ${r.newAnnotationCount}）｜${r.readByClaude ? "已讀" : "未讀"}`,
        );
      return ok(text(rows.length ? rows.join("\n") : "還沒有送出過。"));
    }),
  );

  // ---------------- node_context ----------------
  mcp.registerTool(
    "node_context",
    {
      title: "節點的報告出處",
      description:
        "回傳節點的資料、上下游，以及專案中提到它的報告章節（檔名、標題、行號範圍、命中行）。只讀取，不修改專案。" +
        "接著用 board_source_read 讀取需要的章節，回答時附上出處（檔名:行號）。",
      inputSchema: {
        node: z.string().describe("節點 id，例如 E1"),
        board: z.string().optional(),
        ref: z.string().optional().describe("覆寫白板記錄的 git ref"),
        maxSections: z.number().int().min(1).max(100).optional(),
      },
    },
    wrap(async (a: { node: string; board?: string; ref?: string; maxSections?: number }) => {
      const name = boardOf(a.board);
      const meta = store.getMeta(name);
      const r = await nodeContext(store.getModel(name), meta.source, a.node, { ref: a.ref, maxSections: a.maxSections });
      return ok(text(JSON.stringify(r, null, 1)));
    }),
  );

  // ---------------- board_source_read ----------------
  mcp.registerTool(
    "board_source_read",
    {
      title: "讀取報告片段",
      description: "唯讀讀取白板關聯專案中的檔案片段（帶行號），預設讀白板記錄的 git ref。一次最多 400 行。",
      inputSchema: {
        path: z.string().describe("專案內相對路徑"),
        start: z.number().int().min(1).optional(),
        end: z.number().int().min(1).optional(),
        board: z.string().optional(),
        ref: z.string().optional().describe("覆寫 git ref；傳空字串表示讀工作目錄"),
      },
    },
    wrap(async (a: { path: string; start?: number; end?: number; board?: string; ref?: string }) => {
      const name = boardOf(a.board);
      const src = store.getMeta(name).source;
      if (!src?.repo) throw new Error("這張白板沒有關聯專案");
      const ref = a.ref === "" ? undefined : (a.ref ?? src.ref);
      const r = await readLines(src.repo, a.path, { ref, start: a.start, end: a.end });
      return ok(
        text(
          `${a.path}（${ref ?? "工作目錄"}）第 ${r.start}–${r.end} 行，共 ${r.totalLines} 行${r.more ? "，還有後續" : ""}\n${r.body}`,
        ),
      );
    }),
  );

}
