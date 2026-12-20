import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { TavernStorage } from '../src/core/storage.js';
import { buildStoryHistoryIndex } from '../src/core/story-history.js';
import {
  applyCreateStory,
  applyDeleteStory,
  applyOpenStory,
  applyRenameStory,
  deleteStorySlotEverywhere,
} from '../src/agy/story-history-actions.js';
import type { CharacterCard, StoryTurn, TavernConfig } from '../src/core/types.js';

function makeCard(id: string, name: string, avatarDataUrl?: string): CharacterCard {
  return {
    id,
    name,
    description: '',
    personality: '',
    scenario: '',
    firstMessage: '',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    avatarDataUrl,
    importedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** Write a story JSONL file directly so createdAt values are deterministic. */
function writeTurns(
  dir: string,
  storyKey: string,
  turns: Array<Pick<StoryTurn, 'narrative' | 'createdAt'> & Partial<StoryTurn>>,
) {
  const storiesDir = path.join(dir, 'stories');
  fs.mkdirSync(storiesDir, { recursive: true });
  const lines = turns.map((turn, i) =>
    JSON.stringify({ turnId: `turn-${i + 1}`, index: i + 1, ...turn }),
  );
  fs.writeFileSync(path.join(storiesDir, `${storyKey}.jsonl`), `${lines.join('\n')}\n`, 'utf8');
}

describe('buildStoryHistoryIndex', () => {
  let dir: string;
  let storage: TavernStorage;
  let storyLog: StoryLogStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-story-history-'));
    storage = new TavernStorage(dir);
    storyLog = new StoryLogStore(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('indexes multiple slots of one card with counts, timestamps, previews and active flag', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '第一楼', createdAt: '2026-01-01T10:00:00.000Z' },
      { narrative: '第二楼', createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: '番外篇', createdAt: '2026-01-03T10:00:00.000Z' },
    ]);
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 's1' } });

    // storyLog omitted: the index creates its own StoryLogStore from storage.rootDir.
    const index = buildStoryHistoryIndex(storage);

    expect(index.activeCardId).toBe('card-a');
    expect(index.activeChatSlot).toBe('s1');
    expect(index.totalStories).toBe(2);
    expect(Number.isNaN(Date.parse(index.generatedAt))).toBe(false);
    expect(index.groups).toHaveLength(1);
    const group = index.groups[0];
    expect(group.cardId).toBe('card-a');
    expect(group.name).toBe('角色甲');
    expect(group.avatarSize).toBe(0);
    expect(group.storyCount).toBe(2);
    expect(group.latestUpdatedAt).toBe('2026-01-03T10:00:00.000Z');
    expect(group.slots.map((s) => s.slotId)).toEqual(['s1', 'default']);

    expect(group.slots[0]).toEqual({
      slotId: 's1',
      storyKey: resolveStoryKey('card-a', 's1'),
      title: '',
      preview: '番外篇',
      turnCount: 1,
      startedAt: '2026-01-03T10:00:00.000Z',
      updatedAt: '2026-01-03T10:00:00.000Z',
      isActive: true,
    });
    expect(group.slots[1]).toEqual({
      slotId: 'default',
      storyKey: resolveStoryKey('card-a'),
      title: '',
      preview: '第二楼',
      turnCount: 2,
      startedAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-02T10:00:00.000Z',
      isActive: false,
    });
  });

  it('filters an empty inactive default slot but keeps empty non-default and active default slots', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    storage.saveCard(makeCard('card-b', '角色乙'));
    const created = storyLog.createSlot('card-a');
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': created.slotId } });

    const index = buildStoryHistoryIndex(storage, storyLog);
    const groupA = index.groups.find((g) => g.cardId === 'card-a')!;
    // Empty default is filtered; empty non-default slot stays and is active.
    expect(groupA.slots.map((s) => s.slotId)).toEqual([created.slotId]);
    expect(groupA.slots[0]).toMatchObject({
      slotId: created.slotId,
      storyKey: created.storyKey,
      preview: '',
      turnCount: 0,
      isActive: true,
    });
    // Empty slot falls back to file mtime for both timestamps.
    expect(groupA.slots[0].startedAt).not.toBe('');
    expect(groupA.slots[0].startedAt).toBe(groupA.slots[0].updatedAt);

    // Empty default of an unrelated card is filtered out entirely.
    const groupB = index.groups.find((g) => g.cardId === 'card-b')!;
    expect(groupB.storyCount).toBe(0);
    expect(groupB.slots).toEqual([]);
    expect(groupB.latestUpdatedAt).toBe('');
    expect(index.totalStories).toBe(1);

    // Make the empty default slot active: it must now be kept.
    storage.saveConfig({ activeChatSlots: { 'card-a': 'default' } });
    const second = buildStoryHistoryIndex(storage, storyLog);
    const groupA2 = second.groups.find((g) => g.cardId === 'card-a')!;
    expect(groupA2.slots.map((s) => s.slotId).sort()).toEqual(['default', created.slotId].sort());
    expect(groupA2.slots.find((s) => s.slotId === 'default')).toMatchObject({
      isActive: true,
      turnCount: 0,
      preview: '',
    });
    expect(groupA2.slots.find((s) => s.slotId === created.slotId)?.isActive).toBe(false);
    expect(second.activeChatSlot).toBe('default');
  });

  it('falls back activeChatSlot to default when the configured slot file is missing', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 'ghost-slot' } });

    const index = buildStoryHistoryIndex(storage, storyLog);

    expect(index.activeCardId).toBe('card-a');
    expect(index.activeChatSlot).toBe('default');
    // Active default (even with 0 turns) is kept and marked active.
    const group = index.groups.find((g) => g.cardId === 'card-a')!;
    expect(group.slots.map((s) => s.slotId)).toEqual(['default']);
    expect(group.slots[0].isActive).toBe(true);
  });

  it('groups all cards, sorts by latest update, keeps zero-story cards last, and counts avatar size', () => {
    const avatar = 'data:image/png;base64,AAAA';
    storage.saveCard(makeCard('card-a', '角色甲', avatar));
    storage.saveCard(makeCard('card-b', '角色乙'));
    storage.saveCard(makeCard('card-zed', 'Zed'));
    storage.saveCard(makeCard('card-alice', 'Alice'));
    storage.saveCard(makeCard('card-bob', 'Bob'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '甲的故事', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-b'), [
      { narrative: '乙的故事', createdAt: '2026-01-05T10:00:00.000Z' },
    ]);
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 'default' } });

    const index = buildStoryHistoryIndex(storage, storyLog);

    expect(index.totalStories).toBe(2);
    expect(index.groups.map((g) => g.cardId)).toEqual([
      'card-b',
      'card-a',
      'card-alice',
      'card-bob',
      'card-zed',
    ]);
    const groupB = index.groups[0];
    expect(groupB.latestUpdatedAt).toBe('2026-01-05T10:00:00.000Z');
    expect(groupB.slots[0].isActive).toBe(false);
    const groupA = index.groups[1];
    expect(groupA.avatarSize).toBe(avatar.length);
    expect(groupA.latestUpdatedAt).toBe('2026-01-01T10:00:00.000Z');
    expect(groupA.slots[0].isActive).toBe(true);

    for (const zero of index.groups.slice(2)) {
      expect(zero.storyCount).toBe(0);
      expect(zero.slots).toEqual([]);
      expect(zero.latestUpdatedAt).toBe('');
      expect(zero.avatarSize).toBe(0);
    }
  });

  it('resolves titles from config.storyTitles for both default and named slots', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '主线楼', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: '支线楼', createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's2'), [
      { narrative: '无题楼', createdAt: '2026-01-03T10:00:00.000Z' },
    ]);
    storage.saveConfig({
      activeCardId: 'card-a',
      activeChatSlots: { 'card-a': 'default' },
      storyTitles: {
        [resolveStoryKey('card-a')]: '主线',
        [resolveStoryKey('card-a', 's1')]: '  支线  ',
      },
    });

    const index = buildStoryHistoryIndex(storage, storyLog);
    const slots = index.groups[0].slots;
    expect(slots.find((s) => s.slotId === 'default')?.title).toBe('主线');
    expect(slots.find((s) => s.slotId === 's1')?.title).toBe('支线');
    expect(slots.find((s) => s.slotId === 's2')?.title).toBe('');

    // Titles persist through config.json and survive a fresh storage instance.
    const fresh = new TavernStorage(dir);
    expect(fresh.getConfig().storyTitles).toEqual({
      [resolveStoryKey('card-a')]: '主线',
      [resolveStoryKey('card-a', 's1')]: '  支线  ',
    });
  });

  it('stays safe when an old config.json has no storyTitles field', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '旧存档', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 'default' } }),
      'utf8',
    );

    const fresh = new TavernStorage(dir);
    expect(fresh.getConfig().storyTitles === undefined || typeof fresh.getConfig().storyTitles === 'object').toBe(true);
    const index = buildStoryHistoryIndex(fresh);
    expect(index.groups[0].slots[0].title).toBe('');
  });

  it('builds previews from the last turn displayNarrative, strips tags, collapses whitespace and truncates to 120 chars', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a', 'tags'), [
      {
        narrative: 'fallback narrative',
        displayNarrative: '<p>Hello   <b>world</b></p>\n\n<wave_options>[{"label":"继续"}]</wave_options>',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 'long'), [
      { narrative: '字'.repeat(200), createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 'blank'), [
      { narrative: '   \n\t  ', createdAt: '2026-01-03T10:00:00.000Z' },
    ]);
    storage.saveConfig({ activeCardId: null });

    const index = buildStoryHistoryIndex(storage, storyLog);
    const slots = index.groups[0].slots;
    expect(slots.find((s) => s.slotId === 'tags')?.preview).toBe('Hello world [{"label":"继续"}]');
    const longPreview = slots.find((s) => s.slotId === 'long')!.preview;
    expect(longPreview).toBe('字'.repeat(120));
    expect(longPreview.length).toBe(120);
    expect(slots.find((s) => s.slotId === 'blank')?.preview).toBe('');
  });

  it('returns null active fields when no card is active', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '故事', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    const index = buildStoryHistoryIndex(storage, storyLog);
    expect(index.activeCardId).toBeNull();
    expect(index.activeChatSlot).toBeNull();
    expect(index.groups[0].slots[0].isActive).toBe(false);
  });
});

describe('story history action helpers', () => {
  let dir: string;
  let storage: TavernStorage;
  let storyLog: StoryLogStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-story-actions-unit-'));
    storage = new TavernStorage(dir);
    storyLog = new StoryLogStore(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function makeDeps() {
    const syncCalls: Array<{ storyKey: string; activeCardId: string | null }> = [];
    let clearCount = 0;
    const deps = {
      storage,
      storyLog,
      syncSessionToStoryKey: (config: TavernConfig, storyKey: string) => {
        syncCalls.push({ storyKey, activeCardId: config.activeCardId });
      },
      clearPendingSwipeArchive: () => {
        clearCount += 1;
      },
    };
    return { deps, syncCalls, clearCount: () => clearCount };
  }

  it('applyOpenStory switches card and slot, persists config, syncs session, clears pending swipe, and is idempotent', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    storage.saveCard(makeCard('card-b', '角色乙'));
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: 'A支线', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    storage.saveConfig({
      activeCardId: 'card-a',
      activeChatSlots: { 'card-a': 'default', 'card-b': 'default' },
    });
    const { deps, syncCalls, clearCount } = makeDeps();

    const result = applyOpenStory(deps, { cardId: 'card-a', slotId: 's1' });
    expect(result.changed).toBe(true);
    expect(result.storyKey).toBe(resolveStoryKey('card-a', 's1'));
    expect(result.config.activeCardId).toBe('card-a');
    expect(result.config.activeChatSlots).toEqual({ 'card-a': 's1', 'card-b': 'default' });
    expect(syncCalls).toEqual([
      { storyKey: resolveStoryKey('card-a', 's1'), activeCardId: 'card-a' },
    ]);
    expect(clearCount()).toBe(1);
    const stored = storage.getConfig();
    expect(stored.activeCardId).toBe('card-a');
    expect(stored.activeChatSlots?.['card-a']).toBe('s1');

    // Already active: no config write, no sync, no swipe-archive clear.
    const again = applyOpenStory(deps, { cardId: 'card-a', slotId: 's1' });
    expect(again.changed).toBe(false);
    expect(syncCalls).toHaveLength(1);
    expect(clearCount()).toBe(1);

    // Cross-card open switches the active card and preserves the other card's slot memory.
    const cross = applyOpenStory(deps, { cardId: 'card-b', slotId: 'default' });
    expect(cross.changed).toBe(true);
    expect(cross.config.activeCardId).toBe('card-b');
    expect(cross.config.activeChatSlots).toEqual({ 'card-a': 's1', 'card-b': 'default' });
    expect(syncCalls.at(-1)).toEqual({
      storyKey: resolveStoryKey('card-b', 'default'),
      activeCardId: 'card-b',
    });
  });

  it('applyOpenStory rejects unknown cards and slots with readable errors', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    const { deps, syncCalls, clearCount } = makeDeps();
    expect(() => applyOpenStory(deps, { cardId: 'missing', slotId: 'default' })).toThrow(/角色卡不存在/);
    expect(() => applyOpenStory(deps, { cardId: 'card-a', slotId: 'nope' })).toThrow(/剧情存档不存在/);
    expect(syncCalls).toEqual([]);
    expect(clearCount()).toBe(0);
  });

  it('applyCreateStory creates a slot for the requested or active card, activates it, syncs and clears pending swipe', async () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    storage.saveCard(makeCard('card-b', '角色乙'));
    storage.saveConfig({
      activeCardId: 'card-a',
      activeChatSlots: { 'card-a': 'default', 'card-b': 'default' },
    });
    const { deps, syncCalls, clearCount } = makeDeps();

    const created = applyCreateStory(deps, { cardId: 'card-b' });
    expect(created.config.activeCardId).toBe('card-b');
    expect(created.config.activeChatSlots).toEqual({ 'card-a': 'default', 'card-b': created.slotId });
    expect(created.storyKey).toBe(resolveStoryKey('card-b', created.slotId));
    expect(syncCalls).toEqual([{ storyKey: created.storyKey, activeCardId: 'card-b' }]);
    expect(clearCount()).toBe(1);
    expect(storyLog.listSlots('card-b', created.slotId).some((s) => s.slotId === created.slotId)).toBe(true);
    expect(storage.getConfig().activeCardId).toBe('card-b');

    await new Promise((resolve) => setTimeout(resolve, 5));
    // Omitting cardId targets the active card (now card-b).
    const second = applyCreateStory(deps, {});
    expect(second.config.activeCardId).toBe('card-b');
    expect(second.config.activeChatSlots?.['card-b']).toBe(second.slotId);
    expect(second.config.activeChatSlots?.['card-a']).toBe('default');
    expect(second.slotId).not.toBe(created.slotId);
    expect(syncCalls.at(-1)?.storyKey).toBe(second.storyKey);
  });

  it('applyCreateStory throws when there is no target card', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    const { deps, syncCalls } = makeDeps();
    expect(() => applyCreateStory(deps, {})).toThrow(/没有激活的角色卡/);
    expect(() => applyCreateStory(deps, { cardId: 'missing' })).toThrow(/角色卡不存在/);
    expect(syncCalls).toEqual([]);
  });

  it('applyRenameStory trims, truncates to 80, maps default and named slots to their storyKey, clears on empty, and leaves active state unchanged', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '主线', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: '支线', createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 's1' } });
    const { deps, syncCalls, clearCount } = makeDeps();

    const idx = applyRenameStory(deps, { cardId: 'card-a', slotId: 'default', title: '  主线标题  ' });
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a')]).toBe('主线标题');
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's1')]).toBeUndefined();
    expect(idx.groups[0].slots.find((s) => s.slotId === 'default')?.title).toBe('主线标题');
    expect(idx.activeChatSlot).toBe('s1');
    expect(syncCalls).toEqual([]);
    expect(clearCount()).toBe(0);

    const longTitle = applyRenameStory(deps, {
      cardId: 'card-a',
      slotId: 's1',
      title: '长'.repeat(120),
    });
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's1')]).toBe('长'.repeat(80));
    expect(longTitle.groups[0].slots.find((s) => s.slotId === 's1')?.title).toBe('长'.repeat(80));

    // Clearing removes only that key and keeps the sibling title.
    const cleared = applyRenameStory(deps, { cardId: 'card-a', slotId: 'default', title: '   ' });
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a')]).toBeUndefined();
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's1')]).toBe('长'.repeat(80));
    expect(cleared.groups[0].slots.find((s) => s.slotId === 'default')?.title).toBe('');

    expect(() => applyRenameStory(deps, { cardId: 'card-a', slotId: 'nope', title: 'x' })).toThrow(/剧情存档不存在/);
    expect(() => applyRenameStory(deps, { cardId: 'missing', slotId: 'default', title: 'x' })).toThrow(/角色卡不存在/);
  });

  it('deleteStorySlotEverywhere removes story, branch metadata, analyzer data and scoped variables for that story only', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    const storyKey = resolveStoryKey('card-a', 's1');
    const siblingKey = resolveStoryKey('card-a', 's2');
    writeTurns(dir, storyKey, [{ narrative: '一', createdAt: '2026-01-01T10:00:00.000Z' }]);
    writeTurns(dir, siblingKey, [{ narrative: '二', createdAt: '2026-01-02T10:00:00.000Z' }]);
    const forked = storyLog.forkSlotAtTurn({
      cardId: 'card-a',
      fromSlotId: 's1',
      turnId: 'turn-1',
      label: '分支',
    });
    storage.saveChatAnalysisLorebook(storyKey, {
      id: 'lb1',
      name: 'lb',
      scanDepth: 1,
      tokenBudget: 100,
      recursiveScanning: false,
      maxRecursionSteps: 0,
      entries: [],
      importedAt: '2026-01-01T00:00:00.000Z',
    });
    storage.saveStoryAnalyzerState(storyKey, {} as never);
    storage.saveStoryTableDatabase(storyKey, {} as never);
    const session = storage.getSession('default');
    session.scopedVariables = {
      chatByStoryKey: { [storyKey]: { a: 1 }, [siblingKey]: { b: 2 } },
      scriptByStoryKey: { [storyKey]: { s: { x: 1 } }, [siblingKey]: { t: { y: 2 } } },
    };
    storage.saveSession(session);

    const returnedKey = deleteStorySlotEverywhere(storage, storyLog, 'card-a', 's1');

    expect(returnedKey).toBe(storyKey);
    expect(storyLog.readTurns(storyKey)).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'stories', `${storyKey}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'chat-lorebooks', `${storyKey}.json`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'analyzer-state', `${storyKey}.json`))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'table-db', `${storyKey}.json`))).toBe(false);
    // Deleted slot's branch record is gone; the surviving fork slot keeps its record.
    expect(storyLog.listSlotBranches('card-a').some((b) => b.slotId === 's1')).toBe(false);
    expect(storyLog.listSlotBranches('card-a').some((b) => b.slotId === forked.slotId)).toBe(true);
    // Sibling story and its scoped variables stay untouched.
    expect(storyLog.readTurns(siblingKey)).toHaveLength(1);
    const scoped = storage.getSession('default').scopedVariables;
    expect(scoped?.chatByStoryKey?.[storyKey]).toBeUndefined();
    expect(scoped?.scriptByStoryKey?.[storyKey]).toBeUndefined();
    expect(scoped?.chatByStoryKey?.[siblingKey]).toEqual({ b: 2 });
    expect(scoped?.scriptByStoryKey?.[siblingKey]).toEqual({ t: { y: 2 } });
  });

  it('applyDeleteStory cleans data and titles, falls back to default, and syncs only when the active story is deleted', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    storage.saveCard(makeCard('card-b', '角色乙'));
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: 'A s1', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's2'), [
      { narrative: 'A s2', createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-b', 'b1'), [
      { narrative: 'B b1', createdAt: '2026-01-03T10:00:00.000Z' },
    ]);
    storage.saveConfig({
      activeCardId: 'card-a',
      activeChatSlots: { 'card-a': 's1', 'card-b': 'b1' },
      storyTitles: {
        [resolveStoryKey('card-a', 's1')]: '将被删',
        [resolveStoryKey('card-a', 's2')]: '保留',
        [resolveStoryKey('card-b', 'b1')]: 'B标题',
      },
      activeGreetingIndices: {
        [resolveStoryKey('card-a', 's1')]: 2,
        [resolveStoryKey('card-a', 's2')]: 1,
      },
    });
    const { deps, syncCalls } = makeDeps();

    // Non-active story of the active card: cleanup + title removal, no fallback, no sync.
    const nonActive = applyDeleteStory(deps, { cardId: 'card-a', slotId: 's2' });
    expect(nonActive.synced).toBe(false);
    expect(storage.getConfig().activeChatSlots?.['card-a']).toBe('s1');
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's2')]).toBeUndefined();
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's1')]).toBe('将被删');
    expect(storage.getConfig().activeGreetingIndices?.[resolveStoryKey('card-a', 's2')]).toBeUndefined();
    expect(storage.getConfig().activeGreetingIndices?.[resolveStoryKey('card-a', 's1')]).toBe(2);
    expect(syncCalls).toEqual([]);
    expect(storyLog.getFileRevision(resolveStoryKey('card-a', 's2'))?.exists).toBe(false);

    // Active story of the active card: slot falls back to default and the session syncs to default.
    const active = applyDeleteStory(deps, { cardId: 'card-a', slotId: 's1' });
    expect(active.synced).toBe(true);
    expect(storage.getConfig().activeChatSlots?.['card-a']).toBe('default');
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a', 's1')]).toBeUndefined();
    expect(storage.getConfig().activeGreetingIndices?.[resolveStoryKey('card-a', 's1')]).toBeUndefined();
    expect(syncCalls).toEqual([
      { storyKey: resolveStoryKey('card-a', 'default'), activeCardId: 'card-a' },
    ]);

    // Remembered active slot of a non-active card: its slot memory falls back without syncing the session.
    const otherCard = applyDeleteStory(deps, { cardId: 'card-b', slotId: 'b1' });
    expect(otherCard.synced).toBe(false);
    expect(storage.getConfig().activeChatSlots?.['card-b']).toBe('default');
    expect(storage.getConfig().activeCardId).toBe('card-a');
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-b', 'b1')]).toBeUndefined();
    expect(syncCalls).toHaveLength(1);

    expect(() => applyDeleteStory(deps, { cardId: 'missing', slotId: 'default' })).toThrow(/角色卡不存在/);
    expect(() => applyDeleteStory(deps, { cardId: 'card-a', slotId: 'nope' })).toThrow(/剧情存档不存在/);
  });

  it('applyDeleteStory treats a stale configured slot as a fallback to default when deleting the active default story', () => {
    storage.saveCard(makeCard('card-a', '角色甲'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '默认剧情', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    storage.saveConfig({ activeCardId: 'card-a', activeChatSlots: { 'card-a': 'ghost' } });
    const { deps, syncCalls } = makeDeps();

    const result = applyDeleteStory(deps, { cardId: 'card-a', slotId: 'default' });

    expect(result.synced).toBe(true);
    expect(storage.getConfig().activeChatSlots?.['card-a']).toBe('default');
    expect(syncCalls).toEqual([
      { storyKey: resolveStoryKey('card-a', 'default'), activeCardId: 'card-a' },
    ]);
  });
});

describe('story history app-only actions (MCP integration)', () => {
  let dir: string;
  let storage: TavernStorage;
  let storyLog: StoryLogStore;
  let client: Client;
  let server: typeof import('../src/agy/mcp-server.js')['server'];

  beforeEach(async () => {
    vi.resetModules();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-story-history-mcp-'));
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    storage = new TavernStorage(dir);
    storyLog = new StoryLogStore(dir);
    storage.saveCard(makeCard('card-a', '角色甲', 'data:image/png;base64,AAAA'));
    storage.saveCard(makeCard('card-b', '角色乙'));
    writeTurns(dir, resolveStoryKey('card-a'), [
      { narrative: '甲主线一楼', createdAt: '2026-01-01T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-a', 's1'), [
      { narrative: '甲支线一楼', createdAt: '2026-01-02T10:00:00.000Z' },
    ]);
    writeTurns(dir, resolveStoryKey('card-b'), [
      { narrative: '乙主线一楼', createdAt: '2026-01-03T10:00:00.000Z' },
    ]);
    storage.saveConfig({
      activeCardId: 'card-a',
      activeChatSlots: { 'card-a': 'default', 'card-b': 'default' },
    });
    ({ server } = await import('../src/agy/mcp-server.js'));
    client = new Client({ name: 'story-history-actions', version: '1' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  }

  it('keeps exactly 8 top-level MCP tools and registers the new actions as app-only', async () => {
    const listed = await client.listTools();
    expect(listed.tools).toHaveLength(8);
    expect(listed.tools.some((t) => t.name.startsWith('story_app_') && t.name !== 'story_app_call')).toBe(false);
    expect(listed.tools.some((t) => t.name === 'story_app_call')).toBe(true);

    // Unknown action still fails; our new actions are reachable through the dispatcher.
    const unknown = await client.callTool({
      name: 'story_app_call',
      arguments: { action: 'story_app_nonexistent', params: {} },
    });
    expect(unknown.isError).toBe(true);
  });

  it('serves index, open, create, rename and delete with UI-shaped responses', async () => {
    const indexed = await call('story_app_story_index', {});
    expect(indexed.storyIndex.totalStories).toBe(3);
    expect(indexed.storyIndex.activeCardId).toBe('card-a');
    expect(indexed.storyIndex.activeChatSlot).toBe('default');
    expect(indexed.storyIndex.groups.map((g: any) => g.cardId)).toEqual(['card-b', 'card-a']);
    const groupA = indexed.storyIndex.groups.find((g: any) => g.cardId === 'card-a');
    expect(groupA.avatarSize).toBe('data:image/png;base64,AAAA'.length);
    expect(groupA.slots.find((s: any) => s.slotId === 'default')?.isActive).toBe(true);

    // Open another card's story.
    const opened = await call('story_app_open_story', { cardId: 'card-b', slotId: 'default' });
    expect(opened.config.activeCardId).toBe('card-b');
    expect(opened.config.activeChatSlots['card-b']).toBe('default');
    expect(opened.storyTurns.at(-1).narrative).toBe('乙主线一楼');

    // Open a named slot on card-a.
    const openedNamed = await call('story_app_open_story', { cardId: 'card-a', slotId: 's1' });
    expect(openedNamed.config.activeCardId).toBe('card-a');
    expect(openedNamed.config.activeChatSlots['card-a']).toBe('s1');
    expect(openedNamed.storyTurns.at(-1).narrative).toBe('甲支线一楼');

    // Open the active story again: idempotent bootstrap payload.
    const reopened = await call('story_app_open_story', { cardId: 'card-a', slotId: 's1' });
    expect(reopened.config.activeCardId).toBe('card-a');
    expect(reopened.storyTurns.at(-1).narrative).toBe('甲支线一楼');

    // Create a new story for card-b without switching to it first.
    const created = await call('story_app_create_story', { cardId: 'card-b' });
    expect(created.config.activeCardId).toBe('card-b');
    const newSlot = created.config.activeChatSlots['card-b'];
    expect(newSlot).not.toBe('default');
    expect(created.storyTurns).toEqual([]);
    expect(created.activeChatSlot).toBe(newSlot);

    // Rename the new story (trims and leaves active state unchanged).
    const renamed = await call('story_app_rename_story', {
      cardId: 'card-b',
      slotId: newSlot,
      title: '  新篇章  ',
    });
    const groupB = renamed.storyIndex.groups.find((g: any) => g.cardId === 'card-b');
    expect(groupB.slots.find((s: any) => s.slotId === newSlot)?.title).toBe('新篇章');
    expect(groupB.slots.find((s: any) => s.slotId === newSlot)?.isActive).toBe(true);
    expect(storage.getConfig().activeChatSlots?.['card-b']).toBe(newSlot);

    // Rename default slot of card-a, then clear it with a whitespace-only title.
    const renamedDefault = await call('story_app_rename_story', {
      cardId: 'card-a',
      slotId: 'default',
      title: '甲主线',
    });
    const groupADefault = renamedDefault.storyIndex.groups.find((g: any) => g.cardId === 'card-a');
    expect(groupADefault.slots.find((s: any) => s.slotId === 'default')?.title).toBe('甲主线');
    const cleared = await call('story_app_rename_story', {
      cardId: 'card-a',
      slotId: 'default',
      title: '   ',
    });
    const groupACleared = cleared.storyIndex.groups.find((g: any) => g.cardId === 'card-a');
    expect(groupACleared.slots.find((s: any) => s.slotId === 'default')?.title).toBe('');
    expect(storage.getConfig().storyTitles?.[resolveStoryKey('card-a')]).toBeUndefined();

    // Give the new card-b story a title, then delete it while active: title is cleaned,
    // slot falls back to default and bootstrap returns card-b's default story.
    await call('story_app_rename_story', { cardId: 'card-b', slotId: newSlot, title: '临时标题' });
    const deleted = await call('story_app_delete_story', { cardId: 'card-b', slotId: newSlot });
    expect(deleted.config.activeCardId).toBe('card-b');
    expect(deleted.config.activeChatSlots['card-b']).toBe('default');
    expect(deleted.config.storyTitles?.[resolveStoryKey('card-b', newSlot)]).toBeUndefined();
    expect(deleted.storyTurns.at(-1).narrative).toBe('乙主线一楼');

    const after = await call('story_app_story_index', {});
    const groupBAfter = after.storyIndex.groups.find((g: any) => g.cardId === 'card-b');
    expect(groupBAfter.slots.some((s: any) => s.slotId === newSlot)).toBe(false);

    // Deleting a non-active story of a non-active card leaves active state untouched.
    const deletedOther = await call('story_app_delete_story', { cardId: 'card-a', slotId: 's1' });
    expect(deletedOther.config.activeCardId).toBe('card-b');
    expect(deletedOther.config.activeChatSlots['card-a']).toBe('default');
    const afterOther = await call('story_app_story_index', {});
    const groupAAfter = afterOther.storyIndex.groups.find((g: any) => g.cardId === 'card-a');
    expect(groupAAfter.slots.some((s: any) => s.slotId === 's1')).toBe(false);
  });

  it('rejects unknown cards, unknown slots and oversized titles through the dispatcher', async () => {
    const missingCard = await client.callTool({
      name: 'story_app_call',
      arguments: { action: 'story_app_open_story', params: { cardId: 'nope', slotId: 'default' } },
    });
    expect(missingCard.isError).toBe(true);
    expect(JSON.stringify(missingCard.content)).toContain('角色卡不存在');

    const missingSlot = await client.callTool({
      name: 'story_app_call',
      arguments: { action: 'story_app_open_story', params: { cardId: 'card-a', slotId: 'nope' } },
    });
    expect(missingSlot.isError).toBe(true);
    expect(JSON.stringify(missingSlot.content)).toContain('剧情存档不存在');

    const tooLongTitle = await client.callTool({
      name: 'story_app_call',
      arguments: {
        action: 'story_app_rename_story',
        params: { cardId: 'card-a', slotId: 'default', title: 'x'.repeat(121) },
      },
    });
    expect(tooLongTitle.isError).toBe(true);

    const missingCreateTarget = await client.callTool({
      name: 'story_app_call',
      arguments: { action: 'story_app_create_story', params: { cardId: 'nope' } },
    });
    expect(missingCreateTarget.isError).toBe(true);
    expect(JSON.stringify(missingCreateTarget.content)).toContain('角色卡不存在');

    const emptyCardId = await client.callTool({
      name: 'story_app_call',
      arguments: { action: 'story_app_open_story', params: { cardId: '', slotId: 'default' } },
    });
    expect(emptyCardId.isError).toBe(true);
  });
});
