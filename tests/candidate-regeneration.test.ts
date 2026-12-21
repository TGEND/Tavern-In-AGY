import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OPENING_TURN_ID,
  REGENERATE_OPTIONS_TOOL_NAME,
  applyRegeneratedOptions,
  buildCandidateRegenerationPrompt,
  buildReplaceOptionsAction,
  isRegenerateOptionsCommand,
  parseRegenerateOptionsCommand,
} from '../src/agy/candidate-regeneration.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { TavernStorage } from '../src/core/storage.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createStorage(): { dir: string; storage: TavernStorage; storyKey: string; storyLog: StoryLogStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-candidate-regen-'));
  tempDirs.push(dir);
  const storage = new TavernStorage(dir);
  storage.saveCard({
    id: 'card-regen',
    name: '诗子',
    description: '测试角色',
    personality: '温柔',
    scenario: '书房',
    firstMessage: '主人，欢迎回来。',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    importedAt: new Date().toISOString(),
  });
  storage.saveConfig({
    enabled: true,
    directorMode: true,
    activeCardId: 'card-regen',
    userName: '旅人',
  });
  return { dir, storage, storyKey: resolveStoryKey('card-regen'), storyLog: new StoryLogStore(dir) };
}

function addTurn(
  storyLog: StoryLogStore,
  storyKey: string,
  input: {
    userMessage?: string;
    narrative: string;
    options?: Array<{ label: string; category: string; text: string }>;
    userOnly?: true;
    swipes?: string[];
    swipeId?: number;
    swipeOptions?: Array<Array<{ label: string; category: string; text: string }> | null>;
  },
) {
  return storyLog.appendTurn(storyKey, {
    userMessage: input.userMessage,
    userName: '旅人',
    narrative: input.narrative,
    options: input.options,
    userOnly: input.userOnly,
    swipes: input.swipes,
    swipeId: input.swipeId,
    swipeOptions: input.swipeOptions,
  });
}

function injectText(out: ReturnType<typeof handlePreInvocation>): string {
  return (out.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n');
}

describe('regenerate options command detection', () => {
  it('matches /rp options aliases with optional guidance and rejects other commands', () => {
    expect(isRegenerateOptionsCommand('/rp options')).toBe(true);
    expect(isRegenerateOptionsCommand('  /rp OPTIONS  ')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp option')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp choices')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp choice')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp 选项')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp options 多一点心理描写')).toBe(true);
    expect(isRegenerateOptionsCommand('/rp 选项 多一点心理描写')).toBe(true);

    expect(isRegenerateOptionsCommand('/rp')).toBe(false);
    expect(isRegenerateOptionsCommand('/rp off')).toBe(false);
    expect(isRegenerateOptionsCommand('/rp stop')).toBe(false);
    expect(isRegenerateOptionsCommand('/rp options2')).toBe(false);
    expect(isRegenerateOptionsCommand('/rp something')).toBe(false);
    expect(isRegenerateOptionsCommand('rp options')).toBe(false);
    expect(isRegenerateOptionsCommand('')).toBe(false);
  });

  it('extracts optional guidance after the command keyword', () => {
    expect(parseRegenerateOptionsCommand('/rp options')).toEqual({ guidance: '' });
    expect(parseRegenerateOptionsCommand('/rp options 多一点心理描写')).toEqual({ guidance: '多一点心理描写' });
    expect(parseRegenerateOptionsCommand('/rp choices 更多场景变化')).toEqual({ guidance: '更多场景变化' });
    expect(parseRegenerateOptionsCommand('/rp off')).toBeNull();
    expect(parseRegenerateOptionsCommand('/rp')).toBeNull();
  });

  it('exposes the model-visible tool name and direct turnId/options argument builder', () => {
    expect(REGENERATE_OPTIONS_TOOL_NAME).toBe('story_replace_options');
    expect(
      buildReplaceOptionsAction('turn-1', [
        { type: 'action', text: '推门' },
        { type: 'scene', text: '镜头拉远' },
      ]),
    ).toEqual({
      toolName: 'story_replace_options',
      arguments: {
        turnId: 'turn-1',
        options: [
          { type: 'action', text: '推门' },
          { type: 'scene', text: '镜头拉远' },
        ],
      },
    });
  });
});

describe('buildCandidateRegenerationPrompt', () => {
  it('includes the latest non-userOnly narrative, turnId, context and call_mcp_tool instructions', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const older = addTurn(storyLog, storyKey, {
      userMessage: '我推开书房的门。',
      narrative: '旧楼层正文：诗子起身迎接。',
      options: [{ label: '行动', category: '行动', text: '旧楼层选项' }],
    });
    const latest = addTurn(storyLog, storyKey, {
      userMessage: '我坐下，看向她。',
      narrative: '最新正文：她递上一盏热茶，窗外的雨声变大了。',
      options: [{ label: '行动', category: '行动', text: '旧候选项' }],
    });
    // A trailing user-only floor must be skipped by default.
    addTurn(storyLog, storyKey, { userMessage: '（仅玩家输入）', narrative: '', userOnly: true });

    const res = buildCandidateRegenerationPrompt(storage);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turnId).toBe(latest.turnId);
    expect(res.turnIndex).toBe(2);
    expect(res.prompt).toContain(latest.turnId);
    expect(res.prompt).toContain('最新正文：她递上一盏热茶，窗外的雨声变大了。');
    expect(res.prompt).not.toContain('旧楼层正文：诗子起身迎接。');
    expect(res.prompt).toContain('我坐下，看向她。');
    expect(res.prompt).toContain('诗子');
    expect(res.prompt).toContain('旅人');
    expect(res.prompt).toContain('旧候选项');
    expect(res.prompt).toContain('4-6');
    expect(res.prompt).toContain('call_mcp_tool');
    expect(res.prompt).toContain('tavern-in-agy_tavern-in-agy');
    expect(res.prompt).toContain('story_replace_options');
    expect(res.prompt).not.toContain('story_app_call');
    expect(res.prompt).not.toContain('story_app_replace_options');
    expect(res.prompt).toContain(`Arguments={"turnId":"${latest.turnId}"`);
    expect(res.prompt).toContain('"options"');
    expect(res.prompt).toContain('<wave_options>');
    expect(res.prompt).not.toContain('[Story Director · Turn Router]');
    expect(res.prompt).not.toContain('invoke_subagent');
    expect(older.turnId).not.toBe(latest.turnId);
  });

  it('supports an explicit turnId and optional guidance', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const first = addTurn(storyLog, storyKey, {
      userMessage: '第一轮输入',
      narrative: '第一轮正文内容',
    });
    addTurn(storyLog, storyKey, {
      userMessage: '第二轮输入',
      narrative: '第二轮正文内容',
    });

    const res = buildCandidateRegenerationPrompt(storage, {
      turnId: first.turnId,
      guidance: '多一点心理描写',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turnId).toBe(first.turnId);
    expect(res.turnIndex).toBe(1);
    expect(res.prompt).toContain('第一轮正文内容');
    expect(res.prompt).not.toContain('第二轮正文内容');
    expect(res.prompt).toContain('多一点心理描写');
  });

  it('truncates a long narrative while keeping the latest part', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const narrative = `开头标记${'中'.repeat(6000)}结尾标记`;
    addTurn(storyLog, storyKey, { userMessage: '继续', narrative });
    const res = buildCandidateRegenerationPrompt(storage);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prompt).toContain('结尾标记');
    expect(res.prompt).not.toContain('开头标记');
    expect(res.prompt).toContain('前文过长已截断');
  });

  it('builds an opening candidate prompt when the story has no AI turn yet', () => {
    const { storage, storyKey } = createStorage();
    const card = storage.getCard('card-regen');
    expect(card).not.toBeNull();
    if (!card) return;
    storage.saveCard({
      ...card,
      firstMessage: '暴雨的夜里，她推开便利店的门。\n<initvar>{"隐藏设定":"不可见"}</initvar>\n<mvu-status/>',
    });

    const res = buildCandidateRegenerationPrompt(storage);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turnId).toBe(OPENING_TURN_ID);
    expect(res.turnIndex).toBe(0);
    expect(res.prompt).toContain('暴雨的夜里');
    expect(res.prompt).toContain('开场白');
    expect(res.prompt).toContain(OPENING_TURN_ID);
    expect(res.prompt).toContain(REGENERATE_OPTIONS_TOOL_NAME);
    expect(res.prompt).not.toContain('隐藏设定');
    expect(new StoryLogStore(storage.rootDir).readTurns(storyKey)).toHaveLength(0);
  });

  it('reports Chinese errors for an empty opening or user-only floors', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const card = storage.getCard('card-regen');
    expect(card).not.toBeNull();
    if (!card) return;
    storage.saveCard({ ...card, firstMessage: '<initvar>只有元数据</initvar>' });
    const empty = buildCandidateRegenerationPrompt(storage);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toContain('开场白');

    storage.saveCard({ ...card, firstMessage: '主人，欢迎回来。' });
    addTurn(storyLog, storyKey, { userMessage: '只输入', narrative: '', userOnly: true });
    const onlyUser = buildCandidateRegenerationPrompt(storage);
    expect(onlyUser.ok).toBe(false);
    if (!onlyUser.ok) expect(onlyUser.error).toContain('楼层');

    const missing = buildCandidateRegenerationPrompt(storage, { turnId: 'turn-does-not-exist' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('turn-does-not-exist');
  });
});

describe('applyRegeneratedOptions', () => {
  it('normalizes strings/action/scene objects, deduplicates, and updates turn + shared session options', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const older = addTurn(storyLog, storyKey, {
      userMessage: '旧输入',
      narrative: '旧正文',
      options: [{ label: '行动', category: '行动', text: '旧楼层选项' }],
    });
    const latest = addTurn(storyLog, storyKey, {
      userMessage: '我推开门。',
      narrative: '最新正文',
      options: [{ label: '行动', category: '行动', text: '旧候选项' }],
    });

    const res = applyRegeneratedOptions(storage, {
      options: [
        '推门进去看看',
        { type: 'action', text: '轻声问她今天发生了什么' },
        { type: 'scene', text: '切换到窗外的雨夜' },
        { label: '温柔回应', category: 'action', text: '握住她的手' },
        { category: 'scene', label: '场景变化', text: '镜头拉远至庭院' },
        '推门进去看看',
        { text: '   ' },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turnId).toBe(latest.turnId);
    expect(res.count).toBe(5);
    expect(res.options).toEqual([
      { label: '行动', category: '行动', text: '推门进去看看' },
      { label: '行动', category: '行动', text: '轻声问她今天发生了什么' },
      { label: '场景', category: '场景', text: '切换到窗外的雨夜' },
      { label: '温柔回应', category: '行动', text: '握住她的手' },
      { label: '场景变化', category: '场景', text: '镜头拉远至庭院' },
    ]);

    const turns = new StoryLogStore(storage.rootDir).readTurns(storyKey);
    expect(turns.find((t) => t.turnId === latest.turnId)?.options).toEqual(res.options);
    expect(turns.find((t) => t.turnId === older.turnId)?.options).toEqual([
      { label: '行动', category: '行动', text: '旧楼层选项' },
    ]);
    expect(storage.getSession('default').latestOptions).toEqual(res.options);
  });

  it('caps options at 8 and rejects empty/invalid payloads or missing floors', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const latest = addTurn(storyLog, storyKey, {
      userMessage: '输入',
      narrative: '正文',
      options: [{ label: '行动', category: '行动', text: '旧候选项' }],
    });

    const many = applyRegeneratedOptions(storage, {
      options: Array.from({ length: 12 }, (_, i) => `候选行动 ${i + 1}`),
    });
    expect(many.ok).toBe(true);
    if (many.ok) {
      expect(many.count).toBe(8);
      expect(many.options).toHaveLength(8);
    }
    const afterCap = new StoryLogStore(storage.rootDir).readTurns(storyKey);
    expect(afterCap.find((t) => t.turnId === latest.turnId)?.options).toHaveLength(8);

    const empty = applyRegeneratedOptions(storage, { options: [] });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toContain('至少');

    const emptyText = applyRegeneratedOptions(storage, { options: [{ type: 'action', text: '  ' }, { text: '' }] });
    expect(emptyText.ok).toBe(false);

    const badShape = applyRegeneratedOptions(storage, { options: { text: '不是数组' } });
    expect(badShape.ok).toBe(false);

    const missingTurn = applyRegeneratedOptions(storage, { options: ['一条'], turnId: 'turn-missing' });
    expect(missingTurn.ok).toBe(false);
    if (!missingTurn.ok) expect(missingTurn.error).toContain('turn-missing');

    // Failed calls must not overwrite the stored options.
    const still = new StoryLogStore(storage.rootDir).readTurns(storyKey);
    expect(still.find((t) => t.turnId === latest.turnId)?.options).toHaveLength(8);

    const emptyStore = createStorage();
    const opening = applyRegeneratedOptions(emptyStore.storage, { options: ['一条'] });
    expect(opening.ok).toBe(true);
    if (opening.ok) expect(opening.turnId).toBe(OPENING_TURN_ID);
  });

  it('stores opening options in the shared session without creating a floor', () => {
    const { storage, storyKey } = createStorage();
    const first = applyRegeneratedOptions(storage, {
      options: ['靠近她', '先观察便利店'],
      turnId: OPENING_TURN_ID,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.turnId).toBe(OPENING_TURN_ID);
      expect(first.count).toBe(2);
    }
    expect(storage.getSession('default').latestOptions.map(o => o.text)).toEqual(['靠近她', '先观察便利店']);
    expect(new StoryLogStore(storage.rootDir).readTurns(storyKey)).toHaveLength(0);

    const replaced = applyRegeneratedOptions(storage, { options: ['换一条'] });
    expect(replaced.ok).toBe(true);
    expect(storage.getSession('default').latestOptions.map(o => o.text)).toEqual(['换一条']);
    expect(new StoryLogStore(storage.rootDir).readTurns(storyKey)).toHaveLength(0);

    const card = storage.getCard('card-regen');
    expect(card).not.toBeNull();
    if (!card) return;
    storage.saveCard({ ...card, firstMessage: '' });
    const bad = applyRegeneratedOptions(storage, { options: ['一条'] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('开场白');
    expect(storage.getSession('default').latestOptions.map(o => o.text)).toEqual(['换一条']);
  });

  it('updates swipeOptions for the active swipe while keeping other swipes intact', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const oldSwipeOption = { label: '行动', category: '行动', text: '旧 swipe 选项' };
    const latest = addTurn(storyLog, storyKey, {
      userMessage: '输入',
      narrative: '当前 swipe 正文',
      options: [oldSwipeOption],
      swipes: ['第一版正文', '第二版正文'],
      swipeId: 1,
      swipeOptions: [null, [oldSwipeOption]],
    });

    const res = applyRegeneratedOptions(storage, {
      options: [
        { type: 'action', text: '新行动' },
        { type: 'scene', text: '新场景' },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const expected = [
      { label: '行动', category: '行动', text: '新行动' },
      { label: '场景', category: '场景', text: '新场景' },
    ];
    expect(res.options).toEqual(expected);

    const turns = new StoryLogStore(storage.rootDir).readTurns(storyKey);
    const saved = turns.find((t) => t.turnId === latest.turnId);
    expect(saved?.options).toEqual(expected);
    expect(saved?.swipeOptions?.[0]).toBeNull();
    expect(saved?.swipeOptions?.[1]).toEqual(expected);
    expect(saved?.swipes).toEqual(['第一版正文', '第二版正文']);
    expect(saved?.swipeId).toBe(1);
    expect(storage.getSession('default').latestOptions).toEqual(expected);
  });

  it('derives the active swipe from matching text when swipeId is absent', () => {
    const { storage, storyKey, storyLog } = createStorage();
    const oldFirst = { label: '行动', category: '行动', text: '第一版旧选项' };
    const latest = addTurn(storyLog, storyKey, {
      userMessage: '输入',
      narrative: '乙版正文',
      options: [{ label: '行动', category: '行动', text: '当前旧选项' }],
      swipes: ['甲版正文', '乙版正文'],
      swipeOptions: [[oldFirst], null],
    });

    const res = applyRegeneratedOptions(storage, { options: [{ type: 'scene', text: '新场景' }] });
    expect(res.ok).toBe(true);
    const saved = new StoryLogStore(storage.rootDir).readTurns(storyKey).find((t) => t.turnId === latest.turnId);
    expect(saved?.options).toEqual([{ label: '场景', category: '场景', text: '新场景' }]);
    expect(saved?.swipeOptions?.[0]).toEqual([oldFirst]);
    expect(saved?.swipeOptions?.[1]).toEqual([{ label: '场景', category: '场景', text: '新场景' }]);
  });

  it('refuses to rewrite a story log containing an unparseable line', () => {
    const { dir, storage, storyKey, storyLog } = createStorage();
    addTurn(storyLog, storyKey, {
      userMessage: '输入',
      narrative: '正文',
      options: [{ label: '行动', category: '行动', text: '旧候选项' }],
    });
    const file = path.join(dir, 'stories', `${storyKey}.jsonl`);
    const original = fs.readFileSync(file, 'utf8');
    fs.appendFileSync(file, '{broken json line\n', 'utf8');

    const res = applyRegeneratedOptions(storage, { options: ['新选项'] });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('无法解析');
    expect(fs.readFileSync(file, 'utf8')).toBe(`${original}{broken json line\n`);
  });
});

describe('handlePreInvocation candidate regeneration routing', () => {
  it('intercepts /rp options, injects tool guidance, and never stages input or dispatches a writer', () => {
    const { storage, storyKey, storyLog } = createStorage();
    // Bind the window via the normal `/rp` path first.
    const bind = handlePreInvocation({ conversationId: 'director-conv', lastUserInput: '/rp', invocationNum: 1 }, storage);
    expect(bind.injectSteps).toBeUndefined();
    expect(storage.getSession('director-conv').rpModeActive).toBe(true);

    const latest = addTurn(storyLog, storyKey, {
      userMessage: '我推开书房的门。',
      narrative: '灯火柔和，诗子抬眸望来。',
      options: [{ label: '行动', category: '行动', text: '旧候选项' }],
    });

    const res = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options', invocationNum: 1 },
      storage,
    );
    const text = injectText(res);
    expect(res.injectSteps?.length).toBe(1);
    expect(text).toContain('[Story Director · Candidate Regeneration]');
    expect(text).toContain('call_mcp_tool');
    expect(text).toContain('ToolName="story_replace_options"');
    expect(text).toContain(`Arguments={"turnId":"${latest.turnId}"`);
    expect(text).not.toContain('story_app_call');
    expect(text).not.toContain('story_app_replace_options');
    expect(text).toContain(latest.turnId);
    expect(text).toContain('灯火柔和，诗子抬眸望来。');
    expect(text).not.toContain('[Story Director · Turn Router]');
    expect(text).not.toContain('invoke_subagent');

    const shared = storage.getSession('default');
    expect(shared.pendingDirectorInput).toBeUndefined();
    expect(shared.pendingDirectorInputAt).toBeUndefined();
    expect(shared.directorTurnState).toBeUndefined();
    expect(shared.lastUserInputForCommit).toBeUndefined();
    expect(storage.getSession('director-conv').rpModeActive).toBe(true);
  });

  it('forwards optional guidance to the regeneration prompt', () => {
    const { storage, storyKey, storyLog } = createStorage();
    handlePreInvocation({ conversationId: 'director-conv', lastUserInput: '/rp', invocationNum: 1 }, storage);
    addTurn(storyLog, storyKey, { userMessage: '继续', narrative: '正文' });

    const res = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options 多一点心理描写', invocationNum: 1 },
      storage,
    );
    expect(injectText(res)).toContain('多一点心理描写');
    expect(storage.getSession('default').pendingDirectorInput).toBeUndefined();
  });

  it('routes /rp options on an uncommitted opening to opening candidate generation', () => {
    const { storage } = createStorage();
    handlePreInvocation({ conversationId: 'director-conv', lastUserInput: '/rp', invocationNum: 1 }, storage);

    const res = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options', invocationNum: 1 },
      storage,
    );
    const text = injectText(res);
    expect(res.injectSteps?.length).toBe(1);
    expect(text).toContain('[Story Director · Candidate Regeneration]');
    expect(text).toContain('主人，欢迎回来。');
    expect(text).toContain(OPENING_TURN_ID);
    expect(text).not.toContain('[Story Director · OOC]');
    expect(text).not.toContain('[Story Director · Turn Router]');
    expect(text).not.toContain('invoke_subagent');
    expect(storage.getSession('default').pendingDirectorInput).toBeUndefined();
  });

  it('deduplicates repeated PreInvocation calls within the same user turn via transcript stamp', () => {
    const { dir, storage, storyKey, storyLog } = createStorage();
    handlePreInvocation({ conversationId: 'director-conv', lastUserInput: '/rp', invocationNum: 1 }, storage);
    addTurn(storyLog, storyKey, { userMessage: '继续', narrative: '正文' });

    const transcriptPath = path.join(dir, 'transcript.jsonl');
    const writeUserInput = (step: number, createdAt: string) => {
      fs.appendFileSync(
        transcriptPath,
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', step_index: step, created_at: createdAt }) + '\n',
        'utf8',
      );
    };

    writeUserInput(10, '2026-01-01T00:00:00.000Z');
    const first = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options', invocationNum: 1, transcriptPath },
      storage,
    );
    expect(injectText(first)).toContain('[Story Director · Candidate Regeneration]');

    // Second call in the same user turn (e.g. after call_mcp_tool returns): no duplicate injection.
    const second = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options', invocationNum: 1, transcriptPath },
      storage,
    );
    expect(second.injectSteps).toBeUndefined();

    // Even if lastUserInput changes to the tool result text, same transcript turn must not dispatch a writer.
    const afterToolCall = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '已更新 5 个候选项', invocationNum: 1, transcriptPath },
      storage,
    );
    expect(afterToolCall.injectSteps).toBeUndefined();
    expect(storage.getSession('default').pendingDirectorInput).toBeUndefined();

    // A new user turn with the same command text must be intercepted again.
    writeUserInput(11, '2026-01-01T00:01:00.000Z');
    const nextTurn = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp options', invocationNum: 1, transcriptPath },
      storage,
    );
    expect(injectText(nextTurn)).toContain('[Story Director · Candidate Regeneration]');
  });

  it('does not activate RP for an unbound conversation and keeps /rp + /rp off behavior intact', () => {
    const { storage, storyKey, storyLog } = createStorage();
    addTurn(storyLog, storyKey, { userMessage: '继续', narrative: '正文' });

    // Unbound window: `/rp options` is intercepted without binding RP mode.
    const unbound = handlePreInvocation(
      { conversationId: 'unbound-conv', lastUserInput: '/rp options', invocationNum: 1 },
      storage,
    );
    expect(injectText(unbound)).toContain('[Story Director · Candidate Regeneration]');
    expect(storage.getSession('unbound-conv').rpModeActive).toBeUndefined();

    // Plain `/rp` still activates RP and returns no injection.
    const activate = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp', invocationNum: 1 },
      storage,
    );
    expect(activate.injectSteps).toBeUndefined();
    expect(storage.getSession('director-conv').rpModeActive).toBe(true);

    // Normal story input still uses the Turn Router writer dispatch path.
    const normal = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '我推开书房的门。', invocationNum: 1 },
      storage,
    );
    const normalText = injectText(normal);
    expect(normalText).toContain('[Story Director · Turn Router]');
    expect(normalText).toContain('TypeName="story-writer"');
    expect(storage.getSession('default').pendingDirectorInput).toBe('我推开书房的门。');

    // `/rp off` still unbinds without injecting.
    const off = handlePreInvocation(
      { conversationId: 'director-conv', lastUserInput: '/rp off', invocationNum: 1 },
      storage,
    );
    expect(off.injectSteps).toBeUndefined();
    expect(storage.getSession('director-conv').rpModeActive).toBe(false);
  });
});
