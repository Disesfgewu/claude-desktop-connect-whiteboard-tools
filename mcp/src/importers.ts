// 匯入：nodes.json（或相容格式）與 Mermaid flowchart → ArchModel
import type { ArchBand, ArchEdge, ArchModel, ArchNode } from "../../shared/types";

export function fromNodesJson(input: unknown): ArchModel {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("nodes.json 內容必須是物件");
  const obj = input as Record<string, unknown>;
  if (!Array.isArray(obj.nodes)) throw new Error("nodes.json 缺少 nodes 陣列");

  const nodes: ArchNode[] = obj.nodes.map((raw, i) => {
    const n = raw as Record<string, unknown>;
    const id = String(n.id ?? "").trim();
    if (!id) throw new Error(`第 ${i + 1} 個節點缺少 id`);
    return { ...n, id, title: String(n.title ?? n.label ?? n.name ?? id) } as ArchNode;
  });
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new Error(`節點 id 重複：${n.id}`);
    ids.add(n.id);
  }

  const edges: ArchEdge[] = (Array.isArray(obj.edges) ? obj.edges : []).map((raw) => {
    const e = raw as Record<string, unknown>;
    const edge: ArchEdge = { from: String(e.from ?? e.source ?? ""), to: String(e.to ?? e.target ?? "") };
    if (e.label) edge.label = String(e.label);
    if (e.type) edge.type = String(e.type);
    return edge;
  });
  for (const e of edges) {
    if (!ids.has(e.from) || !ids.has(e.to)) throw new Error(`連線指向不存在的節點：${e.from} → ${e.to}`);
  }

  const bands: ArchBand[] = (Array.isArray(obj.bands) ? obj.bands : []).map((raw) => {
    const b = raw as Record<string, unknown>;
    const band: ArchBand = { id: String(b.id ?? ""), name: String(b.name ?? b.id ?? "") };
    if (b.note) band.note = String(b.note);
    return band;
  });

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!["nodes", "edges", "bands", "version", "title"].includes(k)) extra[k] = v;
  }

  return {
    title: obj.title ? String(obj.title) : undefined,
    version: obj.version ? String(obj.version) : undefined,
    bands,
    nodes,
    edges,
    extra: Object.keys(extra).length ? extra : undefined,
  };
}

// ---------- Mermaid ----------

// 「-」「.」只有在後面不是箭頭符號時才算 id 的一部分：F19-V2 是 id，A-->B 的 A 後面是箭頭
const ID_RE = /^([A-Za-z0-9_\u3400-\u9fff](?:[\w\u3400-\u9fff]|[-.](?![-.>=]))*)/;
// 由長到短，避免 ( 先吃掉 ([ 這類組合
const SHAPES: { open: string; close: string; kind: string }[] = [
  { open: "([", close: "])", kind: "terminal" },
  { open: "((", close: "))", kind: "terminal" },
  { open: "[(", close: ")]", kind: "process" },
  { open: "[[", close: "]]", kind: "process" },
  { open: "{{", close: "}}", kind: "decision" },
  { open: "[/", close: "/]", kind: "process" },
  { open: "[\\", close: "\\]", kind: "process" },
  { open: "[", close: "]", kind: "process" },
  { open: "(", close: ")", kind: "process" },
  { open: "{", close: "}", kind: "decision" },
  { open: ">", close: "]", kind: "process" },
];

function cleanLabel(s: string): string {
  let t = s.trim();
  if (t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  return t.replace(/<br\s*\/?>/gi, " ").trim();
}

interface NodeTok {
  id: string;
  title?: string;
  kind?: string;
}

function parseNode(s: string): { node: NodeTok; rest: string } | null {
  const m = ID_RE.exec(s);
  if (!m) return null;
  const id = m[1];
  let rest = s.slice(id.length);
  for (const sh of SHAPES) {
    if (rest.startsWith(sh.open)) {
      let from = sh.open.length;
      // 引號內的括號、| 與箭頭都屬於標籤
      if (rest[from] === '"') {
        const q = rest.indexOf('"', from + 1);
        if (q > 0) from = q + 1;
      }
      const end = rest.indexOf(sh.close, from);
      if (end < 0) continue;
      const title = cleanLabel(rest.slice(sh.open.length, end));
      rest = rest.slice(end + sh.close.length);
      return { node: { id, title, kind: sh.kind }, rest: stripClass(rest) };
    }
  }
  return { node: { id }, rest: stripClass(rest) };
}

function stripClass(s: string): string {
  return s.replace(/^:::[\w-]+/, "");
}

function parseGroup(s: string): { nodes: NodeTok[]; rest: string } | null {
  const nodes: NodeTok[] = [];
  let rest = s.trimStart();
  for (;;) {
    const r = parseNode(rest);
    if (!r) return nodes.length ? { nodes, rest } : null;
    nodes.push(r.node);
    rest = r.rest.trimStart();
    if (rest.startsWith("&")) {
      rest = rest.slice(1).trimStart();
      continue;
    }
    return { nodes, rest };
  }
}

const EDGE_PATTERNS: { re: RegExp; type: string }[] = [
  // A -- 文字 --> B、A == 文字 ==> B、A -. 文字 .-> B
  { re: /^--\s+(.+?)\s+--[->ox]/, type: "main" },
  { re: /^==\s+(.+?)\s+==[=>ox]/, type: "main" },
  { re: /^-\.\s*(.+?)\s*\.-[->ox]?/, type: "dashed" },
  // A -->|文字| B、A --- B、A -.-> B、A ==> B
  { re: /^<?(?:-{2,}[->ox]?|={2,}[=>ox]?|-\.+-[>ox]?)(?:\|([^|]*)\|)?/, type: "main" },
];

function parseEdgeOp(s: string): { label?: string; type: string; rest: string } | null {
  for (const p of EDGE_PATTERNS) {
    const m = p.re.exec(s);
    if (m) {
      const op = m[0];
      const type = op.includes(".") ? "dashed" : p.type;
      const label = m[1] ? cleanLabel(m[1]) : undefined;
      return { label, type, rest: s.slice(op.length) };
    }
  }
  return null;
}

export function fromMermaid(text: string): ArchModel {
  const lines = text
    .replace(/%%.*$/gm, "")
    .split(/\r?\n/)
    .flatMap((l) => l.split(";"))
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error("Mermaid 內容是空的");

  let direction = "TD";
  const header = /^(flowchart|graph)\s*(TB|TD|BT|LR|RL)?/i.exec(lines[0]);
  if (header) {
    direction = (header[2] ?? "TD").toUpperCase();
    lines.shift();
  }

  const nodes = new Map<string, ArchNode>();
  const edges: ArchEdge[] = [];
  const bands: ArchBand[] = [];
  const stack: string[] = [];

  const touch = (t: NodeTok) => {
    const band = stack[stack.length - 1];
    const ex = nodes.get(t.id);
    if (ex) {
      if (t.title) ex.title = t.title;
      if (t.kind) ex.kind = t.kind;
      if (band && !ex.band) ex.band = band;
    } else {
      const n: ArchNode = { id: t.id, title: t.title ?? t.id, kind: t.kind ?? "process" };
      if (band) n.band = band;
      nodes.set(t.id, n);
    }
  };

  for (const line of lines) {
    if (/^(classDef|class|style|linkStyle|click|direction)\b/.test(line)) continue;
    const sg = /^subgraph\s+(.+)$/.exec(line);
    if (sg) {
      const body = sg[1].trim();
      const m = /^([\w\-.\u3400-\u9fff]+)\s*\[(.+)\]$/.exec(body);
      const id = m ? m[1] : body.replace(/^"|"$/g, "");
      const name = m ? cleanLabel(m[2]) : cleanLabel(body);
      if (!bands.some((b) => b.id === id)) bands.push({ id, name });
      stack.push(id);
      continue;
    }
    if (line === "end") {
      stack.pop();
      continue;
    }
    const first = parseGroup(line);
    if (!first) continue;
    first.nodes.forEach(touch);
    let left = first.nodes;
    let rest = first.rest;
    for (;;) {
      const op = parseEdgeOp(rest.trimStart());
      if (!op) break;
      const right = parseGroup(op.rest);
      if (!right) break;
      right.nodes.forEach(touch);
      for (const a of left)
        for (const b of right.nodes) {
          const e: ArchEdge = { from: a.id, to: b.id, type: op.type };
          if (op.label) e.label = op.label;
          edges.push(e);
        }
      left = right.nodes;
      rest = right.rest;
    }
  }

  const model: ArchModel = { bands, nodes: [...nodes.values()], edges };
  autoPosition(model, direction === "LR" || direction === "RL");
  return model;
}

/** 依最長路徑分層，給每個帶狀區內的節點格位 */
function autoPosition(model: ArchModel, horizontal: boolean) {
  const byBand = new Map<string, ArchNode[]>();
  for (const n of model.nodes) {
    const k = n.band ?? "";
    if (!byBand.has(k)) byBand.set(k, []);
    byBand.get(k)!.push(n);
  }
  for (const [, ns] of byBand) {
    const ids = new Set(ns.map((n) => n.id));
    const local = model.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
    const rank = new Map<string, number>(ns.map((n) => [n.id, 0]));
    // 最多迭代 n 次，遇到循環也會停
    for (let i = 0; i < ns.length; i++) {
      let changed = false;
      for (const e of local) {
        const r = rank.get(e.from)! + 1;
        if (r > rank.get(e.to)! && r < ns.length) {
          rank.set(e.to, r);
          changed = true;
        }
      }
      if (!changed) break;
    }
    const counter = new Map<number, number>();
    for (const n of ns) {
      const r = rank.get(n.id)!;
      const idx = counter.get(r) ?? 0;
      counter.set(r, idx + 1);
      n.pos = horizontal ? [idx, r] : [r, idx];
    }
  }
}
