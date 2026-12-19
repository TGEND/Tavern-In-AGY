# TGEND 增强分支：DSH 风格候选 / 状态栏、Swipe、分支树与场景生图

本分支为 `TGEND/Tavern-In-AGY` 的 `tg/p0-options-status`，在原作者 TavernInAGY v0.10.0 基础上做的游玩体验增强，参考 DSH Tavern 的候选行动、持久状态面板、分支与生图思路。

## 功能总览

### 1. 候选行动（按 DSH 酒馆样式）
- 输入框上方是可折叠的「接下来的行动 · N 个」面板（默认收起，点击展开）。
- 展开后为纵向编号列表：点击行动追加到输入框，再点一次取消；场景候选带「场景变化」标签，追加时使用 `【场景变化】` 前缀。
- 历史楼层可展开查看当层候选行动。
- 保留 DSH 的 `action` / `scene` 类型；SillyTavern `.jsonl` 导入支持 assistant 消息 `options` / `extra.options`。
- `autoOptionsInReply`（默认开启）：写作子体在正文末尾追加 `<wave_options>`，由本地钩子拆分保存，并从正文中移除原始标签。
- 面板右上角「↻ 重新生成」：向主对话发送 `/rp options`（可手动在对话里附带要求，如 `/rp options 更偏向心理描写`），由主 agent 只生成候选项并调用模型可见工具 `story_replace_options` 提交，不推进正文。候选更新后输入框上方会自动刷新。

### 2. DSH 风格布局与持久状态栏
- 正文页左右布局：左侧剧情与输入区，右侧固定侧边栏。
- 侧边栏「酒馆状态」直接渲染角色卡声明的持久状态面板（匹配 `<StatusPlaceHolderImpl/>` 且产出 HTML 的正则，用现有 iframe 沙箱渲染，使用最新 `stat_data`）；当前卡为「状态栏 状态面板」「变量未更新警告」两个标签页。
- 侧边栏有「酒馆状态 / 场景图」两个模式页签，状态页带 `↻` 刷新与可折叠「MVU 变量树」。
- `statusBarMode`：
  - `sidebar`（默认）：正文楼层彻底不渲染状态栏/变量更新块；状态只在右侧栏显示一份。
  - `latest`：只让最新一楼在正文内渲染状态栏。
  - `all`：保持原版行为，每层完整显示。
  - `off`：全部隐藏。
- 正文中移除残留状态占位符、`<UpdateVariable>` 原文和状态类正则（`[行动] 行动方式控制台`、`[美化]变量同步`、`[状态栏]状态面板`、`[变量]变量未更新警告` 等），不再出现「变量更新LOG / 状态总览」直接糊在正文里。

### 3. Swipe 多版本与分支树
- 楼层数据新增 `swipes` / `swipeId` / `swipeOptions`；导入 ST 存档时保留 `swipes` 与 `swipe_id`。
- 楼层头部出现 `‹ n/m ›` 版本切换器（有多版本时），可来回切换不同版本正文与对应选项。
- 「重Roll」保留旧版本：点重Roll 并重新生成后，旧正文成为 swipe 第 1 版，新正文为第 2 版，不再丢失旧内容。
- 每层提供「⑂ 从本楼分支」按钮：把从第 1 楼到当前楼（含）的完整前文复制到新存档，并自动切到新分支，可直接继续写；原存档完整保留。
- 输入框工具栏「⑂ 分支树」打开分支列表，显示父子关系、分叉楼号，支持切换分支与删除非当前分支；分支元数据存于 `<dataDir>/stories/branches.json`。

### 4. 场景 / CG 生图（本地 ComfyUI）
- 侧边栏「场景图」页：为当前楼层生成图片、以 data URL 展示、编辑提示词、重新生成/删除、查看图库；生成失败有明确中文错误。
- 后端使用本地 ComfyUI HTTP API（默认 `http://127.0.0.1:8188`）：读取 API-format workflow（也支持 DSH 酒馆的 `.tavern-comfy-v1.json` 包装格式），自动识别正/负提示词、seed、尺寸、steps/cfg 节点，不需要手填节点 ID。
- 图片存于 `<dataDir>/images/`（`index.json` + 文件），按 `createdAt` 倒序，最多保留 `maxImages` 张；与楼层通过 `turnId` 关联。
- 提示词留空时，自动取当前楼层正文（优先 `scenePrompt`，否则 narrative，截取前 1200 字）作为生图提示词；也可在输入框改英文 tag 后重新生成。
- 「设置 → 场景 / CG 生图」可填 ComfyUI 地址、workflow 文件路径、超时、保留数量与默认负向提示词。workflow 路径留空时回退环境变量 `TAVERN_COMFY_WORKFLOW`；也可直接用 DSH 酒馆图片插件的 workflow 文件。
- 已有真实本机 ComfyUI 联调验证（RTX 4060、Anima 低图同款 workflow，12 步约 49 秒；生成 → 落盘 → 图库 → data URL 全链路通过）。

### 5. 存档导入修复
- 修复导入/切换存档后 `session.turnCount` 未同步的问题。
- 当前本机存档已从 DSH Tavern 补回可恢复的候选行动（原程序只保留最近约 30 个候选任务，更早的已清理）。

## 安装 / 换电脑复用

要求：Node.js 18+、Git、Antigravity。场景生图另需本机有 ComfyUI（可选，不装也能用其余功能）。

```powershell
# 1. 克隆带改动的分支
git clone -b tg/p0-options-status https://github.com/TGEND/Tavern-In-AGY.git Tavern-In-AGY
cd Tavern-In-AGY

# 2. 安装依赖并构建
npm install
npm run build

# 3. 安装到 Antigravity 全局插件目录
npm run install:plugin -- --skip-build
```

完成后重启 Antigravity，在对话里输入 `/rp` 打开酒馆。

### ComfyUI 配置示例（`config.json` 中 `imageGeneration`）

```json
{
  "enabled": true,
  "endpoint": "http://127.0.0.1:8188",
  "workflowPath": "C:/path/to/your-workflow.json",
  "timeoutMs": 600000,
  "maxImages": 60,
  "styleNegative": ""
}
```

- `workflowPath` 指向 ComfyUI 导出的 **API Format** workflow JSON；DSH 图片插件的 `.tavern-comfy-v1.json` 可直接使用。
- 默认 workflow 为 36 步时生成可能要 1–2 分钟，超时建议保留 300000ms 以上。
- 也可以在侧栏「设置 → 场景 / CG 生图」里填写并保存；设置页会合并保留其他字段。

Windows 下插件默认数据目录：

```text
%USERPROFILE%\.gemini\antigravity\plugin_data\tavern-in-agy
```

搬到另一台电脑：先退出 Antigravity，再复制整个 `tavern-in-agy` 数据目录到同一相对位置；角色卡与存档不包含在本仓库中。升级前建议先备份该目录。

## 配置项

- `statusBarMode`: `sidebar`（默认）/ `latest` / `all` / `off`
- `autoOptionsInReply`: `true`（默认）/ `false`
- `imageGeneration`: 本地 ComfyUI 生图设置（见上）

旧 `config.json` 无需手动迁移，未填字段按默认值处理。

## 验证

- `npx tsc --noEmit -p tsconfig.json`：通过
- `npm test`：47 个测试文件、427 个测试通过，1 个 opt-in live 测试跳过（共 428）
- `npm run build`：通过（单文件 UI 约 1.71 MB）
- 实际本机 ComfyUI live 测试：用 DSH 的 Anima workflow 成功生成并落盘（`tests/scene-image.test.ts` 里有 `TAVERN_COMFY_LIVE=1` 的跳过测试）
- MCP 实测：`story_app_fork_slot` → 切回 → `story_app_delete_branch_slot` 清理通过；`story_app_generate_scene_image` / `list` / `get` / `delete` 通过
- CDP 实机截图：右侧状态面板、场景图页（含生成图）、分支树面板、候选面板重新生成按钮、楼层分支按钮均正常渲染

## 已知边界

- 场景图目前按楼层手动/重新生成触发；没有实现自动每轮生图，也没有角色立绘差分图库。
- 分支树按存档 slot 管理（`default` 为根，分支是新 slot）；不支持在同一 slot 内以树形 UI 任意删除中间节点。
- 手动重新生成候选项依赖 Antigravity 主对话执行 `/rp options`，会消耗一次主模型请求；若主 agent 未按要求调用工具，它会超时并在状态栏提示稍后刷新。
- 后台 posture/ledger 任务、DSH 的“本局设置”完整侧栏页签仍属后续阶段。
- DSH 候选行动只在最近约 30 个任务内可恢复；更早楼层没有数据时无法凭空补回。
