# 更新日志

## v0.2.1 (2026-12-07)

### 问题修复
- **修复 EpointMsg 补丁在打包版中检测失败与打补丁异常**：Electron 主进程新增 `original-fs` 封装（`scripts/patch-mcp/raw-fs.js`），绕过 Electron 对外部 `app.asar` 的虚拟文件系统劫持；修正 `patch-service` 中 `applyEdit`、`writeAsar`、`validateAsar` 调用签名，并在设置页直接展示真实检测错误与快捷「选择安装目录」入口。
- **增强 EpointMsg 安装目录自动探测**：当常见路径未命中时，自动按监听 MCP 端口的运行进程目录、EpointMsg/新点进程路径、Windows 注册表卸载项反查安装目录，并兼容误选 `resources` 子目录或 `app.asar` 文件。
- **修复「人员与项目归属」重启后丢失**：修复「保存运行配置」与「项目管理 → 保存项目」用旧快照覆写 `projects[].members` 的问题，并在后端 `updateConfig` 增加未传 `members` 时自动保留原成员的兜底保护，同时修正前端保存提示字段。

### 界面优化
- **优化设置页宽屏布局与按钮防换行**：设置页内容区由 `max-w-4xl` 放宽至 `max-w-6xl` 并将滚动条移至窗口最右侧；为「项目管理」「Agent 配置」「发送补丁」等操作按钮统一补充 `whitespace-nowrap shrink-0`，解决全屏或窄宽下按钮文字折行问题。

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
