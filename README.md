# TavernInAGY

> **TGEND 增强分支**：本仓库的 `tg/p0-options-status` 分支新增 DSH 风格候选行动面板与「重新生成候选项」、历史选项导入、右侧常驻角色状态栏 + 场景图页签、自动生成 `<wave_options>`、Swipe 多版本切换（重Roll 保留旧版）、存档分支树、基于本地 ComfyUI 的场景/CG 生图与图库、**DSH 功能中心**（功能开关、33 条提示词库、提示词方案、Guide、写作 Skill、本机 DSH / JSON 提示词导入导出），以及 **DSH 风格 Studio 操作层**（左侧分组导航、角色/存档上下文顶栏、Ctrl+K 命令面板、可折叠状态栏与窄屏横向导航）、**跨角色游玩历史**（按角色分组管理多段剧情，支持切换、新建、搜索、重命名与删除）和 **带卡图选卡的新开游玩弹窗**。详细说明、ComfyUI 配置、安装命令与升级注意事项见 [docs/TGEND-P0.md](docs/TGEND-P0.md)，功能中心见 [docs/DSH-FEATURE-CENTER.md](docs/DSH-FEATURE-CENTER.md)。安装本分支时把克隆命令改为 `git clone -b tg/p0-options-status https://github.com/TGEND/Tavern-In-AGY.git`。

> **Interactive Fiction & Character-Card Roleplay Studio Plugin for Google Antigravity**
>
> 基于 Antigravity 官方原生扩展体系（MCP Apps + Local MCP Server + Lifecycle Hooks + Custom Agents + Skills）构建的本地互动小说与角色扮演创作侧边栏插件。

---

## ⚠️ 合规声明与免责叠甲 / Compliance & Disclaimer（使用前必读）

在使用、二次开发或分发本项目前，请务必完整阅读并严格遵守以下条款：

1. **100% 官方原生扩展路径（零修改客户端、零反代、零凭据抽取）**
   - 本项目仅使用 Antigravity 官方公开文档支持的插件扩展面（`plugin.json`、`mcp_config.json`、`hooks.json`、SEP-1865 MCP Apps `ui://`、Custom Agents、Skills）。
   - 本项目**不包含**任何逆向工程、内存注入、网络抓包、API 反向代理、OAuth/Cookie/Token 提取、客户端二进制修改或未公开私有接口调用。
2. **严禁作为第三方 Agent 中继器（Non-Relay / Non-Harness）**
   - 本项目**绝对不是**第三方编程代理（如外部 Agent、外部自动化脚本）的中继器或算力封装（Wrapper/Relay/Harness）。
   - 本项目**不使用** `Stop` / `PostInvocation` 无人自动续跑循环，不包含任何后台定时刷量、并发批处理、GUI 模拟点击或非人类自动化交互逻辑。每一轮交互均由用户本人在界面中手动触发、阅读与确认。
3. **不提供、不内置、不支持任何安全绕过机制**
   - 本项目是纯粹的**本地互动小说排版、角色卡片解析、世界观词条检索、状态追踪与多周目存档管理工具**。
   - 本仓库**不内置任何角色卡、风格预设或世界书内容**，亦**绝不提供、不承诺、不鼓励任何形式的内容安全绕过、越狱或覆盖系统指令的做法**。
4. **用户责任与服务条款（ToS）提醒**
   - 用户须自行确保所导入的本地角色卡、提示词预设与世界书内容完全合法合规，并严格遵守 **Google Antigravity 服务条款与附加服务条款**。
   - 本项目按“现状（AS-IS）”开源提供，作者不对用户因导入第三方提示词、违规内容或高频滥用导致的任何账号限制、风控或损失承担责任。请保持合理、正常的人类创作与阅读节奏。

---

## ✨ 核心特性

- **暖墨书卷风侧边栏阅读器（MCP App）**：
  - 独立右侧暖墨衬线阅读器，主聊天框仅显示 1 行极简楼层索引，正文、折叠思考链与状态卡片全部在侧边栏沉浸呈现；
  - 支持自由调节 **页面整体缩放（80%~130%）**、**正文字号**、**行距** 与 **书卷居中版心宽度**。
- **DSH 风格 Studio 操作层（侧栏）**：
  - 左侧分组导航（剧情、角色卡、世界书、预设、玩家、记忆与规划、提示词与功能、设置），顶部显示当前角色、存档、楼数与运行状态；
  - `Ctrl+K` / `⌘K` 命令面板，快速跳转页面、重新生成候选项、重 Roll、新建存档、打开分支树、切换状态栏与刷新/暂停；
  - 右侧状态栏可一键收起（记忆到 localStorage，窄屏默认收起并作为浮层展开）；窄侧栏自动收为图标栏或横向导航条；
  - 开场引导替换旧空状态；界面 chrome 使用现代无衬线字体，正文保持书卷衬线。MCP App 仅能重做侧栏内部界面，Antigravity 主聊天区保留宿主原生布局。
- **多角色多剧情历史**：左侧「游玩历史」按角色卡分组显示全部剧情存档（标题、末尾摘要、轮数、更新时间与当前标记），每个角色可以拥有多段互不覆盖的剧情；支持跨角色一键切换、搜索、组内「+ 新剧情」、重命名与删除。顶部「选择人物卡 · 新开游玩」弹窗以角色卡网格展示真实头像（带头像的卡显示图片，无头像时显示首字渐变占位），点选角色即新建并进入剧情。当前仍为单激活剧情模式，不做后台并发生成。
- **多玩家人设**：在左侧导航「玩家」中可新建、编辑和一键切换人设，原有玩家称呼和描述会自动保留。所有角色卡共用当前玩家，下一轮起使用所选人设的 `{{user}}` 和 `{{persona}}`，已有楼层不改名。删除前请先切换到其他人设。
- **DSH 功能中心与提示词库**：左侧导航「提示词与功能」提供 15 项功能开关（核心正文提示词、系统附加指令、Guide、写作 Skill、文风联想、姿势状态、提示词压缩、自动候选、候选项重新生成/收起方式、场景生图、对话气泡、长按发送重生成、状态栏模式、正文提交方式）。内置 33 条提示词（24 条 DSH 默认提示词 + 9 条应用提示词），支持多套提示词方案、搜索/分组/恢复默认、Guide 与写作 Skill 增删改、关键词触发、文风范文样本，以及从本机 DSH 安装读取 `prompts/*.md`、粘贴 JSON 或选择文件合并/覆盖导入、完整导出 JSON。详见 [docs/DSH-FEATURE-CENTER.md](docs/DSH-FEATURE-CENTER.md)。
- **单窗口导演模式（默认 `story-writer` 纯净子智能体，兼容内置 `self`）**：
  - 支持直接用默认 Agent 输入 `/rp` 激活，也支持直接使用 `story-director`；主窗口作为零污染轻量调度器，每轮默认派发全新纯净的 **`story-writer` 子智能体**全量重拼上下文落笔，完成后即刻清理，彻底告别左侧多会话刷屏；
  - 同时保留内置 `self` 子智能体作为备选，可在侧边栏「设置」中按需随时一键切换；
  - 支持随时在侧边栏编辑任意楼层、回滚重 Roll、切换周目或角色卡，下一轮立即 100% 无缝生效。
- **通用角色卡片、预设、世界书与正则引擎**：
  - 侧栏「角色」每页最多展示 12 张卡，支持按角色名或标签搜索（英文不区分大小写），缩略图随当前页加载。当前激活项置顶，不跨越搜索或收藏筛选；点 ☆ 收藏，再到「收藏」查看，跨重启保留；
  - 支持导入标准 PNG（V2/V3 元数据）与 JSON 角色卡、多段式风格预设、外部与内嵌世界书（主/次关键词、正则、递归、冷却去重）；
  - 完整支持嵌套宏、EJS 模板渲染、变量树（`[initvar]` + RFC 6902 JSON Patch）与 **作者注释（Author's Note）**；
  - **通用无硬编码渲染管线**：严格优先执行预设与角色卡自带的展示正则，含 `<style>` / `<script>` 的美化卡片自动隔离进 CSP 安全的自适应 `iframe` 沙箱，未匹配正则的残留自定义标签自动折叠不污染正文。
- **无损多周目存档**：
  - 每张角色卡支持创建多个独立聊天存档（周目），点 **`+ 新周目`** 绝不删除旧记录，随时可一键切回任意历史周目继续演绎。

---

## 🚀 快速安装（适用于所有 Antigravity 用户）

> **给 AI 助手（Antigravity Agent）的安装与更新说明**：  
> 本插件是标准的本地目录插件（非 Marketplace 远端包）。请直接克隆到固定目录（建议 `~/Tavern-In-AGY`）并顺序执行下方命令。`npm run install:plugin` 会自动检测并在需要时重建 `dist/`，再将编译产物与配置一并放入 `~/.gemini/config/plugins/tavern-in-agy`（Antigravity 会**自动发现并默认启用**该本地插件，**无需调用任何受限的 Language Server RPC，也无需修改 `~/.gemini/config/config.json`**）。  
> **⚠️ 更新防坑必读**：GitHub 仓库中的 `plugin/` 仅包含配置清单，**不包含编译产物 `dist/`**。帮用户更新时**严禁只拷贝 `plugin/` 目录**，必须执行 `npm run update`（或 `git pull` + `npm install` + `npm run build` + `npm run install:plugin`），否则会出现 `plugin.json` 版本号已升级但界面与后端仍停留在旧版的问题。

### 前置要求
- 已安装 **Node.js 18+**（推荐 20+）与 **Git**
- 已安装 **Google Antigravity** 最新版

### 3 步安装

```bash
# 1. 克隆仓库（建议放在固定目录，方便后续 git pull 更新）
git clone https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY.git
cd Tavern-In-AGY

# 2. 安装依赖并构建前后端
npm install
npm run build

# 3. 一键安装至 Antigravity 全局插件目录 (~/.gemini/config/plugins/tavern-in-agy)
npm run install:plugin
```

安装完成后：
1. 若当前 AGY 窗口尚未识别到新插件，重启一次 Antigravity 即可；
2. 打开任意新对话窗口，直接输入 **`/rp`** 回车：
   - 会自动弹出右侧暖墨阅读器，并**仅将当前这一个窗口**绑定为单窗口导演模式；
   - 其他平时写代码、查资料的普通窗口 **100% 零污染**，无需手动反复开关；
3. 在右侧面板的「角色」「预设」「世界书」页导入并激活你的本地文件，然后直接在这个窗口（或右侧阅读器输入框）发话即可开聊；随时输入 **`/rp off`** 可退出当前窗口的 RP 模式。

---

## 🔄 后续更新

```bash
cd Tavern-In-AGY
npm run update
```

（等价于依次执行 `git pull`、`npm install`、`npm run build`、`npm run install:plugin`；该命令**不会覆盖**插件目录下的用户存档 `data/`。）

更新后在 Antigravity 的 **MCP Servers** 设置中点一下刷新 `tavern-in-agy`，并重开右侧边栏即可生效。

---

## 🧪 开发与测试

```bash
npm test            # 运行全部 Vitest 单元测试
npm run build       # 构建后端 TypeScript 与单文件前端 UI
npm run install:plugin
```

更多架构细节与维护说明请参见 [DEVELOPMENT.md](./DEVELOPMENT.md)。

---

## 🙏 致谢与生态参考

本项目核心引擎为独立净室实现，仅兼容公开的数据格式与接口约定，特向以下社区项目与开放标准致谢：

- **SillyTavern**
- **MagVarUpdate (MVU)**
- **ST-Prompt-Template (EJS)**
- **JS-Slash-Runner**
- **Model Context Protocol (MCP / MCP Apps)**

---

## 📄 开源协议与商标声明

本项目基于 [Apache License 2.0](./LICENSE) 开源。

本项目为独立净室实现（Clean-room Implementation），仅兼容社区公开的角色卡、预设、JSON Patch 与模板数据格式规范，不包含任何第三方项目的源代码，亦与 Antigravity 或任何第三方社区项目无隶属或官方背书关系。所有第三方名称、格式规范及商标均归其各自所有者所有。
