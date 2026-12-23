# Hermes Chat

[English](README.md) | **繁體中文**

給自架 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 用的 ChatGPT 風格網頁聊天介面，透過 Hermes API server 運作。

- 文字聊天：回覆即時串流顯示，支援 Markdown 和程式碼語法上色。Hermes 用了哪些工具、思考過程，都會以可展開的區塊顯示。
- 附加檔案和圖片：點迴紋針、拖曳檔案，或用 Ctrl+V 貼上。圖片會直接交給模型看；附件存於聊天工作區的 `uploads/`，絕對路徑會告訴 Hermes。專案聊天使用共享的 `data/workspace/projects/<id>/` 工作區。
- 下載檔案：Hermes 會被要求把檔案存到工作區的 `outputs/`。資料夾圖示可查看檔案，回覆中的絕對路徑也會變成下載連結。
- 切換模型：模型選單列出 Hermes 已登入的 provider 的模型，可以搜尋並選擇推理強度。選擇會保存在瀏覽器的各個聊天中，作為每次請求的模型與 provider 指定；Hermes 的 session 路由或備援模型仍可能優先生效，不保證鎖定。未選擇時由 Hermes 決定。
- MCP、Skills 與模型設定（選用，透過 Hermes dashboard）：MCP 伺服器的啟用／停用、測試連線、OAuth 登入、新增／刪除、從 MCP 目錄安裝；Skills 的列表、啟用／停用、編輯、新增，以及從 Hub 搜尋和安裝；變更 Hermes 的全域預設模型和輔助任務模型，新增或移除 provider 的 API 金鑰。
- 左邊的聊天清單就是 Hermes 本身的 session 清單。可以重新命名、刪除聊天，顯示其他來源（CLI、Telegram…），也可以替其他 OpenAI 相容程式建立的對話加上標籤。
- Hermes 要執行指令需要核准時，輸入框上方會出現核准卡片。
- 有密碼登入。Hermes 的 API 金鑰只留在伺服器端，不會傳到瀏覽器。
- 專案與檔案管理：可將聊天歸入專案、使用共享檔案與專案 `AGENTS.md`，並設定偏好的 Skills／MCP。偏好不是權限限制，專案工作區也不會改變 Hermes 的工作目錄。首次啟動會建立預設專案「日常」；所有聊天都屬於某個專案，新聊天與未歸屬聊天歸入日常，側欄只列出所選專案的聊天。預設專案不可刪除；刪除其他專案會保留檔案，聊天移至日常。

## 需求

Docker Compose 只啟動網頁介面，不會安裝 Hermes Agent、啟動 Hermes gateway，也不會幫你設定模型服務。必須先在同一台主機完成這些準備，才可以聊天。

- **Linux 加上 Docker Compose。** 容器使用 `network_mode: host` 來連同一台機器上的 Hermes（macOS 和 Windows 的 Docker Desktop 預設不支援）。
- **Hermes Agent 裝在同一台機器上**，版本要夠新、有 sessions API（已在 v0.23 測試）。上傳和下載能運作，是因為 Hermes 和 Hermes Chat 看到的是同一個資料夾。
- 已設定好模型與供應商的 Hermes Agent，以及可啟動的 Hermes gateway。

## 1. 在既有 Hermes 啟用 API

Hermes API 是 Hermes gateway 的服務，不是這個專案建立的容器。以下在執行 Hermes 的 Linux 主機上操作，假設使用預設的 `~/.hermes` 目錄；其他 profile 請使用其實際設定路徑。

先用 `hermes config env-path` 確認 Hermes 的 `.env` 路徑，並編輯該檔案。以預設路徑為例：

```bash
nano ~/.hermes/.env
```

檢查並設定以下項目；如果已存在，請修改既有項目，不要重複新增或覆蓋其他設定。若 API 已有金鑰，沿用原有金鑰即可，避免中斷其他使用者。

```dotenv
API_SERVER_ENABLED=true
API_SERVER_HOST=127.0.0.1
API_SERVER_PORT=8642
API_SERVER_KEY=在此填入產生的隨機金鑰
```

需要新金鑰時，在另一個終端機執行 `openssl rand -hex 32`，將產生的值貼入 `API_SERVER_KEY`，不要包含上方說明文字。金鑰不要分享或提交到 Git。儲存後，從一般終端機重新啟動 gateway 並檢查狀態：

```bash
hermes gateway restart
hermes gateway status
```

如果尚未安裝 gateway 背景服務，請參閱 [Hermes 官方文件](https://hermes-agent.nousresearch.com/docs/)設定並啟動。這裡的 `127.0.0.1:8642` 是 Hermes API 位址，不是網頁位址；Compose 使用 Linux host network，因此可以從容器連到主機的 loopback。若 API 已使用其他位址或連接埠，保留既有設定即可。

## 2. 安裝並接入 Hermes Chat

以下假設使用預設 Hermes 目錄和本機瀏覽器。Compose 會以唯讀方式掛載主機家目錄，並讓 Hermes Chat 從 `~/.hermes/.env` 讀取 API 位址與金鑰；不需要在專案 `.env` 再複製一次。請使用同一個主機使用者操作，並確保容器使用的 UID/GID 有權讀取該檔案。

```bash
git clone https://github.com/jimmy071919/hermes-chat.git
cd hermes-chat
cp .env.example .env        # 接著設定 HOST 和 APP_PASSWORD
# 自動填入你的 UID/GID 和 data 資料夾的絕對路徑
sed -i "s/^UID=.*/UID=$(id -u)/; s/^GID=.*/GID=$(id -g)/; s#^DATA_PATH=.*#DATA_PATH=$PWD/data#" .env
mkdir -p data
nano .env
docker compose up -d --build
```

在編輯器中務必把範例 `APP_PASSWORD=change-me` 改成獨立且強的密碼；空密碼會停用登入驗證。預設 `HOST=127.0.0.1` 僅允許主機本機存取；其他裝置要連線時，改成主機的內網或 Tailscale 位址，並依下方設定 HTTPS。儲存後啟動容器。

在主機開啟 `http://127.0.0.1:9120`，用設定的密碼登入並傳送訊息。若設定了 TLS，請使用 `https://`；遠端裝置使用設定的主機位址及連接埠。

能登入只表示網頁介面可用；請實際傳送訊息並確認 Hermes 回覆，才算驗證 API 接入和模型運作。若使用非預設 Hermes 目錄，可在專案 `.env` 設定家目錄下的絕對路徑 `HERMES_HOME`；或使用 `HERMES_URL` 和 `HERMES_API_KEY` 明確覆寫 API 位址與金鑰。修改專案 `.env` 後重新執行 `docker compose up -d` 以套用設定。

```bash
docker compose logs -f      # 看記錄
docker compose down         # 停止
```

### 常見問題

- 容器無法啟動：執行 `docker compose logs --tail=100 hermes-chat`，檢查 Hermes API 金鑰、`.env` 和資料夾權限。不要公開包含憑證的設定內容。
- 網頁打得開但無法對話：確認 `hermes gateway status`、Hermes API 已啟用且監聽位址和金鑰一致，並確認 Hermes 本身已設定可用的模型與供應商。
- 其他裝置無法連線：`127.0.0.1` 只限主機本機；檢查 `HOST`、連接埠及防火牆，並使用主機實際的私人網路位址。
- 附件或輸出檔無法讀寫：確認 `DATA_PATH` 是絕對路徑、容器與 Hermes 都看得到同一路徑，且 `UID`、`GID` 和目錄權限正確。
- 管理畫面無法使用：MCP／Skills／模型管理另外依賴 dashboard 與其驗證設定；一般聊天不需要它。

### 更新與備份

更新程式可在專案目錄執行 `git pull`，再執行 `docker compose up -d --build`；若有本機修改，先處理 Git 的衝突。`docker compose down` 不會刪除綁定的 `data` 目錄。備份時，除了專案的 `data`，也要依 Hermes 文件備份其資料目錄；其中可能包含聊天、私人資料及憑證，請妥善保護。不要將 `.env`、`data` 或 Hermes 憑證提交至公開儲存庫。

### 安全範圍

這是信任使用者共用密碼的管理介面，不是多租戶隔離系統。登入者可以使用 Hermes 的工具、處理指令核准及存取功能所及的檔案；選用的 dashboard 管理功能也有較高權限。容器會唯讀掛載主機家目錄，隱藏目錄的下載限制不代表容器完全無法讀取這些檔案。請使用強密碼、限制網路存取，遠端使用時啟用受信任的 HTTPS；不要直接將 Hermes API 公開到網際網路。

## 設定（`.env`）

| 變數 | 說明 |
|---|---|
| `HOST`、`PORT` | 監聽位址。只在本機用就設 `127.0.0.1`，要從其他裝置連就設內網或 Tailscale IP；預設 port `9120` |
| `APP_PASSWORD` | 網頁登入密碼 |
| `DATA_PATH` | **必填。** 專案 `data` 資料夾的絕對路徑；在容器裡會掛載到相同路徑 |
| `UID`、`GID` | 你的使用者／群組 ID（用 `id -u`、`id -g` 查），預設 `1000` |
| `REPLY_LANGUAGE` | 選填。Hermes 固定使用的回覆語言，例如 `Traditional Chinese`。留空則跟著使用者的語言 |
| `CHAT_COMPLETIONS_LABEL` | 選填。替其他程式（例如語音助理）透過 `/v1/chat/completions` 建立的對話加上標籤和篩選。留空則不顯示 |
| `HERMES_HOME` | Hermes 的主資料夾，預設 `~/.hermes` |
| `HERMES_URL`、`HERMES_API_KEY` | 覆寫從 `$HERMES_HOME/.env` 讀到的 API 位址和金鑰 |
| `MAX_UPLOAD_MB` | 單一檔案上傳大小上限，預設 `200` |
| `HERMES_INSPECT_FILE` | 選填。Hermes 狀態快照的絕對路徑；內容可能包含私人資料，遮蔽不保證完整 |
| `TLS_CERT_FILE`、`TLS_KEY_FILE` | 選填。改用 HTTPS，見下方說明 |
| `DASHBOARD_*` | MCP／Skills 管理，見下一節 |

## HTTPS（選用）

在 `.env` 設定 `TLS_CERT_FILE` 和 `TLS_KEY_FILE`（PEM 格式，含中繼憑證；要用家目錄底下的絕對路徑），Hermes Chat 就會在 `PORT` 改用 **HTTPS**，登入 cookie 也會加上 `Secure`。程式會監看憑證檔案，續期後約一分鐘內自動換上新憑證，不需要重啟。

任何憑證都可以用（私有 CA、`mkcert`、公開 CA），瀏覽器要信任簽發的 CA。

以私有 **Step-CA** 為例：先用 `step ca certificate hermes-chat hermes-chat.crt hermes-chat.key --san <你的 IP 或主機名稱> ...` 簽發一次，之後交給續期容器自動處理。續期容器寫在 `compose.override.yaml`（已加入 .gitignore，Docker Compose 會自動載入）：

```yaml
services:
  hermes-chat-cert-renewer:
    image: smallstep/step-ca:0.30.2
    restart: unless-stopped
    user: "1000:1000"          # 和 Hermes Chat 相同的 UID，續期後的金鑰才讀得到
    entrypoint: ["step"]
    command: [ca, renew, --daemon, --ca-url, "https://step-ca:9000", --root, /etc/step/root_ca.crt,
              /certs/hermes-chat.crt, /certs/hermes-chat.key]
    volumes:
      - /path/to/certs/hermes-chat:/certs
      - /path/to/root_ca.crt:/etc/step/root_ca.crt:ro
    networks: [pki]
networks:
  pki:
    external: true
    name: <你的 step-ca 網路名稱>
```

## MCP、Skills 與模型設定（選用）

Hermes API server 沒有提供這類功能的 API，所以 Hermes Chat 改呼叫 **Hermes dashboard**（`hermes dashboard`，預設 port `9119`），而且只開放白名單內的 MCP／Skills／模型路由。寫入 Hermes `.env` 只限 Hermes 自己宣告的 provider 金鑰變數（例如 `DEEPSEEK_API_KEY`），像 `API_SERVER_KEY` 這類金鑰無法從網頁修改。沒設定這部分也不影響其他功能，管理畫面會顯示設定說明。

如果 dashboard 不在 `API_SERVER_HOST:9119`，請設定 `DASHBOARD_URL`，然後擇一設定登入方式：

**A. 部署 token（推薦）**

```bash
(umask 077; openssl rand -base64 32 > ~/.hermes/dashboard-session-token)
# 啟動 dashboard 時帶上這個 token，例如在它的 systemd unit 裡加：
#   Environment=HERMES_DASHBOARD_SESSION_TOKEN=file:/home/you/.hermes/dashboard-session-token
```

並在 `.env` 加上：`DASHBOARD_TOKEN_FILE=/home/you/.hermes/dashboard-session-token`（要用家目錄底下的絕對路徑，容器才讀得到）。

**B. Dashboard 帳密登入**（有設定 `dashboard.basic_auth` 時）：`DASHBOARD_USER=...` 和 `DASHBOARD_PASSWORD=...`。

MCP 的變更會在新的聊天生效；在 MCP 畫面按「重啟 Gateway」可以讓所有地方立即載入。

**MCP OAuth 遇到 provider 不接受 dashboard 回呼網址時**（錯誤像是「Invalid redirect URI」；有些 provider 只接受 `https` 或 `127.0.0.1`）：替該伺服器設定 loopback 回呼網址，並清掉舊的用戶端註冊，再從 MCP 畫面重新登入。授權完成後，瀏覽器會跳到一個打不開的 `127.0.0.1` 頁面，把那頁的網址貼到 Hermes Chat 顯示的輸入框即可。

```bash
hermes config set mcp_servers.<name>.oauth.redirect_uri http://127.0.0.1:<port>/callback
rm ~/.hermes/mcp-tokens/<name>.client.json
```

## 設計說明

- 家目錄以唯讀方式掛載，讓你能下載 Hermes 寫在家目錄任何位置的檔案，容器也能讀取 `$HERMES_HOME/.env` 和選用的 dashboard token。路徑中含有隱藏資料夾（`.ssh`、`.hermes` 等）的檔案一律不提供下載。
- 容器以 `UID:GID` 身分執行，所以它建立的檔案屬於你，Hermes 也能寫入。
- 不需要建置步驟，也沒有 npm 相依套件：只有一個 `server.mjs`（Node 20 以上）加上靜態檔案；前端函式庫已放在 `public/vendor/`。
