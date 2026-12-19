import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TavernStorage } from '../src/core/storage.js';
import { normalizeDshTavernCompat } from '../src/core/dsh-feature-center.js';
import {
  importDshCompatConfig,
  readLocalDshPrompts,
  saveDshCompatConfig,
} from '../src/agy/dsh-compat-actions.js';

const tempDirs: string[] = [];
const previousPromptDir = process.env.DSH_TAVERN_PROMPTS_DIR;

function makeStorage(): TavernStorage {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-dsh-actions-'));
  tempDirs.push(dir);
  return new TavernStorage(dir);
}

afterEach(() => {
  if (previousPromptDir === undefined) {
    delete process.env.DSH_TAVERN_PROMPTS_DIR;
  } else {
    process.env.DSH_TAVERN_PROMPTS_DIR = previousPromptDir;
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('DSH feature center actions', () => {
  it('saves normalized compat and syncs legacy switches', () => {
    const storage = makeStorage();
    const compat = normalizeDshTavernCompat({
      features: {
        autoOptions: false,
        sceneImages: false,
        statusBarMode: 'off',
        writerCommitMode: 'mcp_tool',
      },
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'custom story prompt' } }],
      activePromptSetId: 'default',
    });
    const saved = saveDshCompatConfig(storage, compat);
    const config = storage.getConfig();
    expect(saved.features.autoOptions).toBe(false);
    expect(config.autoOptionsInReply).toBe(false);
    expect((config.imageGeneration as { enabled?: boolean } | undefined)?.enabled).toBe(false);
    expect(config.statusBarMode).toBe('off');
    expect(config.writerCommitMode).toBe('mcp_tool');
    expect(config.dshTavernCompat?.promptSets[0]?.prompts.story).toBe('custom story prompt');
  });

  it('imports DSH promptOverrides and settings from JSON', () => {
    const storage = makeStorage();
    const outcome = importDshCompatConfig(storage, {
      mode: 'merge',
      json: JSON.stringify({
        promptOverrides: { story: 'imported story prompt' },
        systemPrompts: [{ name: 'candidate-story', text: 'imported candidate prompt' }],
        candidateDismissMode: 'after-fill',
        candidateAutoGenerate: false,
        systemAppendEnabled: false,
        backgroundTasks: { posture: false, styleReference: false },
      }),
    });
    const config = storage.getConfig();
    expect(outcome.result.prompts).toBeGreaterThanOrEqual(2);
    const compat = config.dshTavernCompat!;
    expect(compat.promptSets.find((set) => set.id === compat.activePromptSetId)?.prompts.story).toBe(
      'imported story prompt',
    );
    expect(compat.promptSets.find((set) => set.id === compat.activePromptSetId)?.prompts['candidate-story']).toBe(
      'imported candidate prompt',
    );
    expect(compat.features.candidateDismissMode).toBe('after-fill');
    expect(compat.features.autoOptions).toBe(false);
    expect(compat.features.systemAppend).toBe(false);
    expect(compat.features.posture).toBe(false);
    expect(compat.features.styleReference).toBe(false);
    expect(config.autoOptionsInReply).toBe(false);
  });

  it('imports prompts from a local DSH prompt directory', () => {
    const promptsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-dsh-prompts-'));
    tempDirs.push(promptsDir);
    fs.writeFileSync(path.join(promptsDir, 'story.md'), 'local DSH story prompt\n', 'utf8');
    fs.writeFileSync(path.join(promptsDir, 'system-append.md'), 'local system append\n', 'utf8');
    process.env.DSH_TAVERN_PROMPTS_DIR = promptsDir;

    const local = readLocalDshPrompts();
    expect(local.dir).toBe(promptsDir);
    expect(local.prompts.story).toBe('local DSH story prompt');
    expect(local.prompts['system-append']).toBe('local system append');

    const storage = makeStorage();
    const outcome = importDshCompatConfig(storage, { fromLocal: true, mode: 'replace' });
    expect(outcome.result.source.startsWith('local:')).toBe(true);
    expect(outcome.result.prompts).toBeGreaterThanOrEqual(2);
    const compat = storage.getConfig().dshTavernCompat!;
    const active = compat.promptSets.find((set) => set.id === compat.activePromptSetId);
    expect(active?.prompts.story).toBe('local DSH story prompt');
    expect(active?.prompts['system-append']).toBe('local system append');
  });

  it('supports replace mode without keeping previous prompt overrides', () => {
    const storage = makeStorage();
    const seeded = normalizeDshTavernCompat({
      promptSets: [{ id: 'default', name: '默认方案', prompts: { story: 'old override' } }],
      activePromptSetId: 'default',
    });
    saveDshCompatConfig(storage, seeded);
    const outcome = importDshCompatConfig(storage, {
      mode: 'replace',
      json: JSON.stringify({ prompts: { 'candidate-story': 'fresh candidate prompt' } }),
    });
    const compat = storage.getConfig().dshTavernCompat!;
    const active = compat.promptSets.find((set) => set.id === compat.activePromptSetId);
    expect(active?.prompts.story).toBeUndefined();
    expect(active?.prompts['candidate-story']).toBe('fresh candidate prompt');
    expect(outcome.result.prompts).toBe(1);
  });
});
