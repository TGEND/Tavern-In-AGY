import fs from 'node:fs';
import path from 'node:path';
import { StoryLogStore, resolveStoryKey } from '../core/story-log.js';
import type { TavernStorage } from '../core/storage.js';
import { stripCustomXmlTags } from '../core/im-formatter.js';
import {
  getActivePromptSet,
  getEnabledDshGuides,
  isDshFeatureEnabled,
  normalizeDshTavernCompat,
} from '../core/dsh-feature-center.js';
import type { StoryOption, StoryTurn, TavernConfig } from '../core/types.js';

/** MCP server name used by `call_mcp_tool`. */
export const REGENERATE_OPTIONS_SERVER_NAME = 'tavern-in-agy_tavern-in-agy';
/** Model-visible top-level MCP tool the main agent invokes through `call_mcp_tool`. */
export const REGENERATE_OPTIONS_TOOL_NAME = 'story_replace_options';
/** Virtual target id used for the uncommitted #0 opening greeting. */
export const OPENING_TURN_ID = '__opening__';

const MAX_OPTIONS = 8;
const MAX_NARRATIVE_CHARS = 4000;
const MAX_USER_INPUT_CHARS = 2000;
const MAX_GUIDE_CHARS = 4000;
const MAX_GUIDES = 30;
const MAX_GUIDE_NAME_CHARS = 200;

/** `/rp options` | `/rp option` | `/rp choices` | `/rp choice` | `/rp 选项` (+ optional guidance). */
const REGENERATE_OPTIONS_RE = /^\/rp\s+(options?|choices?|选项)(?:\s+([\s\S]+))?$/i;

function truncateText(text: string, maxChars: number): string {
  const value = text.trim();
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}

function getCustomDshPromptOverride(config: TavernConfig, id: string): string {
  const compat = normalizeDshTavernCompat(config.dshTavernCompat);
  if (!compat.enabled) return '';
  const prompts = getActivePromptSet(compat).prompts;
  if (!Object.prototype.hasOwnProperty.call(prompts, id)) return '';
  const value = prompts[id];
  return typeof value === 'string' ? value.trim() : '';
}

function buildCandidateGuidesBlock(config: TavernConfig): string {
  if (!isDshFeatureEnabled(config, 'guides')) return '';
  const guides = getEnabledDshGuides(config).slice(0, MAX_GUIDES);
  if (guides.length === 0) return '';
  const lines = guides.map((guide) => {
    const name = truncateText(guide.name || '指南', MAX_GUIDE_NAME_CHARS);
    const content = truncateText(guide.content || '', MAX_GUIDE_CHARS);
    return `- 【${name}】${content}`;
  });
  return `[本局 Guides]\n${lines.join('\n')}`;
}

function renderCustomCandidatePrompt(
  template: string,
  turnId: string,
  guidance: string,
): string {
  return template
    .replace(/\{\{turnId\}\}/gi, () => turnId)
    .replace(/\{\{guidance\}\}/gi, () => guidance);
}

export interface RegenerateOptionsCommand {
  /** Everything after the command keyword, trimmed. Empty when omitted. */
  guidance: string;
}

/**
 * Parses `/rp options ...` style commands. Returns null for plain `/rp`, `/rp off`, and any
 * other slash command so callers can strictly limit interception to candidate regeneration.
 */
export function parseRegenerateOptionsCommand(text: string): RegenerateOptionsCommand | null {
  const match = REGENERATE_OPTIONS_RE.exec(text.trim());
  if (!match) return null;
  return { guidance: (match[2] ?? '').trim() };
}

export function isRegenerateOptionsCommand(text: string): boolean {
  return parseRegenerateOptionsCommand(text) !== null;
}

/** Mirrors mcp-server.ts getActiveStoryKey without modifying it. */
function getActiveStoryKey(config: TavernConfig): string {
  const cardId = config.activeCardId || 'default';
  const slotId = config.activeChatSlots?.[cardId] || 'default';
  return resolveStoryKey(cardId, slotId);
}

/** Visible prose of the selected #0 opening greeting, without metadata blocks. */
function resolveOpeningNarrative(storage: TavernStorage, config: TavernConfig, storyKey: string): string {
  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  if (!card) return '';
  const greetings = [card.firstMessage, ...(card.alternateGreetings ?? [])];
  const rawIndex = config.activeGreetingIndices?.[storyKey] ?? 0;
  const greetingIndex = Math.max(0, Math.min(Math.max(0, greetings.length - 1), rawIndex));
  const raw = greetings[greetingIndex] ?? '';
  const withoutInitVar = raw.replace(/<initvar\b[^>]*>[\s\S]*?<\/initvar>/gi, '');
  return stripCustomXmlTags(withoutInitVar).trim();
}

/** Mirrors StoryLogStore's private safeKey so we can pre-validate the raw JSONL before rewriting. */
function safeStoryKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
}

function storyFilePath(storage: TavernStorage, storyKey: string): string {
  return path.join(storage.rootDir, 'stories', `${safeStoryKey(storyKey)}.jsonl`);
}

/** Refuse to rewrite a log that contains unparseable lines (prevents silently dropping data). */
function validateStoryJsonl(storage: TavernStorage, storyKey: string): { ok: true } | { ok: false; error: string } {
  const file = storyFilePath(storage, storyKey);
  if (!fs.existsSync(file)) return { ok: true };
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: '读取故事日志失败，已取消写入候选项。' };
  }
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = JSON.parse(lines[i]) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not a story turn object');
      }
    } catch {
      return {
        ok: false,
        error: `故事日志第 ${i + 1} 行无法解析，已取消写入候选项以避免损坏存档。`,
      };
    }
  }
  return { ok: true };
}

interface TargetPick {
  turn?: StoryTurn;
  error?: string;
}

function pickTargetTurn(turns: StoryTurn[], turnId?: string): TargetPick {
  const wanted = (turnId ?? '').trim();
  if (wanted) {
    const found = turns.find((t) => t.turnId === wanted);
    if (!found) {
      return { error: `未找到指定的楼层（turnId: ${wanted}），无法重新生成候选项。` };
    }
    return { turn: found };
  }
  for (let i = turns.length - 1; i >= 0; i--) {
    if (!turns[i].userOnly) return { turn: turns[i] };
  }
  return { error: '当前故事还没有可用的 AI 回复楼层，无法重新生成候选项。' };
}

/**
 * Which swipe version is currently active. `swipeId` wins; when absent (legacy/imported turns),
 * fall back to matching the current raw text against `swipes`, then to the first swipe.
 */
function activeSwipeIndex(turn: StoryTurn): number | undefined {
  if (typeof turn.swipeId === 'number' && Number.isInteger(turn.swipeId) && turn.swipeId >= 0) {
    return turn.swipeId;
  }
  if (!Array.isArray(turn.swipes) || turn.swipes.length === 0) return undefined;
  const candidates = [turn.displayNarrative, turn.narrative].filter(
    (text): text is string => typeof text === 'string' && text.length > 0,
  );
  for (const candidate of candidates) {
    const index = turn.swipes.indexOf(candidate);
    if (index >= 0) return index;
  }
  return 0;
}

/** Effective options for the currently displayed version of a turn. */
function currentTurnOptions(turn: StoryTurn): StoryOption[] {
  const swipeIndex = activeSwipeIndex(turn);
  if (Array.isArray(turn.swipeOptions) && swipeIndex !== undefined) {
    const active = turn.swipeOptions[swipeIndex];
    if (Array.isArray(active)) return active;
  }
  return Array.isArray(turn.options) ? turn.options : [];
}

function truncateTail(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(-maxChars), truncated: true };
}

function truncateHead(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}…（已截断）`;
}

function latestUserInputFor(turns: StoryTurn[], target: StoryTurn): string {
  const targetIndex = turns.indexOf(target);
  for (let i = targetIndex; i >= 0; i--) {
    const message = turns[i].userMessage?.trim();
    if (message) return message;
  }
  return '';
}

function formatOptionLine(option: StoryOption): string {
  const scene = /scene|场景/i.test(`${option.category ?? ''} ${option.label ?? ''}`);
  return `- ${scene ? '【场景】' : ''}${option.text}`;
}

/** Builds the model-visible tool call arguments the main agent must submit. */
export function buildReplaceOptionsAction(
  turnId: string,
  options: Array<{ type?: 'action' | 'scene'; text: string }>,
): {
  toolName: typeof REGENERATE_OPTIONS_TOOL_NAME;
  arguments: { turnId: string; options: Array<{ type: 'action' | 'scene'; text: string }> };
} {
  return {
    toolName: REGENERATE_OPTIONS_TOOL_NAME,
    arguments: {
      turnId,
      options: options.map((option) => ({
        type: option.type === 'scene' ? 'scene' : 'action',
        text: option.text,
      })),
    },
  };
}

function formatCallMcpToolExample(turnId: string): string {
  const call = buildReplaceOptionsAction(turnId, [
    { type: 'action', text: '……贴近最新正文的一条普通行动' },
    { type: 'scene', text: '……切换到新的地点/镜头的一条场景变化' },
  ]);
  return `call_mcp_tool(ServerName="${REGENERATE_OPTIONS_SERVER_NAME}", ToolName="${REGENERATE_OPTIONS_TOOL_NAME}", Arguments=${JSON.stringify(call.arguments)})`;
}

export function buildCandidateRegenerationPrompt(
  storage: TavernStorage,
  args?: { guidance?: string; turnId?: string },
): { ok: true; prompt: string; turnId: string; turnIndex: number } | { ok: false; error: string } {
  const config = storage.getConfig();
  if (!isDshFeatureEnabled(config, 'candidateRegeneration')) {
    return { ok: false, error: '候选项重新生成已关闭' };
  }
  const storyKey = getActiveStoryKey(config);
  const storyLog = new StoryLogStore(storage.rootDir);
  const turns = storyLog.readTurns(storyKey);
  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  const cardName = card?.name?.trim() || '（未选择角色卡）';

  let targetId: string;
  let targetIndex: number;
  let targetIsOpening: boolean;
  let narrative: string;
  let userName: string;
  let rawUserInput: string;
  let savedOptions: StoryOption[];

  if (turns.length === 0) {
    const requestedId = (args?.turnId ?? '').trim();
    if (requestedId && requestedId !== OPENING_TURN_ID) {
      return { ok: false, error: `未找到指定的楼层（turnId: ${requestedId}），无法重新生成候选项。` };
    }
    narrative = resolveOpeningNarrative(storage, config, storyKey);
    if (!narrative) {
      return { ok: false, error: '当前故事没有开场白正文，无法重新生成候选项。' };
    }
    targetIsOpening = true;
    targetId = OPENING_TURN_ID;
    targetIndex = 0;
    userName = config.legacyUserName || config.userName || 'User';
    rawUserInput = '';
    savedOptions = storage.getSession('default').latestOptions ?? [];
  } else {
    const picked = pickTargetTurn(turns, args?.turnId);
    if (!picked.turn) {
      return { ok: false, error: picked.error ?? '未找到可用楼层，无法重新生成候选项。' };
    }
    const target = picked.turn;
    if (target.userOnly) {
      return { ok: false, error: `目标楼层（${target.turnId}）没有 AI 回复正文，无法重新生成候选项。` };
    }
    narrative = (target.narrative ?? '').trim();
    if (!narrative) {
      return { ok: false, error: `目标楼层（${target.turnId}）没有可用的正文，无法重新生成候选项。` };
    }
    if (typeof target.turnId !== 'string' || !target.turnId.trim()) {
      return { ok: false, error: '目标楼层缺少 turnId，无法重新生成候选项。' };
    }
    targetIsOpening = false;
    targetId = target.turnId;
    targetIndex = target.index;
    userName = target.userName?.trim() || config.legacyUserName || config.userName || 'User';
    rawUserInput = latestUserInputFor(turns, target);
    savedOptions = currentTurnOptions(target);
  }

  const userInputBlock = rawUserInput
    ? truncateHead(rawUserInput, MAX_USER_INPUT_CHARS)
    : (targetIsOpening ? '（开场白，无玩家输入）' : '（无记录）');
  const guidance = (args?.guidance ?? '').trim();
  const narrativeBody = truncateTail(narrative, MAX_NARRATIVE_CHARS);
  const narrativeBlock = narrativeBody.truncated
    ? `（前文过长已截断，以下仅保留最新 ${MAX_NARRATIVE_CHARS} 字）\n${narrativeBody.text}`
    : narrativeBody.text;
  const savedOptionsBlock = savedOptions.length > 0
    ? savedOptions.map(formatOptionLine).join('\n')
    : '（当前没有已保存的候选项）';

  const customRegeneration = getCustomDshPromptOverride(config, 'agy-candidate-regeneration');
  const candidateStoryPreference = getCustomDshPromptOverride(config, 'candidate-story');
  const guidesBlock = buildCandidateGuidesBlock(config);
  const targetLabel = targetIsOpening ? '#0 开场白' : `#${targetIndex}`;

  const contextLines = [
    '[Story Context]',
    `角色卡（charName）: ${cardName}`,
    `玩家名（userName）: ${userName}`,
    `目标楼层: ${targetLabel} (turnId: ${targetId})`,
    ...(targetIsOpening ? ['[目标说明] 故事尚未开始，没有已提交的剧情楼层；请依据开场白正文生成玩家首批可执行的行动。'] : []),
    '[最新用户输入]',
    userInputBlock,
    '[/最新用户输入]',
    '[当前候选项]',
    savedOptionsBlock,
    '[/当前候选项]',
    `[本次额外指导] ${guidance || '（无）'}`,
    targetIsOpening ? '[开场白正文（最新部分）]' : '[最新正文（最新部分）]',
    narrativeBlock,
    targetIsOpening ? '[/开场白正文]' : '[/最新正文]',
  ];

  let prompt: string;
  if (customRegeneration) {
    const customRendered = renderCustomCandidatePrompt(customRegeneration, targetId, guidance);
    const runtimeLines = [
      '[候选项重新生成运行时约束]',
      `目标楼层: ${targetLabel} (turnId: ${targetId})`,
      '只重新生成本轮候选项，不要续写正文，不要使用 `<wave_options>` 或其他正文输出方式给出选项。',
      '必须通过 call_mcp_tool 一次性提交（不要用正文输出候选项）：',
      formatCallMcpToolExample(targetId),
      `- turnId 必须原样使用 "${targetId}"，不要编造或改动。`,
      '- 除这次 call_mcp_tool 外不要调用任何其他工具；不要重复提交。',
      '- 工具成功后只回复 1 行中文（例如“已更新 5 个候选项”）；若工具报错，只回复一行简短中文说明错误，不要重试，也不要改写正文。',
    ];
    prompt = [customRendered, contextLines.join('\n'), runtimeLines.join('\n')].join('\n\n');
  } else {
    const intro = targetIsOpening
      ? 'The user asked for initial candidate actions for the story opening (no story floor exists yet). This is NOT story input: do NOT continue the story, do NOT write narrative prose, do NOT dispatch any subagent (writer/analyzer), and do NOT use `<wave_options>` (or any正文输出方式) to output options.'
      : 'The user sent a manual OOC command to regenerate candidate actions for the current story floor. This is NOT story input: do NOT continue the story, do NOT write narrative prose, do NOT dispatch any subagent (writer/analyzer), and do NOT use `<wave_options>` (or any正文输出方式) to output options.';
    const task = targetIsOpening
      ? '为开场白生成 4-6 条首批候选行动：必须紧贴上面的开场白正文，且各选项彼此差异明显。每条候选项使用 `type` 标注类型：`"action"` = 普通行动，`"scene"` = 场景/镜头变化；用 `text` 写候选行动内容（简洁、可直接作为玩家下一条输入）。可以给 `label` 作简短标题，但不是必需。'
      : '只为本轮生成 4-6 条候选行动：必须紧贴上面的最新正文，且各选项彼此差异明显。每条候选项使用 `type` 标注类型：`"action"` = 普通行动，`"scene"` = 场景/镜头变化；用 `text` 写候选行动内容（简洁、可直接作为玩家下一条输入）。可以给 `label` 作简短标题，但不是必需。';
    const lines = [
      '[Story Director · Candidate Regeneration]',
      intro,
      '',
      ...contextLines,
      '',
      '[Task]',
      task,
      '',
      '必须通过 call_mcp_tool 一次性提交（不要用正文输出候选项，不要使用 `<wave_options>`）：',
      formatCallMcpToolExample(targetId),
      '',
      '提交规则（必须遵守）:',
      `1. turnId 必须原样使用 "${targetId}"，不要编造或改动；只生成 4-6 条、最多 8 条、去重、text 不能为空。`,
      '2. 除这次 call_mcp_tool 外不要调用任何其他工具；不要重复提交。',
      '3. 工具成功后只回复 1 行中文（例如“已更新 5 个候选项”），不要附带任何剧情正文。',
      '4. 若工具报错，只回复一行简短中文说明错误，不要重试，也不要改写正文。',
    ];
    prompt = lines.join('\n');
  }

  if (candidateStoryPreference) {
    prompt += `\n\n[候选项偏好补充]\n${candidateStoryPreference}`;
  }
  if (guidesBlock) {
    prompt += `\n\n${guidesBlock}`;
  }

  return {
    ok: true,
    prompt,
    turnId: targetId,
    turnIndex: targetIndex,
  };
}

function normalizeKind(value: string): '行动' | '场景' {
  return /scene|场景/i.test(value) ? '场景' : '行动';
}

function normalizeRegeneratedOptions(
  raw: unknown,
): { ok: true; options: StoryOption[] } | { ok: false; error: string } {
  let items: unknown[] | null = null;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        // fall through to the format error below
      }
    }
  }
  if (!items) {
    return { ok: false, error: '候选项格式无效：需要字符串数组或带 text 的对象数组。' };
  }

  const normalized: StoryOption[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let text = '';
    let rawLabel = '';
    let rawKind = '';
    if (typeof item === 'string') {
      text = item.trim();
      rawKind = 'action';
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      text = typeof obj.text === 'string' ? obj.text.trim() : '';
      rawLabel = typeof obj.label === 'string' ? obj.label.trim() : '';
      const rawType = typeof obj.type === 'string' ? obj.type.trim() : '';
      const rawCategory = typeof obj.category === 'string' ? obj.category.trim() : '';
      rawKind = rawType || rawCategory || rawLabel || 'action';
    } else {
      continue;
    }
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const category = normalizeKind(rawKind);
    normalized.push({
      label: rawLabel || category,
      category,
      text,
    });
  }

  if (normalized.length === 0) {
    return { ok: false, error: '候选项为空：至少需要 1 条 text 非空的候选项。' };
  }
  return { ok: true, options: normalized.slice(0, MAX_OPTIONS) };
}

export function applyRegeneratedOptions(
  storage: TavernStorage,
  args: { options: unknown; turnId?: string },
): { ok: true; turnId: string; options: StoryOption[]; count: number } | { ok: false; error: string } {
  const normalized = normalizeRegeneratedOptions(args?.options);
  if (!normalized.ok) return normalized;

  const config = storage.getConfig();
  const storyKey = getActiveStoryKey(config);
  const storyLog = new StoryLogStore(storage.rootDir);
  const turns = storyLog.readTurns(storyKey);
  if (turns.length === 0) {
    const requestedTurnId = (args?.turnId ?? '').trim();
    if (requestedTurnId && requestedTurnId !== OPENING_TURN_ID) {
      return { ok: false, error: `未找到指定的楼层（turnId: ${requestedTurnId}），无法保存候选项。` };
    }
    if (!resolveOpeningNarrative(storage, config, storyKey)) {
      return { ok: false, error: '当前故事没有开场白正文，无法保存候选项。' };
    }
    const session = storage.getSession('default');
    session.latestOptions = normalized.options;
    storage.saveSession(session);
    return {
      ok: true,
      turnId: OPENING_TURN_ID,
      options: normalized.options,
      count: normalized.options.length,
    };
  }

  const revisionBefore = storyLog.getFileRevision(storyKey)?.revision;

  const picked = pickTargetTurn(turns, args?.turnId);
  if (!picked.turn) {
    return { ok: false, error: picked.error ?? '未找到目标楼层，无法保存候选项。' };
  }
  const target = picked.turn;
  if (target.userOnly) {
    return { ok: false, error: '目标楼层不是 AI 回复楼层，无法保存候选项。' };
  }
  if (typeof target.turnId !== 'string' || !target.turnId.trim()) {
    return { ok: false, error: '目标楼层缺少 turnId，无法保存候选项。' };
  }

  const validation = validateStoryJsonl(storage, storyKey);
  if (!validation.ok) return validation;
  const revisionAfter = storyLog.getFileRevision(storyKey)?.revision;
  if (revisionBefore !== revisionAfter) {
    return { ok: false, error: '故事日志已被其他操作更新，请稍后重试。' };
  }

  target.options = normalized.options;
  // Keep the swipe-aligned options in sync when the turn is currently showing an alternate swipe.
  const swipeIndex = activeSwipeIndex(target);
  if (swipeIndex !== undefined && (Array.isArray(target.swipes) || Array.isArray(target.swipeOptions))) {
    const swipeOptions: Array<StoryOption[] | null> = Array.isArray(target.swipeOptions)
      ? [...target.swipeOptions]
      : [];
    const requiredLength = Math.max(target.swipes?.length ?? 0, swipeOptions.length, swipeIndex + 1);
    while (swipeOptions.length < requiredLength) swipeOptions.push(null);
    swipeOptions[swipeIndex] = normalized.options;
    target.swipeOptions = swipeOptions;
  }

  storyLog.replaceTurns(storyKey, turns);

  const session = storage.getSession('default');
  session.latestOptions = normalized.options;
  storage.saveSession(session);

  return {
    ok: true,
    turnId: target.turnId,
    options: normalized.options,
    count: normalized.options.length,
  };
}
