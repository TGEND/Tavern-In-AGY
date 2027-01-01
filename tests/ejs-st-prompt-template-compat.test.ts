import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderEjsTemplate } from '../src/core/ejs-engine.js';
import { assembleSessionStart } from '../src/core/prompt-assembler.js';
import { readRecentTranscriptMessages } from '../src/agy/transcript-reader.js';
import { createDefaultConfig, createDefaultState } from '../src/core/types.js';
import type { CharacterCard, SessionRuntime } from '../src/core/types.js';

describe('ST-Prompt-Template EJS compatibility', () => {
  it('provides getMessageVar/getLocalVar/getGlobalVar aliases backed by stat_data', () => {
    const out = renderEjsTemplate(
      `<%= getMessageVar('stat_data.世界.当前区域', { defaults: '未知' }) %>|` +
        `<%= getMessageVar('stat_data.世界.不存在', { defaults: '缺省' }) %>|` +
        `<%= getLocalVar('stat_data.主角.等级', { defaults: 1 }) %>|` +
        `<%= getGlobalVar('stat_data.队伍.随行成员', { defaults: [] }).length %>`,
      {
        statData: { 世界: { 当前区域: '索尔海姆' }, 主角: { 等级: 7 }, 队伍: { 随行成员: ['A', 'B'] } },
        vars: {},
      },
    );
    expect(out).toBe('索尔海姆|缺省|7|2');
  });

  it('matches the card pattern: getMessageVar + matchChatMessages in one EJS entry', () => {
    const template =
      `<%_ const _area = String(getMessageVar('stat_data.世界.当前区域', { defaults: '' }) || ''); ` +
      `const _inLoc = _area === '索尔海姆'; ` +
      `const _userAsk = typeof matchChatMessages === 'function' ? matchChatMessages(/维斯塔|星环法都/, { start: -1, role: 'user' }) : false; ` +
      `if (_inLoc || _userAsk) { _%>REGION<%_ } _%>`;
    // Current area triggers without keyword.
    expect(renderEjsTemplate(template, { statData: { 世界: { 当前区域: '索尔海姆' } }, vars: {} })).toBe('REGION');
    // Non-matching area: current user input asks about the region -> trigger.
    expect(
      renderEjsTemplate(template, {
        statData: { 世界: { 当前区域: '雾港' } },
        vars: {},
        chatMessages: [
          { role: 'user', content: '随便逛逛' },
          { role: 'assistant', content: '你看到了雾港夜市。' },
          { role: 'user', content: '我想去维斯塔看看。' },
        ],
      }),
    ).toBe('REGION');
    // role:'user' only examines the latest user message, ignoring an assistant mention.
    expect(
      renderEjsTemplate(template, {
        statData: { 世界: { 当前区域: '雾港' } },
        vars: {},
        chatMessages: [
          { role: 'user', content: '你好' },
          { role: 'assistant', content: '维斯塔今天天气不错。' },
          { role: 'user', content: '嗯' },
        ],
      }),
    ).toBe('');
    // start:-2 includes the assistant reply.
    const twoTurn = template.replace("{ start: -1, role: 'user' }", '{ start: -2 }');
    expect(
      renderEjsTemplate(twoTurn, {
        statData: { 世界: { 当前区域: '雾港' } },
        vars: {},
        chatMessages: [
          { role: 'user', content: '你好' },
          { role: 'assistant', content: '维斯塔今天天气不错。' },
          { role: 'user', content: '嗯' },
        ],
      }),
    ).toBe('REGION');
  });

  it('matchChatMessages supports string/RegExp arrays, global regexps, and semantics, and empty history', () => {
    const chatMessages = [
      { role: 'user', content: '去索尔海姆' },
      { role: 'assistant', content: '我们到了白崖广场。' },
    ];
    const render = (template: string, messages = chatMessages) =>
      renderEjsTemplate(template, { statData: {}, vars: {}, chatMessages: messages });
    expect(render(`<%= matchChatMessages('白崖', { start: -2 }) %>`)).toBe('true');
    expect(render(`<%= matchChatMessages(['白崖', '不存在'], { start: -2 }) %>`)).toBe('true');
    expect(render(`<%= matchChatMessages(['白崖', '不存在'], { start: -2, and: true }) %>`)).toBe('false');
    expect(render(`<%= matchChatMessages(['白崖', '索尔海姆'], { start: -2, and: true }) %>`)).toBe('true');
    expect(render(`<%= matchChatMessages(/维斯塔/, { start: -2 }) %>`)).toBe('false');
    expect(render(`<%= matchChatMessages(/白崖/g, { start: -2 }) %>`)).toBe('true');
    expect(render(`<%= matchChatMessages(/索尔海姆/, { start: -1, role: 'user' }) %>`)).toBe('false');
    expect(render(`<%= matchChatMessages(/索尔海姆/, { start: -1, role: 'user' }) %>`, [
      { role: 'assistant', content: '索尔海姆到了' },
      { role: 'user', content: '嗯' },
    ])).toBe('false');
    expect(render(`<%= matchChatMessages('x') %>`, [])).toBe('false');
    expect(render(`<%= matchChatMessages('x', { start: 5, end: 9 }) %>`)).toBe('false');
  });

  it('readRecentTranscriptMessages classifies Antigravity transcript records by role', () => {
    const file = path.join(os.tmpdir(), `tavern-transcript-${process.pid}.jsonl`);
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '去维斯塔' }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: '好，出发。' }),
        JSON.stringify({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: '系统提示' }),
      ].join('\n'),
      'utf8',
    );
    try {
      expect(readRecentTranscriptMessages(file)).toEqual([
        { role: 'user', content: '去维斯塔' },
        { role: 'assistant', content: '好，出发。' },
        { role: 'system', content: '系统提示' },
      ]);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('passes recentChatMessages from assembleSessionStart into EJS lorebook entries', () => {
    const content =
      `<%_ const _userAsk = typeof matchChatMessages === 'function' ? matchChatMessages(/维斯塔/, { start: -1, role: 'user' }) : false; ` +
      `if (_userAsk) { _%>REGION-ENTRY<%_ } _%>`;
    const card: CharacterCard = {
      id: 'ejs-chat-test',
      name: 'Card',
      description: '',
      personality: '',
      scenario: '',
      firstMessage: '',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: [],
      embeddedLorebook: {
        id: 'book',
        name: 'book',
        scanDepth: 2,
        tokenBudget: 1000,
        recursiveScanning: false,
        maxRecursionSteps: 0,
        importedAt: '',
        entries: [
          {
            uid: '1',
            keys: [],
            secondaryKeys: [],
            selective: false,
            selectiveLogic: 0,
            constant: true,
            enabled: true,
            order: 10,
            position: 'before_char',
            comment: 'region',
            content,
          },
        ],
      },
      importedAt: '',
    };
    const session: SessionRuntime = {
      conversationId: 'default',
      turnCount: 0,
      lastUserInputHash: '',
      injectedLorebookTurns: {},
      lastStateInjectedHash: '',
      lastPostHistoryTurn: 0,
      recentMessages: [],
      variables: {},
      statData: { 世界: { 当前区域: '雾港' } },
      state: createDefaultState(),
      latestOptions: [],
    };
    const asked = assembleSessionStart({
      config: createDefaultConfig(),
      card,
      preset: null,
      lorebooks: [],
      session,
      recentChatMessages: [{ role: 'user', content: '去维斯塔看看' }],
    });
    expect(asked.systemMessage).toContain('REGION-ENTRY');
    const notAsked = assembleSessionStart({
      config: createDefaultConfig(),
      card,
      preset: null,
      lorebooks: [],
      session,
      recentChatMessages: [{ role: 'user', content: '你好' }],
    });
    expect(notAsked.systemMessage).not.toContain('REGION-ENTRY');
  });
});
