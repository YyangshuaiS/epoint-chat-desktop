# 新点通讯工作台（Epoint Chat Desktop）

基于 **Electron + React 19 + TypeScript + Tailwind CSS v4 + 本地 SQLite** 构建的独立桌面版即时通讯与 OA 智能工作台。对接本机 EpointMsg 客户端 MCP（`127.0.0.1:9527`），将日常聊天与 OA 邮件/流程通知转化为**智能去噪归纳 → 逐封邮件深读校验 → Claude Code 只读代码排查 → 原位安全回复 → 工时任务清单**的一体化工作流，并配备**可贴边常驻的独立桌面悬浮待办小工具**。

> 📖 **完整图文功能介绍（适合分享给团队与同事）**：请查看 [docs/功能介绍.md](docs/功能介绍.md)

![能力全景架构](docs/images/overview-architecture.svg)

---

## 核心特性

### 1. 独立桌面待办悬浮小工具（双标签 · 分级折叠 · 多屏贴边）
- **「OA | 消息事项」双分类视图**：关闭主窗口到托盘时仍可独立常驻桌面；顶部支持 `P0 / P1 / P2` 一键分页与各分级展开/收起（主界面 OA 列表同步支持），告别长列表翻屏。
- **三种桌面模式 & 多屏/竖屏自适应**：支持置顶悬浮、贴边自动隐藏（移开 0.45s 收起、触边 0.1s 弹出且不抢焦点，适配横屏/竖屏副屏与混合 DPI）与常规桌面贴层；内置浅/深双主题与 Win11 5 态系统托盘图标。

![独立桌面待办浮窗小工具](docs/images/widget-preview.svg)

### 2. OA 消息智能归纳、逐封邮件深度解析与安全自动办理
- **逐封读取未读邮件 + 正文指纹校验**：后台静音读取每一封未读邮件完整正文、主送/抄送、标签与反馈区精确 `@我`；通过正文指纹区分真重复与伪重复——内容实质相同才折叠，同标题不同节点告警自动拆分为独立卡片。
- **L1 规则 + L2 AI 双层研判**：自动定级为 P0 / P1 / P2 / 已过滤，支持邮件已读持续追踪、规则零 AI 即时重算与误过滤一键「捞回并记住」。
- **持久化提醒 & 安全白名单自动办理**：支持 DDL 临期 1h 提醒与跨午夜勿扰补发；自动办理默认关闭 + 默认 Dry-Run 演练（内置任务接收确认），审批/资金/人事/发文等高风险流程硬编码拒绝。

![OA 智能归纳与深度解析](docs/images/oa-triage-preview.svg)

### 3. 聊天排查工作台、Claude Code 只读排查 & 主备模型自动故障转移
- **纯 `@我` 上下文补全 & 离线自动精炼**：群聊中单独发 `@我` 或「这个看下」「报错了」自动融合前后正文/截图/链接；模型离线先落可读兜底卡，恢复后自动分批精炼。
- **Claude Code 原生无头只读排查**：在项目 `CLAUDE.md` 启动目录运行 `claude -p`，强制只读工具约束、`--resume` 多轮续接、45s 防抖与证据代码一键跳转 **IDEA / VSCode / Cursor / Eclipse**。
- **主备大模型自动故障转移**：除主模型（如内网网关）外可配置备选模型（如公网官方 API，独立 `safeStorage` 加密存 Key）；主模型不通/超时时自动切至备选模型并触发 2 分钟快速熔断，恢复后自动切回。

![排查闭环与主备模型故障转移](docs/images/workbench-failover-preview.svg)

### 4. 项目可配置化、本机 Agent 只读可视化与工时清单
- **零个人项目硬编码**：支持「设置 → 项目管理」自定义目录与 JSON 导入，自动检测 Agent 启动目录与本机已安装的 Claude Code / Codex / Gemini CLI / Cursor 配置（只读预览、密钥自动脱敏）。
- **消息整理与工时任务清单**：IM 气泡流、大图灯箱、AI 摘要、排查结论一键并入当日任务清单并导出 Excel / CSV / Markdown。

![项目管理与 Agent 可视化](docs/images/settings-preview.svg)

---

## 快速上手

### 1. 安装使用（推荐）
前往 [GitHub Releases](https://github.com/YyangshuaiS/epoint-chat-desktop/releases) 下载最新版本的 Windows 安装包（`epoint-chat-desktop-setup-<version>-x64.exe`）安装即可。

### 2. 首次配置
1. **配置主/备模型**：打开「系统设置」，填入主模型 API 地址与 Key（支持一键拉取 `/v1/models` 列表并测试连通）；若平时使用内网模型，建议顺手开启**备选模型**配置公网备用接口，断 VPN 也不影响使用。
2. **应用 EpointMsg 补丁**：在「系统设置 → EpointMsg 补丁向导」一键打补丁并重启 EpointMsg 客户端，启用聊天同步、OA 查询与邮件深度解析。
3. **配置项目与人员归属**：在「设置 → 项目管理」添加或导入项目代码目录（参考 [examples/projects.example.json](examples/projects.example.json)），按需放行只读 MCP（如 `mcp__codegraph`）。
4. **开启桌面待办小工具**：在「设置 → OA 消息归纳与桌面待办小工具」打开总开关并唤起浮窗。

### 3. 本地数据位置
- 业务数据库与日志默认存储在 `~/.epoint-chat-desktop/panel.db`（与 DSH 插件库完全隔离，可在设置中自定义）。
- 加密后的主/备 API Key 与桌面缓存位于 `%APPDATA%\epoint-chat-desktop`，升级安装包时数据完全保留。

---

## 本地开发与打包

要求 **Node.js >= 22.5.0** 与 **pnpm 9+**。

```bash
pnpm install
pnpm run dev
```

### 常用命令

```bash
pnpm run selftest                                    # 运行 18 套核心引擎与 OA 自检
pnpm run typecheck                                   # TypeScript 类型检查
pnpm run build                                       # 构建 Main / Preload / Renderer
pnpm exec electron-builder --win --publish never     # 打包单个 Windows NSIS 安装包（输出至 dist/）
```

### 版本记录
详见 [CHANGELOG.md](CHANGELOG.md)。
