# Antigravity Live Capsule (`agy-live-capsule`)

面向 **Google Antigravity 2.x 桌面客户端** 的轻量级实时监控插件——**零外部 npm 依赖、绝不修改 `app.asar`、客户端自动更新后依然可用**。

在客户端右上角挂载极简实时胶囊，点击展开黑曜石毛玻璃监控面板，随时查看 **Gemini 5h/周剩余额度、当前缓存命中率、上下文占比、单步/总费用、每日热力矩阵（以「亿」Token 为单位）以及历史项目缓存汇总**。

---

## 核心特性

- **顶栏极简胶囊（每 3 秒实时刷新）**：
  - `G5h xx%`：Gemini 5 小时剩余额度（直连官方本地 `RetrieveUserQuotaSummary`，与 `Models` 页同源）
  - `G周 xx%`：Gemini 本周剩余额度
  - `缓存 xx%`：当前会话最新一步 Prompt 缓存命中率
  - `上下文 xx%`：当前对话上下文窗口占用比例（≥70% 橙色提醒，≥88% 红色预警）
  - **左键点击**展开详细面板，**右键点击**强制立即刷新。
- **三页签黑曜石毛玻璃面板**：
  1. **实时监控**：5h/周精确百分比与重置倒计时、上下文窗口占用、本会话总 Token（亿）、本次单步费用、本会话总价（含缓存节省金额）与当前模型 API 单价参考。
  2. **每日热力**：总缓存率大圆环 + 累计总 Token（亿）仪表盘 + 24 周全量星云紫热力矩阵；**悬停任意日期方块**即时显示当天总计，**点击方块**原地展开当天活跃的项目与对话明细。
  3. **项目缓存**：按工作区聚合全部历史项目缓存命中率、总 Token、总价与缓存节省，支持搜索和点击项目展开每条历史对话明细。
- **软件更新不丢失**：
  - 完全不修改 `app.asar`，以标准 Antigravity 原生插件部署在 `~/.gemini/config/plugins/agy-live-capsule/`。
  - 启动时自动检查并非破坏性补齐用户快捷方式的 `--remote-debugging-port=0` 参数（Windows）。
- **稳定不卡「重试中」**：
  - 单进程 + 固定本地回环端口 `127.0.0.1:18789`（多实例互斥不抢端口），自动读取 `~/.gemini/antigravity/daemon/hub_*.json` 发现存活 Language Server。
- **全量永久记录**：
  - 扫描本地全部 `conversation_summaries.db` 历史会话并增量持久化到缓存文件，不会因截断丢失历史每日数据。

---

## 环境要求

- **Node.js `>= 22.5`**（使用内置 `node:sqlite`、全局 `fetch` 与 `WebSocket`，无需 `npm install`）
- **Google Antigravity 2.x 桌面客户端**（已在 Windows `v2.35.2` 实机验证）

---

## 安装教程

### 方式一：命令行一键安装（推荐）

```powershell
# 1. 克隆仓库（路径可自定义）
git clone https://github.com/JoyChan0808/agy-live-capsule.git
cd agy-live-capsule

# 2. 部署到 Antigravity 原生插件目录（~/.gemini/config/plugins/agy-live-capsule）
node scripts/deploy.mjs
```

> **重要提示**：
> - Antigravity 的插件扫描器会跳过符号链接 / 目录联接（Junction），`scripts/deploy.mjs` 会直接复制为真实目录（仅约 50 KB），请勿手动用软链接替代。
> - 部署完成后，**完全退出所有 Antigravity 窗口（含右下角系统托盘图标退出）并重新打开**。
> - 首次重启时，插件会自动补齐开始菜单/桌面快捷方式的 `--remote-debugging-port=0` 参数；如果重启后右上角尚未出现胶囊，再通过开始菜单/桌面快捷方式重启一次 Antigravity 即可生效。

### 方式二：交给 AI 助手自动安装

直接在 Antigravity 对话框中发送：

```text
请帮我克隆 https://github.com/JoyChan0808/agy-live-capsule.git 并运行 node scripts/deploy.mjs 部署安装这个监控插件。
```

---

## 环境变量（可选）

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `AGY_CAPSULE_PORT` | `18789` | 本地 HTTP API 监听端口（仅绑定 `127.0.0.1`） |
| `AGY_CAPSULE_CACHE_DIR` | `~/.gemini/antigravity/sidecar_data/agy-live-capsule` *(若存在 `E:\Antigravity` 则优先使用 `E:\Antigravity\cache\agy-live-capsule`)* | 历史项目与每日 Token 增量缓存目录 |

---

## 更新与卸载

### 更新到最新版本
```powershell
cd agy-live-capsule
git pull
node scripts/deploy.mjs
# 完全退出并重启 Antigravity 即可生效
```

### 卸载插件
```powershell
cd agy-live-capsule
node scripts/uninstall.mjs
# 完全退出并重启 Antigravity 即可彻底移除顶栏胶囊
```

---

## 本地开发与测试

```powershell
# 运行单元测试（基于 Node 内置 node:test，零依赖）
npm test
```

## 项目结构

```text
agy-live-capsule/
├── plugin.json             # Antigravity 插件清单
├── mcp_config.json         # 零工具开销 MCP 保活入口
├── src/
│   ├── config.mjs          # 端口、路径与版本号配置
│   ├── ls-client.mjs       # Language Server 自动发现与 RPC 客户端
│   ├── pricing.mjs         # 主流模型公开 API 单价表与费用折算
│   ├── metrics.mjs         # 额度解析、上下文/缓存统计、每日与项目全量聚合
│   ├── server.mjs          # 127.0.0.1:18789 本地 HTTP API 服务
│   ├── cdp-injector.mjs    # DevToolsActivePort 保活注入器
│   ├── shortcut-healer.mjs # Windows 快捷方式 --remote-debugging-port=0 自愈
│   ├── overlay-bundle.mjs  # Shadow DOM 顶栏胶囊与三页签毛玻璃面板
│   └── mcp-entry.mjs       # 单实例互斥主入口
├── scripts/
│   ├── deploy.mjs          # 部署到 ~/.gemini/config/plugins/agy-live-capsule
│   └── uninstall.mjs       # 卸载脚本
└── tests/
    └── metrics.test.mjs    # 单元测试
```

## 说明

- 额度、Token 数、缓存命中率与上下文占比均为 Antigravity 本地官方接口读取的**真实数据**。
- 面板中显示的美元金额（`$`）为基于公开 API 单价折算的**等效费用参考**，用于直观对比消耗与缓存节省效果，不代表订阅实际扣费。

## License

[MIT](LICENSE)
