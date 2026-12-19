import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DSH_FEATURE_VALUES,
  DSH_FEATURE_DEFINITIONS,
  DSH_PROMPT_DEFINITIONS,
  DSH_PROMPT_IDS,
  getDshFeatureDefinition,
  getDshPromptDefinition,
} from '../src/core/dsh-feature-catalog.js';
import {
  DEFAULT_DSH_TAVERN_COMPAT,
  exportDshCompatBundle,
  getActivePromptSet,
  getDshFeatureValue,
  getDshPromptOverrides,
  getEnabledDshGuides,
  getMatchedDshWritingSkills,
  isDshFeatureEnabled,
  normalizeDshTavernCompat,
  parseDshCompatImport,
  resolveDshPrompt,
  setPromptOverride,
  switchPromptSet,
  type DshTavernCompatConfig,
} from '../src/core/dsh-feature-center.js';

const DSH_PROMPT_IDS_REQUIRED = [
  'system-append',
  'story',
  'script-story',
  'style-reference-recall',
  'style-reference',
  'polish',
  'polish-guidance',
  'candidate-story',
  'candidate-script',
  'posture-settlement',
  'story-compaction',
  'card-workspace',
  'dice',
  'bubble-format',
  'bubble-voice-format',
  'phone-call',
  'card-reference',
  'card-task-edit',
  'card-task-extract',
  'card-task-script',
  'card-task-worldbook',
  'card-task-preset',
  'card-task-debug-play',
  'card-task-gentle',
];

const AGY_PROMPT_IDS_REQUIRED = [
  'agy-auto-options',
  'agy-candidate-regeneration',
  'agy-memory-summary',
  'agy-posture-instruction',
  'agy-plot-planner',
  'agy-table-db-update',
  'agy-scene-image-prompt',
  'agy-guide-injection',
  'agy-writing-skill-injection',
];

function compatConfig(partial: Record<string, unknown>): { dshTavernCompat: DshTavernCompatConfig } {
  return { dshTavernCompat: normalizeDshTavernCompat(partial) };
}

function defaultCompatWith(partial: Record<string, unknown>): DshTavernCompatConfig {
  return normalizeDshTavernCompat(partial);
}

describe('dsh-feature-catalog', () => {
  it('registers all DSH prompts plus the TavernInAGY prompts', () => {
    expect(DSH_PROMPT_DEFINITIONS.length).toBe(33);
    expect(DSH_PROMPT_IDS.size).toBe(33);
    for (const id of [...DSH_PROMPT_IDS_REQUIRED, ...AGY_PROMPT_IDS_REQUIRED]) {
      expect(DSH_PROMPT_IDS.has(id)).toBe(true);
      expect(getDshPromptDefinition(id)).toBeDefined();
    }
    expect(new Set(DSH_PROMPT_DEFINITIONS.map((item) => item.id)).size).toBe(33);
    expect(getDshPromptDefinition('does-not-exist')).toBeUndefined();
  });

  it('keeps system-append empty and every other default prompt non-empty', () => {
    for (const definition of DSH_PROMPT_DEFINITIONS) {
      if (definition.id === 'system-append') {
        expect(definition.defaultText).toBe('');
      } else {
        expect(definition.defaultText.length).toBeGreaterThan(0);
        expect(definition.defaultText.trim().length).toBeGreaterThan(0);
      }
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(0);
      expect(definition.group.length).toBeGreaterThan(0);
    }
    expect(getDshPromptDefinition('story')?.defaultText).toContain('你是小说续写引擎');
    expect(getDshPromptDefinition('agy-auto-options')?.defaultText).toContain('<wave_options>');
    expect(getDshPromptDefinition('agy-candidate-regeneration')?.variables).toEqual(['turnId', 'guidance']);
    expect(getDshPromptDefinition('agy-guide-injection')?.defaultText).toContain('{{guides}}');
    expect(getDshPromptDefinition('agy-writing-skill-injection')?.defaultText).toContain('{{skills}}');
  });

  it('registers the fixed feature ids, defaults and select options', () => {
    expect(DSH_FEATURE_DEFINITIONS.length).toBe(15);
    const byId = new Map(DSH_FEATURE_DEFINITIONS.map((item) => [item.id, item]));
    const expectedBooleanDefaults: Record<string, boolean> = {
      storyPrompt: true,
      systemAppend: true,
      guides: true,
      writingSkills: true,
      styleReference: true,
      posture: true,
      storyCompaction: true,
      autoOptions: true,
      candidateRegeneration: true,
      sceneImages: true,
      dialogueBubbles: false,
      longPressSendRegenerate: false,
    };
    for (const [id, value] of Object.entries(expectedBooleanDefaults)) {
      expect(byId.get(id)?.type).toBe('boolean');
      expect(byId.get(id)?.defaultValue).toBe(value);
      expect(DEFAULT_DSH_FEATURE_VALUES[id]).toBe(value);
    }
    expect(byId.get('candidateDismissMode')?.defaultValue).toBe('after-send');
    expect(byId.get('candidateDismissMode')?.options?.map((option) => option.value)).toEqual([
      'after-fill',
      'after-send',
    ]);
    expect(byId.get('statusBarMode')?.defaultValue).toBe('sidebar');
    expect(byId.get('statusBarMode')?.options?.map((option) => option.value)).toEqual([
      'sidebar',
      'latest',
      'all',
      'off',
    ]);
    expect(byId.get('writerCommitMode')?.defaultValue).toBe('plain_text_stop_hook');
    expect(byId.get('writerCommitMode')?.options?.map((option) => option.value)).toEqual([
      'plain_text_stop_hook',
      'mcp_tool',
    ]);
    for (const definition of DSH_FEATURE_DEFINITIONS) {
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.description.length).toBeGreaterThan(0);
      expect(definition.group.length).toBeGreaterThan(0);
      for (const promptId of definition.promptIds ?? []) {
        expect(DSH_PROMPT_IDS.has(promptId)).toBe(true);
      }
    }
    expect(getDshFeatureDefinition('storyPrompt')?.type).toBe('boolean');
    expect(getDshFeatureDefinition('does-not-exist')).toBeUndefined();
  });
});

describe('normalizeDshTavernCompat', () => {
  it('returns complete defaults for empty/invalid input', () => {
    const defaults = normalizeDshTavernCompat(undefined);
    expect(defaults).toEqual(DEFAULT_DSH_TAVERN_COMPAT);
    expect(defaults.version).toBe(1);
    expect(defaults.enabled).toBe(true);
    expect(defaults.features).toEqual(DEFAULT_DSH_FEATURE_VALUES);
    expect(defaults.promptSets).toEqual([{ id: 'default', name: '默认方案', prompts: {} }]);
    expect(defaults.activePromptSetId).toBe('default');
    expect(defaults.guides).toEqual([]);
    expect(defaults.writingSkills).toEqual([]);
    expect(defaults.styleReferenceSample).toBe('');
    expect(normalizeDshTavernCompat(null)).toEqual(defaults);
    expect(normalizeDshTavernCompat('nonsense')).toEqual(defaults);
    expect(normalizeDshTavernCompat([])).toEqual(defaults);
  });

  it('does not share mutable state with the default object', () => {
    const first = normalizeDshTavernCompat(undefined);
    first.features.storyPrompt = false;
    first.promptSets[0].prompts.story = 'mutated';
    first.guides.push({ id: 'g', name: 'G', content: 'c', enabled: true });
    expect(DEFAULT_DSH_TAVERN_COMPAT.features.storyPrompt).toBe(true);
    expect(DEFAULT_DSH_TAVERN_COMPAT.promptSets[0].prompts).toEqual({});
    expect(DEFAULT_DSH_TAVERN_COMPAT.guides).toEqual([]);
  });

  it('merges features with defaults, drops unknown ids and validates select options', () => {
    const compat = normalizeDshTavernCompat({
      features: {
        storyPrompt: false,
        dialogueBubbles: true,
        candidateDismissMode: 'after-fill',
        statusBarMode: 'everywhere', // invalid -> default
        writerCommitMode: 123, // invalid type -> default
        notAFeature: true,
      },
    });
    expect(compat.features.storyPrompt).toBe(false);
    expect(compat.features.dialogueBubbles).toBe(true);
    expect(compat.features.guides).toBe(true);
    expect(compat.features.candidateDismissMode).toBe('after-fill');
    expect(compat.features.statusBarMode).toBe('sidebar');
    expect(compat.features.writerCommitMode).toBe('plain_text_stop_hook');
    expect('notAFeature' in compat.features).toBe(false);
  });

  it('normalizes prompt override ids, trims, drops blank except system-append and caps length', () => {
    const compat = normalizeDshTavernCompat({
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: {
            story: '  custom story  ',
            'system-append': '   ',
            'script-story': '   ',
            'card-workspace': 'x'.repeat(100001),
            'agy-auto-options': '  option text ',
            unknownPrompt: 'dropped',
          },
        },
      ],
    });
    const prompts = compat.promptSets[0].prompts;
    expect(prompts.story).toBe('custom story');
    expect('system-append' in prompts).toBe(true);
    expect(prompts['system-append']).toBe('');
    expect('script-story' in prompts).toBe(false);
    expect(prompts['card-workspace'].length).toBe(100000);
    expect(prompts['agy-auto-options']).toBe('option text');
    expect('unknownPrompt' in prompts).toBe(false);
  });

  it('normalizes prompt sets and falls back to an existing active set', () => {
    const compat = normalizeDshTavernCompat({
      promptSets: [
        { id: 'first', name: '第一套', prompts: { story: 'first story' } },
        { id: 'second', name: '  第二套  ', promptOverrides: { story: 'second story' } },
      ],
      activePromptSetId: 'missing-set',
    });
    expect(compat.promptSets.map((set) => set.id)).toEqual(['first', 'second']);
    expect(compat.promptSets[1].name).toBe('第二套');
    expect(compat.activePromptSetId).toBe('first');

    const configured = normalizeDshTavernCompat({
      promptSets: [{ id: 'a', name: 'A', prompts: {} }, { id: 'b', name: 'B', prompts: {} }],
      activePromptSetId: 'b',
    });
    expect(configured.activePromptSetId).toBe('b');

    const generated = normalizeDshTavernCompat({ promptSets: [{ name: '无 id', prompts: { story: 's' } }] });
    expect(generated.promptSets[0].id).toBe('set-1');
    expect(generated.activePromptSetId).toBe('set-1');
  });

  it('normalizes guides, writing skills, keywords, sample length and metadata', () => {
    const rawSample = 's'.repeat(20001);
    const compat = normalizeDshTavernCompat({
      enabled: false,
      guides: [
        { name: '未命名 id', content: 'guide content' },
        { id: 'g2', name: '禁用指南', content: '', enabled: false },
        'not-an-object',
      ],
      writingSkills: [
        {
          name: '技能一',
          description: '技能说明',
          content: 'skill content',
          keywords: ' Dragon, dragon，雨夜\nA,,  ',
        },
        {
          id: 's2',
          name: '技能二',
          content: 'no keywords',
          keywords: ['  ', 'alpha', 'ALPHA', 'beta'],
          enabled: false,
        },
      ],
      styleReferenceSample: rawSample,
      importedFrom: 'unit-test',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(compat.enabled).toBe(false);
    expect(compat.guides).toEqual([
      { id: 'guide-1', name: '未命名 id', content: 'guide content', enabled: true },
      { id: 'g2', name: '禁用指南', content: '', enabled: false },
    ]);
    expect(compat.writingSkills[0]).toEqual({
      id: 'skill-1',
      name: '技能一',
      description: '技能说明',
      content: 'skill content',
      enabled: true,
      keywords: ['Dragon', '雨夜', 'A'],
    });
    expect(compat.writingSkills[1].id).toBe('s2');
    expect(compat.writingSkills[1].enabled).toBe(false);
    expect(compat.writingSkills[1].keywords).toEqual(['alpha', 'beta']);
    expect(compat.styleReferenceSample.length).toBe(20000);
    expect(compat.importedFrom).toBe('unit-test');
    expect(compat.updatedAt).toBe('2026-01-01T00:00:00.000Z');

    const manyKeywords = normalizeDshTavernCompat({
      writingSkills: [{ content: 'c', keywords: Array.from({ length: 70 }, (_, index) => `k${index}`) }],
    });
    expect(manyKeywords.writingSkills[0].keywords.length).toBe(50);
  });
});

describe('read helpers', () => {
  it('resolves known prompt overrides and ignores unknown ids', () => {
    const config = compatConfig({
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'override story' } }],
    });
    expect(resolveDshPrompt(config, 'story')).toBe('override story');
    expect(resolveDshPrompt(config, 'story', 'fallback')).toBe('override story');
    expect(resolveDshPrompt(config, 'agy-auto-options')).toBe(getDshPromptDefinition('agy-auto-options')?.defaultText);
    expect(resolveDshPrompt(config, 'agy-auto-options', 'fallback text')).toBe('fallback text');
    expect(resolveDshPrompt(config, 'unknown-id')).toBe('');
    expect(resolveDshPrompt(config, 'unknown-id', 'fallback text')).toBe('fallback text');
    expect(resolveDshPrompt(null, 'story')).toBe(getDshPromptDefinition('story')?.defaultText);
    expect(resolveDshPrompt(undefined, 'story', 'fb')).toBe('fb');
  });

  it('honours system-append explicit empty override and enabled=false', () => {
    const clearing = compatConfig({
      promptSets: [{ id: 'default', name: '默认方案', prompts: { 'system-append': '   ' } }],
    });
    expect(getActivePromptSet(clearing.dshTavernCompat).prompts['system-append']).toBe('');
    expect(resolveDshPrompt(clearing, 'system-append', 'fallback-directive')).toBe('');

    const blankOnly = compatConfig({});
    expect(resolveDshPrompt(blankOnly, 'system-append', 'fallback-directive')).toBe('fallback-directive');

    const disabled = compatConfig({
      enabled: false,
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'disabled override' } }],
    });
    expect(resolveDshPrompt(disabled, 'story')).toBe(getDshPromptDefinition('story')?.defaultText);
    expect(resolveDshPrompt(disabled, 'story', 'disabled fallback')).toBe('disabled fallback');
  });

  it('reads features with defaults, overrides and validated select values', () => {
    const config = compatConfig({
      features: {
        storyPrompt: false,
        statusBarMode: 'all',
      },
    });
    expect(isDshFeatureEnabled(config, 'storyPrompt')).toBe(false);
    expect(isDshFeatureEnabled(config, 'dialogueBubbles')).toBe(false);
    expect(isDshFeatureEnabled(config, 'guides')).toBe(true);
    expect(isDshFeatureEnabled(config, 'not-a-feature')).toBe(false);
    expect(getDshFeatureValue(config, 'storyPrompt')).toBe(false);
    expect(getDshFeatureValue(config, 'statusBarMode')).toBe('all');
    expect(getDshFeatureValue(config, 'candidateDismissMode')).toBe('after-send');
    expect(getDshFeatureValue(config, 'writerCommitMode')).toBe('plain_text_stop_hook');
    expect(getDshFeatureValue(config, 'unknown-feature', 'fb')).toBe('fb');
    expect(getDshFeatureValue(config, 'unknown-feature')).toBe(false);
    expect(getDshFeatureValue<string>(config, 'statusBarMode', 'latest')).toBe('all');

    // Missing raw values fall back to the caller fallback, then the catalog default.
    expect(getDshFeatureValue({}, 'storyPrompt')).toBe(true);
    expect(getDshFeatureValue({}, 'storyPrompt', false)).toBe(false);
    expect(getDshFeatureValue({}, 'dialogueBubbles', true)).toBe(true);

    // Invalid raw values fall back to the fallback or the catalog defaults.
    const invalid = { dshTavernCompat: { features: { storyPrompt: 'yes', statusBarMode: 'nope' } } };
    expect(isDshFeatureEnabled(invalid, 'storyPrompt')).toBe(true);
    expect(getDshFeatureValue(invalid, 'statusBarMode')).toBe('sidebar');
    expect(getDshFeatureValue<string>(invalid, 'statusBarMode', 'latest')).toBe('latest');

    expect(isDshFeatureEnabled(compatConfig({ features: { statusBarMode: 'off' } }), 'statusBarMode')).toBe(false);
  });

  it('returns active overrides as a copy and supports prompt override helpers', () => {
    const compat = defaultCompatWith({
      promptSets: [
        { id: 'default', name: '默认方案', prompts: { story: 'one' } },
        { id: 'alt', name: '备选', prompts: { story: 'two', 'script-story': 'script' } },
      ],
      activePromptSetId: 'default',
    });
    const overrides = getDshPromptOverrides(compat);
    expect(overrides).toEqual({ story: 'one' });
    overrides.story = 'mutated copy';
    expect(getActivePromptSet(compat).prompts.story).toBe('one');

    const switched = switchPromptSet(compat, 'alt');
    expect(switched.activePromptSetId).toBe('alt');
    expect(getDshPromptOverrides(switched)).toEqual({ story: 'two', 'script-story': 'script' });
    expect(switchPromptSet(compat, 'missing').activePromptSetId).toBe('default');

    const edited = setPromptOverride(compat, 'story', '  edited  ');
    expect(getActivePromptSet(edited).prompts.story).toBe('edited');
    expect(getActivePromptSet(compat).prompts.story).toBe('one');

    const blanked = setPromptOverride(edited, 'story', '   ');
    expect('story' in getActivePromptSet(blanked).prompts).toBe(false);
    expect(resolveDshPrompt({ dshTavernCompat: blanked }, 'story')).toBe(getDshPromptDefinition('story')?.defaultText);

    const clearedAppend = setPromptOverride(compat, 'system-append', '  ');
    expect('system-append' in getActivePromptSet(clearedAppend).prompts).toBe(true);
    expect(getActivePromptSet(clearedAppend).prompts['system-append']).toBe('');
    const restoredAppend = setPromptOverride(clearedAppend, 'system-append', null);
    expect('system-append' in getActivePromptSet(restoredAppend).prompts).toBe(false);

    const untouched = setPromptOverride(compat, 'not-a-prompt', 'x');
    expect(getDshPromptOverrides(untouched)).toEqual({ story: 'one' });
  });

  it('filters guides by feature, enabled flag, content and limit', () => {
    const guides = Array.from({ length: 35 }, (_, index) => ({
      id: `g${index}`,
      name: `指南${index}`,
      content: `content ${index}`,
      enabled: index !== 1,
    }));
    guides.push({ id: 'blank', name: '空白', content: '   ', enabled: true } as never);
    const config = compatConfig({ guides });
    const active = getEnabledDshGuides(config);
    expect(active.length).toBe(30);
    expect(active[0].id).toBe('g0');
    expect(active.some((guide) => guide.id === 'g1')).toBe(false);
    expect(active.some((guide) => guide.id === 'blank')).toBe(false);

    const off = compatConfig({ guides, features: { guides: false } });
    expect(getEnabledDshGuides(off)).toEqual([]);
    expect(getEnabledDshGuides(undefined)).toEqual([]);
  });

  it('matches writing skills by keyword, no-keyword fallback, disabled flags and limit', () => {
    const config = compatConfig({
      writingSkills: [
        { id: 's1', name: '龙', content: 'dragon skill', keywords: 'Dragon, 飞龙' },
        { id: 's2', name: '雨夜', content: 'rain skill', keywords: '雨夜, 伞' },
        { id: 's3', name: '通用', content: 'always skill', keywords: [] },
        { id: 's4', name: '禁用', content: 'disabled skill', keywords: 'dragon', enabled: false },
        { id: 's5', name: '空内容', content: '   ', keywords: [] },
      ],
    });

    const dragon = getMatchedDshWritingSkills(config, 'A DRAGON appears in the rain.');
    expect(dragon.map((skill) => skill.id)).toEqual(['s1', 's3']);

    const chinese = getMatchedDshWritingSkills(config, '这是一个雨夜的场景');
    expect(chinese.map((skill) => skill.id)).toEqual(['s2', 's3']);

    const none = getMatchedDshWritingSkills(config, 'nothing matches here');
    expect(none.map((skill) => skill.id)).toEqual(['s3']);

    const off = compatConfig({
      writingSkills: [
        { id: 's1', name: '龙', content: 'dragon skill', keywords: 'dragon' },
        { id: 's3', name: '通用', content: 'always skill', keywords: [] },
      ],
      features: { writingSkills: false },
    });
    expect(getMatchedDshWritingSkills(off, 'dragon')).toEqual([]);

    const many = compatConfig({
      writingSkills: Array.from({ length: 15 }, (_, index) => ({
        name: `技能${index}`,
        content: `content ${index}`,
        keywords: 'match',
      })),
    });
    expect(getMatchedDshWritingSkills(many, 'MATCH').length).toBe(12);

    const manyFallback = compatConfig({
      writingSkills: Array.from({ length: 15 }, (_, index) => ({
        name: `技能${index}`,
        content: `content ${index}`,
        keywords: [],
      })),
    });
    expect(getMatchedDshWritingSkills(manyFallback, '').length).toBe(12);
    expect(getMatchedDshWritingSkills(undefined, 'anything')).toEqual([]);
  });
});

describe('parseDshCompatImport', () => {
  it('imports DSH promptOverrides and reports ignored prompt ids', () => {
    const { compat, result } = parseDshCompatImport({
      json: JSON.stringify({
        promptOverrides: {
          story: '  imported story  ',
          'agy-auto-options': 'imported options',
          unknownPrompt: 'ignored',
          'another-unknown': 'ignored too',
        },
      }),
    });
    expect(result.source).toBe('dsh-tavern-settings');
    expect(result.prompts).toBe(2);
    expect(result.ignored).toEqual(['unknownPrompt', 'another-unknown']);
    expect(resolveDshPrompt({ dshTavernCompat: compat }, 'story')).toBe('imported story');
    expect(resolveDshPrompt({ dshTavernCompat: compat }, 'agy-auto-options')).toBe('imported options');
    expect(compat.promptSets).toHaveLength(1);
    expect(compat.activePromptSetId).toBe('default');
  });

  it('imports systemPrompts arrays, wrappers and maps', () => {
    const arrayImport = parseDshCompatImport({
      json: JSON.stringify({
        systemPrompts: [
          { name: 'story', text: 'array story' },
          { name: 'script-story', text: 'array script' },
          { name: 'unknown-prompt', text: 'ignored' },
        ],
      }),
    });
    expect(arrayImport.result.prompts).toBe(2);
    expect(arrayImport.result.ignored).toEqual(['unknown-prompt']);
    expect(resolveDshPrompt({ dshTavernCompat: arrayImport.compat }, 'story')).toBe('array story');
    expect(resolveDshPrompt({ dshTavernCompat: arrayImport.compat }, 'script-story')).toBe('array script');

    const mapImport = parseDshCompatImport({
      json: JSON.stringify({ systemPrompts: { story: 'map story' } }),
    });
    expect(mapImport.result.prompts).toBe(1);
    expect(resolveDshPrompt({ dshTavernCompat: mapImport.compat }, 'story')).toBe('map story');

    const resolvedDefaults = parseDshCompatImport({
      json: JSON.stringify({
        systemPrompts: [
          { name: 'story', text: 'resolved default', customized: false },
          { name: 'agy-auto-options', text: 'customized text', customized: true },
        ],
      }),
    });
    expect(resolvedDefaults.result.prompts).toBe(1);
    expect(resolveDshPrompt({ dshTavernCompat: resolvedDefaults.compat }, 'story')).not.toBe('resolved default');
    expect(resolveDshPrompt({ dshTavernCompat: resolvedDefaults.compat }, 'agy-auto-options')).toBe(
      'customized text',
    );

    const documentImport = parseDshCompatImport({
      json: JSON.stringify({
        systemPrompts: {
          spec: 'dsh-tavern.system-prompts',
          version: 1,
          name: '导入方案',
          systemAppendEnabled: false,
          prompts: { story: 'document story' },
        },
      }),
    });
    expect(documentImport.result.prompts).toBe(1);
    expect(resolveDshPrompt({ dshTavernCompat: documentImport.compat }, 'story')).toBe('document story');
    expect(documentImport.compat.features.systemAppend).toBe(true); // settings inside the nested document are not top-level DSH settings
  });

  it('imports {prompts}, prompt documents and plain prompt maps', () => {
    const nested = parseDshCompatImport({
      json: JSON.stringify({ prompts: { story: 'nested prompt' }, systemAppendEnabled: false }),
    });
    expect(nested.result.prompts).toBe(1);
    expect(resolveDshPrompt({ dshTavernCompat: nested.compat }, 'story')).toBe('nested prompt');
    expect(nested.compat.features.systemAppend).toBe(false);

    const document = parseDshCompatImport({
      json: JSON.stringify({
        spec: 'dsh-tavern.system-prompts',
        version: 1,
        name: '导出方案',
        systemAppendEnabled: false,
        prompts: { story: 'exported doc story' },
      }),
    });
    expect(document.result.source).toBe('dsh-tavern.system-prompts');
    expect(document.result.prompts).toBe(1);
    expect(resolveDshPrompt({ dshTavernCompat: document.compat }, 'story')).toBe('exported doc story');
    expect(document.compat.features.systemAppend).toBe(false); // top-level DSH systemAppendEnabled is mapped

    const plain = parseDshCompatImport({
      json: JSON.stringify({ story: 'plain map story', 'card-workspace': 'plain workspace' }),
    });
    expect(plain.result.source).toBe('prompts');
    expect(plain.result.prompts).toBe(2);
    expect(resolveDshPrompt({ dshTavernCompat: plain.compat }, 'story')).toBe('plain map story');
    expect(resolveDshPrompt({ dshTavernCompat: plain.compat }, 'card-workspace')).toBe('plain workspace');

    const withUnknown = parseDshCompatImport({
      json: JSON.stringify({ story: 'plain', nope: 'unknown key' }),
    });
    expect(withUnknown.result.ignored).toEqual(['nope']);
  });

  it('applies localPrompts first and lets JSON override the same prompt id', () => {
    const fromLocalOnly = parseDshCompatImport({
      localPrompts: { story: 'local story', 'script-story': 'local script', bogus: 'x' },
    });
    expect(fromLocalOnly.result.source).toBe('local-prompts');
    expect(fromLocalOnly.result.prompts).toBe(2);
    expect(fromLocalOnly.result.ignored).toEqual(['bogus']);
    expect(resolveDshPrompt({ dshTavernCompat: fromLocalOnly.compat }, 'story')).toBe('local story');
    expect(resolveDshPrompt({ dshTavernCompat: fromLocalOnly.compat }, 'script-story')).toBe('local script');

    const both = parseDshCompatImport({
      json: JSON.stringify({ promptOverrides: { story: 'json story' } }),
      localPrompts: { story: 'local story', 'script-story': 'local script' },
    });
    expect(both.result.source).toBe('dsh-tavern-settings+local-prompts');
    expect(both.result.prompts).toBe(2);
    expect(resolveDshPrompt({ dshTavernCompat: both.compat }, 'story')).toBe('json story');
    expect(resolveDshPrompt({ dshTavernCompat: both.compat }, 'script-story')).toBe('local script');
  });

  it('maps DSH settings to features and counts applied settings', () => {
    const { compat, result } = parseDshCompatImport({
      json: JSON.stringify({
        backgroundTasks: { posture: false, styleReference: false },
        candidateDismissMode: 'after-fill',
        candidateAutoGenerate: false,
        systemAppendEnabled: false,
        storyGenerationMode: 'plugin-direct',
      }),
    });
    expect(compat.features.posture).toBe(false);
    expect(compat.features.styleReference).toBe(false);
    expect(compat.features.candidateDismissMode).toBe('after-fill');
    expect(compat.features.autoOptions).toBe(false);
    expect(compat.features.systemAppend).toBe(false);
    expect(compat.features.writerCommitMode).toBe('plain_text_stop_hook');
    expect(result.settings).toBe(5);

    const mixed = parseDshCompatImport({
      json: JSON.stringify({
        candidateAutoGenerate: false,
        features: { autoOptions: true, dialogueBubbles: true, statusBarMode: 'latest' },
      }),
    });
    expect(mixed.compat.features.autoOptions).toBe(true); // explicit features object wins
    expect(mixed.compat.features.dialogueBubbles).toBe(true);
    expect(mixed.compat.features.statusBarMode).toBe('latest');
    expect(mixed.result.settings).toBe(3);
  });

  it('imports feature-center payloads with features, guides and writing skills', () => {
    const { compat, result } = parseDshCompatImport({
      json: JSON.stringify({
        features: { storyPrompt: false, dialogueBubbles: true },
        guides: [{ name: '场景指南', content: 'guide body' }, { name: '禁用', content: 'x', enabled: false }],
        writingSkills: [
          {
            name: '战斗描写',
            description: 'desc',
            content: 'skill body',
            keywords: '战斗，动作\nfight',
          },
        ],
        styleReferenceSample: 'sample text',
      }),
    });
    expect(result.source).toBe('feature-center-json');
    expect(result.settings).toBe(2);
    expect(result.guides).toBe(2);
    expect(result.writingSkills).toBe(1);
    expect(compat.features.storyPrompt).toBe(false);
    expect(compat.features.dialogueBubbles).toBe(true);
    expect(compat.guides[0].id).toBe('guide-1');
    expect(compat.guides[1].enabled).toBe(false);
    expect(compat.writingSkills[0].id).toBe('skill-1');
    expect(compat.writingSkills[0].keywords).toEqual(['战斗', '动作', 'fight']);
    expect(compat.styleReferenceSample).toBe('sample text');
  });

  it('merges promptSets by id and replaces them in replace mode', () => {
    const current = defaultCompatWith({
      promptSets: [
        { id: 'default', name: '默认方案', prompts: { story: 'old story', 'script-story': 'old script' } },
        { id: 'alt', name: '备选', prompts: { story: 'old alt', 'agy-auto-options': 'old options' } },
      ],
      activePromptSetId: 'default',
    });
    const payload = JSON.stringify({
      promptSets: [
        { id: 'alt', name: '备选（新）', prompts: { story: 'new alt' } },
        { id: 'extra', name: '新增', prompts: { 'card-workspace': 'new workspace' } },
      ],
      activePromptSetId: 'alt',
      promptOverrides: { 'agy-auto-options': 'top override' },
    });

    const merged = parseDshCompatImport({ json: payload, current, mode: 'merge' });
    expect(merged.result.promptSets).toBe(2);
    expect(merged.result.prompts).toBe(2); // active alt: story + top agy-auto-options
    expect(merged.compat.activePromptSetId).toBe('alt');
    const mergedAlt = merged.compat.promptSets.find((set) => set.id === 'alt');
    expect(mergedAlt?.name).toBe('备选（新）');
    expect(mergedAlt?.prompts).toEqual({
      story: 'new alt',
      'agy-auto-options': 'top override',
    });
    const mergedExtra = merged.compat.promptSets.find((set) => set.id === 'extra');
    expect(mergedExtra?.prompts['card-workspace']).toBe('new workspace');
    expect(merged.compat.promptSets.find((set) => set.id === 'default')?.prompts['script-story']).toBe(
      'old script',
    );

    const replaced = parseDshCompatImport({ json: payload, current, mode: 'replace' });
    expect(replaced.result.promptSets).toBe(2);
    expect(replaced.compat.promptSets.map((set) => set.id)).toEqual(['alt', 'extra']);
    expect(replaced.compat.activePromptSetId).toBe('alt');
    expect(replaced.compat.promptSets[0].prompts).toEqual({
      story: 'new alt',
      'agy-auto-options': 'top override',
    });
    expect(replaced.compat.promptSets[1].prompts['card-workspace']).toBe('new workspace');
    expect(replaced.compat.promptSets.some((set) => set.id === 'default')).toBe(false);
    expect(replaced.compat.features.storyPrompt).toBe(true);
  });

  it('merges into current and fully replaces current in replace mode', () => {
    const current = defaultCompatWith({
      features: { storyPrompt: false, statusBarMode: 'all' },
      promptSets: [
        {
          id: 'default',
          name: '我的方案',
          prompts: { story: 'old story', 'script-story': 'old script' },
        },
      ],
      guides: [{ id: 'g-keep', name: '保留指南', content: 'keep', enabled: true }],
      writingSkills: [{ id: 's-keep', name: '保留技能', content: 'keep skill', keywords: 'keep' }],
      styleReferenceSample: 'keep sample',
      importedFrom: 'original-import',
    });
    const payload = JSON.stringify({
      promptOverrides: { story: 'new story' },
      features: { dialogueBubbles: true },
      guides: [{ name: '新指南', content: 'new guide' }],
      writingSkills: [{ name: '新技能', content: 'new skill', keywords: 'new' }],
    });

    const merged = parseDshCompatImport({ json: payload, current, mode: 'merge' });
    expect(merged.compat.features.storyPrompt).toBe(false);
    expect(merged.compat.features.statusBarMode).toBe('all');
    expect(merged.compat.features.dialogueBubbles).toBe(true);
    expect(getActivePromptSet(merged.compat).name).toBe('我的方案');
    expect(getActivePromptSet(merged.compat).prompts).toEqual({
      story: 'new story',
      'script-story': 'old script',
    });
    expect(merged.compat.guides.map((guide) => guide.id)).toEqual(['g-keep', 'guide-1']);
    expect(merged.compat.writingSkills.map((skill) => skill.id)).toEqual(['s-keep', 'skill-1']);
    expect(merged.compat.styleReferenceSample).toBe('keep sample');
    expect(merged.compat.importedFrom).toBe('original-import');
    expect(merged.result.guides).toBe(1);
    expect(merged.result.writingSkills).toBe(1);
    expect(merged.result.settings).toBe(1);

    const replaced = parseDshCompatImport({ json: payload, current, mode: 'replace' });
    expect(replaced.compat.features.storyPrompt).toBe(true);
    expect(replaced.compat.features.statusBarMode).toBe('sidebar');
    expect(replaced.compat.features.dialogueBubbles).toBe(true);
    expect(getActivePromptSet(replaced.compat).name).toBe('默认方案');
    expect(getActivePromptSet(replaced.compat).prompts).toEqual({ story: 'new story' });
    expect(replaced.compat.guides).toEqual([
      { id: 'guide-1', name: '新指南', content: 'new guide', enabled: true },
    ]);
    expect(replaced.compat.writingSkills).toEqual([
      {
        id: 'skill-1',
        name: '新技能',
        description: '',
        content: 'new skill',
        enabled: true,
        keywords: ['new'],
      },
    ]);
    expect(replaced.compat.styleReferenceSample).toBe('');
    expect(replaced.compat.importedFrom).toBeUndefined();
  });

  it('round-trips an exported bundle exactly', () => {
    const compat = normalizeDshTavernCompat({
      enabled: false,
      features: {
        storyPrompt: false,
        candidateDismissMode: 'after-fill',
        statusBarMode: 'all',
        writerCommitMode: 'mcp_tool',
        dialogueBubbles: true,
      },
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: { story: 'bundle story', 'system-append': '' },
        },
        {
          id: 'alt',
          name: '备选方案',
          prompts: { 'card-workspace': 'bundle workspace', 'agy-auto-options': 'bundle options' },
        },
      ],
      activePromptSetId: 'alt',
      guides: [{ id: 'g1', name: '指南一', content: 'guide content', enabled: false }],
      writingSkills: [
        {
          id: 's1',
          name: '技能一',
          description: '说明',
          content: 'skill content',
          enabled: true,
          keywords: 'a,b',
        },
      ],
      styleReferenceSample: 'sample',
      importedFrom: 'unit-test',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const exported = exportDshCompatBundle(compat);
    const outer = JSON.parse(exported) as Record<string, unknown>;
    expect(outer.format).toBe('tavern-in-agy-dsh-compat');
    expect(outer.version).toBe(1);
    expect(typeof outer.exportedAt).toBe('string');
    expect(outer.compat).toEqual(compat);

    const { compat: reimported, result } = parseDshCompatImport({ json: exported, mode: 'replace' });
    expect(reimported).toEqual(compat);
    expect(result.source).toBe('tavern-in-agy-dsh-compat');
    expect(result.promptSets).toBe(2);
    expect(result.prompts).toBe(2);
    expect(result.guides).toBe(1);
    expect(result.writingSkills).toBe(1);
    expect(result.settings).toBe(DSH_FEATURE_DEFINITIONS.length);
    expect(result.ignored).toEqual([]);
  });

  it('merges an exported bundle into current by id', () => {
    const current = defaultCompatWith({
      features: { storyPrompt: false },
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'current story', 'script-story': 'keep' } }],
      guides: [{ id: 'g-keep', name: 'Keep', content: 'keep', enabled: true }],
    });
    const bundle = normalizeDshTavernCompat({
      features: { dialogueBubbles: true },
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'bundle story' } }],
      guides: [{ id: 'g-keep', name: 'Replaced', content: 'replaced', enabled: false }],
    });
    const { compat, result } = parseDshCompatImport({
      json: exportDshCompatBundle(bundle),
      current,
      mode: 'merge',
    });
    expect(result.source).toBe('tavern-in-agy-dsh-compat');
    expect(result.promptSets).toBe(1);
    expect(result.prompts).toBe(1);
    // The exported bundle carries the full normalized feature map, so its storyPrompt=true replaces current.
    expect(compat.features.storyPrompt).toBe(true);
    expect(compat.features.dialogueBubbles).toBe(true);
    expect(getActivePromptSet(compat).prompts).toEqual({ story: 'bundle story', 'script-story': 'keep' });
    expect(compat.guides).toContainEqual({ id: 'g-keep', name: 'Replaced', content: 'replaced', enabled: false });
  });

  it('treats a blank imported prompt as restoring the default, while system-append keeps an empty override', () => {
    const current = defaultCompatWith({
      promptSets: [
        {
          id: 'default',
          name: '默认方案',
          prompts: { story: 'existing story', 'system-append': 'existing append', 'agy-auto-options': 'existing options' },
        },
      ],
    });
    const { compat, result } = parseDshCompatImport({
      json: JSON.stringify({
        promptOverrides: { story: '   ', 'system-append': '  ', 'agy-auto-options': '' },
      }),
      current,
      mode: 'merge',
    });
    const prompts = getActivePromptSet(compat).prompts;
    expect('story' in prompts).toBe(false);
    expect('agy-auto-options' in prompts).toBe(false);
    expect(prompts['system-append']).toBe('');
    expect(resolveDshPrompt({ dshTavernCompat: compat }, 'story')).toBe(
      getDshPromptDefinition('story')?.defaultText,
    );
    expect(result.prompts).toBe(1); // only the system-append override was written
  });

  it('returns the normalized current config when there is nothing to import', () => {
    const current = defaultCompatWith({
      promptSets: [{ id: 'default', name: '我的默认', prompts: { story: 'keep me' } }],
      guides: [{ name: 'Guide', content: 'c' }],
    });
    const merged = parseDshCompatImport({ current });
    expect(merged.result).toEqual({
      prompts: 0,
      guides: 0,
      writingSkills: 0,
      settings: 0,
      promptSets: 0,
      ignored: [],
      source: 'none',
    });
    expect(merged.compat).toEqual(current);
    expect(merged.compat.promptSets[0].name).toBe('我的默认');

    const replaced = parseDshCompatImport({ current, mode: 'replace' });
    expect(replaced.compat).toEqual(DEFAULT_DSH_TAVERN_COMPAT);
    expect(replaced.result.source).toBe('none');
  });

  it('rejects invalid JSON and non-object roots', () => {
    expect(() => parseDshCompatImport({ json: '{not json' })).toThrow(/JSON/);
    expect(() => parseDshCompatImport({ json: '[]' })).toThrow(/JSON 对象/);
    expect(() => parseDshCompatImport({ json: 'null' })).toThrow(/JSON 对象/);
  });

  it('reports prompt ids from promptSets that are unknown', () => {
    const { result, compat } = parseDshCompatImport({
      json: JSON.stringify({
        promptSets: [{ id: 'p1', name: 'P1', prompts: { story: 'ok', mysteryPrompt: 'nope' } }],
        activePromptSetId: 'p1',
      }),
      mode: 'replace',
    });
    expect(result.promptSets).toBe(1);
    expect(result.prompts).toBe(1);
    expect(result.ignored).toEqual(['mysteryPrompt']);
    expect(getActivePromptSet(compat).prompts).toEqual({ story: 'ok' });
  });
});
