import type { TavernStorage } from '../core/storage.js';
import {
  StoryLogStore,
  normalizeTurnSwipeState,
  resolveStoryKey,
  type BranchInfo,
  type ForkSlotResult,
} from '../core/story-log.js';
import type { StoryTurn } from '../core/types.js';

export type { BranchInfo, ForkSlotResult };

const DEFAULT_SESSION_ID = 'default';

function activeCardId(storage: TavernStorage): string {
  return storage.getConfig().activeCardId || 'default';
}

function activeStoryKey(storage: TavernStorage): string {
  const config = storage.getConfig();
  const cardId = config.activeCardId || 'default';
  const slotId = config.activeChatSlots?.[cardId] || 'default';
  return resolveStoryKey(cardId, slotId);
}

/**
 * Snapshots the active floor's swipe versions + aligned options into the shared session
 * (`sessions/default.json` -> `pendingSwipeArchive`). Call this BEFORE rolling back the floor
 * for a re-roll; commitStoryTurn merges the archive into the next floor when index and
 * userMessage still match, and clears the archive after any commit attempt.
 */
export function captureReplayArchive(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  turnId: string,
): boolean {
  const storyKey = activeStoryKey(storage);
  const turns = storyLog.readTurns(storyKey);
  const turn = turns.find((t) => t.turnId === turnId);
  if (!turn) return false;
  const normalized = normalizeTurnSwipeState(turn);
  const session = storage.getSession(DEFAULT_SESSION_ID);
  session.pendingSwipeArchive = {
    turnId: turn.turnId,
    index: turn.index,
    userMessage: turn.userMessage,
    swipes: normalized.swipes,
    swipeOptions: normalized.swipeOptions,
    createdAt: Date.now(),
  };
  storage.saveSession(session);
  return true;
}

export interface SwitchStorySwipeInput {
  turnId: string;
  swipeId: number;
}

/**
 * Switches the active swipe of a turn on the active story and mirrors the switched turn's
 * options into `session.latestOptions` (shared session), then saves the session.
 */
export function switchStorySwipe(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  input: SwitchStorySwipeInput,
): StoryTurn[] {
  const storyKey = activeStoryKey(storage);
  const turns = storyLog.switchTurnSwipe(storyKey, input.turnId, input.swipeId);
  const target = turns.find((t) => t.turnId === input.turnId);
  const session = storage.getSession(DEFAULT_SESSION_ID);
  session.latestOptions = Array.isArray(target?.options)
    ? target.options.map((o) => ({ ...o }))
    : [];
  storage.saveSession(session);
  return turns;
}

export interface ForkSlotAtTurnInput {
  turnId: string;
  label?: string;
  /** Optional override; defaults to the active card. */
  cardId?: string;
  /** Optional override; defaults to the active slot of that card. */
  fromSlotId?: string;
}

/**
 * Forks the active slot at `turnId` into a new slot (turns from the first floor through
 * the fork turn inclusive are deep-copied and reindexed from 1) and makes the new slot
 * active in config. The new slot's last turn is the fork turn, ready to continue a new
 * story line from that floor.
 * Does not build bootstrap payloads or sync the session; the caller should refresh
 * bootstrap and (recommended) call syncSessionToStoryKey(config, result.storyKey).
 */
export function forkSlotAtTurn(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  input: ForkSlotAtTurnInput,
): ForkSlotResult {
  const config = storage.getConfig();
  const cardId = input.cardId || config.activeCardId || 'default';
  const fromSlotId = input.fromSlotId || config.activeChatSlots?.[cardId] || 'default';
  const result = storyLog.forkSlotAtTurn({
    cardId,
    fromSlotId,
    turnId: input.turnId,
    label: input.label,
  });
  const latestConfig = storage.getConfig();
  storage.saveConfig({
    activeChatSlots: {
      ...(latestConfig.activeChatSlots ?? {}),
      [cardId]: result.slotId,
    },
  });
  return result;
}

/** Lists branch metadata for a card (defaults to the active card). */
export function listSlotBranches(storage: TavernStorage, cardId?: string): BranchInfo[] {
  const targetCard = cardId || activeCardId(storage);
  return new StoryLogStore(storage.rootDir).listSlotBranches(targetCard);
}

/**
 * Deletes a forked branch slot of a card (defaults to the active card).
 * Refuses: `'default'`, the currently active slot of that card, and any slot whose story
 * file does not exist. On success removes the story file, branch metadata, and the slot's
 * analyzer lorebook/state/TableDB. Non-active branch slots are always deletable.
 */
export function deleteBranchSlot(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  slotId: string,
  cardId?: string,
): boolean {
  if (!slotId || slotId === 'default') return false;
  const config = storage.getConfig();
  const targetCard = cardId || config.activeCardId || 'default';
  const activeSlot = config.activeChatSlots?.[targetCard] || 'default';
  if (slotId === activeSlot) return false;
  const storyKey = resolveStoryKey(targetCard, slotId);
  const stamp = storyLog.getFileRevision(storyKey);
  if (!stamp?.exists) return false;
  storyLog.deleteSlot(storyKey);
  // deleteSlot already drops metadata via storyKey parsing; keep an explicit cleanup for
  // cards whose id itself contains the "__slot_" marker.
  storyLog.deleteSlotBranch(targetCard, slotId);
  storage.deleteChatAnalysisLorebook(storyKey);
  storage.deleteStoryAnalyzerState(storyKey);
  storage.deleteStoryTableDatabase(storyKey);
  return true;
}
