import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assemblePreInvocation, assembleSessionStart } from '../src/core/prompt-assembler.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { buildCandidateRegenerationPrompt } from '../src/agy/candidate-regeneration.js';
import { commitStoryTurn, extractPostureFromNarrative } from '../src/agy/commit-turn.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { normalizeDshTavernCompat } from '../src/core/dsh-feature-center.js';
import {
  createDefaultConfig,
  createDefaultState,
  type CharacterCard,
  type SessionRuntime,
  type TavernConfig,
} from '../src/core/types.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeCard(): CharacterCard {
  return {
    id: 'card-dsh-wiring',
    name: '诗子',
    description: 'CARD_DESCRIPTION_MARKER',
    personality: '温柔',
    scenario: '书房',
    firstMessage: '主人，欢迎回来。',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    importedAt: new Date().toISOString(),
  };
}

function makeSession(): SessionRuntime {
  return {
    conversationId: 'default',
    turnCount: 0,
    lastUserInputHash: '',
    injectedLorebookTurns: {},
    lastStateInjectedHash: '',
    lastPostHistoryTurn: 0,
    recentMessages: [],
    variables: {},
    statData: {},
    state: createDefaultState(),
    latestOptions: [],
  };
}

function makeTempStorage(): { dir: string; storage: TavernStorage; storyLog: StoryLogStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-dsh-wiring-'));
  tempDirs.push(dir);
  return { dir, storage: new TavernStorage(dir), storyLog: new StoryLogStore(dir) };
}

function customCompat(partial: Parameters<typeof normalizeDshTavernCompat>[0]) {
  return normalizeDshTavernCompat(partial);
}

function sessionStartText(config: TavernConfig, extra: {
  currentUserInput?: string;
  recentTurnTexts?: string[];
  session?: SessionRuntime;
} = {}): string {
  return assembleSessionStart({
    config,
    card: makeCard(),
    preset: null,
    lorebooks: [],
    session: extra.session ?? makeSession(),
    currentUserInput: extra.currentUserInput,
    recentTurnTexts: extra.recentTurnTexts,
  }).systemMessage;
}

describe('DSH writing prompt wiring', () => {
  it('injects system-append first, then padding, custom story, guides/skills/style/posture and memory/compaction', () => {
    const config = createDefaultConfig();
    config.userName = '旅人';
    config.authorsNoteEnabled = true;
    config.authorsNote = 'AUTHOR_NOTE_MARKER';
    config.memoryPlugin = { enabled: true, recentFullFloors: 8, summaryLengthHint: 150 };
    config.promptPadding = {
      enabled: true,
      useBuiltInPool: false,
      customCorpusText: 'PADDING_MARKER',
      customIgnoreInstruction: '',
    };
    config.dshTavernCompat = customCompat({
      activePromptSetId: 'default',
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: {
            'system-append': 'SYS_APPEND_MARKER',
            story: 'CUSTOM_STORY_MARKER',
            'agy-guide-injection': '[GUIDE_HEADER]\n{{guides}}',
            'agy-writing-skill-injection': '[SKILL_HEADER]\n{{skills}}',
            'style-reference-recall': 'RECALL_CUSTOM_MARKER',
            'style-reference': 'STYLE_CUSTOM_MARKER',
            'agy-posture-instruction': 'POSTURE_CUSTOM_MARKER',
            'story-compaction': 'COMPACTION_CUSTOM_MARKER',
            'agy-memory-summary': 'MEMORY_CUSTOM_MARKER {{length}}',
          },
        },
      ],
      guides: [
        { id: 'g1', name: 'GuideOne', content: 'GUIDE_CONTENT_ONE', enabled: true },
      ],
      writingSkills: [
        {
          id: 's1',
          name: 'SkillOne',
          description: 'SKILL_DESC',
          content: 'SKILL_CONTENT',
          enabled: true,
          keywords: ['dragon'],
        },
      ],
      styleReferenceSample: 'SAMPLE_TEXT',
    });

    const msg = sessionStartText(config, {
      currentUserInput: 'dragon awakens',
      recentTurnTexts: ['dragon appears'],
    });
    const at = (needle: string) => msg.indexOf(needle);

    expect(msg.startsWith('SYS_APPEND_MARKER')).toBe(true);
    expect(at('SYS_APPEND_MARKER')).toBeLessThan(at('PADDING_MARKER'));
    expect(at('PADDING_MARKER')).toBeLessThan(at('CUSTOM_STORY_MARKER'));
    expect(at('CUSTOM_STORY_MARKER')).toBeLessThan(at('[Character: 诗子]'));
    expect(at("[Author's Note]")).toBeLessThan(at('[GUIDE_HEADER]'));
    expect(at('[GUIDE_HEADER]')).toBeLessThan(at('[SKILL_HEADER]'));
    expect(at('[SKILL_HEADER]')).toBeLessThan(at('[文风联想选段要求]'));
    expect(at('[文风联想选段要求]')).toBeLessThan(at('[Current Turn User Input]'));
    expect(at('[Memory Summary Contract]')).toBeLessThan(at('[上下文压缩补充指引]'));
    expect(at('[上下文压缩补充指引]')).toBeLessThan(at('[Story Panel Delivery]'));

    expect(msg).toContain('- 【GuideOne】GUIDE_CONTENT_ONE');
    expect(msg).toContain('- 【SkillOne】SKILL_DESC');
    expect(msg).toContain('SKILL_CONTENT');
    expect(msg).toContain(
      '[文风联想选段要求]\n（本环境没有 style_reference_submit 工具：直接在内部完成联想并据此写正文，不要调用工具）\nRECALL_CUSTOM_MARKER',
    );
    expect(msg).toContain('[文风联想正文补充]\nSTYLE_CUSTOM_MARKER');
    expect(msg).toContain('[文风参考样本]\nSAMPLE_TEXT');
    expect(msg).toContain('POSTURE_CUSTOM_MARKER');
    expect(msg).not.toContain('posture_submit');
    expect(msg).not.toContain('posture-settlement');
    expect(msg).toContain('[Memory Summary Contract]\nMEMORY_CUSTOM_MARKER 150');
    expect(msg).toContain('[上下文压缩补充指引]\nCOMPACTION_CUSTOM_MARKER');
    expect(msg).not.toContain('你是小说续写引擎');

    expect(msg.split('SYS_APPEND_MARKER').length - 1).toBe(1);
    expect(msg.split('CUSTOM_STORY_MARKER').length - 1).toBe(1);
    expect(msg.split('[GUIDE_HEADER]').length - 1).toBe(1);
    expect(msg.split('[SKILL_HEADER]').length - 1).toBe(1);
  });

  it('injects default story/style/posture when untouched, and never appends unmodified story-compaction', () => {
    const config = createDefaultConfig();
    const msg = sessionStartText(config);

    expect(msg).toContain('你是小说续写引擎，只输出小说正文');
    expect(msg).toContain('[文风联想选段要求]');
    expect(msg).toContain('本环境没有 style_reference_submit 工具');
    expect(msg).toContain('[文风联想正文补充]');
    expect(msg).toContain('在正文末尾追加一个 <posture>...</posture> 区块');
    expect(msg).not.toContain('[文风参考样本]');
    expect(msg).not.toContain('[上下文压缩补充指引]');
    expect(msg).not.toContain('<story_compaction>');
  });

  it('honors feature toggles for every DSH writing block', () => {
    const config = createDefaultConfig();
    config.dshTavernCompat = customCompat({
      features: {
        storyPrompt: false,
        systemAppend: false,
        guides: false,
        writingSkills: false,
        styleReference: false,
        posture: false,
        storyCompaction: false,
      },
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: {
            'system-append': 'SYS_OFF_MARKER',
            story: 'STORY_OFF_MARKER',
            'agy-guide-injection': 'GUIDE_OFF_MARKER\n{{guides}}',
            'agy-writing-skill-injection': 'SKILL_OFF_MARKER\n{{skills}}',
            'style-reference-recall': 'RECALL_OFF_MARKER',
            'style-reference': 'STYLE_OFF_MARKER',
            'agy-posture-instruction': 'POSTURE_OFF_MARKER',
            'story-compaction': 'COMPACTION_OFF_MARKER',
          },
        },
      ],
      guides: [{ id: 'g1', name: 'OffGuide', content: 'GUIDE_OFF_CONTENT', enabled: true }],
      writingSkills: [
        {
          id: 's1',
          name: 'OffSkill',
          description: 'OFF_DESC',
          content: 'SKILL_OFF_CONTENT',
          enabled: true,
          keywords: ['dragon'],
        },
      ],
      styleReferenceSample: 'OFF_SAMPLE',
    });

    const msg = sessionStartText(config, { currentUserInput: 'dragon' });
    for (const marker of [
      'SYS_OFF_MARKER',
      'STORY_OFF_MARKER',
      'GUIDE_OFF_MARKER',
      'SKILL_OFF_MARKER',
      'RECALL_OFF_MARKER',
      'STYLE_OFF_MARKER',
      'POSTURE_OFF_MARKER',
      'COMPACTION_OFF_MARKER',
      'OFF_SAMPLE',
      '[文风联想选段要求]',
      '[写作指南]',
      '[写作 Skill]',
    ]) {
      expect(msg).not.toContain(marker);
    }
  });

  it('caps guide/skill counts and truncates oversized items with an ellipsis', () => {
    const config = createDefaultConfig();
    config.dshTavernCompat = customCompat({
      guides: Array.from({ length: 31 }, (_, index) => ({
        id: `g${index}`,
        name: `GUIDE_${String(index).padStart(2, '0')}`,
        content: `${'G'.repeat(5000)}_${index}`,
        enabled: true,
      })),
      writingSkills: Array.from({ length: 13 }, (_, index) => ({
        id: `s${index}`,
        name: `SKILL_${String(index).padStart(2, '0')}`,
        description: 'DESC',
        content: `${'S'.repeat(9000)}_${index}`,
        enabled: true,
        keywords: [],
      })),
    });

    const msg = sessionStartText(config);
    expect(msg).toContain('GUIDE_00');
    expect(msg).toContain('GUIDE_29');
    expect(msg).not.toContain('GUIDE_30');
    expect(msg).toContain(`${'G'.repeat(3999)}…`);
    expect(msg).not.toContain('G'.repeat(4000));

    expect(msg).toContain('SKILL_00');
    expect(msg).toContain('SKILL_11');
    expect(msg).not.toContain('SKILL_12');
    expect(msg).toContain(`${'S'.repeat(7999)}…`);
    expect(msg).not.toContain('S'.repeat(8000));
  });

  it('also injects DSH blocks from assemblePreInvocation without duplicating them', () => {
    const config = createDefaultConfig();
    config.memoryPlugin = { enabled: true, recentFullFloors: 8, summaryLengthHint: 180 };
    config.dshTavernCompat = customCompat({
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: {
            'system-append': 'PRE_APPEND_MARKER',
            story: 'PRE_STORY_MARKER',
            'agy-guide-injection': '[PRE_GUIDE]\n{{guides}}',
            'agy-writing-skill-injection': '[PRE_SKILL]\n{{skills}}',
            'style-reference-recall': 'PRE_RECALL_MARKER',
            'style-reference': 'PRE_STYLE_MARKER',
            'agy-posture-instruction': 'PRE_POSTURE_MARKER',
            'agy-memory-summary': 'PRE_MEMORY_MARKER {{length}}',
          },
        },
      ],
      guides: [{ id: 'g1', name: 'PreGuide', content: 'PRE_GUIDE_CONTENT', enabled: true }],
      writingSkills: [
        {
          id: 's1',
          name: 'PreSkill',
          description: 'PRE_SKILL_DESC',
          content: 'PRE_SKILL_CONTENT',
          enabled: true,
          keywords: ['dragon'],
        },
      ],
      styleReferenceSample: 'PRE_SAMPLE',
    });

    const session = makeSession();
    const pre = assemblePreInvocation({
      config,
      card: makeCard(),
      preset: null,
      lorebooks: [],
      session,
      recentMessages: ['dragon appears'],
    });

    expect(pre.systemMessage.startsWith('PRE_APPEND_MARKER')).toBe(true);
    expect(pre.systemMessage).toContain('PRE_STORY_MARKER');
    expect(pre.systemMessage).toContain('[PRE_GUIDE]');
    expect(pre.systemMessage).toContain('- 【PreGuide】PRE_GUIDE_CONTENT');
    expect(pre.systemMessage).toContain('[PRE_SKILL]');
    expect(pre.systemMessage).toContain('- 【PreSkill】PRE_SKILL_DESC');
    expect(pre.systemMessage).toContain('PRE_SKILL_CONTENT');
    expect(pre.systemMessage).toContain('PRE_RECALL_MARKER');
    expect(pre.systemMessage).toContain('PRE_STYLE_MARKER');
    expect(pre.systemMessage).toContain('PRE_POSTURE_MARKER');
    expect(pre.systemMessage).toContain('PRE_SAMPLE');
    expect(pre.systemMessage).toContain('[Memory Summary Contract]\nPRE_MEMORY_MARKER 180');
    expect(pre.systemMessage.split('PRE_STORY_MARKER').length - 1).toBe(1);
    expect(pre.systemMessage.split('PRE_APPEND_MARKER').length - 1).toBe(1);
    expect(pre.systemMessage.indexOf('PRE_APPEND_MARKER')).toBeLessThan(
      pre.systemMessage.indexOf('PRE_STORY_MARKER'),
    );
  });
});

describe('DSH auto-options and candidate-regeneration wiring', () => {
  it('uses agy-auto-options only while both autoOptionsInReply and the DSH autoOptions feature are enabled', () => {
    const { storage } = makeTempStorage();
    const card = makeCard();
    storage.saveCard(card);
    storage.saveConfig({
      enabled: true,
      activeCardId: card.id,
      directorMode: false,
      userName: '旅人',
      autoOptionsInReply: true,
    });
    const session = storage.getSession('conv-options');
    session.rpModeActive = true;
    storage.saveSession(session);

    const run = () => {
      const out = handleSessionStart({ conversationId: 'conv-options' }, storage);
      return (out.injectSteps ?? []).map((step) => step.systemMessage.systemMessage).join('\n');
    };

    expect(run()).toContain('[候选行动输出]');

    storage.saveConfig({
      dshTavernCompat: customCompat({
        features: { autoOptions: true },
        promptSets: [
          {
            id: 'default',
            name: '默认方案',
            prompts: { 'agy-auto-options': 'CUSTOM_OPTIONS_MARKER' },
          },
        ],
      }),
    });
    const customText = run();
    expect(customText).toContain('CUSTOM_OPTIONS_MARKER');
    expect(customText).not.toContain('[候选行动输出]');

    storage.saveConfig({
      dshTavernCompat: customCompat({
        features: { autoOptions: false },
        promptSets: [
          {
            id: 'default',
            name: '默认方案',
            prompts: { 'agy-auto-options': 'CUSTOM_OPTIONS_MARKER' },
          },
        ],
      }),
    });
    const featureOffText = run();
    expect(featureOffText).not.toContain('CUSTOM_OPTIONS_MARKER');
    expect(featureOffText).not.toContain('[候选行动输出]');

    storage.saveConfig({ autoOptionsInReply: false, dshTavernCompat: customCompat({ features: { autoOptions: true }, promptSets: [{ id: 'default', name: '默认方案', prompts: { 'agy-auto-options': 'CUSTOM_OPTIONS_MARKER' } }] }) });
    const legacyOffText = run();
    expect(legacyOffText).not.toContain('CUSTOM_OPTIONS_MARKER');
    expect(legacyOffText).not.toContain('[候选行动输出]');
  });

  it('renders custom candidate-regeneration placeholders, appends candidate preference and guides, and disables cleanly', () => {
    const { storage, storyLog } = makeTempStorage();
    const card = makeCard();
    storage.saveCard(card);
    storage.saveConfig({
      enabled: true,
      activeCardId: card.id,
      userName: '旅人',
      dshTavernCompat: customCompat({
        features: { candidateRegeneration: true },
        promptSets: [
          {
            id: 'default',
            name: '默认方案',
            prompts: {
              'agy-candidate-regeneration': 'CUSTOM_REGEN turn={{turnId}} guide={{guidance}}',
              'candidate-story': 'CANDIDATE_STORY_MARKER',
            },
          },
        ],
        guides: [{ id: 'g1', name: 'RegenGuide', content: 'REGEN_GUIDE_CONTENT', enabled: true }],
      }),
    });
    const storyKey = resolveStoryKey(card.id);
    const saved = storyLog.appendTurn(storyKey, {
      userMessage: '我坐下，看向她。',
      userName: '旅人',
      narrative: '最新正文：她递上一盏热茶。',
    });

    const res = buildCandidateRegenerationPrompt(storage, { guidance: '多一点心理描写' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turnId).toBe(saved.turnId);
    expect(res.prompt).toContain(`CUSTOM_REGEN turn=${saved.turnId} guide=多一点心理描写`);
    expect(res.prompt).not.toContain('{{turnId}}');
    expect(res.prompt).not.toContain('{{guidance}}');
    expect(res.prompt).toContain('story_replace_options');
    expect(res.prompt).toContain('最新正文：她递上一盏热茶。');
    expect(res.prompt).toContain('我坐下，看向她。');
    expect(res.prompt).toContain('诗子');
    expect(res.prompt).toContain('旅人');
    expect(res.prompt).toContain('[候选项偏好补充]\nCANDIDATE_STORY_MARKER');
    expect(res.prompt).toContain('[本局 Guides]\n- 【RegenGuide】REGEN_GUIDE_CONTENT');
    expect(res.prompt).not.toContain('[Story Director · Candidate Regeneration]');
    expect(res.prompt.split('CUSTOM_REGEN').length - 1).toBe(1);

    storage.saveConfig({
      dshTavernCompat: customCompat({
        features: { candidateRegeneration: false },
        promptSets: [
          {
            id: 'default',
            name: '默认方案',
            prompts: { 'agy-candidate-regeneration': 'CUSTOM_REGEN {{turnId}}' },
          },
        ],
      }),
    });
    expect(buildCandidateRegenerationPrompt(storage)).toEqual({
      ok: false,
      error: '候选项重新生成已关闭',
    });
  });
});

describe('posture extraction and commit wiring', () => {
  it('leaves narratives without posture tags untouched and strips every tag when present', () => {
    expect(extractPostureFromNarrative('只写正文。')).toEqual({ narrative: '只写正文。' });

    const extracted = extractPostureFromNarrative(
      '第一段\n<posture>旧姿势</posture>\n\n\n第二段\n<posture>  新姿势  </posture>\n<posture>   </posture>',
    );
    expect(extracted.narrative).toBe('第一段\n\n第二段');
    expect(extracted.posture).toBe('新姿势');

    const long = extractPostureFromNarrative(
      `正文\n<posture>${'甲'.repeat(2500)}</posture>`,
    );
    expect(long.narrative).toBe('正文');
    expect(long.posture?.length).toBe(2000);
  });

  it('stores the latest posture on the committed turn even when the posture feature is disabled', async () => {
    const { storage, storyLog } = makeTempStorage();
    storage.saveConfig({
      enabled: true,
      activeCardId: 'card-posture',
      dshTavernCompat: customCompat({ features: { posture: false } }),
    });
    const storyKey = resolveStoryKey('card-posture');

    const res = await commitStoryTurn(
      {
        userMessage: '继续',
        narrative: '正文前段\n<posture>诗子坐姿</posture>\n<posture>诗子站姿</posture>',
      },
      storage,
      storyLog,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.turn.narrative).toBe('正文前段');
    expect(res.turn.narrative).not.toContain('<posture>');
    expect(res.turn.posture).toBe('诗子站姿');
    expect(res.slimCommittedTurn.posture).toBe('诗子站姿');

    const persisted = storyLog.readTurns(storyKey);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].narrative).toBe('正文前段');
    expect(persisted[0].posture).toBe('诗子站姿');
  });
});
