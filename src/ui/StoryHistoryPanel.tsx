import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, JSX, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
  CardAvatar,
  ChevronRightIcon,
  CloseIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  StoriesIcon,
  TrashIcon,
  formatStoryDate,
  normalizeStorySearch,
  storyDisplayTitle,
  storyErrorMessage,
  storyPreviewText,
  toStoryCount,
  useCardAvatars,
  useModalBehavior,
} from './story-history-shared';
import type {
  LoadStoryAvatars,
  StoryAvatarTarget,
  StoryCardLike,
  StoryHistoryGroup,
  StoryHistoryIndex,
  StoryHistorySlot,
} from './story-history-shared';

export type {
  LoadStoryAvatars,
  StoryCardLike,
  StoryHistoryGroup,
  StoryHistoryIndex,
  StoryHistoryIndexLike,
  StoryHistorySlot,
  StoryHistorySlotLike,
} from './story-history-shared';

export interface StoryHistoryPanelProps {
  index: StoryHistoryIndex | null;
  loading: boolean;
  error: string | null;
  cards: readonly StoryCardLike[];
  loadAvatars: LoadStoryAvatars;
  /** pendingSend / 生成中：禁止切换、新建、重命名、删除，但仍可查看与搜索。 */
  disabled: boolean;
  onRefresh: () => void | Promise<void>;
  onOpenStory: (cardId: string, slotId: string) => void | Promise<void>;
  onNewStory: (cardId: string) => void | Promise<void>;
  onRenameStory: (cardId: string, slotId: string, title: string) => void | Promise<void>;
  onDeleteStory: (cardId: string, slotId: string) => void | Promise<void>;
  onOpenPicker: () => void;
  onOpenCards: () => void;
}

type RowBusy =
  | { kind: 'open'; cardId: string; slotId: string }
  | { kind: 'create'; cardId: string };

type StoryDialog =
  | {
      kind: 'rename';
      cardId: string;
      slotId: string;
      cardName: string;
      defaultTitle: string;
    }
  | {
      kind: 'delete';
      cardId: string;
      slotId: string;
      cardName: string;
      storyTitle: string;
    };

interface VisibleGroup {
  group: StoryHistoryGroup;
  groupIndex: number;
  name: string;
  slots: StoryHistorySlot[];
  allSlotCount: number;
  defaultExpanded: boolean;
}

function latestSlotDate(slots: readonly StoryHistorySlot[]): string {
  let best = '';
  let bestTime = -Infinity;
  for (const slot of slots) {
    if (typeof slot.updatedAt !== 'string' || slot.updatedAt.trim() === '') continue;
    const time = new Date(slot.updatedAt).getTime();
    if (Number.isFinite(time) && time > bestTime) {
      bestTime = time;
      best = slot.updatedAt;
    }
  }
  return formatStoryDate(best);
}

export function StoryHistoryPanel({
  index,
  loading,
  error,
  cards,
  loadAvatars,
  disabled,
  onRefresh,
  onOpenStory,
  onNewStory,
  onRenameStory,
  onDeleteStory,
  onOpenPicker,
  onOpenCards,
}: StoryHistoryPanelProps): JSX.Element {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const dialogTitleId = `${baseId}-dialog-title`;
  const dialogDescId = `${baseId}-dialog-desc`;

  const [query, setQuery] = useState('');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [rowBusy, setRowBusy] = useState<RowBusy | null>(null);
  const rowBusyRef = useRef(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const refreshBusyRef = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<StoryDialog | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const modalBusyRef = useRef(false);
  const [avatarRefresh, setAvatarRefresh] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // 全局错误文案变化时重新展示（关闭后同一文案再次上报也会弹出）。
  useEffect(() => {
    setDismissedError(null);
  }, [error]);

  const errorText = typeof error === 'string' && error.trim() ? error.trim() : null;
  const shownError = errorText && errorText !== dismissedError ? errorText : null;

  const cardsById = useMemo(() => {
    const map = new Map<string, StoryCardLike>();
    for (const card of cards) map.set(card.id, card);
    return map;
  }, [cards]);

  const avatarTargets = useMemo<StoryAvatarTarget[]>(() => {
    if (!index) return [];
    return index.groups.map((group) => {
      const card = cardsById.get(group.cardId);
      return {
        id: group.cardId,
        avatarSize: card?.avatarSize ?? group.avatarSize,
        avatarDataUrl: card?.avatarDataUrl,
      };
    });
  }, [index, cardsById]);

  const avatars = useCardAvatars(avatarTargets, loadAvatars, { refreshKey: avatarRefresh });
  const avatarFor = (cardId: string): string | undefined => {
    const card = cardsById.get(cardId);
    if (card?.avatarDataUrl) return card.avatarDataUrl;
    return avatars.get(cardId);
  };

  const normalizedQuery = normalizeStorySearch(query).trim().replace(/\s+/g, ' ');
  const isSearching = normalizedQuery !== '';

  const visibleGroups = useMemo<VisibleGroup[]>(() => {
    if (!index) return [];
    const terms = normalizedQuery ? normalizedQuery.split(' ') : [];
    const result: VisibleGroup[] = [];
    index.groups.forEach((group, groupIndex) => {
      const card = cardsById.get(group.cardId);
      const rawName = (group.name ?? '').trim() || (card?.name ?? '').trim();
      const name = rawName || '未命名角色';
      const allSlots = Array.isArray(group.slots) ? group.slots : [];
      let slots = allSlots;
      if (terms.length) {
        const nameHay = normalizeStorySearch(name);
        // 角色名匹配则展示组内全部剧情；否则只展示标题/摘要匹配的剧情。
        // 多个关键词时，每个词可由角色名或该剧情自身满足。
        if (!terms.every((term) => nameHay.includes(term))) {
          slots = allSlots.filter((slot) => {
            const title = storyDisplayTitle(slot);
            const slotHay = normalizeStorySearch(`${title}\n${slot.title ?? ''}\n${slot.preview ?? ''}`);
            return terms.every((term) => nameHay.includes(term) || slotHay.includes(term));
          });
          if (slots.length === 0) return;
        }
      }
      result.push({
        group,
        groupIndex,
        name,
        slots,
        allSlotCount: allSlots.length,
        defaultExpanded: allSlots.length > 0,
      });
    });
    return result;
  }, [index, cardsById, normalizedQuery]);

  const totalStories = index ? toStoryCount(index.totalStories) : 0;
  const roleCount = index ? index.groups.length : cards.length;
  const subtitle = index
    ? `${roleCount} 位角色 · ${totalStories} 段剧情`
    : loading
      ? '正在读取游玩历史…'
      : `${cards.length} 位角色 · 0 段剧情`;
  const hasStories = index
    ? totalStories > 0 ||
      index.groups.some((group) => Array.isArray(group.slots) && group.slots.length > 0)
    : false;
  const matchedStories = visibleGroups.reduce((sum, item) => sum + item.slots.length, 0);

  /* ---------------- 弹窗行为 ---------------- */

  function closeDialog() {
    if (modalBusyRef.current) return;
    setDialog(null);
    setModalError(null);
  }

  useModalBehavior(dialog !== null, dialogRef, {
    canDismiss: () => !modalBusyRef.current,
    onDismiss: closeDialog,
  });

  /* ---------------- 操作 ---------------- */

  async function handleRefresh() {
    if (refreshBusyRef.current) return;
    refreshBusyRef.current = true;
    setRefreshBusy(true);
    setAvatarRefresh((n) => n + 1);
    try {
      await onRefresh();
      setActionError(null);
    } catch (err) {
      setActionError(`刷新失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      refreshBusyRef.current = false;
      setRefreshBusy(false);
    }
  }

  async function handleOpenStory(cardId: string, slotId: string) {
    if (disabled || rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy({ kind: 'open', cardId, slotId });
    setActionError(null);
    try {
      await onOpenStory(cardId, slotId);
    } catch (err) {
      setActionError(`打开剧情失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  }

  async function handleNewStory(cardId: string) {
    if (disabled || rowBusyRef.current) return;
    rowBusyRef.current = true;
    setRowBusy({ kind: 'create', cardId });
    setActionError(null);
    try {
      await onNewStory(cardId);
    } catch (err) {
      setActionError(`新建剧情失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      rowBusyRef.current = false;
      setRowBusy(null);
    }
  }

  function openRenameDialog(cardId: string, cardName: string, slot: StoryHistorySlot) {
    if (disabled || rowBusyRef.current) return;
    setModalError(null);
    setModalBusy(false);
    setRenameValue(typeof slot.title === 'string' ? slot.title : '');
    setDialog({
      kind: 'rename',
      cardId,
      slotId: slot.slotId,
      cardName,
      defaultTitle: storyDisplayTitle(slot),
    });
  }

  function openDeleteDialog(cardId: string, cardName: string, slot: StoryHistorySlot) {
    if (disabled || rowBusyRef.current) return;
    setModalError(null);
    setModalBusy(false);
    setDialog({
      kind: 'delete',
      cardId,
      slotId: slot.slotId,
      cardName,
      storyTitle: storyDisplayTitle(slot),
    });
  }

  async function submitRename() {
    if (modalBusyRef.current || disabled || !dialog || dialog.kind !== 'rename') return;
    modalBusyRef.current = true;
    setModalBusy(true);
    setModalError(null);
    try {
      await onRenameStory(dialog.cardId, dialog.slotId, renameValue.trim());
      setDialog(null);
    } catch (err) {
      setModalError(`重命名失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      modalBusyRef.current = false;
      setModalBusy(false);
    }
  }

  async function submitDelete() {
    if (modalBusyRef.current || disabled || !dialog || dialog.kind !== 'delete') return;
    modalBusyRef.current = true;
    setModalBusy(true);
    setModalError(null);
    try {
      await onDeleteStory(dialog.cardId, dialog.slotId);
      setDialog(null);
    } catch (err) {
      setModalError(`删除失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      modalBusyRef.current = false;
      setModalBusy(false);
    }
  }

  function handleDialogBackdrop(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget || modalBusyRef.current) return;
    // 阻止浏览器把焦点移到 body，保证关闭后能还原焦点。
    event.preventDefault();
    closeDialog();
  }

  function toggleGroup(cardId: string, defaultExpanded: boolean) {
    setExpandedOverrides((prev) => {
      const current = prev[cardId] ?? defaultExpanded;
      return { ...prev, [cardId]: !current };
    });
  }

  function clearSearch() {
    setQuery('');
    searchInputRef.current?.focus({ preventScroll: true });
  }

  /* ---------------- 渲染片段 ---------------- */

  function renderSlot(cardId: string, cardName: string, slot: StoryHistorySlot): JSX.Element {
    const title = storyDisplayTitle(slot);
    const preview = storyPreviewText(slot);
    const updated = formatStoryDate(slot.updatedAt);
    const turns = toStoryCount(slot.turnCount);
    const opening =
      rowBusy?.kind === 'open' && rowBusy.cardId === cardId && rowBusy.slotId === slot.slotId;
    const anyBusy = rowBusy !== null;
    const blocked = disabled || anyBusy;
    const blockReason = disabled
      ? '正文生成中，完成后再切换剧情'
      : anyBusy
        ? '正在处理另一项操作…'
        : undefined;

    return (
      <li
        key={`${cardId}:${slot.slotId}`}
        className={`sh-slot-row${slot.isActive ? ' is-active' : ''}${opening ? ' is-busy' : ''}`}
        aria-busy={opening || undefined}
      >
        <button
          type="button"
          className="sh-slot-main"
          disabled={blocked}
          title={blockReason}
          aria-label={`${slot.isActive ? '继续' : '打开'}剧情：${title}，${turns} 轮${
            updated ? `，更新于 ${updated}` : ''
          }${slot.isActive ? '，当前剧情' : ''}`}
          onClick={() => void handleOpenStory(cardId, slot.slotId)}
        >
          <span className="sh-slot-title-line">
            <span className="sh-slot-title">{title}</span>
            {slot.isActive && <span className="sh-slot-current">当前</span>}
            {opening && <span className="sh-slot-busy">正在打开…</span>}
          </span>
          <span className={`sh-slot-preview${preview ? '' : ' is-empty'}`}>
            {preview || '尚未开始编写'}
          </span>
          <span className="sh-slot-meta">
            <span>{turns} 轮</span>
            {updated && (
              <>
                <span className="sh-sep" aria-hidden="true">
                  ·
                </span>
                <span>更新于 {updated}</span>
              </>
            )}
          </span>
        </button>
        <div className="sh-slot-actions">
          <button
            type="button"
            className="sh-icon-btn"
            disabled={blocked}
            title={blockReason ?? '重命名'}
            aria-label={`重命名剧情：${title}`}
            onClick={() => openRenameDialog(cardId, cardName, slot)}
          >
            <PencilIcon />
          </button>
          <button
            type="button"
            className="sh-icon-btn sh-icon-btn-danger"
            disabled={blocked}
            title={blockReason ?? '删除'}
            aria-label={`删除剧情：${title}`}
            onClick={() => openDeleteDialog(cardId, cardName, slot)}
          >
            <TrashIcon />
          </button>
        </div>
      </li>
    );
  }

  function renderGroup(item: VisibleGroup): JSX.Element {
    const { group, groupIndex, name, slots, allSlotCount, defaultExpanded } = item;
    const listId = `${baseId}-group-${groupIndex}-slots`;
    const override = expandedOverrides[group.cardId];
    // 搜索时强制展开匹配结果（折叠开关暂不可用）；清空搜索后恢复用户折叠状态。
    const expanded = isSearching ? true : override ?? defaultExpanded;
    const storyCount = Math.max(allSlotCount, toStoryCount(group.storyCount));
    const latest = formatStoryDate(group.latestUpdatedAt) || latestSlotDate(slots);
    const isFiltered = isSearching && slots.length < allSlotCount;
    const creating = rowBusy?.kind === 'create' && rowBusy.cardId === group.cardId;
    const anyBusy = rowBusy !== null;
    const newDisabled = disabled || anyBusy;
    const newTitle = disabled
      ? '正文生成中，完成后再新建剧情'
      : anyBusy
        ? '正在处理另一项操作…'
        : `为 ${name} 新建一段剧情`;

    return (
      <section key={group.cardId} className={`sh-group${expanded ? ' is-expanded' : ''}`} aria-label={name}>
        <div className="sh-group-head">
          <button
            type="button"
            className="sh-group-toggle"
            aria-expanded={expanded}
            aria-controls={listId}
            disabled={isSearching}
            title={
              isSearching
                ? '搜索时自动展开匹配的剧情'
                : expanded
                  ? `折叠 ${name} 的剧情`
                  : `展开 ${name} 的剧情`
            }
            onClick={() => toggleGroup(group.cardId, defaultExpanded)}
          >
            <CardAvatar name={name} src={avatarFor(group.cardId)} className="sh-avatar" />
            <span className="sh-group-meta">
              <span className="sh-group-name">{name}</span>
              <span className="sh-group-sub">
                <span>{isFiltered ? `${slots.length} / ${storyCount} 个剧情` : `${storyCount} 个剧情`}</span>
                {latest && (
                  <>
                    <span className="sh-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>最近更新 {latest}</span>
                  </>
                )}
              </span>
            </span>
            <span className="sh-chevron" aria-hidden="true">
              <ChevronRightIcon />
            </span>
          </button>
          <button
            type="button"
            className="sh-group-new"
            disabled={newDisabled}
            title={newTitle}
            aria-busy={creating || undefined}
            onClick={(event) => {
              event.stopPropagation();
              void handleNewStory(group.cardId);
            }}
          >
            {creating ? '创建中…' : '+ 新剧情'}
          </button>
        </div>
        {expanded && (
          <div className="sh-group-body" id={listId}>
            {slots.length > 0 ? (
              <ul className="sh-slot-list">
                {slots.map((slot) => renderSlot(group.cardId, name, slot))}
              </ul>
            ) : (
              <div className="sh-group-empty">
                <span>暂无剧情</span>
                <button
                  type="button"
                  className="sh-btn sh-group-start"
                  disabled={newDisabled}
                  title={newTitle}
                  onClick={() => void handleNewStory(group.cardId)}
                >
                  {creating ? '创建中…' : '开始新剧情'}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  function renderSkeleton(): JSX.Element {
    return (
      <div className="sh-skeleton" role="status" aria-live="polite" aria-busy="true">
        <span className="studio-sr-only">正在读取游玩历史…</span>
        {[0, 1, 2].map((n) => (
          <div className="sh-skeleton-group" key={n} aria-hidden="true">
            <div className="sh-skeleton-head">
              <span className="sh-skeleton-block sh-skeleton-avatar" />
              <span className="sh-skeleton-lines">
                <span className="sh-skeleton-block sh-skeleton-line sh-skeleton-w40" />
                <span className="sh-skeleton-block sh-skeleton-line sh-skeleton-w24" />
              </span>
            </div>
            <div className="sh-skeleton-card">
              <span className="sh-skeleton-block sh-skeleton-line sh-skeleton-w55" />
              <span className="sh-skeleton-block sh-skeleton-line sh-skeleton-w90" />
              <span className="sh-skeleton-block sh-skeleton-line sh-skeleton-w30" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  function renderEmptyNoCards(): JSX.Element {
    return (
      <div className="sh-empty" key="no-cards">
        <span className="sh-empty-icon" aria-hidden="true">
          <StoriesIcon size={40} />
        </span>
        <strong className="sh-empty-title">还没有角色卡</strong>
        <span className="sh-empty-text">导入角色卡后，就能在这里查看 TA 的每一段游玩历史。</span>
        <div className="sh-empty-actions">
          <button type="button" className="sh-primary" onClick={onOpenCards}>
            去导入角色卡
          </button>
          <button
            type="button"
            className="sh-btn"
            onClick={onOpenPicker}
            disabled={disabled}
            title={disabled ? '正文生成中，完成后再新建剧情' : undefined}
          >
            选择人物卡 · 新开游玩
          </button>
        </div>
      </div>
    );
  }

  function renderErrorBlock(): JSX.Element {
    return (
      <div className="sh-error sh-error-block" role="alert" key="error-block">
        <div className="sh-error-body">
          <strong className="sh-error-title">没能读取游玩历史</strong>
          <span className="sh-error-text">{shownError}</span>
        </div>
        <button
          type="button"
          className="sh-btn"
          onClick={() => void handleRefresh()}
          disabled={refreshBusy}
        >
          {refreshBusy ? '重试中…' : '重试'}
        </button>
      </div>
    );
  }

  function renderBody(): ReactNode {
    if (!index) {
      if (shownError) return renderErrorBlock();
      if (loading) return renderSkeleton();
      if (cards.length === 0) return renderEmptyNoCards();
      return (
        <div className="sh-empty">
          <span className="sh-empty-icon" aria-hidden="true">
            <StoriesIcon size={40} />
          </span>
          <strong className="sh-empty-title">还没有可读取的游玩历史</strong>
          <span className="sh-empty-text">点刷新重新读取；若仍为空，先选择一张人物卡开始新剧情。</span>
          <div className="sh-empty-actions">
            <button
              type="button"
              className="sh-primary"
              onClick={onOpenPicker}
              disabled={disabled}
              title={disabled ? '正文生成中，完成后再新建剧情' : undefined}
            >
              选择人物卡 · 新开游玩
            </button>
            <button
              type="button"
              className="sh-btn"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
            >
              {refreshBusy ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>
      );
    }

    if (cards.length === 0 && !hasStories) return renderEmptyNoCards();

    if (isSearching && visibleGroups.length === 0) {
      return (
        <div className="sh-empty sh-empty-search" role="status">
          <span className="sh-empty-icon" aria-hidden="true">
            <SearchIcon size={32} />
          </span>
          <strong className="sh-empty-title">没有匹配的剧情</strong>
          <span className="sh-empty-text">换个角色名、标题或摘要关键词试试。</span>
          <div className="sh-empty-actions">
            <button type="button" className="sh-btn" onClick={clearSearch}>
              清除搜索
            </button>
          </div>
        </div>
      );
    }

    return (
      <>
        {!hasStories && !isSearching && (
          <div className="sh-empty sh-empty-guide">
            <span className="sh-empty-icon" aria-hidden="true">
              <StoriesIcon size={40} />
            </span>
            <strong className="sh-empty-title">还没有开始第一段剧情</strong>
            <span className="sh-empty-text">
              选一张人物卡，为 TA 开启一段全新的故事；之后每一段剧情都会收进这里。
            </span>
            <div className="sh-empty-actions">
              <button
                type="button"
                className="sh-primary"
                onClick={onOpenPicker}
                disabled={disabled}
                title={disabled ? '正文生成中，完成后再新建剧情' : undefined}
              >
                选择人物卡 · 新开游玩
              </button>
              <button
                type="button"
                className="sh-btn"
                onClick={() => void handleRefresh()}
                disabled={refreshBusy}
              >
                {refreshBusy ? '刷新中…' : '刷新'}
              </button>
            </div>
          </div>
        )}
        {isSearching && (
          <div className="sh-search-summary" role="status">
            找到 {matchedStories} 段剧情 · {visibleGroups.length} 位角色
          </div>
        )}
        {visibleGroups.length > 0 && <div className="sh-groups">{visibleGroups.map(renderGroup)}</div>}
      </>
    );
  }

  /* ---------------- 重命名 / 删除弹窗 ---------------- */

  function renderDialog(): JSX.Element | null {
    if (!dialog) return null;
    const targetId = `${baseId}-dialog-target`;
    return (
      <div
        className="sh-modal-backdrop"
        role="presentation"
        onMouseDown={handleDialogBackdrop}
      >
        <div
          ref={dialogRef}
          className="sh-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={dialogTitleId}
          aria-describedby={dialogDescId}
          tabIndex={-1}
        >
          {dialog.kind === 'rename' ? (
            <form
              className="sh-modal-form"
              noValidate
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                void submitRename();
              }}
            >
              <div className="sh-modal-head">
                <h3 className="sh-modal-title" id={dialogTitleId}>
                  重命名剧情
                </h3>
                <button
                  type="button"
                  className="sh-icon-btn sh-modal-close"
                  aria-label="关闭重命名弹窗"
                  title="取消 (Esc)"
                  disabled={modalBusy}
                  onClick={closeDialog}
                >
                  <CloseIcon size={16} />
                </button>
              </div>
              <p className="sh-modal-desc" id={dialogDescId}>
                角色：{dialog.cardName}
              </p>
              <label className="sh-modal-field">
                <span className="sh-modal-label">剧情标题</span>
                <input
                  type="text"
                  className="sh-input"
                  data-autofocus
                  value={renameValue}
                  placeholder={`留空恢复默认标题（${dialog.defaultTitle}）`}
                  disabled={modalBusy}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setRenameValue(event.currentTarget.value)}
                  onFocus={(event) => event.currentTarget.select()}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void submitRename();
                    }
                  }}
                />
              </label>
              <p className="sh-modal-hint">
                自定义标题只影响列表显示；留空保存即恢复默认标题「{dialog.defaultTitle}」。
              </p>
              {modalError && (
                <div className="sh-modal-error" role="alert">
                  {modalError}
                </div>
              )}
              <div className="sh-modal-actions">
                <button
                  type="button"
                  className="sh-btn"
                  disabled={modalBusy}
                  onClick={closeDialog}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="sh-primary sh-btn-primary"
                  disabled={modalBusy || disabled}
                >
                  {modalBusy ? '保存中…' : '保存'}
                </button>
              </div>
            </form>
          ) : (
            <form
              className="sh-modal-form"
              noValidate
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault();
                void submitDelete();
              }}
            >
              <div className="sh-modal-head">
                <h3 className="sh-modal-title" id={dialogTitleId}>
                  删除这段剧情？
                </h3>
                <button
                  type="button"
                  className="sh-icon-btn sh-modal-close"
                  aria-label="关闭删除确认弹窗"
                  title="取消 (Esc)"
                  disabled={modalBusy}
                  onClick={closeDialog}
                >
                  <CloseIcon size={16} />
                </button>
              </div>
              <p className="sh-modal-desc" id={dialogDescId}>
                将删除角色「{dialog.cardName}」的这段剧情，操作无法恢复，全部回合与记录都会一并移除。
              </p>
              <div className="sh-modal-target" id={targetId}>
                <span className="sh-modal-target-name">{dialog.cardName}</span>
                <span className="sh-sep" aria-hidden="true">
                  ·
                </span>
                <span className="sh-modal-target-title">{dialog.storyTitle}</span>
              </div>
              <p className="sh-modal-warning">删除后不可恢复。</p>
              {modalError && (
                <div className="sh-modal-error" role="alert">
                  {modalError}
                </div>
              )}
              <div className="sh-modal-actions">
                <button
                  type="button"
                  className="sh-btn"
                  data-autofocus
                  disabled={modalBusy}
                  onClick={closeDialog}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="sh-btn sh-btn-danger"
                  disabled={modalBusy || disabled}
                >
                  {modalBusy ? '删除中…' : '删除剧情'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  }

  /* ---------------- 主渲染 ---------------- */

  return (
    <section className="sh-panel" aria-labelledby={titleId} aria-busy={loading || undefined}>
      <header className="sh-header">
        <div className="sh-heading">
          <h2 className="sh-title" id={titleId}>
            游玩历史
          </h2>
          <p className="sh-subtitle">{subtitle}</p>
        </div>
        <div className="sh-actions">
          <div className="sh-search" role="search">
            <span className="sh-search-icon" aria-hidden="true">
              <SearchIcon />
            </span>
            <input
              ref={searchInputRef}
              type="search"
              className="sh-search-input"
              value={query}
              placeholder="搜索角色、标题或摘要…"
              aria-label="搜索游玩历史"
              autoComplete="off"
              spellCheck={false}
              disabled={!index}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query !== '' && (
              <button
                type="button"
                className="sh-search-clear"
                aria-label="清除搜索"
                title="清除搜索"
                onClick={clearSearch}
              >
                <CloseIcon size={14} />
              </button>
            )}
          </div>
          <button
            type="button"
            className="sh-refresh"
            onClick={() => void handleRefresh()}
            disabled={refreshBusy || (index === null && loading)}
            aria-busy={refreshBusy || undefined}
            title="重新读取游玩历史"
          >
            <RefreshIcon className="sh-refresh-icon" />
            <span>{refreshBusy ? '刷新中…' : '刷新'}</span>
          </button>
          <button
            type="button"
            className="sh-primary"
            onClick={onOpenPicker}
            disabled={disabled}
            title={disabled ? '正文生成中，完成后再新建剧情' : '选择一张人物卡，新开一段剧情'}
          >
            选择人物卡 · 新开游玩
          </button>
        </div>
      </header>

      {disabled && (
        <div className="sh-notice" role="status">
          正文生成中，完成后再切换或管理剧情
        </div>
      )}

      {shownError && index && (
        <div className="sh-error" role="alert">
          <span className="sh-error-text">{shownError}</span>
          <span className="sh-error-actions">
            <button
              type="button"
              className="sh-btn sh-btn-small"
              onClick={() => void handleRefresh()}
              disabled={refreshBusy}
            >
              {refreshBusy ? '重试中…' : '重试'}
            </button>
            <button
              type="button"
              className="sh-icon-btn sh-error-close"
              aria-label="关闭错误提示"
              title="关闭"
              onClick={() => setDismissedError(errorText)}
            >
              <CloseIcon size={15} />
            </button>
          </span>
        </div>
      )}

      {actionError && (
        <div className="sh-error" role="alert">
          <span className="sh-error-text">{actionError}</span>
          <button
            type="button"
            className="sh-icon-btn sh-error-close"
            aria-label="关闭错误提示"
            title="关闭"
            onClick={() => setActionError(null)}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      )}

      {renderBody()}
      {renderDialog()}
    </section>
  );
}

export default StoryHistoryPanel;
