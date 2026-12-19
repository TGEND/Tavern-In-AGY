import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ChangeEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  DSH_FEATURE_DEFINITIONS,
  DSH_PROMPT_DEFINITIONS,
} from '../core/dsh-feature-catalog.js';
import type { DshFeatureDefinition, DshPromptDefinition } from '../core/dsh-feature-catalog.js';
import {
  exportDshCompatBundle,
  getActivePromptSet,
  normalizeDshTavernCompat,
} from '../core/dsh-feature-center.js';
import type {
  DshGuide,
  DshImportResult,
  DshPromptSet,
  DshTavernCompatConfig,
  DshWritingSkill,
} from '../core/dsh-feature-center.js';
import './feature-center.css';

export interface FeatureCenterPanelProps {
  compat: DshTavernCompatConfig;
  callAction: (action: string, params?: Record<string, unknown>) => Promise<any>;
  /** 保存/导入后返回结构化结果；App 用它刷新 bootstrap 数据 */
  onChanged?: (result: any) => void;
  disabled?: boolean;
}

type TabKey = 'features' | 'prompts' | 'guides' | 'transfer';
type ImportMode = 'merge' | 'replace';
type BusyKind = 'save' | 'import-local' | 'import-json' | null;
type ImportOrigin = 'local' | 'json';

interface TabDefinition {
  id: TabKey;
  label: string;
}

const TABS: readonly TabDefinition[] = [
  { id: 'features', label: '功能开关' },
  { id: 'prompts', label: '提示词库' },
  { id: 'guides', label: 'Guide 与写作 Skill' },
  { id: 'transfer', label: '导入导出' },
];

const ACTIONS = {
  save: 'story_app_save_dsh_compat',
  import: 'story_app_import_dsh_compat',
} as const;

const WIRING_LABELS: Record<string, string> = {
  writer: '写作提示词',
  candidate: '候选项提示词',
  memory: '记忆与压缩提示词',
  analyzer: '分析与精修提示词',
  image: '图像生成提示词',
  ui: '界面与格式提示词',
  preset: '预设与角色卡提示词',
};

const SOURCE_LABELS: Record<string, string> = {
  'local-prompts': '本机 DSH 安装 prompts',
  local: '本机 DSH 安装',
  json: 'JSON 导入',
  'feature-center-json': '功能中心 JSON',
  'tavern-in-agy-dsh-compat': '本插件导出格式',
  'dsh-tavern.bundle': 'DSH Tavern 导出包',
  'dsh-tavern.system-prompts': 'DSH 系统提示词',
  'dsh-tavern-settings': 'DSH 设置导出',
  prompts: '提示词映射 JSON',
  none: '无',
};

const JSON_IMPORT_PLACEHOLDER = `在此粘贴 JSON，例如：

1) DSH promptOverrides：
{
  "promptOverrides": {
    "story": "……"
  }
}

2) 纯提示词映射：
{
  "prompts": {
    "story": "……"
  }
}

3) 也可粘贴本插件「导出当前配置」生成的完整 JSON，或选择 .json / .md / .txt 文件。`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function cloneValue<T>(value: T): T {
  if (value === undefined) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // 少数运行环境会对特殊对象抛错，退回 JSON 深拷贝。
    }
  }
  const serialized = JSON.stringify(value);
  return serialized === undefined ? value : (JSON.parse(serialized) as T);
}

function normalizeCompat(raw: unknown): DshTavernCompatConfig {
  return normalizeDshTavernCompat(cloneValue(raw));
}

function domSafe(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '-');
}

function makeEntityId(prefix: 'guide' | 'skill'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function makePromptSetId(sets: readonly DshPromptSet[]): string {
  const used = new Set(sets.map((set) => set.id));
  const base = `set-${Date.now()}`;
  let id = base;
  let suffix = 2;
  while (used.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

function keywordTextFrom(skills: readonly DshWritingSkill[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const skill of skills) {
    map[skill.id] = Array.isArray(skill.keywords) ? skill.keywords.join(', ') : '';
  }
  return map;
}

function parseKeywords(text: string): string[] {
  return text
    .split(/[,，、\r\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (isRecord(error)) {
    if (typeof error.message === 'string' && error.message.trim()) return error.message.trim();
    if (typeof error.error === 'string' && error.error.trim()) return error.error.trim();
  }
  return '未知错误';
}

/** 去掉服务端错误文案已有的「保存失败 / 导入失败」前缀，避免界面重复拼接。 */
function stripErrorLead(message: string, labels: readonly string[]): string {
  let text = message.trim();
  for (const label of labels) {
    if (!text.startsWith(label)) continue;
    const rest = text.slice(label.length).replace(/^[\s:：]+/, '').trim();
    if (rest) text = rest;
    break;
  }
  return text || message;
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((item) => (isRecord(item) && typeof item.text === 'string' ? item.text.trim() : ''))
    .filter(Boolean)
    .join(' ');
}

function parseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readResultError(result: Record<string, unknown>): string | null {
  const direct = result.error;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (isRecord(direct)) {
    if (typeof direct.message === 'string' && direct.message.trim()) return direct.message.trim();
    if (typeof direct.error === 'string' && direct.error.trim()) return direct.error.trim();
  }
  if (result.isError === true) {
    const text = contentText(result.content);
    if (text) {
      const parsed = parseJsonRecord(text);
      if (parsed) {
        const inner = parsed.error;
        if (typeof inner === 'string' && inner.trim()) return inner.trim();
        if (isRecord(inner)) {
          if (typeof inner.message === 'string' && inner.message.trim()) return inner.message.trim();
          if (typeof inner.error === 'string' && inner.error.trim()) return inner.error.trim();
        }
        if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
      }
      return text;
    }
    if (typeof result.message === 'string' && result.message.trim()) return result.message.trim();
    return '操作失败（服务端返回 isError）';
  }
  if (result.ok === false || result.success === false) {
    if (typeof result.message === 'string' && result.message.trim()) return result.message.trim();
    return '操作失败';
  }
  return null;
}

/**
 * 兼容 MCP CallToolResult 与普通 structuredContent 对象。
 * 优先取 `.structuredContent`；直接返回的 `{ featureCenter, ... }` 原样保留；
 * 最外层出现 `isError` / `error` 时抛出中文错误。
 */
function readStructured(result: unknown): Record<string, unknown> {
  if (result === null || result === undefined) throw new Error('服务端没有返回结果');
  if (typeof result === 'string') {
    const trimmed = result.trim();
    if (!trimmed) throw new Error('服务端返回为空');
    const parsed = parseJsonRecord(trimmed);
    if (!parsed) throw new Error(trimmed);
    const parsedError = readResultError(parsed);
    if (parsedError) throw new Error(parsedError);
    return parsed;
  }
  if (!isRecord(result)) throw new Error('服务端返回格式不正确');

  const outerError = readResultError(result);
  if (outerError) throw new Error(outerError);

  if (isRecord(result.structuredContent)) {
    const structured = result.structuredContent;
    const structuredError = readResultError(structured);
    if (structuredError) throw new Error(structuredError);
    return structured;
  }

  if (Array.isArray(result.content)) {
    const text = contentText(result.content);
    if (text) {
      const parsed = parseJsonRecord(text);
      if (parsed) {
        const parsedError = readResultError(parsed);
        if (parsedError) throw new Error(parsedError);
        return parsed;
      }
      throw new Error(text);
    }
  }

  const looksLikeActionPayload =
    'featureCenter' in result || 'importResult' in result || 'saved' in result;
  if (!looksLikeActionPayload && isRecord(result.result)) {
    const nested = result.result;
    const nestedError = readResultError(nested);
    if (nestedError) throw new Error(nestedError);
    return nested;
  }

  if (!looksLikeActionPayload && isRecord(result.data) && !('features' in result)) {
    const nested = result.data;
    const nestedError = readResultError(nested);
    if (nestedError) throw new Error(nestedError);
    return nested;
  }

  return result;
}

function extractFeatureCenter(payload: Record<string, unknown>): DshTavernCompatConfig | null {
  let raw: unknown = payload.featureCenter;
  if (!isRecord(raw) && 'features' in payload && ('promptSets' in payload || 'activePromptSetId' in payload)) {
    raw = payload;
  }
  if (!isRecord(raw)) return null;
  try {
    return normalizeCompat(raw);
  } catch {
    return null;
  }
}

function extractImportResult(payload: Record<string, unknown>): DshImportResult | null {
  const candidate = isRecord(payload.importResult)
    ? payload.importResult
    : isRecord(payload.import_result)
      ? payload.import_result
      : null;
  return candidate ? (candidate as unknown as DshImportResult) : null;
}

function countOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (Array.isArray(value)) return value.length;
  if (isRecord(value)) return Object.keys(value).length;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return 0;
}

function importTotalCount(result: DshImportResult): number {
  return (
    countOf(result.prompts) +
    countOf(result.guides) +
    countOf(result.writingSkills) +
    countOf(result.settings) +
    countOf(result.promptSets)
  );
}

function sourceLabel(source: unknown): string {
  const value = typeof source === 'string' ? source.trim() : '';
  if (!value) return '未知来源';
  if (value.startsWith('local:')) {
    const directory = value.slice('local:'.length).trim();
    return directory ? `本机 DSH 安装（${directory}）` : '本机 DSH 安装';
  }
  return value
    .split('+')
    .map((part) => SOURCE_LABELS[part] ?? part)
    .join(' + ');
}

function formatTimestamp(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return date.toLocaleString('zh-CN', { hour12: false });
  } catch {
    return value.slice(0, 19).replace('T', ' ');
  }
}

function describeWiring(wiring?: string): string {
  const value = typeof wiring === 'string' ? wiring.trim() : '';
  if (!value) return '';
  const label = WIRING_LABELS[value];
  return label ? `${label}（${value}）` : value;
}

function formatVariables(variables?: readonly string[]): string[] {
  if (!Array.isArray(variables)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of variables) {
    if (typeof raw !== 'string') continue;
    const token = raw.trim();
    if (!token) continue;
    const display = token.startsWith('{{') && token.endsWith('}}') ? token : `{{${token}}}`;
    if (seen.has(display)) continue;
    seen.add(display);
    result.push(display);
  }
  return result;
}

function countLeafChanges(base: unknown, next: unknown): number {
  if (Object.is(base, next)) return 0;
  if (Array.isArray(base) && Array.isArray(next)) {
    let changes = Math.abs(base.length - next.length);
    const shared = Math.min(base.length, next.length);
    for (let index = 0; index < shared; index += 1) {
      changes += countLeafChanges(base[index], next[index]);
    }
    return changes;
  }
  if (isRecord(base) && isRecord(next)) {
    const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
    let changes = 0;
    for (const key of keys) changes += countLeafChanges(base[key], next[key]);
    return changes;
  }
  return 1;
}

function readBooleanFeature(raw: unknown, fallback: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  return typeof fallback === 'boolean' ? fallback : false;
}

function readSelectFeature(raw: unknown, definition: DshFeatureDefinition): string {
  const options = Array.isArray(definition.options) ? definition.options : [];
  const fallback = typeof definition.defaultValue === 'string' ? definition.defaultValue : '';
  if (typeof raw === 'string') {
    if (options.length === 0 || options.some((option) => option.value === raw)) return raw;
  }
  if (options.length > 0) {
    if (options.some((option) => option.value === fallback)) return fallback;
    return options[0].value;
  }
  return fallback;
}

function featureOptionsFor(definition: DshFeatureDefinition, current: string): Array<{ value: string; label: string }> {
  const options = (definition.options ?? []).map((option) => ({
    value: option.value,
    label: option.label || option.value,
  }));
  if (current !== '' && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: current });
  }
  if (options.length === 0) return [{ value: '', label: '暂无选项' }];
  return options;
}

function isFeatureActive(draft: DshTavernCompatConfig, definition: DshFeatureDefinition): boolean {
  const raw = draft.features[definition.id];
  if (definition.type === 'boolean') return readBooleanFeature(raw, definition.defaultValue);
  const value = readSelectFeature(raw, definition);
  return value !== 'off' && value !== '';
}

function updateActivePromptSet(
  compat: DshTavernCompatConfig,
  updater: (set: DshPromptSet) => DshPromptSet,
): DshTavernCompatConfig {
  const active = getActivePromptSet(compat);
  const exists = compat.promptSets.some((set) => set.id === active.id);
  if (!exists) {
    return {
      ...compat,
      promptSets: [...compat.promptSets, updater(active)],
      activePromptSetId: active.id,
    };
  }
  return {
    ...compat,
    promptSets: compat.promptSets.map((set) => (set.id === active.id ? updater(set) : set)),
  };
}

function promptInput(message: string, initialValue: string): string | null {
  if (typeof window === 'undefined' || typeof window.prompt !== 'function') return initialValue;
  return window.prompt(message, initialValue);
}

function confirmAction(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
  return window.confirm(message);
}

function makeDateStamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 权限或非安全上下文失败时，退回 execCommand。
    }
  }
  if (typeof document === 'undefined') throw new Error('当前环境不支持剪贴板');
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', '');
  helper.style.position = 'fixed';
  helper.style.top = '0';
  helper.style.left = '-9999px';
  helper.style.opacity = '0';
  document.body.appendChild(helper);
  helper.focus();
  helper.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } finally {
    helper.remove();
  }
  if (!copied) throw new Error('浏览器未允许自动复制，请在导出文本框中手动全选复制');
}

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

interface FcSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  labelledBy?: string;
  label?: string;
}

function FcSwitch({ checked, onChange, disabled = false, labelledBy, label }: FcSwitchProps): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-label={label}
      className={`fc-switch${checked ? ' is-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="fc-switch-thumb" aria-hidden="true" />
    </button>
  );
}

interface ImportResultSummaryProps {
  result: DshImportResult;
  origin: ImportOrigin;
  mode: ImportMode;
}

function ImportResultSummary({ result, origin, mode }: ImportResultSummaryProps): JSX.Element {
  const ignored = Array.isArray(result.ignored) ? result.ignored.map((item) => String(item)) : [];
  const visibleIgnored = ignored.slice(0, 6);
  const title =
    origin === 'local' ? '本机导入结果' : mode === 'replace' ? '覆盖导入结果' : '合并导入结果';
  return (
    <div className="fc-import-result" role="group" aria-label={title}>
      <div className="fc-result-head">
        <span className="fc-result-title">{title}</span>
        <span className="fc-result-source">来源：{sourceLabel(result.source)}</span>
      </div>
      <div className="fc-result-grid">
        <div className="fc-result-cell">
          <span className="fc-result-num">{countOf(result.prompts)}</span>
          <span className="fc-result-label">提示词</span>
        </div>
        <div className="fc-result-cell">
          <span className="fc-result-num">{countOf(result.guides)}</span>
          <span className="fc-result-label">Guide</span>
        </div>
        <div className="fc-result-cell">
          <span className="fc-result-num">{countOf(result.writingSkills)}</span>
          <span className="fc-result-label">Skill</span>
        </div>
        <div className="fc-result-cell">
          <span className="fc-result-num">{countOf(result.settings)}</span>
          <span className="fc-result-label">设置</span>
        </div>
        <div className="fc-result-cell">
          <span className="fc-result-num">{countOf(result.promptSets)}</span>
          <span className="fc-result-label">PromptSet</span>
        </div>
      </div>
      {ignored.length > 0 && (
        <p className="fc-result-ignored">
          已忽略的 id：{visibleIgnored.join('、')}
          {ignored.length > visibleIgnored.length ? ` 等（共 ${ignored.length} 个）` : ''}
        </p>
      )}
    </div>
  );
}

export function FeatureCenterPanel({
  compat,
  callAction,
  onChanged,
  disabled = false,
}: FeatureCenterPanelProps): JSX.Element {
  const uid = useId();
  const [draft, setDraft] = useState<DshTavernCompatConfig>(() => normalizeCompat(compat));
  const [savedSignature, setSavedSignature] = useState<string>(() => JSON.stringify(normalizeCompat(compat)));
  const [skillKeywordText, setSkillKeywordText] = useState<Record<string, string>>(() =>
    keywordTextFrom(normalizeCompat(compat).writingSkills),
  );
  const [activeTab, setActiveTab] = useState<TabKey>('features');
  const [busy, setBusy] = useState<BusyKind>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [promptSearch, setPromptSearch] = useState('');
  const [promptGroupFilter, setPromptGroupFilter] = useState('all');
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);
  const [jsonText, setJsonText] = useState('');
  const [jsonFileText, setJsonFileText] = useState('');
  const [jsonFileName, setJsonFileName] = useState('');
  const [lastImport, setLastImport] = useState<{
    result: DshImportResult;
    origin: ImportOrigin;
    mode: ImportMode;
  } | null>(null);
  const [exportTick, setExportTick] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const compatSignature = useMemo(() => {
    try {
      return JSON.stringify(compat);
    } catch {
      return '';
    }
  }, [compat]);

  // 父组件（App）刷新 bootstrap / compat 后同步本地草稿与已保存基线。
  useEffect(() => {
    const next = normalizeCompat(compat);
    setDraft(next);
    setSavedSignature(JSON.stringify(next));
    setSkillKeywordText(keywordTextFrom(next.writingSkills));
  }, [compatSignature]);

  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);
  const savedSnapshot = useMemo<unknown>(() => {
    try {
      return JSON.parse(savedSignature) as unknown;
    } catch {
      return null;
    }
  }, [savedSignature]);
  const dirty = draftSignature !== savedSignature;
  const dirtyCount = useMemo(
    () => (savedSnapshot === null ? (dirty ? 1 : 0) : countLeafChanges(savedSnapshot, draft)),
    [savedSnapshot, draft, dirty],
  );

  const activePromptSet = useMemo(() => getActivePromptSet(draft), [draft]);
  const activeOverrideCount = Object.keys(activePromptSet.prompts).length;
  const enabledFeatureCount = useMemo(
    () =>
      DSH_FEATURE_DEFINITIONS.reduce(
        (count, definition) => count + (isFeatureActive(draft, definition) ? 1 : 0),
        0,
      ),
    [draft],
  );

  const featureGroups = useMemo(() => {
    const groups: Array<{ group: string; items: DshFeatureDefinition[] }> = [];
    const indexByGroup = new Map<string, number>();
    for (const definition of DSH_FEATURE_DEFINITIONS) {
      let index = indexByGroup.get(definition.group);
      if (index === undefined) {
        index = groups.length;
        indexByGroup.set(definition.group, index);
        groups.push({ group: definition.group, items: [] });
      }
      groups[index].items.push(definition);
    }
    return groups;
  }, []);

  const promptById = useMemo(
    () => new Map<string, DshPromptDefinition>(DSH_PROMPT_DEFINITIONS.map((definition) => [definition.id, definition])),
    [],
  );

  const promptGroups = useMemo(() => {
    const list: Array<{ name: string; count: number }> = [];
    const indexByName = new Map<string, number>();
    for (const definition of DSH_PROMPT_DEFINITIONS) {
      let index = indexByName.get(definition.group);
      if (index === undefined) {
        index = list.length;
        indexByName.set(definition.group, index);
        list.push({ name: definition.group, count: 0 });
      }
      list[index].count += 1;
    }
    return list;
  }, []);

  const normalizedPromptSearch = promptSearch.trim().toLowerCase();
  const filteredPrompts = useMemo(
    () =>
      DSH_PROMPT_DEFINITIONS.filter((definition) => {
        if (promptGroupFilter !== 'all' && definition.group !== promptGroupFilter) return false;
        if (!normalizedPromptSearch) return true;
        return [definition.id, definition.label, definition.description].some((text) =>
          text.toLowerCase().includes(normalizedPromptSearch),
        );
      }),
    [normalizedPromptSearch, promptGroupFilter],
  );

  const selectedPrompt = selectedPromptId ? promptById.get(selectedPromptId) ?? null : null;
  const selectedPromptCustomized = Boolean(
    selectedPrompt && hasOwn(activePromptSet.prompts, selectedPrompt.id),
  );
  const selectedPromptText = selectedPrompt
    ? selectedPromptCustomized
      ? activePromptSet.prompts[selectedPrompt.id] ?? selectedPrompt.defaultText
      : selectedPrompt.defaultText
    : '';
  const selectedPromptWiring = selectedPrompt ? describeWiring(selectedPrompt.wiring) : '';
  const selectedPromptVariables = selectedPrompt ? formatVariables(selectedPrompt.variables) : [];

  const exportBuild = useMemo(() => {
    try {
      return { text: exportDshCompatBundle(draft), error: null as string | null };
    } catch (caught) {
      return { text: '', error: `生成导出内容失败：${errorText(caught)}` };
    }
    // exportTick 用于「刷新导出内容」重新生成 exportedAt 时间戳。
  }, [draft, exportTick]);

  const controlsDisabled = disabled || busy !== null;
  const hasImportText = jsonText.trim().length > 0 || jsonFileText.trim().length > 0;
  const panelId = `${uid}-panel`;
  const masterLabelId = `${uid}-master-label`;
  const promptSetSelectId = `${uid}-prompt-set`;
  const promptSearchId = `${uid}-prompt-search`;
  const promptGroupSelectId = `${uid}-prompt-group`;
  const promptTextareaId = `${uid}-prompt-textarea`;
  const styleSampleId = `${uid}-style-sample`;
  const jsonAreaId = `${uid}-json-area`;
  const exportAreaId = `${uid}-export-area`;

  const updateDraft = useCallback(
    (updater: (previous: DshTavernCompatConfig) => DshTavernCompatConfig) => {
      setDraft(updater);
      setError(null);
      setNotice(null);
    },
    [],
  );

  const scrollBodyTop = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    });
  }, []);

  const switchTab = useCallback(
    (nextTab: TabKey) => {
      if (nextTab === activeTab) return;
      setActiveTab(nextTab);
      scrollBodyTop();
    },
    [activeTab, scrollBodyTop],
  );

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    switchTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  const emitChanged = (payload: Record<string, unknown>) => {
    try {
      onChanged?.(payload);
    } catch (caught) {
      console.error('[FeatureCenterPanel] onChanged 回调失败:', caught);
    }
  };

  const applyServerConfig = (next: DshTavernCompatConfig, payload: Record<string, unknown>) => {
    setDraft(next);
    setSavedSignature(JSON.stringify(next));
    setSkillKeywordText(keywordTextFrom(next.writingSkills));
    emitChanged(payload);
  };

  const handleSave = async () => {
    if (disabled || busy !== null) return;
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      const normalized = normalizeDshTavernCompat(cloneValue(draft));
      const rawResult = await callAction(ACTIONS.save, { compat: normalized });
      const payload = readStructured(rawResult);
      const next = extractFeatureCenter(payload) ?? normalized;
      applyServerConfig(next, payload);
      setNotice('已保存并生效');
    } catch (caught) {
      const message = stripErrorLead(errorText(caught), ['保存失败']);
      setError(`保存失败：${message}`);
    } finally {
      setBusy(null);
    }
  };

  const handleReset = () => {
    if (disabled || busy !== null) return;
    const confirmed = confirmAction(
      '确定将 DSH 功能中心恢复为默认配置吗？\n\n当前草稿会先重置为默认值，点击「保存修改」后才会写入。',
    );
    if (!confirmed) return;
    const defaults = normalizeDshTavernCompat({});
    setDraft(defaults);
    setSkillKeywordText(keywordTextFrom(defaults.writingSkills));
    setError(null);
    setNotice('已恢复默认配置，点击「保存修改」后生效。');
  };

  const openPromptForEdit = (promptId: string) => {
    setPromptSearch('');
    setPromptGroupFilter('all');
    setSelectedPromptId(promptId);
    setActiveTab('prompts');
    scrollBodyTop();
  };

  const toggleFeatureGroup = (group: string) => {
    setCollapsedGroups((previous) => ({
      ...previous,
      [group]: !previous[group],
    }));
  };

  const updateFeatureValue = (featureId: string, value: boolean | string) => {
    updateDraft((previous) => ({
      ...previous,
      features: { ...previous.features, [featureId]: value },
    }));
  };

  const handlePromptSetChange = (nextId: string) => {
    setDraft((previous) => ({ ...previous, activePromptSetId: nextId }));
    setError(null);
    setNotice(null);
  };

  const createPromptSet = (copyCurrent: boolean) => {
    if (disabled || busy !== null) return;
    const current = getActivePromptSet(draft);
    const fallbackName = copyCurrent ? `${current.name || '当前方案'} 副本` : '新方案';
    const input = promptInput(
      copyCurrent ? '复制当前方案，新方案名称：' : '新方案名称：',
      fallbackName,
    );
    if (input === null) return;
    const name = input.trim() || fallbackName;
    const prompts = copyCurrent ? cloneValue(current.prompts) : {};
    setDraft((previous) => {
      const id = makePromptSetId(previous.promptSets);
      const newSet: DshPromptSet = { id, name, prompts };
      return {
        ...previous,
        promptSets: [...previous.promptSets, newSet],
        activePromptSetId: id,
      };
    });
    setError(null);
    setNotice(`已${copyCurrent ? '复制' : '新建'}方案「${name}」，点击「保存修改」后生效。`);
  };

  const renamePromptSet = () => {
    if (disabled || busy !== null) return;
    const current = getActivePromptSet(draft);
    const input = promptInput('重命名当前提示词方案：', current.name || '');
    if (input === null) return;
    const name = input.trim();
    if (!name) {
      setError('方案名称不能为空。');
      return;
    }
    if (name === current.name) return;
    setDraft((previous) => ({
      ...previous,
      promptSets: previous.promptSets.map((set) =>
        set.id === current.id ? { ...set, name } : set,
      ),
    }));
    setError(null);
    setNotice(`方案已重命名为「${name}」，点击「保存修改」后生效。`);
  };

  const deletePromptSet = () => {
    if (disabled || busy !== null) return;
    const current = getActivePromptSet(draft);
    if (current.id === 'default' || draft.promptSets.length <= 1) return;
    if (!draft.promptSets.some((set) => set.id === current.id)) return;
    const confirmed = confirmAction(
      `确定删除提示词方案「${current.name || current.id}」吗？\n\n该方案中保存的自定义提示词覆盖会一并删除。`,
    );
    if (!confirmed) return;
    setDraft((previous) => {
      const remaining = previous.promptSets.filter((set) => set.id !== current.id);
      const activeStillExists = remaining.some((set) => set.id === previous.activePromptSetId);
      const nextActive = activeStillExists
        ? previous.activePromptSetId
        : remaining.find((set) => set.id === 'default')?.id ?? remaining[0]?.id ?? 'default';
      return {
        ...previous,
        promptSets: remaining,
        activePromptSetId: nextActive,
      };
    });
    setError(null);
    setNotice(`已删除方案「${current.name || current.id}」，点击「保存修改」后生效。`);
  };

  const updatePromptText = (definition: DshPromptDefinition, value: string) => {
    setDraft((previous) =>
      updateActivePromptSet(previous, (set) => {
        const prompts = { ...set.prompts };
        if (value.trim() === definition.defaultText.trim()) {
          delete prompts[definition.id];
        } else {
          prompts[definition.id] = value;
        }
        return { ...set, prompts };
      }),
    );
    setError(null);
    setNotice(null);
  };

  const resetPromptToDefault = (definition: DshPromptDefinition) => {
    setDraft((previous) =>
      updateActivePromptSet(previous, (set) => {
        const prompts = { ...set.prompts };
        delete prompts[definition.id];
        return { ...set, prompts };
      }),
    );
    setError(null);
    setNotice(null);
  };

  const clearPromptFilters = () => {
    setPromptSearch('');
    setPromptGroupFilter('all');
  };

  const addGuide = () => {
    const id = makeEntityId('guide');
    const nextGuide: DshGuide = {
      id,
      name: '新 Guide',
      content: '',
      enabled: true,
    };
    updateDraft((previous) => ({ ...previous, guides: [...previous.guides, nextGuide] }));
  };

  const updateGuide = (guideId: string, patch: Partial<Omit<DshGuide, 'id'>>) => {
    updateDraft((previous) => ({
      ...previous,
      guides: previous.guides.map((guide) =>
        guide.id === guideId ? { ...guide, ...patch } : guide,
      ),
    }));
  };

  const removeGuide = (guideId: string) => {
    updateDraft((previous) => ({
      ...previous,
      guides: previous.guides.filter((guide) => guide.id !== guideId),
    }));
  };

  const addSkill = () => {
    const id = makeEntityId('skill');
    const nextSkill: DshWritingSkill = {
      id,
      name: '新 Skill',
      description: '',
      content: '',
      enabled: true,
      keywords: [],
    };
    setSkillKeywordText((previous) => ({ ...previous, [id]: '' }));
    updateDraft((previous) => ({
      ...previous,
      writingSkills: [...previous.writingSkills, nextSkill],
    }));
  };

  const updateSkill = (skillId: string, patch: Partial<Omit<DshWritingSkill, 'id'>>) => {
    updateDraft((previous) => ({
      ...previous,
      writingSkills: previous.writingSkills.map((skill) =>
        skill.id === skillId ? { ...skill, ...patch } : skill,
      ),
    }));
  };

  const updateSkillKeywords = (skillId: string, rawText: string) => {
    setSkillKeywordText((previous) => ({ ...previous, [skillId]: rawText }));
    updateSkill(skillId, { keywords: parseKeywords(rawText) });
  };

  const removeSkill = (skillId: string) => {
    setSkillKeywordText((previous) => {
      const next = { ...previous };
      delete next[skillId];
      return next;
    });
    updateDraft((previous) => ({
      ...previous,
      writingSkills: previous.writingSkills.filter((skill) => skill.id !== skillId),
    }));
  };

  const runImport = async (
    params: { mode: ImportMode; json?: string; fromLocal?: boolean },
    origin: ImportOrigin,
    busyKind: 'import-local' | 'import-json',
  ) => {
    if (disabled || busy !== null) return;
    setBusy(busyKind);
    setError(null);
    setNotice(null);
    try {
      const rawResult = await callAction(ACTIONS.import, params);
      const payload = readStructured(rawResult);
      const next = extractFeatureCenter(payload);
      if (!next) throw new Error('服务端响应中缺少兼容配置');
      applyServerConfig(next, payload);
      const result = extractImportResult(payload);
      setLastImport(result ? { result, origin, mode: params.mode } : null);
      const importedTotal = result ? importTotalCount(result) : 1;
      if (importedTotal === 0) {
        if (origin === 'local') {
          setNotice(null);
          setError(
            '本机导入未找到可读取的 DSH Tavern 提示词文件（prompts/*.md）。请改用下方的 JSON 粘贴或文件导入。',
          );
        } else {
          setNotice('导入完成，但没有发现可导入的内容。');
        }
      } else if (origin === 'local') {
        setNotice('已从本机 DSH 安装导入并生效');
      } else {
        setNotice(params.mode === 'replace' ? '已覆盖导入并生效' : '已合并导入并生效');
      }
    } catch (caught) {
      const message = stripErrorLead(errorText(caught), ['导入失败']);
      if (origin === 'local') {
        const hint = /json|粘贴|文件/i.test(message)
          ? ''
          : '。若本机没有找到 DSH Tavern 安装目录，请在下方粘贴 JSON 或选择文件导入。';
        setError(`本机导入失败：${message}${hint}`);
      } else {
        setError(`${params.mode === 'replace' ? '覆盖导入' : '合并导入'}失败：${message}`);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleLocalImport = async () => {
    await runImport({ fromLocal: true, mode: 'merge' }, 'local', 'import-local');
  };

  const handleJsonImport = async (mode: ImportMode) => {
    if (disabled || busy !== null) return;
    const text = jsonText.trim() ? jsonText : jsonFileText;
    if (!text.trim()) {
      setError('请先粘贴 JSON，或选择一个 JSON / 文本文件。');
      return;
    }
    await runImport({ mode, json: text }, 'json', 'import-json');
  };

  const handleJsonFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const text = await readFileText(file);
      setJsonText(text);
      setJsonFileText(text);
      setJsonFileName(file.name);
      setError(null);
      setNotice(`已读取文件「${file.name}」（${text.length} 字符）。`);
    } catch (caught) {
      setError(`读取文件失败：${errorText(caught)}`);
    }
  };

  const refreshExport = () => {
    setExportTick((tick) => tick + 1);
    setError(null);
    setNotice('已刷新导出内容（包含当前草稿）。');
  };

  const handleCopyExport = async () => {
    if (controlsDisabled || !exportBuild.text || exportBuild.error) return;
    setError(null);
    setNotice(null);
    try {
      await copyTextToClipboard(exportBuild.text);
      setNotice('已复制导出 JSON 到剪贴板。');
    } catch (caught) {
      setError(`复制失败：${errorText(caught)}`);
    }
  };

  const handleDownloadExport = () => {
    if (controlsDisabled || !exportBuild.text || exportBuild.error) return;
    setError(null);
    setNotice(null);
    try {
      const filename = `tavern-dsh-compat-${makeDateStamp()}.json`;
      downloadTextFile(filename, exportBuild.text);
      setNotice(`已开始下载 ${filename}`);
    } catch (caught) {
      setError(`下载失败：${errorText(caught)}`);
    }
  };

  return (
    <section className={`fc-panel${disabled ? ' is-disabled' : ''}`} aria-label="DSH 功能中心">
      <header className="fc-topbar">
        <div className="fc-topbar-main">
          <div className="fc-heading">
            <div className="fc-title-row">
              <h2 className="fc-title">DSH 功能中心</h2>
              {dirty && <span className="fc-dirty-pill">有未保存的修改</span>}
            </div>
            <p className="fc-subtitle">
              集中管理 DSH 酒馆的兼容功能开关、提示词方案、Guide 与写作 Skill。编辑先保存在草稿中，点击「保存修改」后生效；导入会立即应用并刷新草稿。
            </p>
          </div>
          <div className="fc-top-actions">
            <button
              type="button"
              className={`fc-btn fc-save-btn${dirty ? ' is-dirty' : ''}`}
              onClick={() => void handleSave()}
              disabled={controlsDisabled}
              aria-busy={busy === 'save'}
            >
              {busy === 'save' ? (
                '保存中…'
              ) : dirty ? (
                <>
                  保存修改
                  <span className="fc-save-count">{dirtyCount} 处改动</span>
                </>
              ) : (
                '保存修改'
              )}
            </button>
            <button
              type="button"
              className="fc-btn"
              onClick={handleReset}
              disabled={controlsDisabled}
            >
              恢复默认
            </button>
          </div>
        </div>

        <div className="fc-master-row">
          <div className="fc-master">
            <div className="fc-master-copy">
              <span id={masterLabelId} className="fc-master-title">
                启用 DSH 兼容提示词与功能
              </span>
              <span className="fc-master-sub">
                总开关；关闭后保留全部自定义配置，但本局不启用 DSH 功能与提示词覆盖。
              </span>
            </div>
            <FcSwitch
              checked={draft.enabled}
              onChange={(next) => updateDraft((previous) => ({ ...previous, enabled: next }))}
              disabled={controlsDisabled}
              labelledBy={masterLabelId}
            />
          </div>

          <div className="fc-stats" aria-label="DSH 配置概览">
            <div className="fc-stat" title="当前启用的功能数量（含下拉模式选项）">
              <span className="fc-stat-value">
                {enabledFeatureCount}/{DSH_FEATURE_DEFINITIONS.length}
              </span>
              <span className="fc-stat-label">已启用功能</span>
            </div>
            <div className="fc-stat" title="当前提示词方案中覆盖内置默认文案的提示词数量">
              <span className="fc-stat-value">{activeOverrideCount}</span>
              <span className="fc-stat-label">自定义提示词</span>
            </div>
            <div className="fc-stat" title="已保存的提示词方案数量">
              <span className="fc-stat-value">{draft.promptSets.length}</span>
              <span className="fc-stat-label">提示词方案</span>
            </div>
            <div className="fc-stat" title="Guide 数量 / 写作 Skill 数量">
              <span className="fc-stat-value">
                {draft.guides.length} / {draft.writingSkills.length}
              </span>
              <span className="fc-stat-label">Guide / Skill</span>
            </div>
          </div>
        </div>
      </header>

      <div className="fc-tabs" role="tablist" aria-label="DSH 功能中心分区">
        {TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={selected ? panelId : undefined}
              tabIndex={selected ? 0 : -1}
              className={`fc-tab${selected ? ' is-active' : ''}`}
              onClick={() => switchTab(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {tab.label}
              {tab.id === 'prompts' && <span className="fc-tab-count">{draft.promptSets.length}</span>}
              {tab.id === 'guides' && (
                <span className="fc-tab-count">{draft.guides.length + draft.writingSkills.length}</span>
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="fc-banner fc-banner-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="fc-banner fc-banner-success" role="status">
          {notice}
        </div>
      )}

      <div className="fc-body" ref={bodyRef}>
        <div
          className="fc-tab-panel"
          id={panelId}
          role="tabpanel"
          aria-labelledby={`${uid}-tab-${activeTab}`}
        >
          {activeTab === 'features' && (
            <>
              {featureGroups.length === 0 ? (
                <div className="fc-empty">功能目录为空。</div>
              ) : (
                featureGroups.map(({ group, items }) => {
                  const collapsed = collapsedGroups[group] === true;
                  const listId = `${uid}-group-${domSafe(group)}`;
                  return (
                    <section key={group} className={`fc-group${collapsed ? '' : ' is-open'}`}>
                      <button
                        type="button"
                        className="fc-group-toggle"
                        aria-expanded={!collapsed}
                        aria-controls={listId}
                        onClick={() => toggleFeatureGroup(group)}
                      >
                        <span className="fc-group-heading">
                          <span className="fc-chevron" aria-hidden="true" />
                          <span className="fc-group-title">{group}</span>
                          <span className="fc-count">{items.length}</span>
                          <span className="fc-muted">项</span>
                        </span>
                        <span className="fc-group-meta">{collapsed ? '展开' : '收起'}</span>
                      </button>
                      <div id={listId} className="fc-feature-list" hidden={collapsed}>
                        {items.map((definition) => {
                          const labelId = `${uid}-feature-${domSafe(definition.id)}`;
                          const rawValue = draft.features[definition.id];
                          const linkedPromptIds = Array.isArray(definition.promptIds)
                            ? definition.promptIds
                            : [];
                          return (
                            <div key={definition.id} className="fc-feature-row">
                              <div className="fc-feature-info">
                                <div className="fc-feature-label-line">
                                  <span id={labelId} className="fc-feature-label">
                                    {definition.label}
                                  </span>
                                  {definition.type === 'select' && (
                                    <span className="fc-kind-tag">模式</span>
                                  )}
                                </div>
                                <p className="fc-feature-desc">{definition.description}</p>
                                {linkedPromptIds.length > 0 && (
                                  <div className="fc-feature-links">
                                    {linkedPromptIds.map((promptId) => (
                                      <button
                                        key={promptId}
                                        type="button"
                                        className="fc-link-btn"
                                        onClick={() => openPromptForEdit(promptId)}
                                        disabled={disabled}
                                        title={`在提示词库中编辑 ${promptId}`}
                                      >
                                        编辑提示词 · {promptById.get(promptId)?.label ?? promptId}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="fc-feature-control">
                                {definition.type === 'boolean' ? (
                                  <FcSwitch
                                    checked={readBooleanFeature(rawValue, definition.defaultValue)}
                                    onChange={(next) => updateFeatureValue(definition.id, next)}
                                    disabled={controlsDisabled}
                                    labelledBy={labelId}
                                  />
                                ) : (
                                  (() => {
                                    const current = readSelectFeature(rawValue, definition);
                                    const options = featureOptionsFor(definition, current);
                                    return (
                                      <select
                                        className="fc-select fc-feature-select"
                                        aria-labelledby={labelId}
                                        value={current}
                                        disabled={controlsDisabled || (definition.options ?? []).length === 0}
                                        onChange={(event) =>
                                          updateFeatureValue(definition.id, event.target.value)
                                        }
                                      >
                                        {options.map((option) => (
                                          <option key={option.value} value={option.value}>
                                            {option.label}
                                          </option>
                                        ))}
                                      </select>
                                    );
                                  })()
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })
              )}
            </>
          )}

          {activeTab === 'prompts' && (
            <>
              <div className="fc-prompt-toolbar">
                <div className="fc-prompt-set-field">
                  <label className="fc-label" htmlFor={promptSetSelectId}>
                    当前提示词方案
                  </label>
                  <select
                    id={promptSetSelectId}
                    className="fc-select"
                    value={activePromptSet.id}
                    disabled={controlsDisabled}
                    onChange={(event) => handlePromptSetChange(event.target.value)}
                  >
                    {draft.promptSets.map((set) => (
                      <option key={set.id} value={set.id}>
                        {set.name}（{set.id}）
                      </option>
                    ))}
                  </select>
                </div>
                <div className="fc-prompt-set-summary">
                  共 <strong>{DSH_PROMPT_DEFINITIONS.length}</strong> 条内置提示词，当前方案已覆盖{' '}
                  <strong>{activeOverrideCount}</strong> 条。切换方案只会改变当前使用的提示词集。
                </div>
                <div className="fc-toolbar-actions" role="group" aria-label="提示词方案操作">
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={() => createPromptSet(false)}
                    disabled={controlsDisabled}
                  >
                    新建方案
                  </button>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={() => createPromptSet(true)}
                    disabled={controlsDisabled}
                  >
                    复制当前方案
                  </button>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={renamePromptSet}
                    disabled={controlsDisabled}
                  >
                    重命名
                  </button>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm fc-btn-danger"
                    onClick={deletePromptSet}
                    disabled={
                      controlsDisabled ||
                      activePromptSet.id === 'default' ||
                      draft.promptSets.length <= 1
                    }
                    title={
                      activePromptSet.id === 'default'
                        ? '默认方案不可删除'
                        : '删除当前提示词方案'
                    }
                  >
                    删除方案
                  </button>
                </div>
              </div>

              <div className="fc-prompt-layout">
                <aside className="fc-prompt-sidebar" aria-label="提示词目录与筛选">
                  <div className="fc-prompt-filters">
                    <div className="fc-field">
                      <label className="fc-label" htmlFor={promptSearchId}>
                        搜索提示词
                      </label>
                      <input
                        id={promptSearchId}
                        type="search"
                        className="fc-input"
                        value={promptSearch}
                        onChange={(event) => setPromptSearch(event.target.value)}
                        placeholder="匹配名称、ID 或说明…"
                        autoComplete="off"
                        disabled={disabled}
                      />
                    </div>
                    <div className="fc-field">
                      <label className="fc-label" htmlFor={promptGroupSelectId}>
                        按分组筛选
                      </label>
                      <select
                        id={promptGroupSelectId}
                        className="fc-select"
                        value={promptGroupFilter}
                        onChange={(event) => setPromptGroupFilter(event.target.value)}
                        disabled={disabled}
                      >
                        <option value="all">全部分组（{DSH_PROMPT_DEFINITIONS.length}）</option>
                        {promptGroups.map((group) => (
                          <option key={group.name} value={group.name}>
                            {group.name}（{group.count}）
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {filteredPrompts.length === 0 ? (
                    <div className="fc-empty fc-prompt-sidebar-empty">
                      <span className="fc-empty-title">没有匹配的提示词</span>
                      试试清空搜索或切换分组。
                      {(promptSearch.trim() || promptGroupFilter !== 'all') && (
                        <div className="fc-empty-actions">
                          <button
                            type="button"
                            className="fc-btn fc-btn-sm"
                            onClick={clearPromptFilters}
                          >
                            清空筛选
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <ul className="fc-prompt-list" aria-label="提示词列表">
                      {filteredPrompts.map((definition) => {
                        const customized = hasOwn(activePromptSet.prompts, definition.id);
                        const selected = selectedPromptId === definition.id;
                        return (
                          <li key={definition.id} className="fc-prompt-list-item">
                            <button
                              type="button"
                              className={`fc-prompt-item${selected ? ' is-active' : ''}`}
                              aria-pressed={selected}
                              onClick={() => setSelectedPromptId(definition.id)}
                              disabled={disabled}
                            >
                              <span className="fc-prompt-item-top">
                                <span className="fc-prompt-item-label">{definition.label}</span>
                                {customized && <span className="fc-badge">已自定义</span>}
                              </span>
                              <span className="fc-prompt-item-id">{definition.id}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </aside>

                {selectedPrompt ? (
                  <section
                    className="fc-prompt-editor"
                    aria-label={`编辑提示词：${selectedPrompt.label}`}
                  >
                    <div className="fc-prompt-editor-head">
                      <div className="fc-prompt-editor-heading">
                        <div className="fc-prompt-title-line">
                          <h3 className="fc-prompt-title">{selectedPrompt.label}</h3>
                          <span className="fc-kind-tag">{selectedPrompt.group}</span>
                          {selectedPromptCustomized && <span className="fc-badge">已自定义</span>}
                        </div>
                        <code className="fc-prompt-id">{selectedPrompt.id}</code>
                        {selectedPrompt.description && (
                          <p className="fc-prompt-desc">{selectedPrompt.description}</p>
                        )}
                        {(selectedPromptWiring || selectedPromptVariables.length > 0) && (
                          <div className="fc-prompt-meta">
                            {selectedPromptWiring && (
                              <div className="fc-prompt-meta-row">
                                <span className="fc-meta-label">接入：</span>
                                <span>{selectedPromptWiring}</span>
                              </div>
                            )}
                            {selectedPromptVariables.length > 0 && (
                              <div className="fc-prompt-meta-row">
                                <span className="fc-meta-label">变量：</span>
                                {selectedPromptVariables.map((variable) => (
                                  <code key={variable} className="fc-var">
                                    {variable}
                                  </code>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="fc-btn fc-btn-sm"
                        onClick={() => resetPromptToDefault(selectedPrompt)}
                        disabled={controlsDisabled || !selectedPromptCustomized}
                      >
                        恢复默认
                      </button>
                    </div>

                    <div className="fc-prompt-field">
                      <label className="fc-label" htmlFor={promptTextareaId}>
                        提示词正文
                      </label>
                      <textarea
                        id={promptTextareaId}
                        className="fc-textarea fc-prompt-text"
                        value={selectedPromptText}
                        onChange={(event) => updatePromptText(selectedPrompt, event.target.value)}
                        disabled={controlsDisabled}
                        spellCheck={false}
                        placeholder="输入该提示词在当前方案中的覆盖文案…"
                      />
                    </div>
                    <div className="fc-prompt-editor-foot">
                      <span className="fc-editor-hint">
                        {selectedPromptCustomized
                          ? '当前方案正在使用自定义文案；恢复默认会删除当前方案的覆盖。'
                          : '当前使用内置默认文案；输入内容后会为当前方案创建覆盖。'}
                      </span>
                      <span className="fc-char-count">
                        {selectedPromptText.length.toLocaleString('zh-CN')} 字符
                      </span>
                    </div>
                  </section>
                ) : (
                  <div className="fc-prompt-placeholder">
                    <div className="fc-prompt-placeholder-inner">
                      <span className="fc-prompt-placeholder-mark" aria-hidden="true">
                        ¶
                      </span>
                      <span className="fc-prompt-placeholder-title">选择一条提示词开始编辑</span>
                      <p className="fc-prompt-placeholder-text">
                        从左侧目录选择提示词，查看接入位置与变量，并在当前方案中覆盖内置文案。未改动的提示词始终跟随内置默认值。
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'guides' && (
            <>
              <section className="fc-card">
                <div className="fc-card-head">
                  <div className="fc-card-heading">
                    <h3 className="fc-card-title">
                      本局 Guide
                      <span className="fc-count">{draft.guides.length}</span>
                    </h3>
                    <p className="fc-card-desc">
                      Guide 会按启用状态注入正文或候选项提示词。适合放本轮必须遵守的演出要求、场景规则或角色行为约束。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={addGuide}
                    disabled={controlsDisabled}
                  >
                    + 添加 Guide
                  </button>
                </div>
                <div className="fc-card-body">
                  {draft.guides.length === 0 ? (
                    <div className="fc-empty">
                      <span className="fc-empty-title">还没有 Guide</span>
                      点击右上角「+ 添加 Guide」，写入会注入提示词的本局规则。
                    </div>
                  ) : (
                    <div className="fc-entity-list">
                      {draft.guides.map((guide, index) => {
                        const baseId = `${uid}-guide-${index}-${domSafe(guide.id)}`;
                        return (
                          <article
                            key={`${guide.id}-${index}`}
                            className={`fc-entity${guide.enabled ? '' : ' is-disabled'}`}
                          >
                            <div className="fc-entity-head">
                              <span className="fc-kind-tag">Guide</span>
                              <div className="fc-entity-actions">
                                <span className="fc-inline-label">
                                  {guide.enabled ? '已启用' : '已停用'}
                                </span>
                                <FcSwitch
                                  checked={guide.enabled}
                                  onChange={(next) => updateGuide(guide.id, { enabled: next })}
                                  disabled={controlsDisabled}
                                  label={`启用 Guide：${guide.name.trim() || '未命名 Guide'}`}
                                />
                                <button
                                  type="button"
                                  className="fc-btn fc-btn-sm fc-btn-danger"
                                  onClick={() => removeGuide(guide.id)}
                                  disabled={controlsDisabled}
                                >
                                  删除
                                </button>
                              </div>
                            </div>
                            <div className="fc-field">
                              <label className="fc-label" htmlFor={`${baseId}-name`}>
                                名称
                              </label>
                              <input
                                id={`${baseId}-name`}
                                type="text"
                                className="fc-input"
                                value={guide.name}
                                onChange={(event) =>
                                  updateGuide(guide.id, { name: event.target.value })
                                }
                                placeholder="例如：本局演出规则"
                                autoComplete="off"
                                disabled={controlsDisabled}
                              />
                            </div>
                            <div className="fc-field">
                              <label className="fc-label" htmlFor={`${baseId}-content`}>
                                内容
                              </label>
                              <textarea
                                id={`${baseId}-content`}
                                className="fc-textarea fc-entity-content"
                                value={guide.content}
                                onChange={(event) =>
                                  updateGuide(guide.id, { content: event.target.value })
                                }
                                placeholder="写入要注入提示词的内容…"
                                rows={6}
                                disabled={controlsDisabled}
                              />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              <section className="fc-card">
                <div className="fc-card-head">
                  <div className="fc-card-heading">
                    <h3 className="fc-card-title">
                      写作 Skill
                      <span className="fc-count">{draft.writingSkills.length}</span>
                    </h3>
                    <p className="fc-card-desc">
                      写作 Skill 会按关键词触发，或在关键词留空时始终启用，并把内容注入正文提示词。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="fc-btn fc-btn-sm"
                    onClick={addSkill}
                    disabled={controlsDisabled}
                  >
                    + 添加 Skill
                  </button>
                </div>
                <div className="fc-card-body">
                  {draft.writingSkills.length === 0 ? (
                    <div className="fc-empty">
                      <span className="fc-empty-title">还没有写作 Skill</span>
                      点击右上角「+ 添加 Skill」，把可复用的写作手法按关键词注入正文。
                    </div>
                  ) : (
                    <div className="fc-entity-list">
                      {draft.writingSkills.map((skill, index) => {
                        const baseId = `${uid}-skill-${index}-${domSafe(skill.id)}`;
                        const keywordValue =
                          skillKeywordText[skill.id] ?? (Array.isArray(skill.keywords) ? skill.keywords.join(', ') : '');
                        return (
                          <article
                            key={`${skill.id}-${index}`}
                            className={`fc-entity${skill.enabled ? '' : ' is-disabled'}`}
                          >
                            <div className="fc-entity-head">
                              <span className="fc-kind-tag">写作 Skill</span>
                              <div className="fc-entity-actions">
                                <span className="fc-inline-label">
                                  {skill.enabled ? '已启用' : '已停用'}
                                </span>
                                <FcSwitch
                                  checked={skill.enabled}
                                  onChange={(next) => updateSkill(skill.id, { enabled: next })}
                                  disabled={controlsDisabled}
                                  label={`启用写作 Skill：${skill.name.trim() || '未命名 Skill'}`}
                                />
                                <button
                                  type="button"
                                  className="fc-btn fc-btn-sm fc-btn-danger"
                                  onClick={() => removeSkill(skill.id)}
                                  disabled={controlsDisabled}
                                >
                                  删除
                                </button>
                              </div>
                            </div>
                            <div className="fc-field-row">
                              <div className="fc-field">
                                <label className="fc-label" htmlFor={`${baseId}-name`}>
                                  名称
                                </label>
                                <input
                                  id={`${baseId}-name`}
                                  type="text"
                                  className="fc-input"
                                  value={skill.name}
                                  onChange={(event) =>
                                    updateSkill(skill.id, { name: event.target.value })
                                  }
                                  placeholder="例如：悬疑氛围"
                                  autoComplete="off"
                                  disabled={controlsDisabled}
                                />
                              </div>
                              <div className="fc-field">
                                <label className="fc-label" htmlFor={`${baseId}-keywords`}>
                                  关键词（逗号分隔）
                                </label>
                                <input
                                  id={`${baseId}-keywords`}
                                  type="text"
                                  className="fc-input"
                                  value={keywordValue}
                                  onChange={(event) =>
                                    updateSkillKeywords(skill.id, event.target.value)
                                  }
                                  placeholder="例如：悬疑, 雨夜, 对峙"
                                  autoComplete="off"
                                  disabled={controlsDisabled}
                                />
                                <div className="fc-muted">留空则始终注入（只要该 Skill 已启用）。</div>
                              </div>
                            </div>
                            <div className="fc-field">
                              <label className="fc-label" htmlFor={`${baseId}-description`}>
                                描述
                              </label>
                              <input
                                id={`${baseId}-description`}
                                type="text"
                                className="fc-input"
                                value={skill.description}
                                onChange={(event) =>
                                  updateSkill(skill.id, { description: event.target.value })
                                }
                                placeholder="一句话说明这个 Skill 的用途或触发场景"
                                autoComplete="off"
                                disabled={controlsDisabled}
                              />
                            </div>
                            <div className="fc-field">
                              <label className="fc-label" htmlFor={`${baseId}-content`}>
                                内容
                              </label>
                              <textarea
                                id={`${baseId}-content`}
                                className="fc-textarea fc-entity-content"
                                value={skill.content}
                                onChange={(event) =>
                                  updateSkill(skill.id, { content: event.target.value })
                                }
                                placeholder="写入要注入正文提示词的写作手法或要求…"
                                rows={6}
                                disabled={controlsDisabled}
                              />
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>

              <section className="fc-card">
                <div className="fc-card-head">
                  <div className="fc-card-heading">
                    <h3 className="fc-card-title">文风联想范文样本</h3>
                    <p className="fc-card-desc">
                      开启文风联想时，这段样本会作为笔调、节奏与措辞的参考，不会直接当作剧情内容。
                    </p>
                  </div>
                </div>
                <div className="fc-card-body">
                  <div className="fc-field">
                    <label className="fc-label" htmlFor={styleSampleId}>
                      范文样本
                    </label>
                    <textarea
                      id={styleSampleId}
                      className="fc-textarea fc-style-sample"
                      value={draft.styleReferenceSample}
                      onChange={(event) =>
                        updateDraft((previous) => ({
                          ...previous,
                          styleReferenceSample: event.target.value,
                        }))
                      }
                      placeholder="粘贴一段希望模型参考语调、节奏与描写密度的范文…"
                      rows={6}
                      disabled={controlsDisabled}
                    />
                  </div>
                </div>
              </section>
            </>
          )}

          {activeTab === 'transfer' && (
            <>
              <section className="fc-card">
                <div className="fc-card-head">
                  <div className="fc-card-heading">
                    <h3 className="fc-card-title">从本机 DSH 安装导入</h3>
                    <p className="fc-card-desc">
                      读取本机 DSH Tavern 安装目录中的{' '}
                      <code className="fc-inline-code">prompts/*.md</code>，合并进当前提示词方案。
                      若本机没有检测到 DSH 安装，请使用下方 JSON 导入。
                    </p>
                  </div>
                </div>
                <div className="fc-card-body">
                  <div className="fc-import-local">
                    <p className="fc-import-local-copy fc-note">
                      只读取提示词文件，不会修改本机 DSH 安装。导入结果会立即生效并刷新当前草稿。
                    </p>
                    <button
                      type="button"
                      className="fc-btn"
                      onClick={() => void handleLocalImport()}
                      disabled={controlsDisabled}
                      aria-busy={busy === 'import-local'}
                    >
                      {busy === 'import-local' ? '读取中…' : '从本机 DSH 安装导入提示词'}
                    </button>
                  </div>
                  {lastImport?.origin === 'local' && (
                    <ImportResultSummary
                      result={lastImport.result}
                      origin="local"
                      mode={lastImport.mode}
                    />
                  )}
                </div>
              </section>

              <div className="fc-transfer-grid">
                <section className="fc-card">
                  <div className="fc-card-head">
                    <div className="fc-card-heading">
                      <h3 className="fc-card-title">导入 JSON / 文本</h3>
                      <p className="fc-card-desc">
                        支持 DSH 的 <code className="fc-inline-code">promptOverrides</code>、
                        <code className="fc-inline-code">{'{ "prompts": { ... } }'}</code>{' '}
                        或本插件导出的完整 JSON；也可以选择{' '}
                        <code className="fc-inline-code">.json</code>、
                        <code className="fc-inline-code">.md</code>、
                        <code className="fc-inline-code">.txt</code> 文件后直接导入。
                      </p>
                    </div>
                  </div>
                  <div className="fc-card-body">
                    <div className="fc-field">
                      <label className="fc-label" htmlFor={jsonAreaId}>
                        导入内容
                      </label>
                      <textarea
                        id={jsonAreaId}
                        className="fc-textarea fc-json-area"
                        value={jsonText}
                        onChange={(event) => {
                          setJsonText(event.target.value);
                          setError(null);
                        }}
                        disabled={controlsDisabled}
                        spellCheck={false}
                        placeholder={JSON_IMPORT_PLACEHOLDER}
                      />
                    </div>

                    <div className="fc-file-row">
                      <label
                        className={`fc-btn fc-btn-sm fc-file-btn${controlsDisabled ? ' is-disabled' : ''}`}
                      >
                        选择文件
                        <input
                          type="file"
                          accept=".json,.md,.txt"
                          onChange={(event) => void handleJsonFile(event)}
                          disabled={controlsDisabled}
                          aria-label="选择 JSON、Markdown 或文本文件"
                        />
                      </label>
                      <span className="fc-file-name">
                        {jsonFileName
                          ? `已读取：${jsonFileName}${jsonFileText ? `（${jsonFileText.length} 字符）` : ''}`
                          : '未选择文件'}
                      </span>
                    </div>

                    <div className="fc-toolbar-actions" role="group" aria-label="JSON 导入方式">
                      <button
                        type="button"
                        className="fc-btn"
                        onClick={() => void handleJsonImport('merge')}
                        disabled={controlsDisabled || !hasImportText || busy === 'import-json'}
                      >
                        {busy === 'import-json' ? '导入中…' : '合并导入'}
                      </button>
                      <button
                        type="button"
                        className="fc-btn fc-btn-danger"
                        onClick={() => void handleJsonImport('replace')}
                        disabled={controlsDisabled || !hasImportText || busy === 'import-json'}
                      >
                        {busy === 'import-json' ? '导入中…' : '覆盖导入'}
                      </button>
                    </div>
                    {!hasImportText && (
                      <p className="fc-note">粘贴 JSON 或选择文件后即可导入；覆盖导入会从默认配置重新开始。</p>
                    )}
                    {lastImport?.origin === 'json' && (
                      <ImportResultSummary
                        result={lastImport.result}
                        origin="json"
                        mode={lastImport.mode}
                      />
                    )}
                  </div>
                </section>

                <section className="fc-card">
                  <div className="fc-card-head">
                    <div className="fc-card-heading">
                      <h3 className="fc-card-title">导出当前配置</h3>
                      <p className="fc-card-desc">
                        导出包含功能开关、全部提示词方案、Guide、写作 Skill 与文风样本的完整 JSON。内容取自当前草稿，
                        <strong>包含当前未保存修改</strong>。
                      </p>
                    </div>
                  </div>
                  <div className="fc-card-body">
                    <div className="fc-toolbar-actions" role="group" aria-label="导出操作">
                      <button
                        type="button"
                        className="fc-btn fc-btn-sm"
                        onClick={refreshExport}
                        disabled={controlsDisabled}
                      >
                        刷新导出内容
                      </button>
                      <button
                        type="button"
                        className="fc-btn fc-btn-sm"
                        onClick={() => void handleCopyExport()}
                        disabled={controlsDisabled || !exportBuild.text || Boolean(exportBuild.error)}
                      >
                        复制 JSON
                      </button>
                      <button
                        type="button"
                        className="fc-btn fc-btn-sm"
                        onClick={handleDownloadExport}
                        disabled={controlsDisabled || !exportBuild.text || Boolean(exportBuild.error)}
                      >
                        下载 JSON
                      </button>
                    </div>

                    <div className="fc-field">
                      <label className="fc-label" htmlFor={exportAreaId}>
                        导出内容（只读）
                      </label>
                      <textarea
                        id={exportAreaId}
                        className="fc-textarea fc-export-area"
                        value={exportBuild.text}
                        readOnly
                        spellCheck={false}
                      />
                    </div>
                    {exportBuild.error && (
                      <p className="fc-prompt-error" role="alert">
                        {exportBuild.error}
                      </p>
                    )}
                    <p className="fc-export-note">
                      导出内容基于当前草稿，<strong>包含当前未保存修改</strong>；下载文件名格式为
                      tavern-dsh-compat-日期.json。
                    </p>
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      </div>

      <footer className="fc-statusbar">
        <span className={`fc-status-save${dirty ? ' is-dirty' : ''}`}>
          {dirty ? `有未保存的修改（${dirtyCount} 处）` : '所有修改已保存'}
        </span>
        {draft.importedFrom && (
          <span className="fc-status-meta">导入来源：{sourceLabel(draft.importedFrom)}</span>
        )}
        {draft.updatedAt && (
          <span className="fc-status-meta">最近更新：{formatTimestamp(draft.updatedAt)}</span>
        )}
      </footer>
    </section>
  );
}

export default FeatureCenterPanel;
