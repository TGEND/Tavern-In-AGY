import { useEffect, useRef, useState } from 'react';
import type { JSX, ReactNode, RefObject } from 'react';
import { batchCardAvatars, CardAvatarCache } from '../core/card-library';

/* ==========================================================================
   数据契约（与后端 StoryHistory* 结构兼容；仅类型，不依赖后端新模块）
   ========================================================================== */

export interface StoryHistorySlot {
  slotId: string;
  storyKey: string;
  /** 用户自定义标题；空字符串表示无自定义 */
  title: string;
  /** 最后剧情摘要，后端已去标签并截断；空剧情 '' */
  preview: string;
  turnCount: number;
  startedAt: string; // ISO or ''
  updatedAt: string; // ISO or ''
  isActive: boolean;
}

export interface StoryHistoryGroup {
  cardId: string;
  name: string;
  avatarSize: number;
  storyCount: number;
  latestUpdatedAt: string;
  slots: StoryHistorySlot[];
}

export interface StoryHistoryIndex {
  groups: StoryHistoryGroup[];
  totalStories: number;
  activeCardId: string | null;
  activeChatSlot: string | null;
  generatedAt: string;
}

export interface StoryCardLike {
  id: string;
  name: string;
  avatarSize?: number;
  /** 仅激活卡可能已有 */
  avatarDataUrl?: string;
  tags?: string[];
  scenario?: string;
}

/** 兼容别名的命名方式，供调用方按需引用。 */
export type StoryHistorySlotLike = StoryHistorySlot;
export type StoryHistoryGroupLike = StoryHistoryGroup;
export type StoryHistoryIndexLike = StoryHistoryIndex;

export type LoadStoryAvatars = (
  ids: string[],
  signal: AbortSignal,
) => Promise<Array<{ id: string; dataUrl: string }>>;

export interface StoryAvatarTarget {
  id: string;
  avatarSize?: number;
  avatarDataUrl?: string;
}

/* ==========================================================================
   纯函数工具
   ========================================================================== */

export function toStoryCount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

export function normalizeStorySearch(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase();
}

/** 本地时区 `MM/DD HH:mm`；无效或空返回 ''。 */
export function formatStoryDate(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.trim() === '') return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 兜底标题：自定义标题 → `MM/DD HH:mm 开局` → 新剧情。 */
export function storyDisplayTitle(
  slot: Pick<StoryHistorySlot, 'title' | 'startedAt'>,
): string {
  const custom = typeof slot.title === 'string' ? slot.title.trim() : '';
  if (custom) return custom;
  const started = formatStoryDate(slot.startedAt);
  return started ? `${started} 开局` : '新剧情';
}

export function storyPreviewText(slot: Pick<StoryHistorySlot, 'preview'>): string {
  return typeof slot.preview === 'string' ? slot.preview.trim() : '';
}

/** 取名称首字符（可按需取 1-2 个码点，正确处理中文与 emoji）。 */
export function avatarInitial(name: string | null | undefined, count = 1): string {
  const chars = Array.from(String(name ?? '').trim());
  return chars.slice(0, Math.max(1, count)).join('') || '·';
}

export function storyErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

/* ==========================================================================
   头像加载：复用 CardAvatarCache + batchCardAvatars
   - 卡片自带 avatarDataUrl 时可直接使用，不进入加载队列
   - 其余 avatarSize > 0 的头像分批请求；失败静默回退首字
   - 缓存跨渲染保留；卸载 / 依赖变化时 abort 进行中的请求
   - refreshKey 变化时重试尚未缓存（失败）的头像，已缓存的继续复用
   ========================================================================== */

function sameAvatarMap(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, value] of b) {
    if (a.get(id) !== value) return false;
  }
  return true;
}

export function useCardAvatars(
  targets: readonly StoryAvatarTarget[],
  loadAvatars: LoadStoryAvatars,
  options?: { refreshKey?: number | string },
): ReadonlyMap<string, string> {
  const [avatars, setAvatars] = useState<ReadonlyMap<string, string>>(() => new Map());
  const cacheRef = useRef<CardAvatarCache | null>(null);
  if (cacheRef.current === null) cacheRef.current = new CardAvatarCache();
  const loadRef = useRef(loadAvatars);
  loadRef.current = loadAvatars;

  const refreshKey = options?.refreshKey ?? 0;
  const avatarKey = JSON.stringify(
    targets
      .filter((target) => !target.avatarDataUrl && Number(target.avatarSize) > 0)
      .map((target) => ({ id: target.id, size: target.avatarSize })),
  );

  useEffect(() => {
    const cache = cacheRef.current;
    if (!cache) return undefined;
    const entries = JSON.parse(avatarKey) as Array<{ id: string; size: number }>;
    const ready = new Map<string, string>();
    const missing: Array<{ id: string; size: number }> = [];
    for (const entry of entries) {
      const cached = cache.get(entry.id, entry.size);
      if (cached) ready.set(entry.id, cached);
      else missing.push(entry);
    }
    setAvatars((prev) => (sameAvatarMap(prev, ready) ? prev : ready));

    const batches = batchCardAvatars(missing);
    if (!batches.length) return undefined;

    let disposed = false;
    let inFlight: AbortController | undefined;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const batch of batches) {
          if (disposed) return;
          const controller = new AbortController();
          inFlight = controller;
          try {
            const result = await loadRef.current(batch, controller.signal);
            if (disposed || controller.signal.aborted) return;
            const wanted = new Set(batch);
            const received = (Array.isArray(result) ? result : []).filter(
              (item): item is { id: string; dataUrl: string } =>
                Boolean(item) &&
                wanted.has(item.id) &&
                typeof item.dataUrl === 'string' &&
                item.dataUrl.length > 0,
            );
            for (const { id, dataUrl } of received) cache.set(id, dataUrl);
            if (received.length) {
              setAvatars((prev) => {
                const next = new Map(prev);
                for (const { id, dataUrl } of received) next.set(id, dataUrl);
                return sameAvatarMap(prev, next) ? prev : next;
              });
            }
          } catch {
            // 头像加载失败保持首字占位；刷新或重新打开时重试，不打断主流程。
          } finally {
            if (inFlight === controller) inFlight = undefined;
          }
        }
      })();
    }, 0);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      inFlight?.abort();
    };
  }, [avatarKey, refreshKey]);

  // 组件卸载时清空缓存引用，避免残留 data URL。
  useEffect(
    () => () => {
      cacheRef.current?.clear();
    },
    [],
  );

  return avatars;
}

/* ==========================================================================
   弹窗行为：焦点记录/恢复、Tab 焦点环、Esc 关闭（捕获阶段，避免触发全局快捷键）
   ========================================================================== */

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useModalBehavior(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  options: {
    /** 返回 false 时忽略 Esc（例如请求进行中）。 */
    canDismiss: () => boolean;
    onDismiss: () => void;
  },
): void {
  const latestRef = useRef(options);
  latestRef.current = options;
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // 打开：记录打开前的焦点并聚焦 [data-autofocus]（或弹窗容器）；关闭/卸载：尽量还原焦点。
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const active = document.activeElement;
    restoreFocusRef.current =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : null;

    const container = containerRef.current;
    const initial =
      container?.querySelector<HTMLElement>('[data-autofocus]') ?? container ?? null;
    initial?.focus({ preventScroll: true });

    return () => {
      const previous = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (!previous || !document.contains(previous)) return;
      const now = document.activeElement;
      const node = containerRef.current;
      const focusInside = Boolean(now && node && now instanceof Node && node.contains(now));
      // 关闭时若焦点已被主动移走，不抢回；仅在焦点丢失（body / 原弹窗内）时还原。
      if (
        now === null ||
        now === document.body ||
        now === document.documentElement ||
        focusInside
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef]);

  // Esc 关闭 + Tab 焦点环。
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const node = containerRef.current;
      if (event.key === 'Escape') {
        if (!latestRef.current.canDismiss()) return;
        event.preventDefault();
        event.stopPropagation();
        latestRef.current.onDismiss();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const focusables = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (!focusables.length) {
        event.preventDefault();
        node.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      const activeInside = Boolean(active && active instanceof Node && node.contains(active));
      if (event.shiftKey) {
        if (active === first || !activeInside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !activeInside) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, containerRef]);
}

/* ==========================================================================
   图标（统一 17px 线性图标语言，与 StudioRail 的 StrokeIcon 一致）
   ========================================================================== */

function IconBase({
  children,
  size = 17,
  className,
}: {
  children: ReactNode;
  size?: number;
  className?: string;
}): JSX.Element {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function SearchIcon({ size = 17 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </IconBase>
  );
}

export function PlusIcon({ size = 15 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </IconBase>
  );
}

export function RefreshIcon({
  size = 15,
  className,
}: { size?: number; className?: string } = {}): JSX.Element {
  return (
    <IconBase size={size} className={className}>
      <path d="M20 12a8 8 0 1 1-8-8c2.24 0 4.38.89 5.99 2.44L20 8" />
      <path d="M20 3.6V8h-4.4" />
    </IconBase>
  );
}

export function ChevronRightIcon({ size = 16 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="m9 5 7 7-7 7" />
    </IconBase>
  );
}

export function PencilIcon({ size = 15 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="M4.6 19.4 5.5 15.6 16.2 4.9a2 2 0 0 1 2.8 0l.1.1a2 2 0 0 1 0 2.8L8.4 18.5l-3.8.9Z" />
      <path d="m14.6 6.5 2.9 2.9" />
    </IconBase>
  );
}

export function TrashIcon({ size = 15 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="M4 7h16" />
      <path d="M9.5 7V4.8h5V7" />
      <path d="M6.3 7 7 19.2h10L17.7 7" />
      <path d="M10 10.8v5" />
      <path d="M14 10.8v5" />
    </IconBase>
  );
}

export function CloseIcon({ size = 16 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="m6 6 12 12" />
      <path d="M18 6 6 18" />
    </IconBase>
  );
}

/** 叠放的卡片 + 时钟：游玩历史。 */
export function StoriesIcon({ size = 36 }: { size?: number } = {}): JSX.Element {
  return (
    <IconBase size={size}>
      <path d="M8 5.6h9a2.4 2.4 0 0 1 2.4 2.4v8.4" />
      <rect x="4.4" y="8" width="12.2" height="11.8" rx="2.2" />
      <circle cx="10.5" cy="13.4" r="2.9" />
      <path d="M10.5 11.9v1.6l1.2.8" />
    </IconBase>
  );
}

/* ==========================================================================
   头像组件
   ========================================================================== */

/** 头像图片：加载失败时自行隐藏，露出底层的首字占位。 */
export function AvatarImage({
  src,
  alt = '',
  className,
}: {
  src: string;
  alt?: string;
  className?: string;
}): JSX.Element | null {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) return null;
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      decoding="async"
      draggable={false}
      onError={() => setFailedSrc(src)}
    />
  );
}

/** 角色头像：正方形圆角，首字占位 + 可选图片覆盖。 */
export function CardAvatar({
  name,
  src,
  className = 'sh-avatar',
}: {
  name: string;
  src?: string;
  className?: string;
}): JSX.Element {
  return (
    <span className={className} aria-hidden="true">
      <span className="sh-avatar-initial">{avatarInitial(name)}</span>
      {src ? <AvatarImage src={src} /> : null}
    </span>
  );
}
