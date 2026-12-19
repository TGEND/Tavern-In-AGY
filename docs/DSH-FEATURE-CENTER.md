# DSH 功能中心与提示词库

TavernInAGY 的「功能中心」页签（右侧酒馆面板顶部）把 DSH Tavern 的游玩功能开关、提示词库、Guide、写作 Skill 与导入导出集中到一个可操作界面。本机 DSH 安装目录不会被修改。

## 界面入口

打开 Antigravity 右侧 TavernInAGY 侧栏 → 左侧导航 **提示词与功能**（原「功能中心」）。面板有四个子页签：

| 子页签 | 内容 |
| --- | --- |
| 功能开关 | 按「核心写作 / 候选项 / 文风与姿势 / 记忆与压缩 / 生图 / 界面交互」分组的 15 项功能。布尔项是开关，下拉项是模式选择；顶部有总开关、保存修改、恢复默认与概览计数。 |
| 提示词库 | 33 条提示词（24 条 DSH 默认提示词 + 9 条 TavernInAGY 应用提示词）。支持多套提示词方案（新建/复制/重命名/删除/切换）、搜索、按分组筛选、单独恢复默认、字符计数与「已自定义」标记。 |
| Guide 与写作 Skill | 本局 Guide 增删改与启用；写作 Skill 的名称/描述/触发关键词/正文管理；文风联想范文样本。 |
| 导入导出 | 从本机 DSH 安装读取 `prompts/*.md`；粘贴 JSON 或选择文件后合并/覆盖导入；导出完整 JSON（复制/下载）。 |

所有修改先进入面板草稿，点击顶部 **保存修改** 后调用后端 `story_app_save_dsh_compat` 生效；保存/导入前面板会调用 `normalizeDshTavernCompat` 清洗。导入 JSON 会立即应用并刷新草稿。

## 15 项功能

| 分组 | 功能 id | 默认 | 作用 / 接线 |
| --- | --- | --- | --- |
| 核心写作 | `storyPrompt` | 开 | 将 `story` 核心提示词置于写作系统消息最前（在 `system-append` 与 prompt padding 之后）。 |
| 核心写作 | `systemAppend` | 开 | 将 `system-append` 置于系统消息最前；默认空文本。 |
| 核心写作 | `guides` | 开 | 将已启用的本局 Guide 注入写作上下文与候选项重新生成提示词。 |
| 核心写作 | `writingSkills` | 开 | 按关键词匹配（无关键词则全部匹配，最多 12 条）并注入写作 Skill。 |
| 核心写作 | `writerCommitMode` | `plain_text_stop_hook` | 与 `config.writerCommitMode` 同步；纯文本直出 + Stop 钩子或 `story_commit_turn` 工具提交。 |
| 候选项 | `autoOptions` | 开 | 与 `config.autoOptionsInReply` 同步；按 `agy-auto-options` 输出 `<wave_options>`。 |
| 候选项 | `candidateRegeneration` | 开 | 控制候选面板「↻ 重新生成」按钮与 `/rp options` 命令；关闭后提示「候选项重新生成已关闭」。 |
| 候选项 | `candidateDismissMode` | `after-send` | `after-fill` 选择一项后自动收起候选面板；`after-send` 可多选，发送后才收起。 |
| 文风与姿势 | `styleReference` | 开 | 注入文风联想选段要求、正文补充与文风参考样本。 |
| 文风与姿势 | `posture` | 开 | 注入 `agy-posture-instruction`，要求正文末尾输出 `<posture>...</posture>`；本地钩子提取并从正文移除，保存到 `StoryTurn.posture`，右侧状态栏显示「当前姿势 / 位置」。 |
| 记忆与压缩 | `storyCompaction` | 开 | 只有在提示词库自定义了 `story-compaction` 时，才把自定义内容作为额外压缩指引注入（避免默认重复占 token）。 |
| 生图 | `sceneImages` | 开 | 与 `config.imageGeneration.enabled` 同步；关闭后隐藏侧栏场景图页签。 |
| 界面交互 | `dialogueBubbles` | 关 | 给正文段落添加气泡阅读样式（只改显示，不改变模型输出格式）。 |
| 界面交互 | `longPressSendRegenerate` | 关 | 长按发送键 1 秒触发重新生成/重 Roll 当前楼。 |
| 界面交互 | `statusBarMode` | `sidebar` | 与 `config.statusBarMode` 同步：侧边栏 / 仅最新楼 / 全部 / 隐藏。 |

保存 `story_app_save_dsh_compat` 时会同步这些旧字段：`autoOptionsInReply`、`imageGeneration.enabled`、`statusBarMode`、`writerCommitMode`。通过旧设置页或 `story_app_update_config` 改动同名旧字段时，也会反向写回 `dshTavernCompat.features`，避免两处状态漂移。

## 提示词库

### DSH 默认提示词（24 条）

直接取自 DSH Tavern 安装目录的 `prompts/*.md`（trim 后原文一致）：

- 核心提示词：`system-append`、`story`、`script-story`、`polish`、`polish-guidance`、`dice`
- 文风与姿势：`style-reference-recall`、`style-reference`、`posture-settlement`
- 候选项：`candidate-story`、`candidate-script`
- 压缩与记忆：`story-compaction`
- 角色卡与扩展：`card-workspace`、`card-reference`、`card-task-edit`、`card-task-extract`、`card-task-script`、`card-task-worldbook`、`card-task-preset`、`card-task-debug-play`、`card-task-gentle`
- 界面与格式：`bubble-format`、`bubble-voice-format`、`phone-call`

### TavernInAGY 应用提示词（9 条）

| id | 用途 | 是否参与当前管线 |
| --- | --- | --- |
| `agy-auto-options` | 正文末尾 `<wave_options>` 候选行动输出 | 是（`autoOptions`） |
| `agy-candidate-regeneration` | `/rp options` 重新生成候选项；支持 `{{turnId}}`、`{{guidance}}` | 是（提交工具固定为 `story_replace_options`） |
| `agy-memory-summary` | `<memory_summary>` 剧情小总结，支持 `{{length}}` | 是（覆盖默认 memory 契约） |
| `agy-posture-instruction` | 正文末尾 `<posture>` 输出要求 | 是（`posture`） |
| `agy-plot-planner` | QRF 剧情规划补充指引 | 是（自定义时追加到剧情规划 prompt 末尾） |
| `agy-table-db-update` | 结构化记忆库填表补充指引 | 是（自定义时追加到填表 prompt 末尾） |
| `agy-scene-image-prompt` | 场景生图提示词模板 | 可编辑/导入导出；当前生图直接取正文文本，不调用额外 LLM |
| `agy-guide-injection` | Guide 注入模板，使用 `{{guides}}` | 是（`guides`） |
| `agy-writing-skill-injection` | 写作 Skill 注入模板，使用 `{{skills}}` | 是（`writingSkills`） |

DSH 提示词中，`script-story`、`polish`、`polish-guidance`、`posture-settlement`、`candidate-script`、`card-*`、`bubble-*`、`phone-call`、`dice` 目前作为可编辑、可导入导出的兼容提示词保存；对应 DSH 独立模块（角色卡工作台 Agent、剧本模式、精修 Agent、电话/气泡解析器）未在本插件内运行。`candidate-story` 在自定义后会追加到候选项重新生成提示词；`style-reference-*` 在文风联想开启时注入；`story-compaction` 在自定义后注入。

## 导入 JSON 支持格式

1. DSH 设置导出对象：

```json
{
  "promptOverrides": { "story": "我的正文核心提示词" },
  "systemPrompts": [{ "name": "candidate-story", "text": "我的候选项偏好" }],
  "candidateDismissMode": "after-fill",
  "candidateAutoGenerate": true,
  "systemAppendEnabled": true,
  "backgroundTasks": { "posture": true, "styleReference": true }
}
```

2. 提示词映射：

```json
{ "prompts": { "story": "……", "agy-auto-options": "……" } }
```

3. 本插件导出包（`format: "tavern-in-agy-dsh-compat"`）→ 完整恢复功能开关、提示词方案、Guide、写作 Skill 与文风样本。

4. 仅 `{ "guides": [...], "writingSkills": [...], "features": {...} }` 的部分导入。

- 合并导入（默认）：在当前配置上合并；同名提示词覆盖；提示词方案按 id 合并/追加。
- 覆盖导入：从默认配置开始，仅保留导入内容（空 `{}` 等价于重置为默认并立即保存）。
- 未识别的提示词 id 会在导入结果中列出，不会写入配置。
- 从本机 DSH 安装导入只读取 `prompts/*.md`，可用环境变量 `DSH_TAVERN_PROMPTS_DIR` 指定目录；不会写入 DSH 安装目录。

## 数据与安全

- 配置保存在 TavernInAGY 数据目录的 `config.json` → `dshTavernCompat`。
- 提示词单条最长 100000 字符；Guide 每条 4000 字符、最多 30 条；Skill 每条 8000 字符、最多 12 条；范文样本 20000 字符。
- 写入模型上下文前仍会经过敏感词注音过滤与长度截断；配置不包含任何密钥。
- Guide/Skill 注入只是文本上下文，不会执行任何脚本或工具。

## 相关源码

- 目录/默认提示词与功能注册表：`src/core/dsh-feature-catalog.ts`
- 规范化、提示词解析、导入导出解析：`src/core/dsh-feature-center.ts`
- 功能中心界面：`src/ui/FeatureCenterPanel.tsx`、`src/ui/feature-center.css`
- 后端动作与旧设置同步：`src/agy/mcp-server.ts`、`src/agy/dsh-compat-actions.ts`
- 写作/候选项/姿势接线：`src/core/prompt-assembler.ts`、`src/agy/hook-session-start.ts`、`src/agy/candidate-regeneration.ts`、`src/agy/commit-turn.ts`
- 表数据库/规划器提示词追加：`src/agy/table-db-runner.ts`、`src/core/table-db-engine.ts`
