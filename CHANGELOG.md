# 更新日志

## v0.2.0 (2026-12-06)

### 新功能
- **项目路径可配置化（去硬编码）**：不再在代码中内置任何个人本机项目；新增「设置 → 项目管理」页面，支持手动新增/编辑/删除项目、浏览选择代码目录、配置别名/关键词/可写模块，以及通过 JSON 导入项目配置（仓库内置 `examples/projects.example.json` 示例模板）。未配置项目时工作台顶部提供快捷引导。
- **Agent 启动目录自动检测**：配置项目代码目录后，自动向上/向下探测 `CLAUDE.md`、`.claude/`、`AGENTS.md`、`GEMINI.md` 等标记文件，作为日常 Agent 的默认启动目录，并支持一键手动修改、重新检测或恢复自动。
- **本地 Agent 配置只读可视化**：新增「设置 → Agent 配置」页面，自动检测本机安装的 Claude Code、Codex、Gemini CLI / Antigravity、Cursor 及自定义 Agent，只读展示指令文件、skills/rules 数量和已配置的 MCP 服务列表；支持配置文件只读预览，并自动对密钥、Token、Authorization 等敏感信息脱敏。
- **代码排查接入 Claude Code 无头模式**：排查时直接在对应项目的 Agent 启动目录下运行 Claude Code（`claude -p`），原生加载项目与用户级 `CLAUDE.md`、`.claude/` 及 MCP 配置；强制只读工具约束，支持会话续接（`--resume`）、单轮超时与取消、每日次数上限、并发控制、聊天内容防注入隔离，失败或超限时自动降级回内置检索。

### 优化与打包
- **精简 Windows 发行包**：移除便携版（portable）打包目标，以后每次发版只提供单个标准安装包（`新点通讯工作台 Setup <version>.exe`）。

## v0.1.0 (2026-12-05)

- 桌面版首个发布版本（Electron + React 19 + TypeScript + Tailwind CSS + 本地 SQLite），内置事项工作台、多轮代码排查、原位安全回复、消息同步、任务清单导出、系统托盘与 EpointMsg 补丁向导。
