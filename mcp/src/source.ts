// 唯讀讀取被討論的專案：只允許 git show / ls-tree / ls-files / grep / rev-parse，
// 或讀工作目錄檔案。這個模組不提供任何寫入專案的功能。
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArchModel, BoardSource } from "../../shared/types";

const ALLOWED = new Set(["show", "ls-tree", "ls-files", "grep", "rev-parse", "cat-file"]);
const FORBIDDEN_ARG = /^(-O|--open-files-in-pager|--output|--exec|--ext-diff|-c$|--config)/;

export function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function resolveRepo(repo: string): string {
  const abs = path.resolve(expandHome(repo));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error(`找不到專案資料夾：${repo}`);
  return abs;
}

export function git(repo: string, args: string[]): Promise<string> {
  const sub = args[0];
  if (!ALLOWED.has(sub)) throw new Error(`唯讀模式不允許 git ${sub}`);
  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--") break;
    // -e 後面是搜尋字串，不是選項
    if (a === "-e") {
      i++;
      continue;
    }
    if (FORBIDDEN_ARG.test(a)) throw new Error(`唯讀模式不允許參數 ${a}`);
  }
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["--no-pager", "-C", repo, ...args],
      {
        maxBuffer: 64 * 1024 * 1024,
        // 避免 git 為了更新索引快取而寫入 .git
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      },
      (err, stdout, stderr) => {
        // git grep 沒有符合時 exit code 1
        if (err && !(sub === "grep" && (err as { code?: number }).code === 1)) {
          reject(new Error(`git ${sub} 失敗：${stderr.trim() || err.message}`));
        } else resolve(stdout);
      },
    );
  });
}

function safeRel(p: string): string {
  const n = path.posix.normalize(p.replace(/\\/g, "/")).replace(/^\.\//, "");
  if (path.isAbsolute(n) || n.startsWith("..") || n.includes("\0")) throw new Error(`路徑必須是專案內的相對路徑：${p}`);
  return n;
}

/** ref 不能被 git 當成選項，也不能含空白、控制字元或冒號 */
export function assertRef(ref: string): string {
  if (!ref || ref.startsWith("-") || /[\s\0-\x1f\x7f:]/.test(ref) || ref.length > 200) {
    throw new Error(`不合法的 git ref：${JSON.stringify(ref)}`);
  }
  return ref;
}

/** 統一換行，避免 CRLF 檔案的標題抓不到 */
function normalizeEol(t: string): string {
  return t.replace(/\r\n?/g, "\n");
}

function isGitRepo(repo: string) {
  return fs.existsSync(path.join(repo, ".git"));
}

export async function resolveCommit(repo: string, ref: string): Promise<string> {
  return (await git(repo, ["rev-parse", "--verify", "--quiet", `${assertRef(ref)}^{commit}`])).trim();
}

/** 讀取檔案；有 ref 時讀該 commit 的版本，否則讀工作目錄 */
export async function readSourceFile(repo: string, rel: string, ref?: string): Promise<string> {
  const r = safeRel(rel);
  if (ref !== undefined) return normalizeEol(await git(repo, ["show", `${assertRef(ref)}:${r}`]));
  const root = fs.realpathSync(repo);
  const abs = fs.realpathSync(path.join(repo, r));
  if (!abs.startsWith(root + path.sep)) throw new Error(`路徑超出專案：${rel}`);
  return normalizeEol(fs.readFileSync(abs, "utf8"));
}

export interface GrepHit {
  file: string;
  line: number;
  text: string;
}

export async function grepSource(
  repo: string,
  pattern: string,
  opts: { ref?: string; paths?: string[]; fixed?: boolean } = {},
): Promise<GrepHit[]> {
  const paths = (opts.paths?.length ? opts.paths : ["."]).map(safeRel);
  const args = ["grep", "-n", "-I", opts.fixed ? "-F" : "-E", "-e", pattern];
  if (opts.ref !== undefined) args.push(assertRef(opts.ref));
  args.push("--", ...paths);
  if (!isGitRepo(repo)) return grepWorktree(repo, pattern, paths, !!opts.fixed);
  const out = await git(repo, args);
  const prefix = opts.ref ? `${opts.ref}:` : "";
  const hits: GrepHit[] = [];
  for (const line of normalizeEol(out).split("\n")) {
    if (!line) continue;
    const s = prefix && line.startsWith(prefix) ? line.slice(prefix.length) : line;
    const m = /^(.*?):(\d+):(.*)$/.exec(s);
    if (m) hits.push({ file: m[1], line: Number(m[2]), text: m[3] });
  }
  return hits;
}

function grepWorktree(repo: string, pattern: string, paths: string[], fixed: boolean): GrepHit[] {
  const re = fixed ? null : new RegExp(pattern);
  const hits: GrepHit[] = [];
  const walk = (rel: string) => {
    const abs = path.join(repo, rel);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return;
    }
    // 不跟隨符號連結：避免跳出專案或無限迴圈
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      if (/(^|\/)(node_modules|\.git)$/.test(rel)) return;
      for (const f of fs.readdirSync(abs)) walk(rel === "." ? f : `${rel}/${f}`);
    } else if (st.size < 4 * 1024 * 1024) {
      const text = fs.readFileSync(abs, "utf8");
      if (text.includes("\0")) return;
      normalizeEol(text).split("\n").forEach((l, i) => {
        if (fixed ? l.includes(pattern) : re!.test(l)) hits.push({ file: rel, line: i + 1, text: l });
      });
    }
  };
  paths.forEach(walk);
  return hits;
}

// ---------- node_context ----------

const DEFAULT_EXCLUDE = [/(^|\/)evidence\//, /\.(csv|tsv|html?|svg|png|jpe?g|lock|log)$/i, /(^|\/)node_modules\//];

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 節點 id 的 ERE，前後不能接英數，避免 E1 命中 E10 */
export function idPattern(id: string): string {
  return `(^|[^A-Za-z0-9])${escapeRe(id)}([^A-Za-z0-9]|$)`;
}

/** 去掉 ①②、a1 這類編號前綴，取得可搜尋的標題核心 */
export function titleCore(title: string): string | undefined {
  const t = title
    .replace(/^[\u2460-\u24ff\u2776-\u2793]\s*/, "")
    .replace(/^[A-Za-z]\d*\s+/, "")
    .replace(/[？?]$/, "")
    .trim();
  return [...t].length >= 3 ? t : undefined;
}

interface Section {
  file: string;
  heading: string;
  startLine: number;
  endLine: number;
  idHits: number[];
  titleHits: number[];
  snippet: string;
}

function sectionsOf(text: string): { heading: string; level: number; start: number }[] {
  const out: { heading: string; level: number; start: number }[] = [{ heading: "(檔案開頭)", level: 0, start: 1 }];
  let inFence = false;
  text.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
    if (inFence) return;
    const m = /^(#{1,6})\s+(.*)$/.exec(l);
    if (m) out.push({ heading: m[2].trim(), level: m[1].length, start: i + 1 });
  });
  return out;
}

function fileScore(file: string, owner?: string): number {
  let s = 0;
  if (owner && file.includes(owner)) s += 100;
  if (/REPORT\.md$/i.test(file)) s += 30;
  if (/decisions\.md$/i.test(file)) s += 25;
  if (/BRIEF\.md$/i.test(file)) s += 20;
  if (/contracts\//i.test(file)) s += 15;
  if (/PLAN\.md$/i.test(file)) s += 10;
  return s;
}

export async function nodeContext(
  model: ArchModel,
  source: BoardSource | undefined,
  nodeId: string,
  opts: { maxSections?: number; ref?: string } = {},
) {
  const node = model.nodes.find((n) => n.id === nodeId);
  if (!node) throw new Error(`架構裡沒有節點 ${nodeId}`);
  const title = (id: string) => model.nodes.find((n) => n.id === id)?.title ?? id;
  const incoming = model.edges
    .filter((e) => e.to === nodeId)
    .map((e) => ({ from: e.from, fromTitle: title(e.from), label: e.label, type: e.type }));
  const outgoing = model.edges
    .filter((e) => e.from === nodeId)
    .map((e) => ({ to: e.to, toTitle: title(e.to), label: e.label, type: e.type }));

  const result: Record<string, unknown> = { node, incoming, outgoing };
  if (!source?.repo) {
    result.references = [];
    result.note = "這張白板沒有關聯專案，無法查報告";
    return result;
  }

  const repo = resolveRepo(source.repo);
  const ref = opts.ref ?? source.ref;
  const paths = source.searchPaths;
  const exclude = (f: string) => DEFAULT_EXCLUDE.some((re) => re.test(f)) || (source.path && f === source.path);

  const idHits = (await grepSource(repo, idPattern(nodeId), { ref, paths })).filter((h) => !exclude(h.file));
  const core = titleCore(node.title);
  const tHits = core
    ? (await grepSource(repo, core, { ref, paths, fixed: true })).filter((h) => !exclude(h.file))
    : [];

  const files = [...new Set([...idHits, ...tHits].map((h) => h.file))];
  const sections: Section[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await readSourceFile(repo, file, ref);
    } catch {
      continue;
    }
    const lines = text.split("\n");
    const secs = sectionsOf(text);
    const find = (line: number) => {
      let idx = 0;
      for (let i = 0; i < secs.length; i++) if (secs[i].start <= line) idx = i;
      const s = secs[idx];
      let end = lines.length;
      for (let j = idx + 1; j < secs.length; j++) {
        if (secs[j].level <= s.level || s.level === 0) {
          end = secs[j].start - 1;
          break;
        }
      }
      return { s, end };
    };
    const map = new Map<number, Section>();
    const add = (line: number, kind: "id" | "title") => {
      const { s, end } = find(line);
      let sec = map.get(s.start);
      if (!sec) {
        sec = { file, heading: s.heading, startLine: s.start, endLine: end, idHits: [], titleHits: [], snippet: "" };
        map.set(s.start, sec);
      }
      (kind === "id" ? sec.idHits : sec.titleHits).push(line);
      if (!sec.snippet || kind === "id") {
        if (!sec.snippet) sec.snippet = (lines[line - 1] ?? "").trim().slice(0, 200);
      }
    };
    idHits.filter((h) => h.file === file).forEach((h) => add(h.line, "id"));
    tHits.filter((h) => h.file === file).forEach((h) => add(h.line, "title"));
    sections.push(...map.values());
  }

  sections.sort((a, b) => {
    const sa = fileScore(a.file, node.owner) + a.idHits.length * 3 + a.titleHits.length;
    const sb = fileScore(b.file, node.owner) + b.idHits.length * 3 + b.titleHits.length;
    return sb - sa || a.file.localeCompare(b.file) || a.startLine - b.startLine;
  });

  const max = opts.maxSections ?? 25;
  result.source = { ref: ref ?? "(工作目錄)", commit: source.commit, searchPaths: paths ?? ["."] };
  result.totals = { files: files.length, sections: sections.length, idHits: idHits.length, titleHits: tHits.length };
  result.references = sections.slice(0, max).map((s) => ({
    file: s.file,
    heading: s.heading,
    lines: `${s.startLine}-${s.endLine}`,
    idHitLines: s.idHits.slice(0, 12),
    titleHitLines: s.titleHits.slice(0, 6),
    snippet: s.snippet,
  }));
  if (sections.length > max) result.truncated = sections.length - max;
  result.hint = "用 board_source_read 讀取上面的檔案與行號範圍；長章節請分段讀。";
  return result;
}

export async function readLines(
  repo: string,
  rel: string,
  opts: { ref?: string; start?: number; end?: number; maxLines?: number } = {},
) {
  const text = await readSourceFile(resolveRepo(repo), rel, opts.ref);
  const lines = text.split("\n");
  const start = Math.max(1, opts.start ?? 1);
  const maxLines = opts.maxLines ?? 400;
  const end = Math.min(lines.length, opts.end ?? start + maxLines - 1, start + maxLines - 1);
  const body = lines
    .slice(start - 1, end)
    .map((l, i) => `${String(start + i).padStart(5)}  ${l}`)
    .join("\n");
  return { totalLines: lines.length, start, end, body, more: end < lines.length };
}
