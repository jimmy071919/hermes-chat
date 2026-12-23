# Hermes Chat

**English** | [繁體中文](README.zh-TW.md)

A ChatGPT-style web chat for a self-hosted [Hermes Agent](https://github.com/NousResearch/hermes-agent), built on the Hermes API server.

- Text chat with streaming replies, Markdown, and code highlighting. Tool calls and the thinking process show as collapsible sections.
- Attach files and images: click the paperclip, drag and drop, or paste with Ctrl+V. Images go to the model directly; attachments are saved in the chat workspace's `uploads/` and Hermes receives their absolute paths. Project chats use the shared `data/workspace/projects/<id>/` workspace.
- File downloads: Hermes is asked to save files in the workspace's `outputs/`. The folder icon lists files, and absolute paths in a reply become download links.
- Model switching: the model menu lists models from providers Hermes is signed in to, with search and a reasoning-effort choice. Choices are saved in this browser per chat and sent as per-request model and provider overrides; they do not change Hermes's global configuration. The gateway may prioritize an existing session override or route and may use fallback models; the selection is a request, not a guaranteed model lock. Choosing no model sends no override and lets Hermes decide.
- MCP, Skills and model settings (optional, through the Hermes dashboard): enable/disable, test, OAuth login, add/remove MCP servers, install from the MCP catalog; list, toggle, edit, create, search and install skills from the hub; change Hermes's global default model and auxiliary-task models, and add or remove provider API keys.
- The chat list is Hermes's own session list. You can rename and delete chats, show other sources (CLI, Telegram…), and optionally tag sessions another OpenAI-compatible client creates.
- Command approvals appear as a card above the input box.
- Password login. The Hermes API key stays on the server and never reaches the browser.
- Projects group chats and shared files with project `AGENTS.md` instructions and preferred Skills/MCPs. Preferences are not access restrictions and the project workspace does not change Hermes's working directory. A default "日常" project is created on first start; every chat belongs to a project, new and unassigned chats go to 日常, and the sidebar only lists the selected project's chats. The default project cannot be deleted. Deleting another project preserves its files and moves its chats to 日常.

## Requirements

Compose starts only the web interface: it does not install Hermes Agent, start the Hermes gateway, or configure a model provider. Set those up on the same host first.

- **Linux with Docker Compose.** The container uses `network_mode: host` to reach Hermes on the same machine (Docker Desktop on macOS/Windows does not support this by default).
- **Hermes Agent on the same machine**, recent enough to have the sessions API (tested with v0.23). Uploads and downloads work because Hermes and Hermes Chat see the same folder.
- A Hermes gateway that can be started, with a model and provider already configured.

## 1. Enable the API on your existing Hermes installation

The Hermes API is a Hermes gateway service, not a container created by this project. Run these steps on the Linux host running Hermes. The example uses the default `~/.hermes` directory; use the actual configuration path for another profile.

Run `hermes config env-path` to find the Hermes `.env` file, then edit it. For the default path:

```bash
nano ~/.hermes/.env
```

Check and set the following values. Modify existing entries rather than adding duplicates or overwriting unrelated configuration. If an API key already exists, keep it to avoid interrupting other clients.

```dotenv
API_SERVER_ENABLED=true
API_SERVER_HOST=127.0.0.1
API_SERVER_PORT=8642
API_SERVER_KEY=put-your-generated-random-key-here
```

If you need a new key, run `openssl rand -hex 32` in another terminal and paste its output as `API_SERVER_KEY`, replacing the placeholder. Do not publish or commit it. Save the file, then restart and check the gateway from a regular terminal:

```bash
hermes gateway restart
hermes gateway status
```

If a gateway background service has not been installed, consult the [Hermes documentation](https://hermes-agent.nousresearch.com/docs/) to configure and start it. `127.0.0.1:8642` is the Hermes API address, not the web address. Compose uses Linux host networking, so the container can reach the host loopback. Keep your existing address and port if the API is already configured differently.

## 2. Install and connect Hermes Chat

This example assumes the default Hermes home and a local browser. Compose mounts the host home read-only so Hermes Chat reads the API address and key from `~/.hermes/.env`; you do not need to copy them into the project `.env`. Run it as the same host user and ensure the container UID/GID can read that file.

```bash
git clone https://github.com/jimmy071919/hermes-chat.git
cd hermes-chat
cp .env.example .env        # then set HOST and APP_PASSWORD
# fill in your UID/GID and the absolute data path automatically
sed -i "s/^UID=.*/UID=$(id -u)/; s/^GID=.*/GID=$(id -g)/; s#^DATA_PATH=.*#DATA_PATH=$PWD/data#" .env
mkdir -p data
nano .env
docker compose up -d --build
```

In the editor, replace the example `APP_PASSWORD=change-me` with a unique strong password; an empty password disables login authentication. The default `HOST=127.0.0.1` permits access only from the host. For another device, set a private or Tailscale host address and configure HTTPS as described below. Save the file before starting the container.

On the host, open `http://127.0.0.1:9120`, sign in, and send a message. Use `https://` when TLS is configured; remote devices use the configured host address and port.

Login only verifies that the web interface is available. Send a message and check for a Hermes reply to verify both the API connection and model execution. For a non-default Hermes directory, set `HERMES_HOME` in the project `.env` to its absolute path under your home; alternatively set `HERMES_URL` and `HERMES_API_KEY` explicitly. After editing the project `.env`, run `docker compose up -d` again to apply it.

```bash
docker compose logs -f      # logs
docker compose down         # stop
```

### Troubleshooting

- Container does not start: run `docker compose logs --tail=100 hermes-chat` and check the Hermes API key, `.env`, and directory permissions. Do not publish credential-bearing configuration.
- The page opens but chat fails: check `hermes gateway status`, verify that the API is enabled and its address and key match, and confirm Hermes has a working model and provider configured.
- Another device cannot connect: `127.0.0.1` is host-local. Check `HOST`, the port, firewall, and the host's actual private address.
- Attachments or outputs fail: check that `DATA_PATH` is absolute, both Hermes and the container can access the same path, and `UID`, `GID`, and directory permissions match.
- Management is unavailable: MCP, Skills and model management separately require a running dashboard and authentication; ordinary chat does not.

### Updating and backups

Run `git pull` in the project directory, then `docker compose up -d --build`. Resolve any conflicts with local modifications first. `docker compose down` does not delete the bind-mounted `data` directory. Back up both project `data` and the Hermes data directory according to the Hermes documentation; these may contain conversations, private information and credentials. Do not commit `.env`, `data`, or Hermes credentials to a public repository.

### Security boundary

This is a shared-password interface for trusted operators, not a multi-tenant isolation system. A signed-in user can use Hermes tools, handle command approvals and access files available through the features; optional dashboard management provides substantial additional authority. The host home is mounted read-only, and blocking downloads from hidden directories does not mean the container cannot read them. Use a strong password, restrict network access, and use trusted HTTPS for remote access. Do not expose the Hermes API directly to the public Internet.

## Settings (`.env`)

| Variable | Description |
|---|---|
| `HOST`, `PORT` | Listen address. `127.0.0.1` for local only, or a private/tailnet IP; default port `9120` |
| `APP_PASSWORD` | Web login password |
| `DATA_PATH` | **Required.** Absolute path of this project's `data` folder; mounted at the same path inside the container |
| `UID`, `GID` | Your user/group id (`id -u`, `id -g`), default `1000` |
| `REPLY_LANGUAGE` | Optional. Language Hermes always answers in, e.g. `Traditional Chinese`. Empty = same language as the user |
| `CHAT_COMPLETIONS_LABEL` | Optional. Tag and filter for sessions created through `/v1/chat/completions` by another client (e.g. a voice assistant). Empty = no tag |
| `HERMES_HOME` | Hermes home folder, default `~/.hermes` |
| `HERMES_URL`, `HERMES_API_KEY` | Override the API address/key read from `$HERMES_HOME/.env` |
| `MAX_UPLOAD_MB` | Size limit per upload, default `200` |
| `HERMES_INSPECT_FILE` | Optional absolute path to a Hermes status snapshot; it may contain private information and redaction is not guaranteed |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | Optional. Serve HTTPS, see below |
| `DASHBOARD_*` | MCP/Skills management, see below |

## HTTPS (optional)

Set `TLS_CERT_FILE` and `TLS_KEY_FILE` in `.env` (PEM, leaf + intermediates; absolute paths under your home folder) and Hermes Chat serves **HTTPS** on `PORT` instead of HTTP. The login cookie becomes `Secure`. Certificate files are watched: when they are renewed, the new certificate is loaded within about a minute without a restart.

Any certificate works (a private CA, `mkcert`, a public one). Browsers must trust the issuing CA.

Example with a private **Step-CA**: issue the certificate once with `step ca certificate hermes-chat hermes-chat.crt hermes-chat.key --san <your IP or hostname> ...`, then let a sidecar renew it. Put the sidecar in `compose.override.yaml` (gitignored, loaded automatically by Docker Compose):

```yaml
services:
  hermes-chat-cert-renewer:
    image: smallstep/step-ca:0.30.2
    restart: unless-stopped
    user: "1000:1000"          # same UID as Hermes Chat so it can read the renewed key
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
    name: <your step-ca network>
```

## MCP, Skills and model settings (optional)

The Hermes API server has no endpoints for this, so Hermes Chat calls the **Hermes dashboard** (`hermes dashboard`, default port `9119`) and only a whitelist of its MCP/skills/model routes. Writes to the Hermes `.env` are limited to provider API-key variables Hermes itself declares (e.g. `DEEPSEEK_API_KEY`); keys such as `API_SERVER_KEY` cannot be changed from the web UI. Without this configured, everything else still works and the management screen shows setup instructions.

Set `DASHBOARD_URL` if the dashboard is not at `API_SERVER_HOST:9119`, then pick one way to authenticate:

**A. Deployment token (recommended)**

```bash
(umask 077; openssl rand -base64 32 > ~/.hermes/dashboard-session-token)
# start the dashboard with the token, e.g. in its systemd unit:
#   Environment=HERMES_DASHBOARD_SESSION_TOKEN=file:/home/you/.hermes/dashboard-session-token
```

and in `.env`: `DASHBOARD_TOKEN_FILE=/home/you/.hermes/dashboard-session-token` (absolute path under your home folder, which the container can read).

**B. Dashboard login** (if `dashboard.basic_auth` is configured): `DASHBOARD_USER=...` and `DASHBOARD_PASSWORD=...`.

MCP changes apply to new chats; use "restart gateway" on the MCP screen to reload them everywhere.

**MCP OAuth with providers that reject the dashboard's callback URL** (error like "Invalid redirect URI"; some providers only accept `https` or `127.0.0.1`): give the server a loopback callback and clear its old client registration, then log in again from the MCP screen. After authorizing, the browser lands on a `127.0.0.1` page that does not load; paste that URL into the box Hermes Chat shows.

```bash
hermes config set mcp_servers.<name>.oauth.redirect_uri http://127.0.0.1:<port>/callback
rm ~/.hermes/mcp-tokens/<name>.client.json
```

## Design notes

- Your home folder is mounted read-only so you can download files Hermes writes anywhere in it, and so the container can read `$HERMES_HOME/.env` and the optional dashboard token. Paths containing a hidden directory (`.ssh`, `.hermes`, …) are never served for download.
- The container runs as `UID:GID`, so files it creates are owned by you and Hermes can write to them.
- No build step and no npm dependencies: a single `server.mjs` (Node 20+) plus static files; the frontend libraries are vendored in `public/vendor/`.
