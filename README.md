# 新点通讯工作台（Epoint Chat Desktop）

基于 Electron + React 19 + TypeScript 构建的独立桌面版即时通讯智能排查工作台，对接本机 EpointMsg 客户端 MCP（`127.0.0.1:9527`），将聊天记录转化为**自动整理 + 事项排查闭环 + 一键办理 + 工时任务清单**。

## 核心特性

- **排查工作台（Investigation Workbench）**：
  - 新消息增量分析、责任分级、免打扰矩阵、7 天无活动自动归档；
  - 多轮半自主排查状态机（`idle → investigating → awaiting_reply → concluded`），支持 45s 防抖自动续轮与「立即续轮」跳过等待；
  - 置顶、截止时间、疑似已解决批量快速核对、会话固定项目绑定；
  - 一键跳转本地 IDE（支持 **IntelliJ IDEA / VSCode / Cursor / Eclipse**）直达证据代码行；
  - 排查结论一键并入当日工时任务清单。
- **消息整理（IM 气泡流）**：
  - 类聊天软件左右气泡展示、5 分钟内同人连发合并、日期分割条、关键词高亮、应用内大图灯箱预览（支持缩放/旋转/翻页）、AI 摘要与 Markdown 导出。
- **任务清单（工时口径）**：
  - 自定义每天生成条数（1–10 条）与是否包含周末，按天分组宽松卡片展示、行内编辑、单日重生成、导出 Excel / Markdown / 排查结论。
- **桌面原生能力**：
  - 系统托盘最小化常驻、全局快捷键 `Alt+Space` 呼出/隐藏、`Ctrl+K` 全局命令面板；
  - 排查出结论/追问超时弹出 Windows 原生通知（点击直达事项）；
  - 图形化 **EpointMsg 发送补丁向导**（检测、演练校验、一键打补丁、备份回滚）；
  - API Key 通过 Electron `safeStorage` 加密存储，支持 DeepSeek 官方 API 及任意 OpenAI 兼容网关（带 `/v1/models` 模型拉取）。

## 本地开发

```bash
pnpm install
pnpm run dev
```

数据默认存储在 `~/.epoint-chat-desktop/panel.db`（与 DSH 插件库相互独立）。

## 常用命令

```bash
pnpm run selftest   # 运行 10 套核心引擎自检
pnpm run typecheck  # TypeScript 类型检查
pnpm run build      # 构建 Main / Preload / Renderer
pnpm run dist:win   # 打包 Windows NSIS 安装包与便携版（输出至 dist/）
```
