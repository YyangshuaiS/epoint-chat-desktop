# 新点通讯工作台（Epoint Chat Desktop）

基于 **Electron + React 19 + TypeScript + Tailwind CSS v4 + 本地 SQLite** 构建的独立桌面版即时通讯智能排查工作台。对接本机 EpointMsg 客户端 MCP（`127.0.0.1:9527`），将日常沟通消息转化为**自动整理 → 事项分流 → Claude Code 原生项目排查 → 安全回复 → 工时任务清单**的一体化工作流。

![Agentic Investigation Workflow](docs/images/workflow-overview.jpg)

---

## 核心特性

### 1. 项目路径可配置化 & Agent 启动目录自动检测
- **零个人项目硬编码**：默认不内置任何本机项目，任何人下载安装后都可在「设置 → 项目管理」中自行配置。
- **自动检测启动目录**：配置项目代码目录后，自动向上/向下探测 `CLAUDE.md`、`.claude/`、`AGENTS.md`、`GEMINI.md`、`.mcp.json` 等标记，作为日常 Agent 的默认启动目录；支持**手动覆盖**、**恢复自动**与**重新检测**。
- **JSON 一键导入**：支持从 JSON 文件导入项目配置（参考 [examples/projects.example.json](examples/projects.example.json)），换机迁移更方便。

### 2. 本地 Agent 配置只读可视化
- **自动发现本机 Agent**：在「设置 → Agent 配置」中自动扫描本机已安装的 **Claude Code**、**Codex**、**Gemini CLI / Antigravity**、**Cursor** 及自定义 Agent。
- **只读与脱敏**：清晰展示指令文件、skills/rules 数量和已配置的 MCP 服务清单；支持配置文件只读预览，自动对 `apiKey`、`token`、`secret`、`Authorization` 及 URL 参数中的敏感信息脱敏，绝不修改原 Agent 配置。

![Settings Preview](docs/images/settings-preview.svg)

### 3. 代码排查接入 Claude Code 无头模式
- **原生体验还原**：排查某项目的问题时，直接在对应项目的 Agent 启动目录下运行 `claude -p`，原生加载该项目的 `CLAUDE.md`、`.claude/`、`.mcp.json` 与用户级配置（如 `codegraph` 等 MCP），精准定位代码、避免无序全仓扫描。
- **多轮续接 & 实时可见**：同事项自动绑定会话 ID，对方补充信息后通过 `--resume` 续轮排查；工具调用过程实时推送到排查时间线。
- **安全护栏与兜底**：
  - 排查阶段**强制只读**（`--disallowedTools` 禁用写类工具与默认 Bash，`--allowedTools` 仅放行 `Read/Grep/Glob` 及用户在设置中显式白名单的只读 MCP）；
  - 聊天内容包裹在 `<chat_log>` 不可信数据块中，防止提示词注入；
  - 支持单轮超时、随时取消、每日次数上限、并发数控制；当 CLI 不可用、目录失效或达到上限时自动降级回内置检索。

### 4. 排查工作台、消息整理与工时任务清单
- **排查工作台**：新消息增量分析、责任分级、免打扰矩阵、多轮半自主状态机（`idle → investigating → awaiting_reply → concluded`）、45s 防抖自动续轮、证据代码一键跳转本地 IDE（**IntelliJ IDEA / VSCode / Cursor / Eclipse**）、排查结论一键并入当日工时任务清单。
- **消息整理（IM 气泡流）**：左右气泡展示、5 分钟内连发合并、关键词高亮、大图灯箱预览（缩放/旋转/翻页）、AI 摘要与 Markdown 导出。
- **任务清单（工时口径）**：自定义每日条数与是否含周末，支持行内编辑、单日重生成，导出 Excel / Markdown。
- **桌面原生能力**：系统托盘常驻、`Alt+Space` 呼出/隐藏、`Ctrl+K` 命令面板、Windows 原生通知、图形化 **EpointMsg 发送补丁向导**、Electron `safeStorage` 加密保存 API Key（兼容 DeepSeek 官方及任意 OpenAI 兼容网关）。

---

## 快速上手

### 1. 安装使用（推荐）
前往 [GitHub Releases](https://github.com/YyangshuaiS/epoint-chat-desktop/releases) 下载最新版本的 Windows 安装包（`新点通讯工作台 Setup <version>.exe`）安装即可。

### 2. 首次配置
1. **配置模型**：打开「设置」，填入 DeepSeek API Key（或内网 OpenAI 兼容网关地址，支持一键拉取 `/v1/models` 模型列表），点击「测试连通」。
2. **配置项目**：在「设置 → 项目管理」中点击「添加项目」或「导入 JSON」（可参考 [examples/projects.example.json](examples/projects.example.json)），选择平时运行 Claude Code 的项目目录，确认「Agent 启动目录」检测正常后保存。
3. **可选：放行只读 MCP**：在「设置 → 路径与排查参数」的「额外放行的只读工具」中填写如 `mcp__codegraph`，即可让 Claude Code 排查时调用对应只读 MCP。

### 3. 本地数据位置
- 业务数据库与日志默认存储在 `~/.epoint-chat-desktop/panel.db`（与 DSH 插件库完全隔离，可在设置中自定义）。
- 加密后的 API Key 与桌面缓存位于 `%APPDATA%\epoint-chat-desktop`，升级安装包时数据完全保留。

---

## 本地开发与打包

要求 **Node.js >= 22.5.0** 与 **pnpm 9+**。

```bash
pnpm install
pnpm run dev
```

### 常用命令

```bash
pnpm run selftest                                    # 运行 13 套核心引擎自检
pnpm run typecheck                                   # TypeScript 类型检查
pnpm run build                                       # 构建 Main / Preload / Renderer
pnpm exec electron-builder --win --publish never     # 打包单个 Windows NSIS 安装包（输出至 dist/）
```

### 版本记录
详见 [CHANGELOG.md](CHANGELOG.md)。
