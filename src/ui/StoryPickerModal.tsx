import { useId, useMemo, useRef, useState } from 'react';
import type { JSX, MouseEvent as ReactMouseEvent } from 'react';
import {
  AvatarImage,
  CloseIcon,
  SearchIcon,
  StoriesIcon,
  avatarInitial,
  normalizeStorySearch,
  storyErrorMessage,
  toStoryCount,
  useCardAvatars,
  useModalBehavior,
} from './story-history-shared';
import type { LoadStoryAvatars, StoryCardLike } from './story-history-shared';

export type {
  LoadStoryAvatars,
  StoryCardLike,
  StoryHistoryGroup,
  StoryHistoryIndex,
  StoryHistorySlot,
} from './story-history-shared';

export interface StoryPickerModalProps {
  open: boolean;
  cards: readonly StoryCardLike[];
  /** cardId -> 已有剧情数量（无则 0） */
  countsByCardId?: Record<string, number>;
  loadAvatars: LoadStoryAvatars;
  busyCardId?: string | null;
  disabled?: boolean;
  onSelectCard: (cardId: string) => void | Promise<void>;
  onClose: () => void;
  /** 跳转角色卡管理页 / 导入 */
  onManageCards: () => void;
}

const EMPTY_CARDS: readonly StoryCardLike[] = [];

export function StoryPickerModal({
  open,
  cards,
  countsByCardId,
  loadAvatars,
  busyCardId,
  disabled = false,
  onSelectCard,
  onClose,
  onManageCards,
}: StoryPickerModalProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const subtitleId = `${baseId}-subtitle`;
  const modalRef = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState('');
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  const selectingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // 每次打开回到干净的搜索词与错误状态（渲染期派生状态重置，避免闪回旧内容）。
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setLocalError(null);
    }
  }

  const externalBusy = typeof busyCardId === 'string' && busyCardId.trim() !== '' ? busyCardId : null;
  const busyCard = selectingId ?? externalBusy;
  const busy = busyCard !== null;
  const controlsDisabled = busy || disabled;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useModalBehavior(open, modalRef, {
    canDismiss: () => !busyRef.current && !selectingRef.current,
    onDismiss: onClose,
  });

  const avatars = useCardAvatars(open ? cards : EMPTY_CARDS, loadAvatars);

  const normalizedQuery = normalizeStorySearch(query).trim().replace(/\s+/g, ' ');
  const visibleCards = useMemo(() => {
    if (!normalizedQuery) return cards;
    const terms = normalizedQuery.split(' ');
    return cards.filter((card) => {
      const tags = Array.isArray(card.tags) ? card.tags : [];
      const haystack = normalizeStorySearch([card.name ?? '', ...tags].join(' '));
      return terms.every((term) => haystack.includes(term));
    });
  }, [cards, normalizedQuery]);

  async function handleSelect(card: StoryCardLike) {
    if (disabledRef.current || selectingRef.current || busyRef.current) return;
    selectingRef.current = true;
    setSelectingId(card.id);
    setLocalError(null);
    try {
      await onSelectCard(card.id);
      // 成功后由父级关闭/切换；这里再调用一次 onClose，父级已关闭时也安全。
      onClose();
    } catch (err) {
      setLocalError(`新建剧情失败：${storyErrorMessage(err, '请稍后重试')}`);
    } finally {
      selectingRef.current = false;
      setSelectingId(null);
    }
  }

  function clearSearch() {
    setQuery('');
    searchInputRef.current?.focus({ preventScroll: true });
  }

  function handleClose() {
    if (busyRef.current || selectingRef.current) return;
    onClose();
  }

  function handleBackdropMouseDown(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    if (busyRef.current || selectingRef.current) return;
    // 阻止浏览器把焦点移到 body，保证关闭后能回到打开前的元素。
    event.preventDefault();
    onClose();
  }

  if (!open) return null;

  const totalCards = cards.length;
  const tagText = (tag: string) => tag.trim().replace(/^#+/, '');

  return (
    <div className="sp-backdrop" role="presentation" onMouseDown={handleBackdropMouseDown}>
      <div
        ref={modalRef}
        className="sp-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitleId}
        tabIndex={-1}
      >
        <header className="sp-head">
          <div className="sp-heading">
            <h2 className="sp-title" id={titleId}>
              选择人物卡 · 新开游玩
            </h2>
            <p className="sp-subtitle" id={subtitleId}>
              点选角色，为 TA 开启一段全新的剧情
            </p>
          </div>
          <button
            type="button"
            className="sp-close"
            aria-label="关闭选择人物卡弹窗"
            title="关闭 (Esc)"
            disabled={busy}
            onClick={handleClose}
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className="sp-toolbar">
          {totalCards > 0 && (
            <div className="sp-search" role="search">
              <span className="sp-search-icon" aria-hidden="true">
                <SearchIcon size={16} />
              </span>
              <input
                ref={searchInputRef}
                type="search"
                className="sp-search-input"
                value={query}
                placeholder="搜索角色名或标签…"
                aria-label="搜索角色卡"
                autoComplete="off"
                spellCheck={false}
                data-autofocus
                disabled={busy}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              {query !== '' && (
                <button
                  type="button"
                  className="sp-search-clear"
                  aria-label="清除搜索"
                  title="清除搜索"
                  onClick={clearSearch}
                >
                  <CloseIcon size={14} />
                </button>
              )}
            </div>
          )}
          <span className="sp-toolbar-count" role="status">
            {normalizedQuery
              ? `找到 ${visibleCards.length} / ${totalCards} 张卡`
              : `共 ${totalCards} 张卡`}
          </span>
          <button type="button" className="sp-manage" onClick={onManageCards}>
            管理角色卡
          </button>
        </div>

        {localError && (
          <div className="sp-error" role="alert">
            <span className="sp-error-text">{localError}</span>
            <button
              type="button"
              className="sp-error-close"
              aria-label="关闭错误提示"
              title="关闭"
              onClick={() => setLocalError(null)}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        )}

        <div className="sp-body">
          {totalCards === 0 ? (
            <div className="sp-empty">
              <span className="sp-empty-icon" aria-hidden="true">
                <StoriesIcon size={40} />
              </span>
              <strong className="sp-empty-title">还没有角色卡</strong>
              <span className="sp-empty-text">先导入一张角色卡，再为 TA 开启第一段剧情。</span>
              <div className="sp-empty-actions">
                <button
                  type="button"
                  className="sp-primary"
                  data-autofocus
                  onClick={onManageCards}
                >
                  去导入角色卡
                </button>
              </div>
            </div>
          ) : visibleCards.length === 0 ? (
            <div className="sp-empty" role="status">
              <span className="sp-empty-icon" aria-hidden="true">
                <SearchIcon size={32} />
              </span>
              <strong className="sp-empty-title">没有匹配的角色卡</strong>
              <span className="sp-empty-text">换个角色名或标签试试，或清除搜索查看全部角色。</span>
              <div className="sp-empty-actions">
                <button type="button" className="sp-btn" onClick={clearSearch}>
                  清除搜索
                </button>
              </div>
            </div>
          ) : (
            <ul className="sp-grid" aria-label="角色卡">
              {visibleCards.map((card) => {
                const name = (card.name ?? '').trim() || '未命名角色';
                const count = countsByCardId ? toStoryCount(countsByCardId[card.id]) : 0;
                const avatarSrc = card.avatarDataUrl || avatars.get(card.id);
                const isThisBusy = busyCard === card.id;
                const tags = Array.isArray(card.tags)
                  ? card.tags
                      .filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
                      .slice(0, 2)
                  : [];
                const cardTitle =
                  disabled && !busy
                    ? '正文生成中，完成后再新建剧情'
                    : busy && !isThisBusy
                      ? '正在创建另一段剧情…'
                      : `为 ${name} 新开一段剧情`;

                return (
                  <li key={card.id} className="sp-grid-item">
                    <button
                      type="button"
                      className={`sp-card${isThisBusy ? ' is-busy' : ''}`}
                      disabled={controlsDisabled}
                      title={cardTitle}
                      aria-label={`选择角色卡：${name}${count > 0 ? `，已有 ${count} 段剧情` : ''}`}
                      aria-busy={isThisBusy || undefined}
                      onClick={() => void handleSelect(card)}
                    >
                      <span className="sp-cover">
                        <span className="sp-cover-fallback" aria-hidden="true">
                          {avatarInitial(name, 2)}
                        </span>
                        {avatarSrc ? <AvatarImage src={avatarSrc} /> : null}
                        {count > 0 && <span className="sp-count-badge">{count} 段剧情</span>}
                        <span className="sp-cover-shade" aria-hidden="true" />
                        <span className="sp-cover-text">
                          <span className="sp-card-name" title={name}>
                            {name}
                          </span>
                          {tags.length > 0 && (
                            <span className="sp-card-tags">
                              {tags.map((tag, index) => (
                                <span className="sp-tag" key={`${tag}-${index}`}>
                                  {tagText(tag)}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        {isThisBusy && (
                          <span className="sp-card-busy" role="status">
                            <span className="sp-spinner" aria-hidden="true" />
                            正在创建…
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="sp-footer">
          <span className="sp-footer-hint">点击角色卡即新建一段剧情，不会覆盖旧剧情</span>
          <button type="button" className="sp-btn sp-close-btn" disabled={busy} onClick={handleClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}

export default StoryPickerModal;
