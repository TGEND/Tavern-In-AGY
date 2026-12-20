import type { JSX, ReactNode } from 'react';

export type StudioTab =
  | 'chat'
  | 'stories'
  | 'cards'
  | 'lorebooks'
  | 'presets'
  | 'personas'
  | 'memory'
  | 'dsh'
  | 'state';

export interface StudioRailProps {
  active: StudioTab;
  onSelect: (tab: StudioTab) => void;
  turnCount: number;
  cardCount: number;
  lorebookCount: number;
  presetCount: number;
  memoryActive: boolean;
  /** 例如 '2'；为空或 undefined 时不显示。 */
  promptBadge?: string;
  /** 全部角色的剧情总数（字符串）；为空或 undefined 时不显示。 */
  storyBadge?: string;
  enabled: boolean;
  onOpenCommandPalette: () => void;
}

interface StrokeIconProps {
  children: ReactNode;
}

/** 统一线性图标外壳：16-18px、currentColor 描边、圆角端点。 */
function StrokeIcon({ children }: StrokeIconProps): JSX.Element {
  return (
    <svg
      width="17"
      height="17"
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

const TAB_ICONS: Record<StudioTab, JSX.Element> = {
  // 剧情：摊开的书 + 书签
  chat: (
    <StrokeIcon>
      <path d="M12 6.4C10.4 5.1 8.3 4.4 5.7 4.4H3.8v13h1.9c2.6 0 4.7.7 6.3 2 1.6-1.3 3.7-2 6.3-2h1.9v-13h-1.9c-2.6 0-4.7.7-6.3 2Z" />
      <path d="M12 6.4v13" />
      <path d="M15.3 4.6v4.5l1.6-1.25 1.6 1.25V4.6" />
      <path d="M6.3 8.6h3" />
      <path d="M6.3 11.7h3" />
    </StrokeIcon>
  ),
  // 游玩历史：叠放的卡片 + 时钟
  stories: (
    <StrokeIcon>
      <path d="M8 5.6h9a2.4 2.4 0 0 1 2.4 2.4v8.4" />
      <rect x="4.4" y="8" width="12.2" height="11.8" rx="2.2" />
      <circle cx="10.5" cy="13.4" r="2.9" />
      <path d="M10.5 11.9v1.6l1.2.8" />
    </StrokeIcon>
  ),
  // 角色卡：带人像的卡片
  cards: (
    <StrokeIcon>
      <rect x="3" y="5" width="18" height="14" rx="2.6" />
      <circle cx="8.8" cy="10.4" r="1.9" />
      <path d="M5.8 15.8c.45-1.5 1.55-2.25 3-2.25s2.55.75 3 2.25" />
      <path d="M14.3 10h3.8" />
      <path d="M14.3 13.6h2.8" />
    </StrokeIcon>
  ),
  // 世界书：地球/经纬
  lorebooks: (
    <StrokeIcon>
      <circle cx="12" cy="12" r="8.4" />
      <path d="M3.6 12h16.8" />
      <path d="M12 3.6c2.3 2.3 3.5 5.1 3.5 8.4s-1.2 6.1-3.5 8.4c-2.3-2.3-3.5-5.1-3.5-8.4S9.7 5.9 12 3.6Z" />
    </StrokeIcon>
  ),
  // 预设：三组滑杆
  presets: (
    <StrokeIcon>
      <path d="M4 7h8.6" />
      <path d="M17.4 7H20" />
      <circle cx="15" cy="7" r="2.2" />
      <path d="M4 12h3.6" />
      <path d="M12.4 12H20" />
      <circle cx="10" cy="12" r="2.2" />
      <path d="M4 17h9.6" />
      <path d="M18.4 17H20" />
      <circle cx="16" cy="17" r="2.2" />
    </StrokeIcon>
  ),
  // 玩家：单人半身
  personas: (
    <StrokeIcon>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20c.75-3.5 3.5-5.5 7.2-5.5s6.45 2 7.2 5.5" />
    </StrokeIcon>
  ),
  // 记忆与规划：星芒
  memory: (
    <StrokeIcon>
      <path d="M10.4 4.2 12.2 9.2 17.2 11 12.2 12.8 10.4 17.8 8.6 12.8 3.6 11 8.6 9.2Z" />
      <path d="m18.3 14.7.75 1.95 1.95.75-1.95.75-.75 1.95-.75-1.95-1.95-.75 1.95-.75Z" />
      <path d="M18.4 3.2v2.4" />
      <path d="M17.2 4.4h2.4" />
    </StrokeIcon>
  ),
  // 提示词与功能：魔法棒 + 星点
  dsh: (
    <StrokeIcon>
      <path d="M4.5 19.5 15.5 8.5" />
      <path d="m12.4 8.2 3.4 3.4" />
      <path d="M18.5 3.2v3.2" />
      <path d="M16.9 4.8h3.2" />
      <path d="M20 9.1v2.6" />
      <path d="M18.7 10.4h2.6" />
      <path d="M9 4.6v1.8" />
      <path d="M8.1 5.5h1.8" />
    </StrokeIcon>
  ),
  // 设置：齿轮
  state: (
    <StrokeIcon>
      <path d="M10.3 3.3a1 1 0 0 1 .99-.83h1.42a1 1 0 0 1 .99.83l.19 1.26a1 1 0 0 0 1.5.62l1.06-.69a1 1 0 0 1 1.28.16l1 1.36a1 1 0 0 1-.08 1.3l-.99.86a1 1 0 0 0 0 1.56l.99.86a1 1 0 0 1 .08 1.3l-1 1.36a1 1 0 0 1-1.28.16l-1.06-.69a1 1 0 0 0-1.5.62l-.19 1.26a1 1 0 0 1-.99.83h-1.42a1 1 0 0 1-.99-.83l-.19-1.26a1 1 0 0 0-1.5-.62l-1.06.69a1 1 0 0 1-1.28-.16l-1-1.36a1 1 0 0 1 .08-1.3l.99-.86a1 1 0 0 0 0-1.56l-.99-.86a1 1 0 0 1-.08-1.3l1-1.36a1 1 0 0 1 1.28-.16l1.06.69a1 1 0 0 0 1.5-.62Z" />
      <circle cx="12" cy="12" r="2.9" />
    </StrokeIcon>
  ),
};

const COMMAND_ICON: JSX.Element = (
  <StrokeIcon>
    <path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" />
  </StrokeIcon>
);

interface RailItemDef {
  id: StudioTab;
  label: string;
  description: string;
}

interface RailGroupDef {
  id: string;
  title: string;
  items: RailItemDef[];
}

const RAIL_GROUPS: RailGroupDef[] = [
  {
    id: 'play',
    title: '游玩',
    items: [
      { id: 'chat', label: '剧情', description: '正文、候选行动与对话输入' },
      { id: 'stories', label: '游玩历史', description: '查看所有角色的游玩历史与多剧情' },
    ],
  },
  {
    id: 'library',
    title: '资料',
    items: [
      { id: 'cards', label: '角色卡', description: '导入、收藏与切换角色卡' },
      { id: 'lorebooks', label: '世界书', description: '管理角色卡内嵌世界书与独立世界书' },
      { id: 'presets', label: '预设', description: '切换预设并管理提示词与正则' },
      { id: 'personas', label: '玩家', description: '新建与切换玩家人设' },
    ],
  },
  {
    id: 'intelligence',
    title: '智能',
    items: [
      { id: 'memory', label: '记忆与规划', description: '长期记忆、表格数据库、周期分析与剧情规划' },
      { id: 'dsh', label: '提示词与功能', description: 'DSH 功能开关、提示词库、Guide 与写作 Skill' },
    ],
  },
  {
    id: 'system',
    title: '系统',
    items: [{ id: 'state', label: '设置', description: '画面、模型、存档、IM 与系统设置' }],
  },
];

function toCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function formatCount(value: number): string {
  const count = toCount(value);
  return count > 999 ? '999+' : String(count);
}

const COUNT_UNITS: Partial<Record<StudioTab, string>> = {
  chat: '楼',
  cards: '张',
  lorebooks: '本',
  presets: '套',
};

export function StudioRail({
  active,
  onSelect,
  turnCount,
  cardCount,
  lorebookCount,
  presetCount,
  memoryActive,
  promptBadge,
  storyBadge,
  enabled,
  onOpenCommandPalette,
}: StudioRailProps): JSX.Element {
  const counts: Partial<Record<StudioTab, string>> = {
    chat: formatCount(turnCount),
    cards: formatCount(cardCount),
    lorebooks: formatCount(lorebookCount),
    presets: formatCount(presetCount),
  };
  const promptText = typeof promptBadge === 'string' && promptBadge.trim() !== '' ? promptBadge.trim() : undefined;
  const storyText = typeof storyBadge === 'string' && storyBadge.trim() !== '' ? storyBadge.trim() : undefined;
  const statusText = enabled ? 'RP 运行中' : '已暂停';

  return (
    <nav className="studio-rail" aria-label="主导航">
      {RAIL_GROUPS.map((group) => {
        const titleId = `studio-rail-group-${group.id}`;
        return (
          <div className="studio-rail-group" key={group.id} role="group" aria-labelledby={titleId}>
            <div className="studio-rail-group-title" id={titleId}>
              {group.title}
            </div>
            {group.items.map((item) => {
              const isActive = active === item.id;
              const countText = counts[item.id];
              const isPromptItem = item.id === 'dsh';
              const promptTextForItem = isPromptItem ? promptText : undefined;
              const isStoryItem = item.id === 'stories';
              const storyTextForItem = isStoryItem ? storyText : undefined;
              const memoryRunning = item.id === 'memory' && memoryActive;
              const badgeText = countText ?? promptTextForItem ?? storyTextForItem;
              const isPromptBadge = promptTextForItem !== undefined && countText === undefined;
              const isZeroBadge = countText === '0' || storyTextForItem === '0';

              let title = `${item.label} · ${item.description}`;
              if (countText !== undefined) {
                const unit = COUNT_UNITS[item.id];
                title += unit ? `（${countText} ${unit}）` : `（${countText}）`;
              }
              if (promptTextForItem !== undefined) {
                title += `（${promptTextForItem} 项提示词资源）`;
              }
              if (storyTextForItem !== undefined) {
                title += `（${storyTextForItem} 段剧情）`;
              }
              if (memoryRunning) title += '（运行中）';
              if (isActive) title += ' · 当前页面';

              return (
                <button
                  key={item.id}
                  type="button"
                  className={`studio-rail-item${isActive ? ' is-active' : ''}`}
                  aria-current={isActive ? 'page' : undefined}
                  title={title}
                  onClick={() => onSelect(item.id)}
                >
                  <span className="studio-rail-icon" aria-hidden="true">
                    {TAB_ICONS[item.id]}
                  </span>
                  <span className="studio-rail-label">{item.label}</span>
                  {badgeText !== undefined && (
                    <span
                      className={`studio-rail-badge${isPromptBadge ? ' studio-rail-badge-prompt' : ''}`}
                      data-zero={isZeroBadge ? 'true' : undefined}
                    >
                      {badgeText}
                    </span>
                  )}
                  {memoryRunning && (
                    <>
                      <span className="studio-rail-dot" aria-hidden="true" />
                      <span className="studio-sr-only">（运行中）</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}

      <div className="studio-rail-footer">
        <button
          type="button"
          className="studio-rail-command"
          onClick={onOpenCommandPalette}
          title="打开命令面板 (Ctrl+K)"
          aria-label="打开命令面板，快捷键 Ctrl+K"
        >
          <span className="studio-rail-icon studio-rail-command-icon" aria-hidden="true">
            {COMMAND_ICON}
          </span>
          <span className="studio-rail-command-label">命令</span>
          <kbd className="studio-rail-kbd">Ctrl K</kbd>
        </button>
        <div
          className="studio-rail-status"
          data-state={enabled ? 'on' : 'off'}
          role="status"
          title={statusText}
        >
          <span className="studio-rail-status-dot" aria-hidden="true" />
          <span className="studio-rail-status-text">{statusText}</span>
        </div>
      </div>
    </nav>
  );
}

export default StudioRail;
