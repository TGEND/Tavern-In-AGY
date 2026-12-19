import React, { useMemo, useState } from 'react';
import type { BranchInfo } from '../core/story-log';

export interface SwipeSwitcherProps {
  /** Total number of swipe versions on the floor. */
  count: number;
  /** Active swipe index (0-based). */
  current: number;
  onSwitch: (index: number) => void;
  disabled?: boolean;
}

/**
 * Compact SillyTavern-style version switcher: `‹ n/m ›`.
 * Renders nothing when the floor has fewer than two versions.
 */
export function SwipeSwitcher({ count, current, onSwitch, disabled = false }: SwipeSwitcherProps) {
  if (!Number.isFinite(count) || count <= 1) return null;
  const safeCurrent = Math.min(Math.max(0, Math.trunc(current) || 0), count - 1);
  const prevDisabled = disabled || safeCurrent <= 0;
  const nextDisabled = disabled || safeCurrent >= count - 1;
  return (
    <span className="tg-swipe-switcher" aria-label="切换版本">
      <button
        type="button"
        className="tg-swipe-btn tg-swipe-prev"
        disabled={prevDisabled}
        onClick={() => {
          if (!prevDisabled) onSwitch(safeCurrent - 1);
        }}
        title="上一个版本"
        aria-label="上一个版本"
      >
        ‹
      </button>
      <span className="tg-swipe-count" aria-live="polite">
        {safeCurrent + 1}/{count}
      </span>
      <button
        type="button"
        className="tg-swipe-btn tg-swipe-next"
        disabled={nextDisabled}
        onClick={() => {
          if (!nextDisabled) onSwitch(safeCurrent + 1);
        }}
        title="下一个版本"
        aria-label="下一个版本"
      >
        ›
      </button>
    </span>
  );
}

export interface BranchTreePanelProps {
  branches: BranchInfo[];
  activeSlot?: string;
  onSwitchSlot: (slotId: string) => void;
  onDeleteBranch: (slotId: string) => void;
  onClose?: () => void;
  title?: string;
}

interface OrderedBranch {
  branch: BranchInfo;
  depth: number;
}

function orderBranches(branches: BranchInfo[]): OrderedBranch[] {
  const ids = new Set(branches.map((b) => b.slotId));
  const childrenByParent = new Map<string, BranchInfo[]>();
  const roots: BranchInfo[] = [];
  for (const branch of branches) {
    const hasParent =
      Boolean(branch.parentSlotId) &&
      branch.parentSlotId !== branch.slotId &&
      ids.has(branch.parentSlotId);
    if (!hasParent) {
      roots.push(branch);
      continue;
    }
    const siblings = childrenByParent.get(branch.parentSlotId) ?? [];
    siblings.push(branch);
    childrenByParent.set(branch.parentSlotId, siblings);
  }
  const sortBranches = (list: BranchInfo[]) =>
    [...list].sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.slotId.localeCompare(b.slotId),
    );
  const ordered: OrderedBranch[] = [];
  const visited = new Set<string>();
  const visit = (branch: BranchInfo, depth: number) => {
    if (visited.has(branch.slotId)) return;
    visited.add(branch.slotId);
    ordered.push({ branch, depth });
    for (const child of sortBranches(childrenByParent.get(branch.slotId) ?? [])) {
      visit(child, depth + 1);
    }
  };
  for (const root of sortBranches(roots)) visit(root, 0);
  // Orphans left by a parent cycle still render as top-level rows.
  for (const branch of sortBranches(branches)) visit(branch, 0);
  return ordered;
}

/**
 * Collapsible branch tree. Branches are indented by their `parentSlotId` chain and each
 * row offers slot switching / deletion. Deletion is refused for the active branch and
 * asks for confirmation through `window.confirm` when available.
 */
export function BranchTreePanel({
  branches,
  activeSlot,
  onSwitchSlot,
  onDeleteBranch,
  onClose,
  title = '分支树',
}: BranchTreePanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const ordered = useMemo(() => orderBranches(branches), [branches]);

  const handleDelete = (branch: BranchInfo) => {
    if (activeSlot && branch.slotId === activeSlot) return;
    const confirmed =
      typeof window === 'undefined' || typeof window.confirm !== 'function'
        ? true
        : window.confirm(`删除分支「${branch.label}」？该分支的存档将被永久删除。`);
    if (confirmed) onDeleteBranch(branch.slotId);
  };

  return (
    <div className="tg-branch-panel">
      <div className="tg-branch-header">
        <button
          type="button"
          className="tg-branch-toggle"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
          title={collapsed ? '展开分支树' : '折叠分支树'}
        >
          <span className="tg-branch-caret">{collapsed ? '▸' : '▾'}</span>
          <span className="tg-branch-title">{title}</span>
          <span className="tg-branch-count">{branches.length}</span>
        </button>
        {onClose && (
          <button
            type="button"
            className="tg-branch-close"
            onClick={onClose}
            aria-label="关闭分支树"
            title="关闭"
          >
            ×
          </button>
        )}
      </div>
      {!collapsed &&
        (ordered.length === 0 ? (
          <div className="tg-branch-empty">还没有分支</div>
        ) : (
          <ul className="tg-branch-list">
            {ordered.map(({ branch, depth }) => {
              const isActive = activeSlot === branch.slotId;
              const shortId =
                branch.slotId.length > 12 ? branch.slotId.slice(-12) : branch.slotId;
              return (
                <li
                  key={branch.slotId}
                  className={`tg-branch-item${isActive ? ' tg-branch-item-active' : ''}`}
                  style={{ paddingLeft: 10 + depth * 16 }}
                >
                  <div className="tg-branch-row">
                    <div className="tg-branch-meta">
                      <span className="tg-branch-label">{branch.label}</span>
                      <span className="tg-branch-sub">
                        <span className="tg-branch-parent">父级 {branch.parentSlotId}</span>
                        {typeof branch.forkTurnIndex === 'number' && (
                          <span className="tg-branch-fork-index">
                            {' · 第 '}
                            {branch.forkTurnIndex}
                            {' 楼分叉'}
                          </span>
                        )}
                        <span className="tg-branch-slot-id" title={branch.slotId}>
                          {' · #'}
                          {shortId}
                        </span>
                      </span>
                    </div>
                    <div className="tg-branch-actions">
                      <button
                        type="button"
                        className="tg-branch-switch"
                        disabled={isActive}
                        onClick={() => onSwitchSlot(branch.slotId)}
                        title={isActive ? '当前分支' : '切换到此分支'}
                      >
                        {isActive ? '当前' : '切换'}
                      </button>
                      <button
                        type="button"
                        className="tg-branch-delete"
                        disabled={isActive}
                        onClick={() => handleDelete(branch)}
                        title={isActive ? '当前分支不可删除' : '删除此分支'}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ))}
    </div>
  );
}

export interface ForkTurnButtonProps {
  onFork: () => void;
  disabled?: boolean;
  label?: string;
}

/** Small button for forking a new branch slot starting at a specific floor. */
export function ForkTurnButton({
  onFork,
  disabled = false,
  label = '⑂ 从本楼分支',
}: ForkTurnButtonProps) {
  return (
    <button
      type="button"
      className="tg-branch-fork-btn"
      disabled={disabled}
      onClick={onFork}
      title="从此楼开始创建新分支"
    >
      {label}
    </button>
  );
}
