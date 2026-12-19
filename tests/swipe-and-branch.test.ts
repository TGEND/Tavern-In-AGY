import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSillyTavernChatJsonl } from '../src/core/st-chat-importer.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey, getTurnSwipeVersions } from '../src/core/story-log.js';
import type { StoryTurn } from '../src/core/types.js';
import { commitStoryTurn } from '../src/agy/commit-turn.js';
import {
  captureReplayArchive,
  switchStorySwipe,
  forkSlotAtTurn,
  listSlotBranches,
  deleteBranchSlot,
} from '../src/agy/swipe-branch-actions.js';

const tempDirs: string[] = [];

function createTemp(): { dir: string; storage: TavernStorage; storyLog: StoryLogStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-swipe-branch-'));
  tempDirs.push(dir);
  return { dir, storage: new TavernStorage(dir), storyLog: new StoryLogStore(dir) };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ST chat import swipes', () => {
  it('imports assistant swipes/swipe_id and aligns message options to the selected swipe', () => {
    const lines = [
      JSON.stringify({ user_name: 'Alice', character_name: 'Bob' }),
      JSON.stringify({ is_user: true, mes: '继续' }),
      JSON.stringify({
        is_user: false,
        swipe_id: 1,
        swipes: ['旧版正文<memory_summary>旧摘要</memory_summary>', '新版正文'],
        mes: '新版正文',
        options: [{ type: 'action', text: '前进' }],
      }),
    ];
    const res = parseSillyTavernChatJsonl(lines.join('\n'));
    expect(res.turns).toHaveLength(1);
    const turn = res.turns[0];
    expect(turn.narrative).toBe('新版正文');
    expect(turn.memorySummary).toBeUndefined();
    expect(turn.swipes).toEqual(['旧版正文<memory_summary>旧摘要</memory_summary>', '新版正文']);
    expect(turn.swipeId).toBe(1);
    expect(turn.options).toEqual([{ label: 'action', category: 'action', text: '前进' }]);
    expect(turn.swipeOptions).toEqual([null, [{ label: 'action', category: 'action', text: '前进' }]]);
  });

  it('keeps message-level options and behavior when swipes has at most one entry', () => {
    const lines = [
      JSON.stringify({
        is_user: false,
        swipe_id: 0,
        swipes: ['唯一版本'],
        mes: '唯一版本',
        options: [{ type: 'scene', text: '留在这里' }],
      }),
    ];
    const res = parseSillyTavernChatJsonl(lines.join('\n'));
    const turn = res.turns[0];
    expect(turn.narrative).toBe('唯一版本');
    expect(turn.swipes).toBeUndefined();
    expect(turn.swipeId).toBeUndefined();
    expect(turn.swipeOptions).toBeUndefined();
    expect(turn.options).toEqual([{ label: 'scene', category: 'scene', text: '留在这里' }]);
  });
});

describe('StoryLogStore swipe switching', () => {
  const baseTurn = (): StoryTurn => ({
    turnId: 't1',
    index: 1,
    userMessage: '继续',
    narrative: '旧版正文',
    options: [{ label: '旧', category: '行动', text: '旧选项' }],
    swipes: ['旧版正文', '新版正文<update>_.set("hp", 2);</update>'],
    swipeId: 0,
    swipeOptions: [
      [{ label: '旧', category: '行动', text: '旧选项' }],
      [{ label: '新', category: '行动', text: '新选项' }],
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
  });

  it('normalizes versions from swipes or from displayNarrative/narrative', () => {
    expect(getTurnSwipeVersions(baseTurn())).toEqual([
      '旧版正文',
      '新版正文<update>_.set("hp", 2);</update>',
    ]);
    expect(
      getTurnSwipeVersions({
        turnId: 't2',
        index: 2,
        narrative: 'cleaned',
        displayNarrative: 'raw with tags',
        createdAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toEqual(['raw with tags']);
  });

  it('switches narrative/displayNarrative and aligned options, and rejects invalid indices', () => {
    const { storyLog } = createTemp();
    const storyKey = resolveStoryKey('card-swipe', 'default');
    storyLog.replaceTurns(storyKey, [baseTurn()]);

    const switched = storyLog.switchTurnSwipe(storyKey, 't1', 1);
    expect(switched[0].swipeId).toBe(1);
    expect(switched[0].narrative).toBe('新版正文');
    expect(switched[0].displayNarrative).toBe('新版正文<update>_.set("hp", 2);</update>');
    expect(switched[0].options).toEqual([{ label: '新', category: '行动', text: '新选项' }]);

    const persisted = storyLog.readTurns(storyKey);
    expect(persisted[0].swipeId).toBe(1);
    expect(persisted[0].narrative).toBe('新版正文');

    const back = storyLog.switchTurnSwipe(storyKey, 't1', 0);
    expect(back[0].swipeId).toBe(0);
    expect(back[0].narrative).toBe('旧版正文');
    expect(back[0].displayNarrative).toBeUndefined();
    expect(back[0].options).toEqual([{ label: '旧', category: '行动', text: '旧选项' }]);

    const rejected = storyLog.switchTurnSwipe(storyKey, 't1', 9);
    expect(rejected[0].swipeId).toBe(0);
    expect(rejected[0].narrative).toBe('旧版正文');
    expect(storyLog.switchTurnSwipe(storyKey, 'missing', 0)).toEqual(rejected);
  });

  it('switchStorySwipe action updates shared session latestOptions', () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ activeCardId: 'card-swipe' });
    const storyKey = resolveStoryKey('card-swipe', 'default');
    storyLog.replaceTurns(storyKey, [baseTurn()]);

    const turns = switchStorySwipe(storage, storyLog, { turnId: 't1', swipeId: 1 });
    expect(turns[0].narrative).toBe('新版正文');
    expect(storage.getSession('default').latestOptions).toEqual([
      { label: '新', category: '行动', text: '新选项' },
    ]);
  });
});

describe('replay archive + commitStoryTurn swipe merging', () => {
  it('captures the current version, merges it with the regenerated floor, and clears the archive', async () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ enabled: true, activeCardId: 'card-roll' });
    const storyKey = resolveStoryKey('card-roll', 'default');

    const first = await commitStoryTurn(
      {
        narrative: '第一版正文',
        userMessage: '继续',
        options: [{ label: '甲', category: '行动', text: '选项甲' }],
      },
      storage,
      storyLog,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.turn.index).toBe(1);
    expect(first.turn.swipes).toBeUndefined();

    expect(captureReplayArchive(storage, storyLog, first.turn.turnId)).toBe(true);
    const archive = storage.getSession('default').pendingSwipeArchive;
    expect(archive).toMatchObject({
      turnId: first.turn.turnId,
      index: 1,
      userMessage: '继续',
      swipes: ['第一版正文'],
      swipeOptions: [[{ label: '甲', category: '行动', text: '选项甲' }]],
    });

    storyLog.rollbackToTurn(storyKey, first.turn.turnId, false);
    expect(storyLog.readTurns(storyKey)).toHaveLength(0);

    const second = await commitStoryTurn(
      {
        narrative: '第二版正文',
        userMessage: '继续',
        options: [{ label: '乙', category: '行动', text: '选项乙' }],
      },
      storage,
      storyLog,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.turn.index).toBe(1);
    expect(second.turn.swipes).toEqual(['第一版正文', '第二版正文']);
    expect(second.turn.swipeId).toBe(1);
    expect(second.turn.options).toEqual([{ label: '乙', category: '行动', text: '选项乙' }]);
    expect(second.turn.swipeOptions).toEqual([
      [{ label: '甲', category: '行动', text: '选项甲' }],
      [{ label: '乙', category: '行动', text: '选项乙' }],
    ]);
    expect(storage.getSession('default').pendingSwipeArchive).toBeUndefined();

    const rolledBackToFirst = storyLog.switchTurnSwipe(storyKey, second.turn.turnId, 0);
    expect(rolledBackToFirst[0].narrative).toBe('第一版正文');
    expect(rolledBackToFirst[0].options).toEqual([{ label: '甲', category: '行动', text: '选项甲' }]);
  });

  it('keeps every existing swipe + aligned options when replaying a floor that already has swipes', async () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ enabled: true, activeCardId: 'card-reroll' });
    const storyKey = resolveStoryKey('card-reroll', 'default');
    storyLog.replaceTurns(storyKey, [
      {
        turnId: 't1',
        index: 1,
        userMessage: '继续',
        narrative: '第二版正文',
        options: [{ label: '乙', category: '行动', text: '选项乙' }],
        swipes: ['第一版正文', '第二版正文'],
        swipeId: 1,
        swipeOptions: [
          [{ label: '甲', category: '行动', text: '选项甲' }],
          [{ label: '乙', category: '行动', text: '选项乙' }],
        ],
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]);

    expect(captureReplayArchive(storage, storyLog, 't1')).toBe(true);
    expect(storage.getSession('default').pendingSwipeArchive).toMatchObject({
      turnId: 't1',
      index: 1,
      userMessage: '继续',
      swipes: ['第一版正文', '第二版正文'],
      swipeOptions: [
        [{ label: '甲', category: '行动', text: '选项甲' }],
        [{ label: '乙', category: '行动', text: '选项乙' }],
      ],
    });
    storyLog.rollbackToTurn(storyKey, 't1', false);
    const third = await commitStoryTurn(
      {
        narrative: '第三版正文',
        userMessage: '继续',
        options: [{ label: '丙', category: '行动', text: '选项丙' }],
      },
      storage,
      storyLog,
    );
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.turn.swipes).toEqual(['第一版正文', '第二版正文', '第三版正文']);
    expect(third.turn.swipeId).toBe(2);
    expect(third.turn.swipeOptions).toEqual([
      [{ label: '甲', category: '行动', text: '选项甲' }],
      [{ label: '乙', category: '行动', text: '选项乙' }],
      [{ label: '丙', category: '行动', text: '选项丙' }],
    ]);
    expect(storage.getSession('default').pendingSwipeArchive).toBeUndefined();
  });

  it('clears a stale archive without merging when the user message or new index does not match', async () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ enabled: true, activeCardId: 'card-mismatch' });
    const storyKey = resolveStoryKey('card-mismatch', 'default');
    const first = await commitStoryTurn(
      { narrative: '第一版正文', userMessage: '继续' },
      storage,
      storyLog,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(captureReplayArchive(storage, storyLog, first.turn.turnId)).toBe(true);
    expect(captureReplayArchive(storage, storyLog, 'missing-turn')).toBe(false);

    // Index is 2 now (first turn still exists) while the archive targets index 1 -> no merge.
    const second = await commitStoryTurn(
      { narrative: '第二版正文', userMessage: '继续' },
      storage,
      storyLog,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.turn.swipes).toBeUndefined();
    expect(storage.getSession('default').pendingSwipeArchive).toBeUndefined();

    // Archive matches index but has a different user message -> no merge, still cleared.
    expect(captureReplayArchive(storage, storyLog, second.turn.turnId)).toBe(true);
    storyLog.rollbackToTurn(storyKey, second.turn.turnId, false);
    const third = await commitStoryTurn(
      { narrative: '第三版正文', userMessage: '换了个输入' },
      storage,
      storyLog,
    );
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.turn.index).toBe(2);
    expect(third.turn.swipes).toBeUndefined();
    expect(storage.getSession('default').pendingSwipeArchive).toBeUndefined();
  });
});

describe('slot fork + branch metadata', () => {
  const sourceTurns = (): StoryTurn[] => [
    {
      turnId: 't1',
      index: 1,
      userMessage: '开场',
      narrative: '第一楼',
      createdAt: '2026-12-01T00:00:01.000Z',
    },
    {
      turnId: 't2',
      index: 2,
      userMessage: '继续',
      narrative: '第二楼旧版',
      displayNarrative: '第二楼旧版',
      options: [{ label: '新', category: '行动', text: '新选项' }],
      swipes: ['第二楼旧版', '第二楼新版'],
      swipeId: 1,
      swipeOptions: [null, [{ label: '新', category: '行动', text: '新选项' }]],
      statData: { hp: 2 },
      createdAt: '2026-12-01T00:00:02.000Z',
    },
    {
      turnId: 't3',
      index: 3,
      narrative: '第三楼',
      statData: { hp: 3 },
      createdAt: '2026-12-01T00:00:03.000Z',
    },
  ];

  it('forks the full prefix up to and including the fork turn, records metadata, leaves the source untouched, and switches active slot', () => {
    const { dir, storage, storyLog } = createTemp();
    storage.saveConfig({ activeCardId: 'card-fork' });
    const sourceKey = resolveStoryKey('card-fork', 'default');
    const original = sourceTurns();
    storyLog.replaceTurns(sourceKey, original);

    const result = forkSlotAtTurn(storage, storyLog, { turnId: 't2', label: '另一条路' });
    expect(result.label).toBe('另一条路');
    expect(result.turnCount).toBe(2);
    expect(result.forkTurnIndex).toBe(2);
    expect(result.slotId).not.toBe('default');
    expect(storage.getConfig().activeChatSlots?.['card-fork']).toBe(result.slotId);

    const forked = storyLog.readTurns(result.storyKey);
    // Prefix copy: t1 + t2 (fork turn), reindexed 1..2; t3 after the fork turn is not copied.
    expect(forked.map((t) => t.turnId)).toEqual(['t1', 't2']);
    expect(forked.map((t) => t.index)).toEqual([1, 2]);
    expect(forked.at(-1)?.turnId).toBe('t2');
    expect(forked[0].narrative).toBe('第一楼');
    expect(forked[0].statData).toBeUndefined();
    expect(forked[1].narrative).toBe('第二楼旧版');
    expect(forked[1].options).toEqual([{ label: '新', category: '行动', text: '新选项' }]);
    expect(forked[1].swipes).toEqual(['第二楼旧版', '第二楼新版']);
    expect(forked[1].swipeId).toBe(1);
    expect(forked[1].swipeOptions).toEqual([null, [{ label: '新', category: '行动', text: '新选项' }]]);
    expect(forked[1].statData).toEqual({ hp: 2 });

    // Source slot is untouched.
    expect(storyLog.readTurns(sourceKey)).toEqual(original);

    const branches = listSlotBranches(storage);
    expect(branches).toHaveLength(1);
    expect(branches[0]).toMatchObject({
      slotId: result.slotId,
      parentSlotId: 'default',
      parentStoryKey: sourceKey,
      forkTurnId: 't2',
      forkTurnIndex: 2,
      label: '另一条路',
    });

    const metadataPath = path.join(dir, 'stories', 'branches.json');
    expect(fs.existsSync(metadataPath)).toBe(true);
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as {
      cards: Record<string, Array<{ slotId: string }>>;
    };
    expect(metadata.cards['card-fork'].map((b) => b.slotId)).toEqual([result.slotId]);
  });

  it('generates unique slot ids, supports nested parents, and lets delete clean slot + metadata', () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ activeCardId: 'card-fork' });
    const sourceKey = resolveStoryKey('card-fork', 'default');
    storyLog.replaceTurns(sourceKey, sourceTurns());

    const firstFork = forkSlotAtTurn(storage, storyLog, { turnId: 't2' });
    // Fork again from the same source turn: new slot must not overwrite the first one.
    storage.saveConfig({ activeChatSlots: { 'card-fork': 'default' } });
    const secondFork = forkSlotAtTurn(storage, storyLog, { turnId: 't2', label: '第二分支' });
    expect(secondFork.slotId).not.toBe(firstFork.slotId);
    expect(storyLog.readTurns(firstFork.storyKey)).toHaveLength(2);

    // Nested fork from the first branch.
    const nested = forkSlotAtTurn(storage, storyLog, {
      turnId: 't2',
      label: '子分支',
      fromSlotId: firstFork.slotId,
    });
    expect(nested.slotId).not.toBe(firstFork.slotId);
    const metas = listSlotBranches(storage);
    expect(metas.map((m) => m.slotId)).toEqual([firstFork.slotId, secondFork.slotId, nested.slotId]);
    expect(metas.find((m) => m.slotId === nested.slotId)).toMatchObject({
      parentSlotId: firstFork.slotId,
      parentStoryKey: firstFork.storyKey,
      forkTurnId: 't2',
      forkTurnIndex: 2,
    });
    // Nested prefix copy keeps the branch's own floor 1 + floor 2 (its last turn is the fork turn).
    expect(storyLog.readTurns(nested.storyKey).map((t) => t.turnId)).toEqual(['t1', 't2']);

    // Active slot and default are protected.
    expect(deleteBranchSlot(storage, storyLog, nested.slotId)).toBe(false);
    expect(deleteBranchSlot(storage, storyLog, 'default')).toBe(false);
    expect(deleteBranchSlot(storage, storyLog, 'does-not-exist')).toBe(false);

    storage.saveConfig({ activeChatSlots: { 'card-fork': 'default' } });
    expect(deleteBranchSlot(storage, storyLog, secondFork.slotId)).toBe(true);
    expect(deleteBranchSlot(storage, storyLog, secondFork.slotId)).toBe(false);
    expect(storyLog.readTurns(secondFork.storyKey)).toEqual([]);
    expect(listSlotBranches(storage).map((m) => m.slotId)).toEqual([firstFork.slotId, nested.slotId]);

    // Deleting a slot through StoryLogStore.deleteSlot also drops its branch metadata.
    storyLog.deleteSlot(nested.storyKey);
    expect(listSlotBranches(storage).map((m) => m.slotId)).toEqual([firstFork.slotId]);
  });

  it('forkSlotAtTurn action rejects a missing turn id', () => {
    const { storage, storyLog } = createTemp();
    storage.saveConfig({ activeCardId: 'card-fork' });
    storyLog.replaceTurns(resolveStoryKey('card-fork', 'default'), sourceTurns());
    expect(() => forkSlotAtTurn(storage, storyLog, { turnId: 'nope' })).toThrow(/turn not found/i);
  });
});
