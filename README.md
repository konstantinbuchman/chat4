# FREE CHAT 匿名聊天室（简体中文说明）

FREE CHAT 是一个无需注册、基于房间号进入的匿名聊天室网站。  
用户可以通过“发起聊天”按钮随机获得一个 6 位数字作为房间号，将该数字分享给其他人即可一起进入同一个聊天室自由交流。

## 功能特性概要

- **匿名群聊**：进入聊天室不需要登录，也不展示任何用户名，界面只显示消息内容。
- **房间号进入**：发起聊天会得到一个随机的 6 位数字，其他人输入同样的 6 位数字即可加入同一个聊天室。
- **临时会话**：当一个聊天室内的所有人都退出后，该聊天室及其聊天内容会从服务器中删除。
- **容量限制**：服务器中单个聊天室存储的消息总量不超过 100MB，超过时会优先清理最旧的消息。
- **隐私保护**：
  - 不需要注册/登录，不保存账号信息；
  - 不持久化用户 IP，不写入数据库或日志；
  - 在服务器端仅在连接生命周期内短暂持有一次 IP 的不可逆哈希（只用于匿名标识），连接断开后自动被销毁。

> 说明：在实际生产环境中，如果你希望做到“网络层级”的 IP 混淆或隐藏，还需要配合反向代理、VPN、代理服务器或用户端的隐私网络（例如 Tor）一同使用。本项目在应用层面保证：**不主动收集、不持久化、不展示、尽快删除**和 IP 相关的信息。

## 技术栈

- **后端**：Node.js、Express、Socket.IO
- **前端**：原生 HTML + CSS + JavaScript

## 目录结构

- `server.js`：后端 HTTP + WebSocket（Socket.IO）服务器
- `package.json`：项目依赖与脚本
- `public/index.html`：网站首页 + 聊天页面
- `public/style.css`：页面样式（含首页和纯黑背景聊天界面）
- `public/client.js`：前端逻辑（创建/加入房间、发送接收消息等）

## 本地运行方式

1. **安装依赖**

   在项目根目录（即包含 `package.json` 的目录）打开终端，执行：

   ```bash
   npm install
   ```

2. **启动服务器**

   ```bash
   npm start
   ```

   默认会在 `http://localhost:3000` 启动 FREE CHAT 服务。

3. **打开浏览器访问**

   在浏览器中打开：

   ```text
   http://localhost:3000
   ```

   - 点击“发起聊天”按钮会创建一个新聊天室，并显示 6 位数字房间号，同时自动进入聊天室；
   - 在“加入聊天室”输入框中输入 6 位数字并点击“加入聊天室”可以加入已有聊天室。

## 隐私与数据行为说明

- **不保存账号**：整个网站没有注册和登录系统。
- **不展示用户名**：聊天界面只显示消息内容和时间，不显示说话者的任何昵称或 ID。
- **IP 混淆与不持久化**：
  - 服务器接收到连接后，会对原始 IP 结合随机盐做一次 SHA-256 哈希，得到一个不可逆的匿名 ID；
  - 该匿名 ID 只保存在当前连接的内存中，并不会写入数据库、磁盘或日志；
  - 当该连接断开时，该匿名 ID 会随连接上下文一起被垃圾回收。
- **无痕聊天室**：
  - 每个聊天室仅在服务器内存中保存消息；
  - 当某个房间内的所有连接都离开该房间时，该房间及其消息记录会立刻从内存中删除；
  - 不会在磁盘或数据库中长久保存房间或消息数据。

## Cloudflare 部署（Workers + Durable Objects）

本项目使用 **Cloudflare Workers** 与 **Durable Objects**（WebSocket 聊天室），因此必须通过 **Workers 的 Git 构建** 部署，不能使用 **Pages 的 Git 连接**。

- 若误用 **Pages** 连接本仓库，会报错：*"It looks like you've run a Workers-specific command in a Pages project"*，且无法使用 Durable Objects。
- 正确方式：在 Cloudflare 控制台为 **Worker** 配置 **Builds**，连接本仓库，使用 `wrangler deploy` 部署。

**推荐步骤：**

1. 打开 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages**。
2. 点击 **Create application** → **Worker**，创建 Worker（或选择已有 Worker）。
3. 进入该 Worker → **Settings** → **Builds** → **Connect repository**，连接你的 Git 仓库。
4. 在 **Build configuration** 中设置：
   - **Root directory**：若仓库根目录就是本项目（直接包含 `package.json`），留空；若项目在子目录如 `chtapplicationcode`，填 `chtapplicationcode`。
   - **Build command**：`npm install`。
   - **Deploy command**：`npx wrangler deploy`。
5. 保存后触发部署或推送代码即可自动构建并部署。

部署成功后，Worker 会提供网页与 WebSocket，无需再单独部署到 Pages。

**部署前检查清单（确保一次成功）：**

| 检查项 | 说明 |
|--------|------|
| 项目类型 | 必须是 **Worker** 的 Builds，不能是 **Pages** 的 Git 连接。 |
| Worker 名称 | Dashboard 中该 Worker 的名称须与 `wrangler.toml` 里的 `name` 一致（当前为 `free-chat-pages`）。若不一致，请改 Dashboard 中的名称或修改 wrangler.toml 的 `name`。 |
| Root directory | 仓库根目录即项目根时留空；项目在子目录时填该子目录名（如 `chtapplicationcode`）。 |
| Build command | 填写 `npm install`。 |
| Deploy command | 填写 `npx wrangler deploy`。 |
| 仓库内容 | 确保已提交并推送 `wrangler.toml`、`worker.js`、`package.json`、`public/` 目录及其中文件。 |

## 重要提示

- 本项目示例级别的“IP 混淆”和“无痕”是从 **应用层** 角度出发：不主动记录、不长期保存、不暴露用户真实 IP。
- 如果你需要在真实生产环境中达到更高等级的匿名性（例如防止运营商、上游服务器记录），需要在部署时结合：
  - 反向代理（如 Nginx）配置；
  - 日志策略（关闭或脱敏 IP 日志）；
  - VPN/代理/隐私网络（由用户侧或整体网络架构提供）。

你可以在此基础上继续定制界面风格、加上自己的品牌信息，或者进一步强化安全策略。欢迎在现有代码上自由修改。

