import { StoryLogStore } from './story-log.js';
import type { StoryHistoryGroup, StoryHistoryIndex, StoryHistorySlot, StoryTurn } from './types.js';
import type { TavernStorage } from './storage.js';

const PREVIEW_MAX_CHARS = 120;

/** Build a short plain-text preview from the last turn of a story. */
function buildStoryPreview(turn: StoryTurn | undefined): string {
  if (!turn) return '';
  const raw = turn.displayNarrative ?? turn.narrative ?? '';
  const cleaned = raw
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  return chars.length > PREVIEW_MAX_CHARS
    ? chars.slice(0, PREVIEW_MAX_CHARS).join('')
    : cleaned;
}

/** Descending ISO timestamp comparison; empty strings sort last. */
function compareUpdatedAtDesc(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : -1;
}

/**
 * Build the cross-character playthrough index shown by the story history panel.
 * On-demand only: never called from bootstrap or hooks, so it can read every slot's turns.
 */
export function buildStoryHistoryIndex(
  storage: TavernStorage,
  storyLog?: StoryLogStore,
): StoryHistoryIndex {
  const log = storyLog ?? new StoryLogStore(storage.rootDir);
  const config = storage.getConfig();
  const cards = storage.listCards();

  const activeCardId = config.activeCardId || null;
  let activeChatSlot: string | null = null;
  if (activeCardId) {
    const configuredSlot = config.activeChatSlots?.[activeCardId] || 'default';
    if (configuredSlot === 'default') {
      activeChatSlot = 'default';
    } else {
      // Mirror bootstrap: listSlots only surfaces the configured slot when its file exists,
      // otherwise the effective active slot falls back to 'default'.
      const activeSlots = log.listSlots(activeCardId, configuredSlot);
      activeChatSlot = activeSlots.some((s) => s.slotId === configuredSlot)
        ? configuredSlot
        : 'default';
    }
  }

  const groups: StoryHistoryGroup[] = cards.map((card) => {
    const configuredSlot = config.activeChatSlots?.[card.id] || 'default';
    const summaries = log.listSlots(card.id, configuredSlot);
    const slots: StoryHistorySlot[] = [];
    for (const summary of summaries) {
      const isActive = card.id === activeCardId && summary.slotId === activeChatSlot;
      // Hide only the empty default placeholder; keep empty non-default slots
      // (a freshly created story) and the active default slot.
      if (!isActive && summary.slotId === 'default' && summary.turnCount === 0) continue;

      const turns = log.readTurns(summary.storyKey);
      const first = turns[0];
      const last = turns[turns.length - 1];
      const updatedAt = last?.createdAt || summary.updatedAt || '';
      const startedAt = first?.createdAt || summary.updatedAt || '';
      slots.push({
        slotId: summary.slotId,
        storyKey: summary.storyKey,
        title: (config.storyTitles?.[summary.storyKey] ?? '').trim(),
        preview: buildStoryPreview(last),
        turnCount: summary.turnCount,
        startedAt,
        updatedAt,
        isActive,
      });
    }
    slots.sort((a, b) => compareUpdatedAtDesc(a.updatedAt, b.updatedAt));
    return {
      cardId: card.id,
      name: card.name,
      avatarSize: card.avatarDataUrl?.length ?? 0,
      storyCount: slots.length,
      latestUpdatedAt: slots[0]?.updatedAt ?? '',
      slots,
    };
  });

  groups.sort((a, b) => {
    const aHas = a.storyCount > 0;
    const bHas = b.storyCount > 0;
    if (aHas !== bHas) return aHas ? -1 : 1;
    const byUpdated = compareUpdatedAtDesc(a.latestUpdatedAt, b.latestUpdatedAt);
    if (byUpdated !== 0) return byUpdated;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return {
    groups,
    totalStories: groups.reduce((total, group) => total + group.storyCount, 0),
    activeCardId,
    activeChatSlot,
    generatedAt: new Date().toISOString(),
  };
}
