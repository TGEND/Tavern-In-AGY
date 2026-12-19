# TGEND 增强分支（P0）：候选行动、状态栏减负与 DSH 存档选项导入

本分支为 `TGEND/Tavern-In-AGY` 的 `tg/p0-options-status`，在原作者 TavernInAGY v0.10.0 基础上做了面向长存档游玩体验的增强，重点参考 DSH Tavern 的候选行动与状态栏设计。

## 本分支包含的改动

### 1. 候选行动（行动 / 场景选项，按 DSH 酒馆样式）
- 输入框上方是一个可折叠的「接下来的行动 · N 个」面板（默认收起，点击展开），不再使用容易挤在一起的标签条。
- 展开后是纵向编号列表：点击行动会把文本追加到输入框，再点一次取消并从输入框移除；场景候选带「场景变化」标签，追加时使用 `【场景变化】` 前缀。
- 每个历史楼层也能展开查看当层候选行动；不再只能依赖卡牌正则自己画按钮。
- DSH Tavern 的候选类型会被保留：`action` / `scene`。
- 导入 SillyTavern `.jsonl` 时支持在 assistant 消息上读取 `options` 字段（也兼容 `extra.options`），并随楼层保存。
- 新增配置 `autoOptionsInReply`（默认开启）：写作子体每轮正文末尾追加 `<wave_options>`，本地钩子与 `commitStoryTurn` 会自动把区块拆成候选行动，并从正文中移除原始标签，不重复展示。

### 2. DSH 风格布局与持久状态栏
- 正文页改为左右布局：左侧是剧情与输入区，右侧固定「酒馆状态」侧边栏（仿 DSH Tavern 右侧状态面板）。
- 侧边栏直接渲染角色卡声明的持久状态面板（匹配 `<StatusPlaceHolderImpl/>` 且产出 HTML 的正则，通过现有 iframe 沙箱渲染，使用最新 `stat_data`）；多个面板以标签页切换（当前卡为「状态栏 状态面板」「变量未更新警告」）。
- 新增配置 `statusBarMode`：
  - `sidebar`（默认，本次已为当前存档启用）：正文楼层彻底不渲染状态栏/变量更新块；状态只在右侧栏显示一份。
  - `latest`：只让最新一楼在正文内渲染状态栏。
  - `all`：保持原版行为，每层完整显示状态栏。
  - `off`：全部隐藏状态栏与变量更新块。
- 侧边栏支持 `↻` 刷新、下方可折叠「MVU 变量树」。
- 正文中一律移除残留的状态占位符、`<UpdateVariable>` 原文和状态类正则（`[行动] 行动方式控制台`、`[美化]变量同步`、`[状态栏]状态面板`、`[变量]变量未更新警告` 等），不再出现「变量更新LOG」或「状态总览」直接糊在正文里的情况。

### 3. 存档导入修复
- 修复导入/切换存档后 `session.turnCount` 未同步的问题，导入后的 `turnCount` 与实际楼层数一致。
- DSH 导出的 `.jsonl` 可以把候选行动写到 assistant 消息的 `options` 字段；导入器会保留每层选项。
- 当前本机存档已从 DSH Tavern 补回可恢复的候选行动（DSH 只保留最近约 30 个候选任务，较早楼层的候选已被原程序清理，无法凭空恢复）。

## 安装 / 换电脑复用

要求：Node.js 18+、Git、Antigravity。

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

完成后重启 Antigravity，打开新对话输入 `/rp` 即可。

Windows 下插件默认数据目录：

```text
%USERPROFILE%\.gemini\antigravity\plugin_data\tavern-in-agy
```

如果要连同角色卡、预设与存档一起搬到另一台电脑，先退出 Antigravity，再复制整个 `tavern-in-agy` 数据目录到目标机器的同一位置；升级前建议先备份该目录。角色卡与存档不包含在本仓库中。

## 配置项

- `statusBarMode`: `sidebar`（默认，右侧常驻）/ `latest` / `all` / `off`
- `autoOptionsInReply`: `true`（默认）/ `false`

两项都可以在侧栏「设置 → 剧情渲染与世界书设置」中修改，修改即时保存。新增字段有默认值，旧 `config.json` 无需手动迁移。

## 验证

- `npm run typecheck`：通过
- `npm test`：44 个测试文件、369 个测试全部通过
- `npm run build`：通过

## 已知边界

- 本分支暂不包含场景图片生成 / 立绘差分 / 图片画廊（需要额外的图片 Provider 管线）。
- Swipe 多版本切换、完整分支树、后台 posture/ledger 任务等属于后续阶段。
- DSH 候选行动依赖 DSH 存档里的候选任务；原程序只保留最近的任务，旧楼层没有候选数据时无法补回。
