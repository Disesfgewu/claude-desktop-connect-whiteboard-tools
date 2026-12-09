# Sketchpad：平板手繪 × Claude Code Desktop 架構討論

在 iPad 或 Android 平板上手繪、圈選架構圖，Claude Code Desktop 透過 MCP 讀取你的標註、查專案報告，再和你一起討論、整理成精美版。

- **不常駐**：平常沒有任何伺服器在跑。在 Claude Desktop 說「開白板」才啟動，關閉、平板斷線閒置 30 分鐘或關掉對話時自動結束。
- **一個網址**：iPad 用 Sidecar 時在 Mac 點網址；iPad Safari、三星平板掃 QR code 或輸入網址。
- **活的架構圖**：匯入 `nodes.json` 或 Mermaid，架構圖鎖定在底層，你的筆跡疊在上面。送出時自動判斷你圈了哪些節點、拉了哪條連線、在哪裡寫了字。
- **接續**：草稿自動存檔，平板離線時先存在裝置上；新的 Claude 對話用 `board_resume` 接著上次討論。
- **專案唯讀**：查報告只用 `git show` / `git grep` 讀取，不 fetch、不切換分支、不寫入。

## 安裝

需要 Node.js 22 以上。

```bash
npm install
npm run build
claude mcp add --scope user sketchpad -- node "$PWD/dist/mcp/index.js"
mkdir -p ~/.claude/skills && cp -R skill ~/.claude/skills/sketchpad
```

重新開啟 Claude Code Desktop 後就能使用。

## 使用

在 Claude Code Desktop 中：

1. 「把這個專案的 `docs/architecture/nodes.json`（`origin/main` 版本）匯入白板 arch，然後開白板」
2. 用平板開啟 Claude 給的網址，用筆圈選節點、寫註解，按右上角「送出」
3. 「看白板」「我圈的這個節點，報告提出了哪些方法？」
4. 「把討論結果整理成 HTML」
5. 「關白板」

白板操作：

| 動作 | 意思 |
|---|---|
| 圈起一個或多個節點 | 指出要討論的節點 |
| 從節點畫線或箭頭到另一個節點 | 提議新連線 |
| 橫線劃過節點 | 劃掉 |
| 在空白處畫方框 | 提議新節點（框裡可以寫字） |
| 節點旁寫字 | 對這個節點的註解 |
| 選取或手指輕點節點 | 開啟節點細節面板 |

## MCP 工具

| 工具 | 用途 |
|---|---|
| `board_open` / `board_close` | 開啟（回傳網址與 QR code）、關閉白板伺服器 |
| `board_list` / `board_resume` | 列出白板；產生接續摘要 |
| `board_import` | 匯入 nodes.json 或 Mermaid（可指定 git ref） |
| `board_get_feedback` | 讀取某一輪的標註、整張圖與手寫局部圖 |
| `board_versions` | 列出每一輪 |
| `node_context` | 節點資料、上下游與提到它的報告章節 |
| `board_source_read` | 唯讀讀取報告片段（帶行號） |

## 設定

| 環境變數 | 預設 | 說明 |
|---|---|---|
| `SKETCHPAD_PORT` | `8790` | 白板網頁的連接埠 |
| `SKETCHPAD_IDLE_MINUTES` | `30` | 平板全部斷線後幾分鐘自動關閉 |
| `SKETCHPAD_HOME` | `~/.sketchpad` | 白板資料位置 |

資料都存在 `~/.sketchpad/`：白板模型、草稿、每一輪的標註與截圖。

## 限制

- 只在同一個 Wi-Fi 內使用，連線是 http。網址帶有隨機 token，每次使用者關閉白板後重開都會換新；對話意外結束後 12 小時內重開會沿用原本的 token。
- 伺服器沒開時，瀏覽器打不開新頁面；已經開著的頁面會顯示「連線中斷」並保留筆跡。
- 手寫文字由 Claude 從局部圖辨識；字跡潦草時可以改用文字工具，搭配 Scribble 或手寫鍵盤輸入。

## 開發

```bash
npm run typecheck
npm test              # 建置後跑單元＋整合測試（vitest，約 580 項）
npm run test:e2e      # 端到端測試（Playwright：Chromium＝Sidecar、WebKit＝iPad）
npm run test:all      # 全部
npm run dev:web       # 白板網頁開發伺服器（代理到 8790）
```

第一次跑端到端測試前先安裝瀏覽器：`npx playwright install chromium webkit`。

測試範圍：

| 範圍 | 檔案 |
|---|---|
| 幾何、標註判讀（含決定性、效能、真實版面尺寸） | `tests/unit/geometry*.test.ts`、`interpret*.test.ts` |
| 匯入（nodes.json、Mermaid 各種語法）與版面配置繞線 | `tests/unit/importers.edge.test.ts`、`layout*.test.ts` |
| 資料儲存、路徑安全、唯讀 git、符號連結 | `tests/unit/store.edge.test.ts`、`source.edge.test.ts` |
| HTTP／WebSocket：token、錯誤碼、大小上限、路徑穿越、閒置關閉 | `tests/unit/server.edge.test.ts` |
| 多對話協調、token 沿用、連接埠被占用 | `tests/unit/session.edge.test.ts`、`tests/integration/` |
| 每個 MCP 工具的參數與邊界情況 | `tests/unit/tools.test.ts` |
| 前端模組（jsdom） | `tests/unit/web.*.test.ts` |
| 實際瀏覽器操作：各種標註、節點面板、鎖定、XSS、大圖、離線補傳、多裝置、各種螢幕尺寸 | `tests/e2e/` |

選用：用本機真實專案的架構檔檢查繞線（唯讀）：

```bash
SKETCHPAD_TEST_REPO=<專案路徑> SKETCHPAD_TEST_NODES=<ref>:<nodes.json 路徑> npx vitest run tests/unit/layout.test.ts
```

授權：MIT
