import { resolveStoryKey, type StoryLogStore } from '../core/story-log.js';
import { buildStoryHistoryIndex } from '../core/story-history.js';
import type { TavernStorage } from '../core/storage.js';
import type { StoryHistoryIndex, TavernConfig } from '../core/types.js';

const DEFAULT_SESSION_ID = 'default';

export interface StoryHistoryActionDeps {
  storage: TavernStorage;
  storyLog: StoryLogStore;
  syncSessionToStoryKey: (config: TavernConfig, storyKey: string) => void;
  clearPendingSwipeArchive: () => void;
}

function requireCard(storage: TavernStorage, cardId: string): void {
  if (!storage.getCard(cardId)) {
    throw new Error(`角色卡不存在：${cardId}`);
  }
}

function requireSlot(
  storyLog: StoryLogStore,
  config: TavernConfig,
  cardId: string,
  slotId: string,
): void {
  const knownSlots = storyLog.listSlots(cardId, config.activeChatSlots?.[cardId] || 'default');
  if (!knownSlots.some((slot) => slot.slotId === slotId)) {
    throw new Error(`剧情存档不存在：${slotId}`);
  }
}

/**
 * Remove every persisted artifact that belongs to one story slot:
 * the JSONL log (+ branch metadata), chat analysis lorebook, analyzer state,
 * table database, and per-story scoped variables.
 * Returns the storyKey that was cleaned.
 */
export function deleteStorySlotEverywhere(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  cardId: string,
  slotId: string,
): string {
  const storyKey = resolveStoryKey(cardId, slotId);
  storyLog.deleteSlot(storyKey);
  storage.deleteChatAnalysisLorebook(storyKey);
  storage.deleteStoryAnalyzerState(storyKey);
  storage.deleteStoryTableDatabase(storyKey);
  const sessionForCleanup = storage.getSession(DEFAULT_SESSION_ID);
  if (sessionForCleanup.scopedVariables) {
    let cleaned = false;
    const scoped = sessionForCleanup.scopedVariables;
    if (scoped.chatByStoryKey && storyKey in scoped.chatByStoryKey) {
      delete scoped.chatByStoryKey[storyKey];
      cleaned = true;
    }
    if (scoped.scriptByStoryKey && storyKey in scoped.scriptByStoryKey) {
      delete scoped.scriptByStoryKey[storyKey];
      cleaned = true;
    }
    if (cleaned) storage.saveSession(sessionForCleanup);
  }
  return storyKey;
}

export interface OpenStoryResult {
  config: TavernConfig;
  storyKey: string;
  changed: boolean;
}

/** Activate any card/slot pair. Idempotent when it is already the active story. */
export function applyOpenStory(
  deps: StoryHistoryActionDeps,
  input: { cardId: string; slotId: string },
): OpenStoryResult {
  const { storage, storyLog } = deps;
  const config = storage.getConfig();
  requireCard(storage, input.cardId);
  requireSlot(storyLog, config, input.cardId, input.slotId);

  const storyKey = resolveStoryKey(input.cardId, input.slotId);
  const currentSlot = config.activeChatSlots?.[input.cardId] || 'default';
  if (config.activeCardId === input.cardId && currentSlot === input.slotId) {
    return { config, storyKey, changed: false };
  }

  const next = storage.saveConfig({
    activeCardId: input.cardId,
    activeChatSlots: {
      ...(config.activeChatSlots ?? {}),
      [input.cardId]: input.slotId,
    },
  });
  deps.syncSessionToStoryKey(next, storyKey);
  deps.clearPendingSwipeArchive();
  return { config: next, storyKey, changed: true };
}

export interface CreateStoryResult {
  config: TavernConfig;
  slotId: string;
  storyKey: string;
}

/** Create a brand-new independent story slot for the given card (or the active card) and activate it. */
export function applyCreateStory(
  deps: StoryHistoryActionDeps,
  input: { cardId?: string },
): CreateStoryResult {
  const { storage, storyLog } = deps;
  const config = storage.getConfig();
  const targetCardId = input.cardId ?? config.activeCardId;
  if (!targetCardId) {
    throw new Error('没有激活的角色卡，无法新建剧情');
  }
  requireCard(storage, targetCardId);

  const { slotId, storyKey } = storyLog.createSlot(targetCardId);
  const next = storage.saveConfig({
    activeCardId: targetCardId,
    activeChatSlots: {
      ...(config.activeChatSlots ?? {}),
      [targetCardId]: slotId,
    },
  });
  deps.syncSessionToStoryKey(next, storyKey);
  deps.clearPendingSwipeArchive();
  return { config: next, slotId, storyKey };
}

/** Set or clear a custom story title without touching the active story. */
export function applyRenameStory(
  deps: StoryHistoryActionDeps,
  input: { cardId: string; slotId: string; title: string },
): StoryHistoryIndex {
  const { storage, storyLog } = deps;
  const config = storage.getConfig();
  requireCard(storage, input.cardId);
  requireSlot(storyLog, config, input.cardId, input.slotId);

  const storyKey = resolveStoryKey(input.cardId, input.slotId);
  const title = input.title.trim().slice(0, 80);
  const storyTitles = { ...(config.storyTitles ?? {}) };
  if (title) storyTitles[storyKey] = title;
  else delete storyTitles[storyKey];
  storage.saveConfig({ storyTitles });
  return buildStoryHistoryIndex(storage, storyLog);
}

export interface DeleteStoryResult {
  config: TavernConfig;
  storyKey: string;
  synced: boolean;
}

/**
 * Delete any card's story slot. Cleans per-story data, titles and greeting choices, falls back
 * that card's remembered active slot to 'default', and re-syncs the session only when the
 * deleted story was the globally active one.
 */
export function applyDeleteStory(
  deps: StoryHistoryActionDeps,
  input: { cardId: string; slotId: string },
): DeleteStoryResult {
  const { storage, storyLog } = deps;
  const config = storage.getConfig();
  requireCard(storage, input.cardId);
  requireSlot(storyLog, config, input.cardId, input.slotId);

  // Match bootstrap's effective active slot: a stale configured slot with no file falls back
  // to 'default', so deleting that default slot still counts as deleting the active story.
  // Resolve this BEFORE deleting, since deleting removes the slot file listSlots looks for.
  const configuredSlot = config.activeChatSlots?.[input.cardId] || 'default';
  const effectiveSlot =
    configuredSlot === 'default' ||
    storyLog.listSlots(input.cardId, configuredSlot).some((slot) => slot.slotId === configuredSlot)
      ? configuredSlot
      : 'default';
  const deletingActiveStory = config.activeCardId === input.cardId && effectiveSlot === input.slotId;

  const storyKey = deleteStorySlotEverywhere(storage, storyLog, input.cardId, input.slotId);

  const patch: Partial<TavernConfig> = {};
  const slotMap = config.activeChatSlots ?? {};
  if (slotMap[input.cardId] === input.slotId || deletingActiveStory) {
    patch.activeChatSlots = { ...slotMap, [input.cardId]: 'default' };
  }
  if (config.storyTitles && storyKey in config.storyTitles) {
    const storyTitles = { ...config.storyTitles };
    delete storyTitles[storyKey];
    patch.storyTitles = storyTitles;
  }
  if (config.activeGreetingIndices && storyKey in config.activeGreetingIndices) {
    const activeGreetingIndices = { ...config.activeGreetingIndices };
    delete activeGreetingIndices[storyKey];
    patch.activeGreetingIndices = activeGreetingIndices;
  }
  const next = Object.keys(patch).length > 0 ? storage.saveConfig(patch) : config;

  if (deletingActiveStory) {
    deps.syncSessionToStoryKey(next, resolveStoryKey(input.cardId, 'default'));
  }
  return { config: next, storyKey, synced: deletingActiveStory };
}
