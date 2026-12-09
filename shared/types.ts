// 共用型別：MCP server 與白板網頁都依這份約定交換資料。

// ---------- 架構模型 ----------

export interface ArchBand {
  id: string;
  name: string;
  note?: string;
}

export interface ArchNode {
  id: string;
  title: string;
  band?: string;
  /** [row, col]，在所屬帶狀區內的格位 */
  pos?: [number, number];
  /** process | decision | terminal | prefetch | secure，或其他自訂值 */
  kind?: string;
  tag?: string;
  owner?: string;
  packages?: string[];
  in?: string;
  out?: string;
  need?: string;
  branch?: string;
  [key: string]: unknown;
}

export interface ArchEdge {
  from: string;
  to: string;
  label?: string;
  /** main | pf | hit | fb，或其他自訂值 */
  type?: string;
}

export interface ArchModel {
  title?: string;
  version?: string;
  bands: ArchBand[];
  nodes: ArchNode[];
  edges: ArchEdge[];
  /** 來源檔案中其他欄位（例如 assumption、hit_path），原樣保留 */
  extra?: Record<string, unknown>;
}

// ---------- 版面配置（架構層幾何） ----------

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type NodeShape = "rectangle" | "diamond" | "ellipse";

export interface LayoutNode {
  id: string;
  rect: Rect;
  shape: NodeShape;
}

export interface LayoutBand {
  id: string;
  name: string;
  rect: Rect;
}

export interface LayoutEdge {
  /** 連線鍵值："FROM->TO"；同一對節點有多條時加 "#2"、"#3" */
  key: string;
  from: string;
  to: string;
  /** 絕對座標折線，至少 2 點 */
  points: Point[];
  label?: string;
  type?: string;
}

export interface Layout {
  nodes: LayoutNode[];
  bands: LayoutBand[];
  edges: LayoutEdge[];
  bounds: Rect;
}

// ---------- 使用者筆跡（從 Excalidraw 元素簡化而來） ----------

export type InkType =
  | "freedraw"
  | "line"
  | "arrow"
  | "rectangle"
  | "ellipse"
  | "diamond"
  | "text";

export interface InkElement {
  id: string;
  type: InkType;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  /** freedraw / line / arrow：相對於 (x, y) 的點 */
  points?: Point[];
  /** text 元素的文字 */
  text?: string;
  strokeColor?: string;
  version?: number;
  isDeleted?: boolean;
}

// ---------- 標註判讀結果 ----------

export type AnnotationKind =
  /** 圈起節點或連線 */
  | "circle"
  /** 劃掉節點或連線 */
  | "strike"
  /** 從節點拉線到另一個節點：提議新連線 */
  | "connect"
  /** 在空白處畫的封閉形狀：提議新節點 */
  | "new-node"
  /** 節點附近的手寫筆跡或記號 */
  | "mark"
  /** 文字或手寫註解（可能沒有錨點） */
  | "note";

export interface Annotation {
  /** 穩定 id："a-" + 排序後第一個元素 id */
  id: string;
  kind: AnnotationKind;
  elementIds: string[];
  bbox: Rect;
  /** 錨定的節點 id */
  nodes: string[];
  /** 錨定的連線 key（LayoutEdge.key） */
  edges: string[];
  /** connect 專用 */
  from?: string;
  to?: string;
  /** 打字輸入的文字（text 元素），多段以換行連接 */
  text?: string;
  /** 包含任何元素是上一輪之後新增或修改的 */
  isNew: boolean;
  /** 含手寫筆跡，需附局部截圖讓 Claude 辨識 */
  needsCrop: boolean;
  /** 0–1 */
  confidence: number;
}

export interface InterpretOptions {
  /** 上一輪送出時各元素的 version；未出現或 version 不同即為新 */
  previousVersions?: Record<string, number>;
}

// ---------- 白板與回合 ----------

export interface BoardSource {
  kind: "nodes-json" | "mermaid" | "inline";
  /** 專案路徑（唯讀） */
  repo?: string;
  /** git ref，例如 origin/feat/survey；沒有表示讀工作目錄 */
  ref?: string;
  /** repo 內的相對路徑 */
  path?: string;
  /** 匯入時 ref 解析出的 commit */
  commit?: string;
  /** 報告搜尋範圍（repo 內相對路徑），預設整個 repo */
  searchPaths?: string[];
}

export interface CanvasView {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface BoardMeta {
  name: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
  source?: BoardSource;
  /** 目前畫布：main 或節點 id（子流程，P1） */
  lastCanvas: string;
  rounds: number;
}

export interface Draft {
  canvas: string;
  /** 使用者層的 Excalidraw 元素（原樣保存） */
  elements: unknown[];
  view?: CanvasView;
  savedAt: string;
}

export interface CropUpload {
  annotationId: string;
  /** data:image/png;base64,... */
  png: string;
}

export interface SubmitPayload {
  canvas: string;
  elements: unknown[];
  annotations: Annotation[];
  /** data:image/png;base64,... */
  fullPng?: string;
  crops: CropUpload[];
  versions: Record<string, number>;
  view?: CanvasView;
}

export interface RoundMeta {
  round: number;
  canvas: string;
  submittedAt: string;
  annotationCount: number;
  newAnnotationCount: number;
  readByClaude: boolean;
  readAt?: string;
}
