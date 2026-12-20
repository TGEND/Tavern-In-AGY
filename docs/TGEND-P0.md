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

### 6. DSH 功能中心与提示词库
- 左侧导航「提示词与功能」页（原顶部功能中心）包含四个子页：**功能开关 / 提示词库 / Guide 与写作 Skill / 导入导出**。
- 15 项功能开关（12 个布尔 + 3 个下拉），按核心写作、候选项、文风与姿势、记忆与压缩、生图、界面交互分组；均为真实接线（详见 [DSH-FEATURE-CENTER.md](DSH-FEATURE-CENTER.md)）。
  - 核心写作：`storyPrompt`、`systemAppend`、`guides`、`writingSkills`、`writerCommitMode`。
  - 候选项：`autoOptions`、`candidateRegeneration`、`candidateDismissMode`（选择一项后收起 / 发送后收起）。
  - 文风与姿势：`styleReference`（含范文样本）、`posture`（正文末尾 `<posture>` 提取到 `StoryTurn.posture` 并在状态栏显示「当前姿势 / 位置」）。
  - 记忆与压缩：`storyCompaction`（仅自定义 `story-compaction` 时追加，避免默认重复占 token）。
  - 生图：`sceneImages`（与 `config.imageGeneration.enabled` 双向同步；关闭后隐藏场景图页签）。
  - 界面交互：`dialogueBubbles`（正文气泡阅读样式）、`longPressSendRegenerate`（长按发送 1 秒重 Roll 当前楼）、`statusBarMode`。
- 33 条提示词：24 条 DSH `prompts/*.md` 原文 + 9 条应用提示词（`agy-auto-options`、`agy-candidate-regeneration`、`agy-memory-summary`、`agy-posture-instruction`、`agy-plot-planner`、`agy-table-db-update`、`agy-scene-image-prompt`、`agy-guide-injection`、`agy-writing-skill-injection`）。
- 多套提示词方案：新建/复制/重命名/删除/切换；列表支持搜索、分组筛选、恢复默认、自定义标记与字数统计。
- Guide 与写作 Skill 管理：增删改、启用开关、关键词按逗号/中文逗号/换行解析；文风联想范文样本可编辑。
- 导入导出：
  - 从本机 DSH 安装目录读取 `prompts/*.md`（可用 `DSH_TAVERN_PROMPTS_DIR` 指定目录，只读不写 DSH）；
  - 支持 DSH `promptOverrides`、`systemPrompts`、`candidateDismissMode`、`candidateAutoGenerate`、`systemAppendEnabled`、`backgroundTasks`（posture/styleReference）等设置对象；
  - 支持 `{ prompts: {...} }`、纯提示词映射、本插件导出包、部分 `guides/writingSkills/features`；
  - 合并导入/覆盖导入；导出完整 JSON（可复制或下载）。
- 写入上下文的关键提示词：`story`、`system-append`、`style-reference-*`、`agy-guide-injection`、`agy-writing-skill-injection`、`agy-posture-instruction`、`agy-memory-summary`、`story-compaction`（自定义时）、`agy-auto-options`、`agy-candidate-regeneration`、`agy-plot-planner`（自定义时追加）、`agy-table-db-update`（自定义时追加）。
- 未接入当前管线的 DSH 提示词（角色卡工作台/剧本/精修/气泡/电话/骰子等）仍完整保存在提示词库中，可编辑、导入、导出，供兼容预设或后续模块使用。
- 提示词接线细节、支持格式与边界见 [DSH-FEATURE-CENTER.md](DSH-FEATURE-CENTER.md)。

### 7. DSH 风格 Studio 操作层
- 新增 `src/ui/StudioRail.tsx`、`src/ui/CommandPalette.tsx`、`src/ui/studio.css`，`src/ui/App.tsx` 改为「顶部上下文栏 + 左侧分组导航 + 内容区」的 Studio 布局；旧顶部 7 个页签已移除，统一改由左侧导航进入。
- 左侧导航四组：
  - 游玩：剧情（显示楼层数）
  - 资料：角色卡、世界书、预设、玩家
  - 智能：记忆与规划（启用时圆点）、提示词与功能（Guide/Skill 数量角标）
  - 系统：设置（原状态与设置）
- 顶栏：当前角色头像/名称、玩家名与当前楼数、RP 运行状态、当前存档标签（点击打开分支树）、运行/候选状态；右侧「命令 Ctrl K」、状态栏开关、刷新、暂停/启用。点击角色区跳转角色卡页。
- 命令面板（`Ctrl/Cmd + K`）：支持模糊/多关键词过滤（分组：前往 / 游玩操作 / 存档 / 视图 / 系统），键盘上下选择、Enter 执行、Esc 关闭、鼠标悬停/点击；包含 8 个页面跳转、重新生成候选项、重 Roll 最新楼、新建空白存档、打开分支树、收起/展开状态栏、同步数据、暂停/启用。
- 右侧状态栏：`inspectorVisible` 状态持久化到 `localStorage['tavern.studio.inspectorVisible']`；宽屏默认展开，窄屏（`container ≤ 820px`）作为右侧浮层覆盖正文；顶栏「状态栏」按钮与状态栏标题栏「×」都能收起，顶栏按钮可恢复（`statusBarMode !== 'sidebar'` 时隐藏）。
- 开场引导：无激活角色卡时显示「开场之前」三步引导（选角色卡 / 挑预设 / 写下第一句）及导入角色卡、浏览预设、打开命令面板入口。
- 视觉：沿用暖墨色；新增 `--studio-*` 变量；UI chrome（顶栏、侧栏、命令面板、按钮、状态行）使用现代无衬线字体，正文与候选文案保持衬线；新增 focus-visible、reduced-motion、滚动条与候选/输入区细化样式。
- 响应式：容器宽度 ≤900px 时侧栏收为 50px 图标栏、隐藏顶栏中间状态；≤820px 状态栏改浮层；≤720px 导航条移至顶部横向滚动、顶栏按钮仅留图标；≤640px 开场步骤单列；≤520px 隐藏步骤描述与命令面板按全宽展示。
- 说明：这是「路线 C」的 Studio 操作层/UI 第一阶段，复用现有 TavernInAGY 引擎；MCP App 只控制侧栏 iframe 内部，不替换 Antigravity 主聊天区（与 DSH Tavern 的整页宿主接管不同）。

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
- `dshTavernCompat`: DSH 功能中心配置（`enabled`、`features`、`promptSets`、`activePromptSetId`、`guides`、`writingSkills`、`styleReferenceSample`、`importedFrom`、`updatedAt`）；通常由「功能中心」页签维护，保存时会同步 `autoOptionsInReply` / `imageGeneration.enabled` / `statusBarMode` / `writerCommitMode`。

旧 `config.json` 无需手动迁移，未填字段按默认值处理。

## 验证

- `npx tsc --noEmit -p tsconfig.json`：通过
- `npm test`：51 个测试文件、488 个测试通过，1 个 opt-in live 测试跳过（共 489；新增 `tests/story-history.test.ts` 19 项）
- `npm run build`：通过（单文件 UI 约 1.94 MB）
- 实际本机 ComfyUI live 测试：用 DSH 的 Anima workflow 成功生成并落盘（`tests/scene-image.test.ts` 里有 `TAVERN_COMFY_LIVE=1` 的跳过测试）
- MCP 实测：`story_app_fork_slot` → 切回 → `story_app_delete_branch_slot` 清理通过；`story_app_generate_scene_image` / `list` / `get` / `delete` 通过
- CDP 实机验证：右侧状态面板、场景图页（含生成图）、分支树面板、候选面板重新生成按钮、楼层分支按钮均正常渲染
- DSH 功能中心 CDP 实机验证：功能中心页签与四个子页渲染正常；通过界面编辑 `story` 提示词并保存 → 写入 `dshTavernCompat.promptSets[0].prompts.story`，恢复默认后覆盖清除；通过界面 `合并导入` JSON 提示词 → 写入生效并显示统计，`覆盖导入` `{}` → 恢复默认；开关「对话气泡」→ 保存 → `config.imageGeneration` / `dshTavernCompat` 同步且 `.play-layout.dialogue-bubbles-on` 生效，再次关闭保存恢复
- Studio UI CDP 实机验证（重启 Antigravity 后）：旧 `.tabs` 为 0、左侧 8 个分组导航项、顶栏/命令面板/正文/候选/输入区/状态栏全部渲染；点击 `.studio-command-trigger` 打开面板并点击「提示词与功能」→ 导航切换、`DSH 功能中心` 四个子页正常且占满内容区（`play-layout.is-standby` 隐藏不占位）；回「剧情」→ 98 楼与状态栏恢复；顶栏「状态栏」按钮与侧栏「×」收起/恢复通过；`Ctrl+K` 打开、`Esc` 关闭命令面板通过；命令面板输入「存档」过滤出设置/新建空白存档/打开分支树/暂停并执行「打开分支树」通过；520px 窄宽度下左侧栏变横向导航条、状态栏改浮层；实机截图检查主界面、功能中心与命令面板视觉

## 已知边界

- Studio 操作层只覆盖 MCP App 侧栏内部：顶栏、左侧导航、命令面板、正文/候选/输入区与右侧状态栏；Antigravity 宿主的主聊天区、窗口标题栏和全局主题仍由宿主控制，和 DSH Tavern 的整页 UI 接管不同。
- 场景图目前按楼层手动/重新生成触发；没有实现自动每轮生图，也没有角色立绘差分图库。
- 分支树按存档 slot 管理（`default` 为根，分支是新 slot）；不支持在同一 slot 内以树形 UI 任意删除中间节点。
- 手动重新生成候选项依赖 Antigravity 主对话执行 `/rp options`，会消耗一次主模型请求；若主 agent 未按要求调用工具，它会超时并在状态栏提示稍后刷新。
- 后台 posture/ledger 任务尚未移植：姿势状态由写作模型在正文末尾输出 `<posture>` 后由本地钩子提取（前台结算）；DSH 的剧情账本后台任务、角色设计、世界书筛查后台任务、DSH 完整“本局设置”页签仍属后续阶段。
- DSH 的模型槽位选择、剧本模式、精修 Agent、角色卡工作台 Agent、电话/气泡解析器、TTS/舞台/音效、立绘资产库与模型供应商设置依赖 DSH 宿主，目前只保留对应提示词（可编辑/导入导出）与已有近似能力，不是完整运行时移植。
- DSH 候选行动只在最近约 30 个任务内可恢复；更早楼层没有数据时无法凭空补回。
- 提示词库中未接入当前管线的 DSH 提示词仍然可以编辑与导入导出，但修改后不会自动影响当前正文/候选/生图流程（详见 [DSH-FEATURE-CENTER.md](DSH-FEATURE-CENTER.md)）。
- 多剧情目前支持跨角色统一管理和切换，同一时刻只有一条剧情处于激活/可发送状态；尚未实现多条剧情后台并发生成。

### 10. 跨角色游玩历史与多剧情管理

- 左栏新增「游玩历史」页（`StudioTab` 增加 `stories`，位于「剧情」之后），按角色卡分组显示全部角色的剧情存档；支持搜索（角色名/标题/摘要）、折叠、刷新、组内 `+ 新剧情`、当前剧情标记、重命名与删除（均有确认/输入弹窗）。
- 页面顶部主按钮「选择人物卡 · 新开游玩」打开 `StoryPickerModal`：以角色卡网格展示全部卡（带头像的卡显示真实图片，无头像/加载失败回退首字渐变占位）、已有剧情数量徽标、搜索、管理角色卡入口；点选角色即调用新剧情接口并进入剧情页。
- 底层新增（不增加顶层 MCP 工具，仍为 8 个）：
  - `story_app_story_index`：按需汇总所有角色卡与全部 chat slot 的标题、预览、轮数、开始/更新时间与当前标记（`StoryHistoryIndex`）。
  - `story_app_open_story`：原子切换 active card + active slot，并同步会话状态；任意角色/剧情一键打开。
  - `story_app_create_story`：为指定角色卡（未传则当前卡）新建独立剧情并激活。
  - `story_app_rename_story`：按 `storyKey` 保存/清除自定义标题（`TavernConfig.storyTitles`，不改文件名）。
  - `story_app_delete_story`：删除任意角色的剧情存档并清理 JSONL/分支元数据/聊天分析/表格状态/按剧情 scoped variables，删除当前剧情时回退该卡 `default` 并同步会话；原 `story_app_delete_chat_slot` 复用同一清理 helper。
- 核心文件：`src/core/story-history.ts`（索引与预览）、`src/core/types.ts`（`StoryHistory*` 类型、`storyTitles`）、`src/agy/story-history-actions.ts`（open/create/rename/delete 纯逻辑）、`src/agy/mcp-server.ts`（5 个 app-only action）；UI：`src/ui/StoryHistoryPanel.tsx`、`src/ui/StoryPickerModal.tsx`、`src/ui/story-history-shared.tsx`（头像加载 hook 复用 `CardAvatarCache`/`batchCardAvatars`、弹窗焦点行为与图标）、`src/ui/story-history.css`、`src/ui/StudioRail.tsx`、`src/ui/App.tsx`。
- 交互边界：`pendingSend`（正文生成中）或已有操作执行时，历史页禁止切换/新建/重命名/删除，避免正文落错存档；角色卡本身没有内嵌头像时显示首字渐变占位（当前本地 18 张 JSON 卡即如此），导入带 PNG 封面的角色卡后可显示图片。
- 测试：新增 `tests/story-history.test.ts` 19 项，覆盖索引/空位过滤/排序/预览/自定义标题/open/create/rename/delete 清理与 stale active slot；TDD 中先 Red 再 Green。全量 `npm test -- --reporter=dot`：**51 files passed，488 passed | 1 skipped (489)**；`npx tsc --noEmit -p tsconfig.json` 通过；`npm run build` 通过（UI 1,937.93 kB）。
- 安装后 CDP 实机验证：重启并重开插件，左栏显示「游玩历史」；页面列出 18 位角色与剧情（原 98 轮存档摘要/轮数/当前标记正确）；通过「选择人物卡 · 新开游玩」点选「三浦冬子」→ 新建并进入 0 轮剧情，左栏徽标变 2；历史页对该新剧情重命名成功，点击原 98 轮剧情成功切回原卡原存档；删除测试剧情（确认弹窗）后回到 1 段剧情，文案与配置恢复；搜索过滤/无结果提示、重命名弹窗、删除确认弹窗均通过。测试创建的临时剧情已删除，原激活剧情仍为 98 轮存档。
- 不做项：多条剧情并发生成（需另做独立剧情运行时/后台任务调度，当前按“单激活剧情 + 多存档随时切换”交付）。
