import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, JSX, MouseEvent as ReactMouseEvent } from 'react';

export interface StudioCommand {
  id: string;
  label: string;
  group: string;
  description?: string;
  hint?: string;
  keywords?: string[];
  disabled?: boolean;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  commands: StudioCommand[];
  onClose: () => void;
}

interface PaletteEntry {
  cmd: StudioCommand;
  optionId: string;
  /** 在「可用（非 disabled）」列表中的下标；disabled 项为 null。 */
  selectableIndex: number | null;
}

interface PaletteGroup {
  name: string;
  titleId: string;
  entries: PaletteEntry[];
}

const LISTBOX_ID = 'studio-command-listbox';

function matchesCommand(cmd: StudioCommand, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = [cmd.label, cmd.group, cmd.description ?? '', ...(cmd.keywords ?? [])]
    .join('\n')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function buildPaletteView(filtered: StudioCommand[]): { groups: PaletteGroup[]; selectable: PaletteEntry[] } {
  const groups: PaletteGroup[] = [];
  const groupByName = new Map<string, PaletteGroup>();
  const selectable: PaletteEntry[] = [];

  filtered.forEach((cmd, flatIndex) => {
    let group = groupByName.get(cmd.group);
    if (!group) {
      group = {
        name: cmd.group,
        titleId: `studio-command-group-${groups.length}`,
        entries: [],
      };
      groupByName.set(cmd.group, group);
      groups.push(group);
    }
    const entry: { cmd: StudioCommand; optionId: string; selectableIndex: number | null } = {
      cmd,
      optionId: `studio-command-option-${flatIndex}`,
      selectableIndex: null,
    };
    if (!cmd.disabled) {
      entry.selectableIndex = selectable.length;
      selectable.push(entry);
    }
    group.entries.push(entry);
  });

  return { groups, selectable };
}

export function CommandPalette({ open, commands, onClose }: CommandPaletteProps): JSX.Element | null {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const focusCapturedRef = useRef(false);

  // 每次打开都回到干净的搜索词与第一个可用项（渲染期派生状态重置，避免先闪现旧状态）。
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return commands.filter((cmd) => matchesCommand(cmd, tokens));
  }, [commands, query]);

  const { groups, selectable } = useMemo(() => buildPaletteView(filtered), [filtered]);

  // 高亮只落在可用命令上：activeIndex 是 selectable 的下标（0 即第一个可用项）。
  const activeCommandIndex =
    selectable.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), selectable.length - 1);
  const activeEntry = activeCommandIndex >= 0 ? selectable[activeCommandIndex] : null;
  const activeOptionId = activeEntry?.optionId;

  // 保存最近一次渲染的导航状态，供只绑定一次的 window 监听器读取，避免每次按键重绑。
  const latestRef = useRef({ selectable, activeCommandIndex, onClose });
  useEffect(() => {
    latestRef.current = { selectable, activeCommandIndex, onClose };
  });

  // 打开：记录打开前的焦点并聚焦输入框；关闭/卸载：把焦点还给之前的元素。
  useEffect(() => {
    if (!open) return undefined;
    if (typeof document !== 'undefined' && !focusCapturedRef.current) {
      focusCapturedRef.current = true;
      const previous = document.activeElement;
      restoreFocusRef.current =
        previous instanceof HTMLElement &&
        previous !== document.body &&
        previous !== document.documentElement
          ? previous
          : null;
    }
    inputRef.current?.focus({ preventScroll: true });

    return () => {
      focusCapturedRef.current = false;
      const previous = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (!previous || typeof document === 'undefined' || !document.contains(previous)) return;
      const active = document.activeElement;
      // 若关闭时焦点已主动移到别处（例如命令打开了新对话框），不抢回焦点。
      if (active === null || active === document.body || active === document.documentElement) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  // 全局键盘处理：焦点通常留在输入框；即使焦点落到列表按钮上也可用。
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const { selectable: items, activeCommandIndex: current, onClose: close } = latestRef.current;

      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === 'Tab') {
        // 焦点留在对话框内（输入框）。
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const count = items.length;
        if (count === 0) return;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const base = current >= 0 ? current : event.key === 'ArrowDown' ? -1 : 0;
        setActiveIndex(((base + delta) % count + count) % count);
        return;
      }

      if (event.key === 'Enter') {
        if (event.keyCode === 229) return;
        const entry = current >= 0 ? items[current] : undefined;
        if (!entry || entry.cmd.disabled) return;
        event.preventDefault();
        close();
        entry.cmd.run();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  // 高亮项滚动到可见区域。
  useEffect(() => {
    if (!open || !activeOptionId) return;
    const list = listRef.current;
    if (!list) return;
    const option = list.querySelector<HTMLElement>(`[data-option-id="${activeOptionId}"]`);
    if (option && typeof option.scrollIntoView === 'function') {
      option.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeOptionId]);

  if (!open) return null;

  const closeAndRun = (cmd: StudioCommand) => {
    if (cmd.disabled) return;
    onClose();
    cmd.run();
  };

  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    // 阻止浏览器把焦点移到 body，保证关闭后能回到打开前的元素。
    event.preventDefault();
    onClose();
  };

  const handleQueryChange = (event: ChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value);
    setActiveIndex(0);
  };

  return (
    <div className="studio-command-backdrop" role="presentation" onMouseDown={handleBackdropMouseDown}>
      <div className="studio-command-palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="studio-command-input-row">
          <span className="studio-command-search" aria-hidden="true">
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              focusable="false"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
          </span>
          <input
            ref={inputRef}
            className="studio-command-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={LISTBOX_ID}
            aria-activedescendant={activeOptionId}
            aria-label="搜索页面或操作"
            placeholder="搜索页面或操作…"
            value={query}
            onChange={handleQueryChange}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <kbd className="studio-command-esc">Esc</kbd>
        </div>

        <div className="studio-command-list" id={LISTBOX_ID} role="listbox" aria-label="命令" ref={listRef}>
          {groups.length === 0 ? (
            <div className="studio-command-empty" role="status">
              <strong>没有匹配的命令</strong>
              <span>换个关键词试试，或按 Esc 关闭面板。</span>
            </div>
          ) : (
            groups.map((group) => (
              <div
                className="studio-command-group"
                role="group"
                aria-labelledby={group.titleId}
                key={group.titleId}
              >
                <div className="studio-command-group-title" id={group.titleId}>
                  {group.name}
                </div>
                {group.entries.map((entry) => {
                  const { cmd, selectableIndex } = entry;
                  const isActive = selectableIndex !== null && selectableIndex === activeCommandIndex;
                  return (
                    <button
                      key={entry.optionId}
                      id={entry.optionId}
                      data-option-id={entry.optionId}
                      type="button"
                      role="option"
                      className={`studio-command-item${isActive ? ' is-active' : ''}${cmd.disabled ? ' is-disabled' : ''}`}
                      aria-selected={isActive}
                      aria-disabled={cmd.disabled ? true : undefined}
                      disabled={cmd.disabled}
                      tabIndex={-1}
                      onMouseEnter={() => {
                        if (selectableIndex !== null) setActiveIndex(selectableIndex);
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => closeAndRun(cmd)}
                    >
                      <span className="studio-command-item-main">
                        <span className="studio-command-item-label">{cmd.label}</span>
                        {cmd.description ? (
                          <span className="studio-command-item-desc">{cmd.description}</span>
                        ) : null}
                      </span>
                      {cmd.hint ? <kbd className="studio-command-hint">{cmd.hint}</kbd> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="studio-command-footer">
          <span>↑↓ 选择</span>
          <span>↵ 执行</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}

export default CommandPalette;
