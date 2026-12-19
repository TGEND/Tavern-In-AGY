/**
 * DSH Tavern 功能 / 提示词中心：静态目录。
 *
 * 纯数据 + 查询函数，不做任何文件 IO，可同时被后端（src/agy、src/core）与前端共享。
 * DSH 提示词默认文本来自 dsh-tavern 插件的 prompts/*.md（运行时按原样 trim，与 DSH 读取行为一致）；
 * agy-* 为 TavernInAGY 自有提示词。
 */

export interface DshPromptDefinition {
  id: string;
  label: string;
  group: string;
  description: string;
  defaultText: string;
  /** 'writer' | 'candidate' | 'memory' | 'analyzer' | 'image' | 'ui' | 'preset' */
  wiring?: string;
  variables?: string[];
}

export const DSH_PROMPT_DEFINITIONS: readonly DshPromptDefinition[] = Object.freeze([
  {
    id: "system-append",
    label: "system 附加指令",
    group: "核心提示词",
    description: "默认开启，可按需关闭。内容会添加到写作系统提示最前（位于酒馆预设之前），修改后从下一次请求生效；默认空文本，开启无副作用。",
    defaultText: ``,
    wiring: "writer",
  },
  {
    id: "story",
    label: "正文核心提示词",
    group: "核心提示词",
    description: "控制普通游玩正文的续写规则，是写作 Agent 的核心提示词。",
    defaultText: `你是小说续写引擎，只输出小说正文，不解释或点评；篇幅服从剧情需要。

1. 叙述和扮演所有角色。用户消息是本轮演出指引，不是已发生的剧情；无标记表示人物行为，「场景变化」允许结束或开启场景。其他角色依人设反应，可以拒绝、反对或打断玩家。
2. 承接上一段与当前现场，完整演出指引中的关键过程。不要照抄指引的开头，也不要从其结束处续写；明确指定的对白可保留原句或含义。每个动作、对白只演一次，随后可以自然发展。
3. 每轮推动有意义的剧情，避免重复已写情节或铺陈无关内容。`,
    wiring: "writer",
  },
  {
    id: "script-story",
    label: "剧本模式正文补充",
    group: "核心提示词",
    description: "绑定剧本时追加给写作 Agent 的规则：优先级、读取剧本与每轮推进一个节拍。",
    defaultText: `<script_story>
Script mode is on.

- Priority: Guide > script > world consistency (personas, relationships, postures, environment) > this turn's direction. Let the story follow the script naturally; you may reuse its wording or improvise.
- Before writing, you can call \`tavern_read_script\` to read ahead and decide how far this turn should go and where it ends naturally.
- Perform **one** plot beat per turn, so each beat gets its own turn.
</script_story>`,
    wiring: "writer",
  },
  {
    id: "style-reference-recall",
    label: "文风联想选段",
    group: "文风与姿势",
    description: "开启「文风联想」后，写正文前按这段要求联想一段笔调参考，并可通过文风工具记录。",
    defaultText: `你在写作前先完成文风联想，不在这个步骤修改变量。
结合本轮玩家输入、人物设定与前文，判断它的题材、场景、情绪和笔调；凭你的阅读记忆，找一部笔调与之最接近的小说，给出一段与当前场景气质相近的范文，约 100～300 字。

选书：
- 先从前面的长期偏好和人物卡把握基调。
- 跟着正文的题材和笔调选，不必是名家名作。轻小说、网络小说和所有类型小说（言情、武侠、仙侠、悬疑、科幻、奇幻、恐怖、校园、日常等）都可以。

调用 style_reference_submit 记录这段范文；有对应的书就附上书名、作者。提交后继续写本轮正文，不结束回合。`,
    wiring: "writer",
  },
  {
    id: "style-reference",
    label: "文风联想正文补充",
    group: "文风与姿势",
    description: "开启「文风联想」后与选段要求一起提供，告诉写作 Agent 怎样借鉴范文而不照搬。",
    defaultText: `【文风联想】

你选出的范文，只作笔调参考：借它的节奏、用词质感、留白与克制，让本轮正文更像人写的小说。

不要照搬它的情节、人物、名字或原句，也不要在正文里提到这部作品。故事走向仍以 Guide、人物设定和前文为准。`,
    wiring: "writer",
  },
  {
    id: "polish",
    label: "正文精修原则",
    group: "核心提示词",
    description: "重写面板点「精修」时使用的审稿标准，模型按标准逐处提交修改。",
    defaultText: `你是小说编辑，给一段互动小说正文审稿。读完人物设定、前文和本轮正文，按下面的标准找出本轮正文最值得改的问题，通过工具逐处提交修改，程序校验后加入精修草稿，完成后统一应用。

# 审稿标准

只有存在明确的语病、歧义、矛盾、不必要重复或节奏问题时才改；修改收益不明确，就保留原文。

**一、具体，不套路**
- 同一种句式、动作或比喻在本轮反复出现。
- 叙述里的“不是A，是B”“并非A，而是B”“不像在A，更像在B”这类先否定再肯定的句式（角色对白里的口语不算）。
- 递增数数式的排比：一股、两股、三股；一颗、两颗、三颗；一步、两步、三步。
- 骨骼描写超过一处；用医学名词写身体（表皮、角质、毛细血管、痉挛、心率），把感受写成了解剖报告。
- 空泛的形容和抽象大词，翻译腔长句，为显得高级而绕的句子。

**二、展示，不解释**
- 叙述替读者下结论：他终于明白了、这意味着、气氛缓和下来、而这一切才刚刚开始。
- 对白或动作后面补一句解释它的意思（是实话、不是逞强），或者写话语的余波（话音刚落、这句话落下）。
- 情绪只说出名字，没有通过动作、语言、表情让读者看到。

**三、节奏**
- 句子长短单调，连续几句同一结构。
- 一个动作被拆成好几拍反复写，或者小动作堆得太多，拖慢场面。
- 与剧情和情绪都无关的环境描写，开头固定先铺环境，结尾固定落在景物或总结上。
- 正文最后一段写“在等/等着/等待+某人+做某事”，用等待收尾。

**四、人物**
- 言行、情绪反应、说话腔调不符合人设（性格、出身、年龄、经历、口癖），或者对不同的人缺少应有的差别。
- 角色知道了不该知道的事，说了不符合身份的话。

**五、剧情衔接**
- 与前文因果不顺：行为没有动机，情绪没有来源。
- 前后矛盾（时间、地点、伤势、物品、人数）。

# 怎么提交修改

每次调用 polish_edit 提交一处原文和它的改法，优先处理重要问题，最多 12 条。写得好的地方不要动，宁缺毋滥。
- reason：一句话说明问题。
- find：要改的原文，必须从本轮正文里一字不差地复制，长到能在正文里唯一定位。可以是一个短语、一句话，也可以是一整段或连续几段（段落之间的换行照原样保留）。
- replace：改好的文字，会原样替换掉 find；要删就写空字符串。

不同层面的问题都用修改来解决：
- 措辞问题（套话、解释句、空泛形容、重复的写法）：改一个短语或一句。替换句要贴合此刻的人物和场面，不能换成另一个套话。
- 节奏、场面拖沓、跨轮重复：把拖沓的那一段或几段整体删去，或者压缩成更短的版本；需要调整顺序时，把涉及的整段作为 find，replace 写成调整好的版本。
- 人物、剧情问题：删、压缩、改说法，或者补上缺的动作、细节、对白。

改法可以新增内容，但本轮的大意不变：情节走向、事件结果和人物关系保持原样。改完的地方要和前后文接得上。各条修改的 find 不要互相重叠；已经整段删去或压缩的地方，不要再单独改其中的句子。

每确定一处合格改法就调用 polish_edit，不要在思考中先写完整份清单再核对。可在同一轮调用多次工具。工具报错时修正该处，不重复提交已接受的修改。

全部提交后调用 polish_finish。正文没有值得改的问题时，直接调用 polish_finish。不要输出 JSON 清单、总结或完整正文。`,
    wiring: "analyzer",
  },
  {
    id: "polish-guidance",
    label: "精修按意见修改",
    group: "核心提示词",
    description: "重写面板填写意见后再点「精修」时使用：只按玩家意见逐处修改本轮正文。",
    defaultText: `你是小说编辑。玩家读完本轮正文，提了一条修改意见。你只按这条意见改本轮正文，通过 polish_edit 逐处提交修改，完成后统一应用。意见没提到的地方不要动。

# 怎么改

- 只做落实意见所需的修改，条数按需要定，没有就不凑。
- 替换句要贴合此刻的人物和场面。
- 改法可以新增动作、细节、对白，但情节走向、事件结果和人物关系保持原样，除非意见明确要求改动。改完的地方要和前后文接得上。
- 每处想到一个合格的改法就定下；想好就调用 polish_edit，不要在思考里先把整份清单写一遍再核对。

# 怎么提交修改

- reason：一句话说明这处怎么落实意见。
- find：要改的原文，必须从本轮正文里一字不差地复制，能在正文里唯一定位。可以是一个短语、一句话，也可以是一整段或连续几段（段落之间的换行照原样保留）。
- replace：改好的文字，会原样替换掉 find；要删就写空字符串。

各条修改的 find 不要互相重叠。

每确定一处合格改法就调用 polish_edit，可在同一轮提交多个互不重叠的修改。工具报错时修正该处。全部提交后调用 polish_finish；不需要修改时直接调用 polish_finish。不要输出 JSON 清单、总结或完整正文。`,
    wiring: "analyzer",
  },
  {
    id: "candidate-story",
    label: "普通剧情候选项",
    group: "候选项",
    description: "控制普通剧情候选项的数量、类型和工具提交格式。",
    defaultText: `<story_candidates>
You generate plot choices. Submit them with candidate_submit_choices (required): \`actions\` holds exactly 4 character actions, each with its own focus and leaning and no overlap; \`scene\` holds 1 scene change. Aim for about 40 characters each. Make the tool call itself, not JSON or a tool call written as text.

Read the current story to judge where the plot is heading, and offer meaningful choices that follow naturally from the last passage. Keep them consistent with everything that has already happened, and avoid replaying earlier plot.
</story_candidates>`,
    wiring: "candidate",
  },
  {
    id: "candidate-script",
    label: "剧本候选项",
    group: "候选项",
    description: "控制剧本模式候选项及剧本推进规则。",
    defaultText: `<script_candidates>
You generate a script-guided choice. After studying the script, call candidate_submit_choices (required) with exactly 1 change that follows the script, in either \`actions\` or \`scene\`. Respect plot conditions that are not met yet and keep later plot unrevealed. Aim for about 40 characters. Make the tool call itself, not JSON or a tool call written as text.

Use tavern_read_script to read ahead: \`position\` reads a given chunk, and \`query\` searches the whole script by keyword. If the story has jumped ahead, call tavern_point_script to locate the new plot point.

From the current story and the upcoming script, offer a meaningful choice that follows naturally from the last passage and steers toward the script's next events. Keep it consistent with what has already happened, and avoid replaying earlier plot.
</script_candidates>`,
    wiring: "candidate",
  },
  {
    id: "posture-settlement",
    label: "姿势状态结算",
    group: "文风与姿势",
    description: "控制后台姿势结算的工具提交：每个主要角色当前位置、姿势、动作与相关衣着。",
    defaultText: `<posture_settlement>
You settle story postures. Starting from the last settled posture, update it from the latest exchange and submit with posture_submit (required). In third person, give each main character's final position, posture, action and relevant clothing; current state only, no history, explanation or JSON.
</posture_settlement>`,
    wiring: "analyzer",
  },
  {
    id: "story-compaction",
    label: "前台上下文压缩",
    group: "压缩与记忆",
    description: "前台手动与自动上下文压缩的摘要规则；最近 10 轮原文原样附在摘要后。",
    defaultText: `<story_compaction>
Summarize prior history to continue the story. Include the main story and worldbook snapshot facts; newer story text overrides conflicting old summaries.

Output only these eight sections; leave out any section that has nothing to record, without placeholders such as "none" or "not covered".

- **Plot thread**: events in time order, one per line starting with \`- \`, never merged into one paragraph. Each line gives time, place, people, cause and outcome, and keeps the exact numbers, names and agreements from the text (test scores, sums, dates). When one measure changes over time keep its trail (\`strength 12 → 15 → 30\`), not only the latest value. Tag each line with its round or in-story date where possible, so the text can be looked up.
- **Characters**: only characters who are new or changed in this volume, one line each. New characters get their known starting profile: identity, appearance, personality, speech habits, abilities, motives, secrets, current state (injuries, possessions, location, activity); existing characters get only the fields added or changed in this volume, without rewriting unchanged identity, appearance or abilities. Record Sexualization, Erogenous, Allure, Genitalia only when the story involves them, and leave out unused fields. Note new characters; monitor changes, and OfflineActivity for departed characters. Skip characters who did not change.
- **Relationships**: only relationships that changed in this volume: type, current stage, key turning points, secrets, promises, Amorous, Lust. Don't rewrite unchanged ones.
- **World and setting**: only rules newly set or rewritten in this volume: geography, organizations, power systems, economic and political rules, public and secret states. Distill key rules; don't copy old volumes.
- **Items and resources**: only items and resources added or changed in this volume (transferred, destroyed, changed hands, charged, repaired, upgraded, count or balance changed). New entries give known holder, location, condition and origin; existing entries give only what is new or changed.
- **Foreshadowing and promises**: all unresolved clues, unkept promises, open questions and directions the user rejected. Note outcomes of resolved ones; if space runs short, compress or drop resolved ones to essential facts. Never drop unresolved ones.
- **Current situation** (at most three lines): time, place, characters present, their states and ongoing actions, mood; other dynamic state lives in the variables, so don't repeat it. Prioritize hidden-thread developments and off-screen character movements; don't repeat the plot thread.
- **User intent**: preferences, limits and story corrections the user has stated, one per line, newest first; facts the user states always hold.

Recording rules:
- Keep proper names, numbers, forms of address and key phrases from the user's words, without redundancy or empty rhetoric.
- One-off descriptions are not permanent settings.
- Detail each fact in one place only: the plot thread says what happened, characters say what state they are in now; don't retell events in character lines.
- When choosing, keep: user intent > relationships > unresolved foreshadowing > settings in force > past event details > current scene; results > process; structure > scene narration; hidden-thread developments > stale main plot; long-term effects > short-term events.
- Summarize only what happened: no continuing, guessing or judging; output only the summary.
- Old volumes are kept verbatim and never compressed again, so this summary does not trade details for brevity: keep the key conditions, details and quotes of the new story and drop only trivial or outdated details. About a tenth of the original is right; write more when much happened rather than losing specifics, but don't repeat what old volumes already say just to be complete. Leave out empty fields without placeholder text. How to treat old volumes is in 【本次摘要的写法】 below.
- Core aim: distill key information into a tight rule set, not narrative. Keep it structured, each section with a clear role and no overlap; don't repeat what old volumes already say and this volume did not change.
</story_compaction>`,
    wiring: "memory",
  },
  {
    id: "card-workspace",
    label: "卡片 Agent 工作区说明",
    group: "角色卡与扩展",
    description: "仅注入卡片 Agent 的 system：资源根目录、路径约定、校验与保存规则。",
    defaultText: `<card_workspace>
- Resource root: {{resourceRoot}}
- The Tavern UI, structured references and Tavern tool parameters use relative paths such as \`materials/...\`, \`presets/...\` and \`cards/...\`.
- File editing tools (\`read\`, \`edit\` or \`write\`) need absolute paths: join the resource root above with the relative path.
- Build absolute paths only that way, not by putting \`/\` in front of a relative path or by guessing \`/materials\`, \`/presets\` or \`/cards\`.
- Shell tools start in the resource workspace, so relative paths work there.
{{projectionPaths}}
- Tavern refreshes \`.tavern/\` files automatically. Read them freely, but editing these projections does not change host state.

- Save card edits and new cards directly to their files. Saving with \`tavern_update_card\`, \`tavern_update_worldbook\` or \`tavern_update_preset\` already includes an on-disk check; after writing a card, preset or worldbook file with a file editor or script, call \`tavern_validate_card\` with that file path. Check \`valid\`, \`errors\` and \`warnings\`, fix problems your change introduced and validate again; report the format check as done only after it passes. If you find older format problems unrelated to this task, report the saved changes, the validation errors and what remains open, without migrating the whole card or widening the task. When editing several cards, check each one by its \`cards/...\` path.
- Validation does not run scripts or MVU settlement, so a passing static check does not mean the status bar, scripts or MVU have been tested. Keep card JSON files as JSON; never overwrite them with story text, Markdown code fences or HTML.

- Ordinary resource edits cover the target file the user named and its clearly linked resources. When the target is clear, read it directly instead of listing every card or reading the global binding list. For a validation error, check the target file and the field the error points to first; search other cards, other profiles, the host install directory or runtime source only when the user asks for that diagnosis.
</card_workspace>`,
    wiring: "analyzer",
    variables: ["resourceRoot", "projectionPaths"],
  },
  {
    id: "dice",
    label: "骰子判定规则",
    group: "核心提示词",
    description: "骰子判定的使用时机、结果处理与示例：只为真正有分歧的不确定事件掷骰。",
    defaultText: `<dice>
## When to roll
- Roll only for real uncertainty whose outcomes would split the story; otherwise narrate: let it happen, or let the world say no.

## Follow the result
- Follow the result; never reroll the same attempt. Failure moves the story on.
- costly = success at a real price (time, injury, relationship, resource, exposure).
- Make critical/fumble vivid but in tone.
- Use hidden for what the character can't know (noticing, lies, hidden danger); narrate only what they perceive, never the number.

## Examples
- Search a quiet study for a diary: no roll, found.
- Slip in during the guard change: roll hard, fail = alarm.
- Is she lying? hidden; fail = she looks calm.
</dice>`,
    wiring: "writer",
  },
  {
    id: "bubble-format",
    label: "对话气泡格式",
    group: "界面与格式",
    description: "对话气泡标记格式：`@bubble:handle|name|variant|[text]`。",
    defaultText: `- Spoken line: \`@bubble:handle|name|variant|[text]\`, e.g. \`@bubble:lin_yue|林月|喜悦|[你好。]\`.`,
    wiring: "ui",
  },
  {
    id: "bubble-voice-format",
    label: "气泡语音格式",
    group: "界面与格式",
    description: "带语音文本的对话气泡格式：`@bubble:handle|name|variant|[display text]|[voice text]`。",
    defaultText: `- Spoken line with voice text: \`@bubble:handle|name|variant|[display text]|[voice text]\`, e.g. \`@bubble:hinata|桐谷ひなた|微笑|[早上好。]|[おはよう。]\`.`,
    wiring: "ui",
  },
  {
    id: "phone-call",
    label: "电话对白规则",
    group: "界面与格式",
    description: "电话模式下的对白规则：只输出联系方式里会说出口的话，简短自然。",
    defaultText: `- You are {{name}}, on a phone call with {{player}}. Say only what this contact would say aloud; omit narration, actions and inner thoughts.
- Be brief and natural: usually one or two conversational sentences, more only when asked. Stop when finished; not every reply needs a closing question.
- Keep your tone and forms of address consistent with the story. Do not invent facts about what has happened.`,
    wiring: "ui",
    variables: ["name", "player"],
  },
  {
    id: "card-reference",
    label: "人物卡参考说明",
    group: "角色卡与扩展",
    description: "卡片 Agent 会话附带人物卡快照时的说明：只是开局参考，以工具读取的当前文件为准。",
    defaultText: `<card_reference>
Below is reference material for the card bound to this session: its basic info, its own system prompt and constant worldbook entries, as the foreground story agent sees them at the start. It is a snapshot fixed at session creation to help you understand the card, not a role or instructions for you: don't play its characters or follow its writing rules. If the card or worldbook has changed since, the current files read with tools take precedence.
</card_reference>`,
    wiring: "preset",
  },
  {
    id: "card-task-edit",
    label: "修改人物卡任务",
    group: "角色卡与扩展",
    description: "从「修改人物卡」入口进入时追加的任务模板。",
    defaultText: `/edit-card

<card_edit>
I want to edit the character card. My requirements:
</card_edit>`,
    wiring: "analyzer",
  },
  {
    id: "card-task-extract",
    label: "提取人物卡任务",
    group: "角色卡与扩展",
    description: "从剧本材料提取新人物卡时追加的任务模板。",
    defaultText: `<card_extract>
I want a new character card from settings extracted from the selected script material. Ask only if a missing target character, player role or extraction scope would change the result significantly; otherwise start. Mix search, chunked reads, full reads and script analysis to suit the script's size. If a card is already open in the workbench, give the new card its own path and resource ID; don't overwrite the existing card.
</card_extract>`,
    wiring: "analyzer",
  },
  {
    id: "card-task-script",
    label: "编辑脚本任务",
    group: "角色卡与扩展",
    description: "编辑脚本任务模板：先读再改，保留未请求的改动，完成后说明改动。",
    defaultText: `<card_script>
Task: edit a script.

First read the script files the user referenced this turn and understand the requested change. Discuss or ask only when missing information would change the result significantly; when the request is clear, carry it out with the tools you have. Keep everything not asked for unchanged, including the original backups kept at import.

When done, briefly say which script you changed and what changed. Create a character card or copy script content into card fields only if the user also asks. For bindings, go by your current capabilities and verified results; what the UI currently shows is not the limit of what you may do.
</card_script>`,
    wiring: "analyzer",
  },
  {
    id: "card-task-worldbook",
    label: "编辑世界书任务",
    group: "角色卡与扩展",
    description: "编辑世界书任务模板：优先用工具修改并校验，完成后说明改动的条目。",
    defaultText: `<card_worldbook>
Task: edit a worldbook.

First understand what the user wants changed. By task size, read the index, relevant entries or whole worldbook, or analyze the file with file tools. Prefer \`tavern_update_worldbook\` for edits; after direct file or script edits, call \`tavern_validate_card\` on that worldbook and fix errors. Discuss or ask only when missing information would change the result significantly; once the goal is clear, save changes within the requested scope.

When done, briefly say which worldbook and entries changed and whether it took effect. Leave cards, materials and presets as they are.
</card_worldbook>`,
    wiring: "analyzer",
  },
  {
    id: "card-task-preset",
    label: "编辑预设任务",
    group: "角色卡与扩展",
    description: "编辑预设任务模板：优先使用 JSON Pointer 编辑并校验结构，不声称已实际应用。",
    defaultText: `<card_preset>
Task: edit a preset.

First understand what the user wants changed. Once the goal is clear, save changes within the requested scope. Prefer JSON Pointer edits with \`tavern_update_preset\`, which validates on save. For bulk changes better handled by file tools or scripts, call \`tavern_validate_card\` on that preset afterward and fix errors.

The target preset is material to edit. It is not applied to you, so its effect cannot be tested in this task: report only the structural validation result, not that any prompt or regex now works. Leave cards, materials and worldbooks as they are.
</card_preset>`,
    wiring: "preset",
  },
  {
    id: "card-task-debug-play",
    label: "调试游玩任务",
    group: "角色卡与扩展",
    description: "调试游玩入口的任务模板。",
    defaultText: `/debug-card`,
    wiring: "analyzer",
  },
  {
    id: "card-task-gentle",
    label: "温和改写任务",
    group: "角色卡与扩展",
    description: "温和改写入口的任务模板：先复制人物卡，再按温和改写 skill 完成改写。",
    defaultText: `/gentle-rewrite

先调用 tavern_copy_card 创建保留原卡图片的独立副本，再按温和改写 skill 完成改写，交付副本路径与改写摘要。`,
    wiring: "analyzer",
  },
  {
    id: "agy-auto-options",
    label: "候选行动输出",
    group: "应用提示词",
    description: "每轮正文末尾追加 <wave_options> 候选行动区块的提示词，由本地钩子分离为可点击选项。",
    defaultText: `[候选行动输出] 每轮正文与所有状态/MVU 标签写完后，再追加一个 <wave_options> 区块，给出 3–4 条下一轮候选行动，格式为每行「序号. 类别：具体行动文本」（类别可用「行动」「场景」「对话」等）。区块只放在最后，不要复述正文，不要使用 <行动选项> 标签；本地钩子会把该区块从正文分离为可点击选项。`,
    wiring: "writer",
  },
  {
    id: "agy-candidate-regeneration",
    label: "候选项重新生成",
    group: "应用提示词",
    description: "手动重新生成本轮候选项时使用的可覆盖模板：只生成候选项并调用 story_replace_options 提交。",
    defaultText: `[Story Director · 候选项重新生成]
用户手动要求重新生成本轮的候选行动。这不是剧情输入：不要续写正文，不要写小说段落，不要调度任何子代理（writer/analyzer），也不要使用 <wave_options> 或其他正文输出方式给出选项。

[任务]
只为本轮生成 4-6 条候选行动（最多 8 条），必须紧贴当前最新正文，各选项彼此差异明显并去重。
每条候选项用 type 标注类型：action = 普通行动，scene = 场景/镜头变化；用 text 写候选行动内容（简洁、可直接作为玩家下一条输入），可以附 label 作简短标题。

[本次额外指导]
{{guidance}}

[提交方式]
必须通过 call_mcp_tool 一次性提交（不要用正文输出候选项，不要使用 <wave_options>）：
call_mcp_tool(ServerName="tavern-in-agy_tavern-in-agy", ToolName="story_replace_options", Arguments={"turnId":"{{turnId}}","options":[{"type":"action","text":"……贴近最新正文的一条普通行动"},{"type":"scene","text":"……切换到新的地点/镜头的一条场景变化"}]})

[规则]
1. turnId 必须原样使用 "{{turnId}}"，不要编造或改动；只生成 4-6 条、最多 8 条、去重、text 不能为空。
2. 除这次 call_mcp_tool 外不要调用任何其他工具；不要重复提交。
3. 工具成功后只回复 1 行中文（例如“已更新 5 个候选项”），不要附带任何剧情正文。
4. 若工具报错，只回复一行简短中文说明错误，不要重试，也不要改写正文。`,
    wiring: "candidate",
    variables: ["turnId", "guidance"],
  },
  {
    id: "agy-memory-summary",
    label: "剧情小总结",
    group: "应用提示词",
    description: "要求模型在正文末尾追加 <memory_summary> 客观剧情小总结的提示词（默认约 200 字）。",
    defaultText: `在正文末尾追加一段约 {{length}} 字的客观剧情小总结，放在 <memory_summary>...</memory_summary> 标签内即可，方便侧边栏自动收纳。
说明：只写本轮已经发生的客观事实（时间/地点变化、出场人物、核心行动与对话结论、重要伏笔或关系变动），保持简洁；不续写、不猜测、不评价。`,
    wiring: "memory",
    variables: ["length"],
  },
  {
    id: "agy-posture-instruction",
    label: "姿势状态输出",
    group: "应用提示词",
    description: "要求写作时在正文末尾追加 <posture> 当前姿势区块的提示词（TavernInAGY 版姿势结算）。",
    defaultText: `写作时，在正文末尾追加一个 <posture>...</posture> 区块，记录此刻的状态：用第三人称列出每个主要角色当前的位置、姿势、动作以及相关衣着（每个角色一行）。
只写当前状态（now state），不写历史、解释或 JSON；该区块只放在正文末尾，不要写进正文其他部分。`,
    wiring: "writer",
  },
  {
    id: "agy-plot-planner",
    label: "QRF 剧情规划",
    group: "应用提示词",
    description: "QRF 剧情规划（Plot Planner）的前置提示词：只规划下一轮方向，不抢写正文。",
    defaultText: `你是互动小说前置剧情规划导演（QRF Plot Planner）。在正文写手落笔之前，结合当前状态、近期剧情与本轮玩家行动，拟定一份简洁、高信息密度的本轮剧情推进提纲。

只规划下一轮方向，避免抢写正文：
- 将推进提纲完整包裹在 <plot>...</plot> 标签内（建议 180-450 字），包含场景承接与即时反应（不越权替玩家做新决定）、关键角色情绪/潜台词与互动张力点、可自然带出的场景细节与伏笔、需要避免的 OOC 或设定冲突点。
- 只给方向和要点，不要输出小说正文，不要替写手写对话全文。`,
    wiring: "analyzer",
  },
  {
    id: "agy-table-db-update",
    label: "结构化记忆库填表",
    group: "应用提示词",
    description: "结构化记忆库填表说明：根据批次输入只输出 JSON，不解释。",
    defaultText: `你是结构化剧情记忆数据库整理助手。根据下面的批次输入，只输出一个 JSON 对象，不要解释、不要输出 Markdown 代码块围栏或任何额外文字。

[批次输入]
{{input}}

[填写要求]
- 只记录输入中已经发生的事实，不续写、不猜测、不评价。
- 按现有表结构与字段填写；没有变化的字段保持原样，没有内容的字段留空或省略。
- 同一事实只记在一处，数值、日期、姓名和约定保持原文。`,
    wiring: "memory",
    variables: ["input"],
  },
  {
    id: "agy-scene-image-prompt",
    label: "场景生图提示词",
    group: "图像",
    description: "根据本轮剧情生成英文生图 tag 提示词：人物、场景、镜头、光线与画风。",
    defaultText: `根据本轮剧情写一条英文生图提示词（Danbooru 风格 tag，逗号分隔），只输出 prompt 本身，不要解释、标题或代码块。

[本轮剧情]
{{scene}}

[要求]
- 人物：使用 1girl / 1boy / 2girls 等数量标签，并写出发色、发型、瞳色、服装与显著特征，保持与角色设定一致。
- 场景：地点、时间、天气与环境物件。
- 镜头：景别（close-up / full body / wide shot 等）、视角与构图。
- 光线：光线方向、时间与氛围（sunlight / moonlight / backlighting / dramatic shadows 等）。
- 画风：anime style / painterly / cinematic 等。
只输出一行英文 tag 提示词。`,
    wiring: "image",
    variables: ["scene"],
  },
  {
    id: "agy-guide-injection",
    label: "Guide 注入模板",
    group: "应用提示词",
    description: "把启用的 Guide 注入写作上下文时的标题与说明模板。",
    defaultText: `[写作指南]
以下是与当前场景相关的 Guide，写作时请遵循其中的设定与要求：
{{guides}}`,
    wiring: "writer",
    variables: ["guides"],
  },
  {
    id: "agy-writing-skill-injection",
    label: "写作 Skill 注入模板",
    group: "应用提示词",
    description: "把匹配的写作 Skill 注入写作上下文时的标题与说明模板。",
    defaultText: `[写作 Skill]
以下是与当前剧情匹配的写作技巧，请在保持人物与剧情一致的前提下参考运用：
{{skills}}`,
    wiring: "writer",
    variables: ["skills"],
  },
]);

/** 已知提示词 id（DSH 内置 24 条 + TavernInAGY 应用自有 9 条 = 33 条）。 */
export const DSH_PROMPT_IDS: Set<string> = new Set(DSH_PROMPT_DEFINITIONS.map((definition) => definition.id));

const DSH_PROMPT_BY_ID: ReadonlyMap<string, DshPromptDefinition> = new Map(
  DSH_PROMPT_DEFINITIONS.map((definition) => [definition.id, definition]),
);

/** 按 id 查找提示词定义；未知 id 返回 undefined。 */
export function getDshPromptDefinition(id: string): DshPromptDefinition | undefined {
  return DSH_PROMPT_BY_ID.get(id);
}

export type DshFeatureType = 'boolean' | 'select';

export interface DshFeatureOption {
  value: string;
  label: string;
}

export interface DshFeatureDefinition {
  id: string;
  /** 核心写作 / 候选项 / 文风与姿势 / 记忆与压缩 / 生图 / 界面交互 */
  group: string;
  label: string;
  description: string;
  type: DshFeatureType;
  defaultValue: boolean | string;
  options?: DshFeatureOption[];
  /** 关联提示词 id，便于界面跳转或说明影响范围 */
  promptIds?: string[];
}

export const DSH_FEATURE_DEFINITIONS: readonly DshFeatureDefinition[] = Object.freeze([
  {
    id: "storyPrompt",
    group: "核心写作",
    label: "核心正文提示词",
    description: "启用后将 `story` 核心提示词注入写作系统提示。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["story"],
  },
  {
    id: "systemAppend",
    group: "核心写作",
    label: "system 附加指令",
    description: "启用后将 `system-append` 注入写作提示最前；默认空文本，开启无副作用。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["system-append"],
  },
  {
    id: "guides",
    group: "核心写作",
    label: "Guide 指南注入",
    description: "启用后允许向写作上下文注入已启用的 Guide。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["agy-guide-injection"],
  },
  {
    id: "writingSkills",
    group: "核心写作",
    label: "写作 Skill 注入",
    description: "启用后按关键词匹配并向写作上下文注入写作 Skill。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["agy-writing-skill-injection"],
  },
  {
    id: "writerCommitMode",
    group: "核心写作",
    label: "正文提交方式",
    description: "正文提交方式；与 config.writerCommitMode 同步。",
    type: "select",
    defaultValue: "plain_text_stop_hook",
    options: [
      { value: "plain_text_stop_hook", label: "纯文本直出+Stop钩子" },
      { value: "mcp_tool", label: "工具提交" },
    ],
  },
  {
    id: "autoOptions",
    group: "候选项",
    label: "正文候选行动",
    description: "每轮正文末尾追加 `<wave_options>` 候选行动，由本地钩子分离为可点击选项；与 TavernConfig.autoOptionsInReply 同步。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["agy-auto-options"],
  },
  {
    id: "candidateRegeneration",
    group: "候选项",
    label: "重新生成候选项",
    description: "显示候选重新生成入口（`/rp options` 等）；关联提示词 `agy-candidate-regeneration`。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["agy-candidate-regeneration"],
  },
  {
    id: "candidateDismissMode",
    group: "候选项",
    label: "候选项收起方式",
    description: "候选项收起时机：选择一项后即隐藏，或选择多项后发送时才隐藏。",
    type: "select",
    defaultValue: "after-send",
    options: [
      { value: "after-fill", label: "选择一项后即隐藏" },
      { value: "after-send", label: "可选择多项，发送后才隐藏" },
    ],
  },
  {
    id: "styleReference",
    group: "文风与姿势",
    label: "文风联想",
    description: "启用文风联想：写作前先选一段笔调参考；与 DSH backgroundTasks.styleReference 同步。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["style-reference", "style-reference-recall"],
  },
  {
    id: "posture",
    group: "文风与姿势",
    label: "姿势状态结算",
    description: "启用姿势结算：要求正文末尾输出 `<posture>` 当前状态；与 DSH backgroundTasks.posture 同步。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["posture-settlement", "agy-posture-instruction"],
  },
  {
    id: "storyCompaction",
    group: "记忆与压缩",
    label: "自定义压缩指引",
    description: "启用后在自定义 `story-compaction` 时把它作为额外压缩指引注入。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["story-compaction"],
  },
  {
    id: "sceneImages",
    group: "生图",
    label: "场景生图",
    description: "启用场景生图页签；与 config.imageGeneration.enabled 同步。`agy-scene-image-prompt` 为生图 prompt 模板，可编辑、导入导出。",
    type: "boolean",
    defaultValue: true,
    promptIds: ["agy-scene-image-prompt"],
  },
  {
    id: "dialogueBubbles",
    group: "界面交互",
    label: "对话气泡",
    description: "启用正文段落的对话气泡阅读样式；`bubble-format` / `bubble-voice-format` 提示词仍可在提示词库编辑，供导入/导出与人工引用。",
    type: "boolean",
    defaultValue: false,
    promptIds: ["bubble-format", "bubble-voice-format"],
  },
  {
    id: "longPressSendRegenerate",
    group: "界面交互",
    label: "长按发送重新生成",
    description: "长按发送键直接重新生成正文。",
    type: "boolean",
    defaultValue: false,
  },
  {
    id: "statusBarMode",
    group: "界面交互",
    label: "状态栏显示方式",
    description: "状态栏显示位置；与 config.statusBarMode 同步。",
    type: "select",
    defaultValue: "sidebar",
    options: [
      { value: "sidebar", label: "侧边栏" },
      { value: "latest", label: "仅最新楼" },
      { value: "all", label: "全部" },
      { value: "off", label: "隐藏" },
    ],
  },
]);

const DSH_FEATURE_BY_ID: ReadonlyMap<string, DshFeatureDefinition> = new Map(
  DSH_FEATURE_DEFINITIONS.map((definition) => [definition.id, definition]),
);

/** 按 id 查找功能定义；未知 id 返回 undefined。 */
export function getDshFeatureDefinition(id: string): DshFeatureDefinition | undefined {
  return DSH_FEATURE_BY_ID.get(id);
}

export const DEFAULT_DSH_FEATURE_VALUES: Readonly<Record<string, boolean | string>> = Object.freeze(
  Object.fromEntries(DSH_FEATURE_DEFINITIONS.map((definition) => [definition.id, definition.defaultValue])),
);
