import React, { useMemo, useState, type ComponentProps } from 'react';
import type { RegexScript } from '../core/types';
import { applyRegexScripts, splitFloorSegments } from '../core/regex-engine';
import { FloorRenderer } from './FloorRenderer';
import { MvuTreeView } from './MvuTreeView';

type FloorProps = ComponentProps<typeof FloorRenderer>;

interface TavernStatusSidebarProps {
  regexScripts: RegexScript[];
  statData: Record<string, unknown>;
  charName: string;
  userName: string;
  messageId: number;
  enableRegex: boolean;
  latestTurnId?: string;
  unknownTagMode?: FloorProps['unknownTagMode'];
  cardContext?: FloorProps['cardContext'];
  onApiProxy?: FloorProps['onApiProxy'];
  onExportFile?: FloorProps['onExportFile'];
  onSendMessage: FloorProps['onSendMessage'];
  onSetInput?: FloorProps['onSetInput'];
  onUpdateStatData?: FloorProps['onUpdateStatData'];
  onGetWorldbook?: FloorProps['onGetWorldbook'];
  onReplaceWorldbook?: FloorProps['onReplaceWorldbook'];
  onMutateMessages?: FloorProps['onMutateMessages'];
  scopedVariables?: FloorProps['scopedVariables'];
  storyTurns?: FloorProps['storyTurns'];
  worldbookNames?: FloorProps['worldbookNames'];
  charWorldbookName?: string | null;
  /** Optional scene/CG gallery rendered in a sibling sidebar tab. */
  scenePanel?: React.ReactNode;
  /** Latest extracted <posture> state for this turn. */
  posture?: string;
  /** Collapse the sidebar (used by the Studio shell's inspector toggle). */
  onClose?: () => void;
}

interface StatusView {
  key: string;
  title: string;
  marker: string;
  rule: RegexScript;
}

/**
 * A persistent card status panel, mirroring DSH Tavern's "酒馆状态" sidebar:
 * each status regex declared with <StatusPlaceHolderImpl/> is rendered once in
 * the sidebar (not inside every story floor), using the latest MVU stat_data.
 */
function cleanStatusTitle(name: string): string {
  const match = name.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (!match) return name;
  const prefix = match[1].trim();
  const rest = match[2].trim();
  if (!rest) return prefix;
  return rest.startsWith(prefix) ? rest : `${prefix} ${rest}`.trim();
}

export function statusMarkerForRule(rule: RegexScript): string | null {
  if (!rule || rule.disabled) return null;
  if (rule.promptOnly) return null;
  const pattern = String(rule.findRegex || '');
  if (pattern.includes('StatusPlaceHolderImpl')) return '<StatusPlaceHolderImpl/>';
  const named = pattern.match(/<([a-z][a-z0-9-]*-status)\b/i);
  return named ? `<${named[1]}/>` : null;
}

export function TavernStatusSidebar({
  regexScripts,
  statData,
  charName,
  userName,
  messageId,
  enableRegex,
  latestTurnId,
  unknownTagMode = 'hide',
  cardContext,
  onApiProxy,
  onExportFile,
  onSendMessage,
  onSetInput,
  onUpdateStatData,
  onGetWorldbook,
  onReplaceWorldbook,
  onMutateMessages,
  scopedVariables,
  storyTurns,
  worldbookNames,
  charWorldbookName,
  scenePanel,
  posture,
  onClose,
}: TavernStatusSidebarProps) {
  const [selected, setSelected] = useState('');
  const [refreshCount, setRefreshCount] = useState(0);
  const [sidebarMode, setSidebarMode] = useState<'status' | 'scene'>('status');

  const views = useMemo<StatusView[]>(() => {
    const found: StatusView[] = [];
    for (const rule of regexScripts || []) {
      const marker = statusMarkerForRule(rule);
      if (!marker) continue;
      // A rule only becomes a persistent status view when applying it to the
      // bare marker yields an HTML/widget part (e.g. the huge status card HTML).
      const rendered = applyRegexScripts(marker, [rule], {
        placement: 2,
        target: 'display',
        depth: 0,
        supplyMissingStatusPlaceholder: false,
        macroCtx: {
          char: charName,
          user: userName,
          vars: {},
          get statData() {
            return statData;
          },
        },
      });
      const segments = splitFloorSegments(rendered);
      if (!segments.some(segment => segment.kind === 'html' || segment.kind === 'widget')) continue;
      const key = `${rule.scriptName || 'status'}:${rule.id || found.length}`;
      const title = cleanStatusTitle(rule.scriptName || '角色状态');
      found.push({ key, title, marker, rule });
    }
    return found;
  }, [regexScripts, statData, charName, userName]);

  const activeKey = views.some(view => view.key === selected) ? selected : views[0]?.key;
  const activeView = views.find(view => view.key === activeKey);
  const frameKey = `${activeView?.key ?? 'none'}:${latestTurnId ?? messageId}:${refreshCount}`;

  return (
    <aside className="play-status-sidebar" aria-label="酒馆状态">
      <div className="play-status-head">
        <div className="play-status-mode-tabs" role="tablist" aria-label="侧边栏功能">
          <button
            type="button"
            role="tab"
            aria-selected={sidebarMode === 'status'}
            className={`play-status-mode-tab ${sidebarMode === 'status' ? 'active' : ''}`}
            onClick={() => setSidebarMode('status')}
          >
            酒馆状态
          </button>
          {scenePanel && (
            <button
              type="button"
              role="tab"
              aria-selected={sidebarMode === 'scene'}
              className={`play-status-mode-tab ${sidebarMode === 'scene' ? 'active' : ''}`}
              onClick={() => setSidebarMode('scene')}
            >
              场景图
            </button>
          )}
        </div>
        <div className="play-status-head-actions">
          {sidebarMode === 'status' && (
            <button
              type="button"
              className="btn btn-xs"
              title="刷新状态面板"
              onClick={() => setRefreshCount(value => value + 1)}
            >
              ↻
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="btn btn-xs play-status-close"
              title="收起状态栏"
              aria-label="收起状态栏"
              onClick={onClose}
            >
              ×
            </button>
          )}
        </div>
      </div>
      {sidebarMode === 'scene' && scenePanel ? (
        <div className="play-status-body play-status-scene-body">{scenePanel}</div>
      ) : (
        <>
          <div className="play-status-tabs" role="tablist" aria-label="状态面板">
            {views.length > 1
              ? views.map(view => (
                  <button
                    key={view.key}
                    type="button"
                    role="tab"
                    aria-selected={view.key === activeKey}
                    className={`play-status-tab ${view.key === activeKey ? 'active' : ''}`}
                    onClick={() => setSelected(view.key)}
                  >
                    {view.title}
                  </button>
                ))
              : activeView && <span className="play-status-single-title">{activeView.title}</span>}
          </div>
          <div className="play-status-body">
            {posture && (
              <div className="play-status-posture" aria-label="当前姿势状态">
                <strong>当前姿势 / 位置</strong>
                <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{posture}</div>
              </div>
            )}
            {activeView ? (
              <FloorRenderer
                key={frameKey}
                cardContext={cardContext}
                onApiProxy={onApiProxy}
                onExportFile={onExportFile}
                narrative={activeView.marker}
                messageId={messageId}
                depth={0}
                regexScripts={[activeView.rule]}
                enableRegex={enableRegex}
                allowSandboxIframe
                unknownTagMode={unknownTagMode}
                stripStatusPanel={false}
                disableStatusPlaceholderSupply
                charName={charName}
                userName={userName}
                statData={statData}
                scopedVariables={scopedVariables}
                storyTurns={storyTurns}
                worldbookNames={worldbookNames}
                charWorldbookName={charWorldbookName}
                onSendMessage={onSendMessage}
                onSetInput={onSetInput}
                onUpdateStatData={onUpdateStatData}
                onGetWorldbook={onGetWorldbook}
                onReplaceWorldbook={onReplaceWorldbook}
                onMutateMessages={onMutateMessages}
              />
            ) : (
              <div className="play-status-empty">当前角色卡没有可渲染的持久状态面板。</div>
            )}
            <details className="play-status-mvu">
              <summary>MVU 变量树</summary>
              <MvuTreeView data={statData} />
            </details>
          </div>
        </>
      )}
    </aside>
  );
}
