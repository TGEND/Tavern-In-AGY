import {
  DSH_FEATURE_DEFINITIONS,
  DSH_PROMPT_IDS,
  getDshFeatureDefinition,
  getDshPromptDefinition,
} from './dsh-feature-catalog.js';

/**
 * DSH Tavern 功能 / 提示词中心：可序列化配置与纯函数。
 *
 * 该模块不做任何文件 IO，后端（storage / hook / prompt-assembler 调用方）与前端
 * 可以共享同一份类型、默认值和合并逻辑。
 */

export interface DshPromptSet {
  id: string;
  name: string;
  prompts: Record<string, string>;
}

export interface DshGuide {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
}

export interface DshWritingSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  keywords: string[];
}

export interface DshTavernCompatConfig {
  version: 1;
  enabled: boolean;
  features: Record<string, boolean | string>;
  promptSets: DshPromptSet[];
  activePromptSetId: string;
  guides: DshGuide[];
  writingSkills: DshWritingSkill[];
  styleReferenceSample: string;
  importedFrom?: string;
  updatedAt?: string;
}

export interface DshImportResult {
  prompts: number;
  guides: number;
  writingSkills: number;
  settings: number;
  promptSets: number;
  ignored: string[];
  source: string;
}

const MAX_PROMPT_CHARS = 100000;
const MAX_STYLE_SAMPLE_CHARS = 20000;
const MAX_KEYWORDS = 50;
const MAX_ACTIVE_GUIDES = 30;
const MAX_MATCHED_SKILLS = 12;
const MAX_SET_NAME_CHARS = 80;
const MAX_SET_ID_CHARS = 200;
const DEFAULT_PROMPT_SET_ID = 'default';
const DEFAULT_PROMPT_SET_NAME = '默认方案';
const DEFAULT_PROMPT_SET: DshPromptSet = Object.freeze({
  id: DEFAULT_PROMPT_SET_ID,
  name: DEFAULT_PROMPT_SET_NAME,
  prompts: {} as Record<string, string>,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function makeDefaultPromptSet(): DshPromptSet {
  return { id: DEFAULT_PROMPT_SET_ID, name: DEFAULT_PROMPT_SET_NAME, prompts: {} };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes one prompt override. Returns null when the value should be dropped
 * (non-string, or empty after trim for every prompt except `system-append`,
 * where an explicit empty override is meaningful).
 */
function normalizePromptText(id: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_PROMPT_CHARS);
  if (trimmed === '' && id !== 'system-append') return null;
  return trimmed;
}

function normalizePromptOverrides(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(raw)) return result;
  for (const key of Object.keys(raw)) {
    const id = key.trim();
    if (!DSH_PROMPT_IDS.has(id)) continue;
    const text = normalizePromptText(id, raw[key]);
    if (text !== null) result[id] = text;
  }
  return result;
}

function normalizePromptSetName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, MAX_SET_NAME_CHARS);
}

function normalizePromptSets(raw: unknown): DshPromptSet[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (isRecord(raw) && Array.isArray(raw.sets)) list = raw.sets;

  const result: DshPromptSet[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!isRecord(item)) continue;
    let id = typeof item.id === 'string' ? item.id.trim().slice(0, MAX_SET_ID_CHARS) : '';
    if (!id) {
      let index = result.length + 1;
      while (seen.has(`set-${index}`)) index += 1;
      id = `set-${index}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const fallbackName = id === DEFAULT_PROMPT_SET_ID ? DEFAULT_PROMPT_SET_NAME : `方案 ${result.length + 1}`;
    const name = normalizePromptSetName(item.name, fallbackName);
    const promptSource = isRecord(item.prompts)
      ? item.prompts
      : isRecord(item.promptOverrides)
        ? item.promptOverrides
        : {};
    result.push({ id, name, prompts: normalizePromptOverrides(promptSource) });
  }
  return result;
}

function normalizeEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : true;
}

function normalizeGuideList(raw: unknown): DshGuide[] {
  if (!Array.isArray(raw)) return [];
  const result: DshGuide[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    let id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) {
      let index = result.length + 1;
      while (seen.has(`guide-${index}`)) index += 1;
      id = `guide-${index}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const name = rawName || `指南 ${result.length + 1}`;
    const content = typeof item.content === 'string' ? item.content : '';
    result.push({ id, name, content, enabled: normalizeEnabled(item.enabled) });
  }
  return result;
}

function normalizeKeywordList(raw: unknown): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (token: unknown): void => {
    if (result.length >= MAX_KEYWORDS || typeof token !== 'string') return;
    const value = token.trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(value);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      add(item);
      if (result.length >= MAX_KEYWORDS) break;
    }
  } else if (typeof raw === 'string') {
    for (const part of raw.split(/[,，\r\n]+/)) {
      add(part);
      if (result.length >= MAX_KEYWORDS) break;
    }
  }
  return result;
}

function normalizeSkillList(raw: unknown): DshWritingSkill[] {
  if (!Array.isArray(raw)) return [];
  const result: DshWritingSkill[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    let id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) {
      let index = result.length + 1;
      while (seen.has(`skill-${index}`)) index += 1;
      id = `skill-${index}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const name = rawName || `写作 Skill ${result.length + 1}`;
    const description = typeof item.description === 'string' ? item.description : '';
    const content = typeof item.content === 'string' ? item.content : '';
    result.push({
      id,
      name,
      description,
      content,
      enabled: normalizeEnabled(item.enabled),
      keywords: normalizeKeywordList(item.keywords),
    });
  }
  return result;
}

function normalizeFeatureValues(raw: unknown): Record<string, boolean | string> {
  const features: Record<string, boolean | string> = {};
  for (const definition of DSH_FEATURE_DEFINITIONS) features[definition.id] = definition.defaultValue;
  if (!isRecord(raw)) return features;
  for (const definition of DSH_FEATURE_DEFINITIONS) {
    if (!own(raw, definition.id)) continue;
    const value = raw[definition.id];
    if (definition.type === 'boolean') {
      if (typeof value === 'boolean') features[definition.id] = value;
    } else if (definition.type === 'select') {
      if (typeof value === 'string' && (definition.options ?? []).some((option) => option.value === value)) {
        features[definition.id] = value;
      }
    }
  }
  return features;
}

/**
 * Coerces arbitrary stored/imported data into a complete, safe `DshTavernCompatConfig`.
 * Unknown feature keys and unknown prompt ids are dropped; select values are validated
 * against their option list; empty non-`system-append` overrides restore the default.
 */
export function normalizeDshTavernCompat(raw: unknown): DshTavernCompatConfig {
  const source = isRecord(raw) ? raw : {};

  const features = normalizeFeatureValues(source.features);

  const rawSetsSource = source.promptSets;
  let promptSets = normalizePromptSets(rawSetsSource);
  if (promptSets.length === 0) promptSets = [makeDefaultPromptSet()];

  const rawActiveFromSets =
    isRecord(rawSetsSource) && typeof rawSetsSource.activeId === 'string' ? rawSetsSource.activeId.trim() : '';
  const rawActive =
    typeof source.activePromptSetId === 'string' ? source.activePromptSetId.trim() : rawActiveFromSets;
  const activePromptSetId =
    rawActive && promptSets.some((set) => set.id === rawActive) ? rawActive : promptSets[0].id;

  const normalized: DshTavernCompatConfig = {
    version: 1,
    enabled: typeof source.enabled === 'boolean' ? source.enabled : true,
    features,
    promptSets,
    activePromptSetId,
    guides: normalizeGuideList(source.guides),
    writingSkills: normalizeSkillList(source.writingSkills),
    styleReferenceSample:
      typeof source.styleReferenceSample === 'string'
        ? source.styleReferenceSample.slice(0, MAX_STYLE_SAMPLE_CHARS)
        : '',
  };
  if (typeof source.importedFrom === 'string') normalized.importedFrom = source.importedFrom;
  if (typeof source.updatedAt === 'string') normalized.updatedAt = source.updatedAt;
  return normalized;
}

export const DEFAULT_DSH_TAVERN_COMPAT: DshTavernCompatConfig = normalizeDshTavernCompat(undefined);

// ---------------------------------------------------------------------------
// Read helpers
// ---------------------------------------------------------------------------

export function getActivePromptSet(compat: DshTavernCompatConfig): DshPromptSet {
  const sets = Array.isArray(compat?.promptSets) ? compat.promptSets : [];
  const active = sets.find((set) => set && set.id === compat?.activePromptSetId) ?? sets[0];
  if (active) return active;
  return { id: DEFAULT_PROMPT_SET.id, name: DEFAULT_PROMPT_SET.name, prompts: {} };
}

export function getDshPromptOverrides(compat: DshTavernCompatConfig): Record<string, string> {
  return { ...getActivePromptSet(compat).prompts };
}

/**
 * Resolves one prompt: active-set override wins while the compatibility layer is enabled,
 * otherwise the caller fallback or the catalog default. `system-append` keeps an explicit
 * empty override (which deliberately clears the prompt); normalize drops blank overrides
 * for every other prompt id.
 */
export function resolveDshPrompt(
  config: { dshTavernCompat?: unknown } | null | undefined,
  id: string,
  fallback?: string,
): string {
  const definition = getDshPromptDefinition(id);
  const defaultText = fallback ?? definition?.defaultText ?? '';
  const compat = normalizeDshTavernCompat(config?.dshTavernCompat);
  if (!compat.enabled) return defaultText;
  const overrides = getActivePromptSet(compat).prompts;
  return own(overrides, id) ? overrides[id] : defaultText;
}

function readRawFeatureValue(
  config: { dshTavernCompat?: unknown } | null | undefined,
  id: string,
): unknown {
  const compat = config && typeof config === 'object' ? config.dshTavernCompat : undefined;
  if (!isRecord(compat) || !isRecord(compat.features)) return undefined;
  return own(compat.features, id) ? compat.features[id] : undefined;
}

export function getDshFeatureValue<T extends string | boolean = string>(
  config: { dshTavernCompat?: unknown } | null | undefined,
  id: string,
  fallback?: T,
): T {
  const definition = getDshFeatureDefinition(id);
  if (!definition) return (fallback ?? false) as T;
  const raw = readRawFeatureValue(config, id);
  if (definition.type === 'boolean') {
    if (typeof raw === 'boolean') return raw as T;
    return (fallback ?? definition.defaultValue ?? false) as T;
  }
  if (
    typeof raw === 'string' &&
    (definition.options ?? []).some((option) => option.value === raw)
  ) {
    return raw as T;
  }
  return (fallback ?? definition.defaultValue ?? false) as T;
}

export function isDshFeatureEnabled(
  config: { dshTavernCompat?: unknown } | null | undefined,
  id: string,
): boolean {
  const definition = getDshFeatureDefinition(id);
  if (!definition) return false;
  if (definition.type === 'boolean') {
    const raw = readRawFeatureValue(config, id);
    return typeof raw === 'boolean' ? raw : definition.defaultValue === true;
  }
  const value = getDshFeatureValue<string>(config, id);
  return value !== 'off' && value !== '';
}

export function getEnabledDshGuides(
  config: { dshTavernCompat?: unknown } | null | undefined,
): DshGuide[] {
  if (!isDshFeatureEnabled(config, 'guides')) return [];
  const compat = normalizeDshTavernCompat(config?.dshTavernCompat);
  return compat.guides
    .filter((guide) => guide.enabled && guide.content.trim().length > 0)
    .slice(0, MAX_ACTIVE_GUIDES);
}

export function getMatchedDshWritingSkills(
  config: { dshTavernCompat?: unknown } | null | undefined,
  contextText: string,
): DshWritingSkill[] {
  if (!isDshFeatureEnabled(config, 'writingSkills')) return [];
  const compat = normalizeDshTavernCompat(config?.dshTavernCompat);
  const haystack = (typeof contextText === 'string' ? contextText : '').toLowerCase();
  const matched: DshWritingSkill[] = [];
  for (const skill of compat.writingSkills) {
    if (!skill.enabled || skill.content.trim().length === 0) continue;
    if (
      skill.keywords.length > 0 &&
      !skill.keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))
    ) {
      continue;
    }
    matched.push(skill);
    if (matched.length >= MAX_MATCHED_SKILLS) break;
  }
  return matched;
}

// ---------------------------------------------------------------------------
// Prompt override editing helpers
// ---------------------------------------------------------------------------

/** Sets (or with null/text blank removes) an override on the active prompt set. */
export function setPromptOverride(
  compat: DshTavernCompatConfig,
  id: string,
  text: string | null,
): DshTavernCompatConfig {
  const next = normalizeDshTavernCompat(compat);
  if (!DSH_PROMPT_IDS.has(id)) return next;
  const active = getActivePromptSet(next);
  if (text === null) {
    delete active.prompts[id];
  } else {
    const value = normalizePromptText(id, text);
    if (value === null) delete active.prompts[id];
    else active.prompts[id] = value;
  }
  return next;
}

/** Switches the active prompt set. Unknown ids keep the current selection. */
export function switchPromptSet(compat: DshTavernCompatConfig, id: string): DshTavernCompatConfig {
  const next = normalizeDshTavernCompat(compat);
  if (next.promptSets.some((set) => set.id === id)) next.activePromptSetId = id;
  return next;
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------

interface ImportAccumulator {
  writtenIds: Set<string>;
  appliedFeatures: Set<string>;
  promptSets: number;
  guides: number;
  writingSkills: number;
  noteIgnored: (id: string) => void;
}

interface PromptEntry {
  id: string;
  value: unknown;
}

function isPromptDocument(source: Record<string, unknown>): boolean {
  if (Array.isArray(source.prompts)) return true;
  if (isRecord(source.prompts)) {
    return (
      own(source, 'spec') ||
      own(source, 'version') ||
      own(source, 'systemAppendEnabled') ||
      own(source, 'promptSets') ||
      own(source, 'name')
    );
  }
  return false;
}

/**
 * Reads a prompt source in any of the supported shapes:
 * - Record<promptId, text>
 * - [{ name, text }] (DSH systemPrompts) — entries flagged `customized: false` are skipped
 *   because they are resolved defaults, not overrides
 * - a DSH system-prompt document ({ spec, name, prompts: {...} })
 */
function promptEntriesFrom(source: unknown): PromptEntry[] {
  if (Array.isArray(source)) {
    const entries: PromptEntry[] = [];
    for (const item of source) {
      if (!isRecord(item)) continue;
      if (item.customized === false) continue;
      const idSource =
        typeof item.name === 'string' ? item.name : typeof item.id === 'string' ? item.id : '';
      const id = idSource.trim();
      if (!id) continue;
      let value: unknown;
      if (own(item, 'text')) value = item.text;
      else if (own(item, 'content')) value = item.content;
      else if (own(item, 'value')) value = item.value;
      entries.push({ id, value });
    }
    return entries;
  }
  if (!isRecord(source)) return [];
  if (isPromptDocument(source)) return promptEntriesFrom(source.prompts);
  return Object.keys(source).map((key) => ({ id: key.trim(), value: source[key] }));
}

function writePromptEntries(
  entries: PromptEntry[],
  targetPrompts: Record<string, string>,
  writtenIds: Set<string>,
  noteIgnored: (id: string) => void,
): void {
  for (const entry of entries) {
    if (!entry.id) continue;
    if (!DSH_PROMPT_IDS.has(entry.id)) {
      noteIgnored(entry.id);
      continue;
    }
    // A non-string value carries no override information; leave any existing value alone.
    if (typeof entry.value !== 'string') continue;
    const text = normalizePromptText(entry.id, entry.value);
    if (text === null) {
      // An explicit blank for any prompt other than system-append restores the default.
      delete targetPrompts[entry.id];
      continue;
    }
    targetPrompts[entry.id] = text;
    writtenIds.add(entry.id);
  }
}

function applyFeatureValue(target: DshTavernCompatConfig, id: string, value: unknown): boolean {
  const definition = getDshFeatureDefinition(id);
  if (!definition) return false;
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') return false;
    target.features[id] = value;
    return true;
  }
  if (typeof value !== 'string') return false;
  if (!(definition.options ?? []).some((option) => option.value === value)) return false;
  target.features[id] = value;
  return true;
}

function ensureActiveSetId(target: DshTavernCompatConfig): void {
  if (target.promptSets.length === 0) target.promptSets.push(makeDefaultPromptSet());
  if (target.promptSets.some((set) => set.id === target.activePromptSetId)) return;
  target.activePromptSetId = target.promptSets[0].id;
}

function applyIncomingPromptSets(
  target: DshTavernCompatConfig,
  incoming: DshPromptSet[],
  mode: 'merge' | 'replace',
): void {
  if (incoming.length === 0) return;
  if (mode === 'replace') {
    target.promptSets = incoming.map((set) => ({
      id: set.id,
      name: set.name,
      prompts: { ...set.prompts },
    }));
    return;
  }
  for (const set of incoming) {
    const existing = target.promptSets.find((item) => item.id === set.id);
    if (existing) {
      if (set.name) existing.name = set.name;
      existing.prompts = { ...existing.prompts, ...set.prompts };
    } else {
      target.promptSets.push({ id: set.id, name: set.name, prompts: { ...set.prompts } });
    }
  }
}

function collectSetIgnored(rawSets: unknown, noteIgnored: (id: string) => void): void {
  if (!Array.isArray(rawSets)) return;
  for (const item of rawSets) {
    if (!isRecord(item)) continue;
    const prompts = isRecord(item.prompts)
      ? item.prompts
      : isRecord(item.promptOverrides)
        ? item.promptOverrides
        : null;
    if (!prompts) continue;
    for (const key of Object.keys(prompts)) {
      const id = key.trim();
      if (!DSH_PROMPT_IDS.has(id)) noteIgnored(id);
    }
  }
}

function reapplyIncomingActiveSet(
  activeSet: DshPromptSet,
  incomingSets: DshPromptSet[],
  acc: ImportAccumulator,
): void {
  for (const set of incomingSets) {
    if (set.id !== activeSet.id) continue;
    for (const [id, text] of Object.entries(set.prompts)) {
      activeSet.prompts[id] = text;
      acc.writtenIds.add(id);
    }
  }
}

function mergeGuide(target: DshTavernCompatConfig, guide: DshGuide): void {
  const index = target.guides.findIndex((item) => item.id === guide.id);
  if (index >= 0) target.guides[index] = guide;
  else target.guides.push(guide);
}

function mergeSkill(target: DshTavernCompatConfig, skill: DshWritingSkill): void {
  const index = target.writingSkills.findIndex((item) => item.id === skill.id);
  if (index >= 0) target.writingSkills[index] = skill;
  else target.writingSkills.push(skill);
}

function readPromptSetsInput(source: unknown): {
  sets: DshPromptSet[];
  activeId?: string;
  rawSets: unknown;
} {
  let rawSets: unknown = [];
  let activeId: string | undefined;
  if (Array.isArray(source)) {
    rawSets = source;
  } else if (isRecord(source)) {
    if (Array.isArray(source.sets)) rawSets = source.sets;
    else if (Array.isArray(source.promptSets)) rawSets = source.promptSets;
    if (typeof source.activeId === 'string' && source.activeId.trim()) {
      activeId = source.activeId.trim();
    }
  }
  const sets = normalizePromptSets(rawSets);
  if (!activeId && Array.isArray(rawSets)) {
    for (const item of rawSets) {
      if (
        isRecord(item) &&
        item.active === true &&
        typeof item.id === 'string' &&
        item.id.trim()
      ) {
        activeId = item.id.trim();
        break;
      }
    }
  }
  return { sets, activeId, rawSets };
}

function applyDshSettingsMappings(
  target: DshTavernCompatConfig,
  raw: Record<string, unknown>,
  applied: Set<string>,
): void {
  const apply = (id: string, value: unknown): void => {
    if (applyFeatureValue(target, id, value)) applied.add(id);
  };
  if (isRecord(raw.backgroundTasks)) {
    if (typeof raw.backgroundTasks.posture === 'boolean') apply('posture', raw.backgroundTasks.posture);
    if (typeof raw.backgroundTasks.styleReference === 'boolean') {
      apply('styleReference', raw.backgroundTasks.styleReference);
    }
  }
  if (typeof raw.candidateAutoGenerate === 'boolean') apply('autoOptions', raw.candidateAutoGenerate);
  if (raw.candidateDismissMode !== undefined) apply('candidateDismissMode', raw.candidateDismissMode);
  if (typeof raw.systemAppendEnabled === 'boolean') apply('systemAppend', raw.systemAppendEnabled);
  if (raw.statusBarMode !== undefined) apply('statusBarMode', raw.statusBarMode);
  if (raw.writerCommitMode !== undefined) apply('writerCommitMode', raw.writerCommitMode);
  if (typeof raw.longPressSendRegenerate === 'boolean') {
    apply('longPressSendRegenerate', raw.longPressSendRegenerate);
  }
  if (typeof raw.autoOptionsInReply === 'boolean') apply('autoOptions', raw.autoOptionsInReply);
  if (isRecord(raw.imageGeneration) && typeof raw.imageGeneration.enabled === 'boolean') {
    apply('sceneImages', raw.imageGeneration.enabled);
  }
  // DSH `storyGenerationMode` (host / plugin-direct / plugin-tool-call) has no lossless
  // equivalent here, so it is intentionally left unmapped.
}

function applyCompatObject(
  target: DshTavernCompatConfig,
  rawCompat: Record<string, unknown>,
  mode: 'merge' | 'replace',
  acc: ImportAccumulator,
  localPrompts: Record<string, unknown> | undefined,
): void {
  if (isRecord(rawCompat.features)) {
    for (const definition of DSH_FEATURE_DEFINITIONS) {
      if (!own(rawCompat.features, definition.id)) continue;
      if (applyFeatureValue(target, definition.id, rawCompat.features[definition.id])) {
        acc.appliedFeatures.add(definition.id);
      }
    }
  }
  if (typeof rawCompat.enabled === 'boolean') target.enabled = rawCompat.enabled;

  const rawSets = Array.isArray(rawCompat.promptSets) ? rawCompat.promptSets : [];
  collectSetIgnored(rawSets, acc.noteIgnored);
  const incomingSets = normalizePromptSets(rawSets);
  if (rawSets.length > 0) {
    applyIncomingPromptSets(target, incomingSets, mode);
    acc.promptSets += incomingSets.length;
  }
  if (typeof rawCompat.activePromptSetId === 'string') {
    const wanted = rawCompat.activePromptSetId.trim();
    if (target.promptSets.some((set) => set.id === wanted)) target.activePromptSetId = wanted;
  }
  ensureActiveSetId(target);
  const activeSet = getActivePromptSet(target);

  // local prompts are the least specific source; JSON overrides win afterwards.
  if (localPrompts) {
    writePromptEntries(promptEntriesFrom(localPrompts), activeSet.prompts, acc.writtenIds, acc.noteIgnored);
  }
  reapplyIncomingActiveSet(activeSet, incomingSets, acc);
  for (const source of [rawCompat.prompts, rawCompat.systemPrompts, rawCompat.promptOverrides]) {
    if (source === undefined) continue;
    writePromptEntries(promptEntriesFrom(source), activeSet.prompts, acc.writtenIds, acc.noteIgnored);
  }

  if (Array.isArray(rawCompat.guides)) {
    const guides = normalizeGuideList(rawCompat.guides);
    if (mode === 'replace') target.guides = guides;
    else for (const guide of guides) mergeGuide(target, guide);
    acc.guides += guides.length;
  }
  if (Array.isArray(rawCompat.writingSkills)) {
    const skills = normalizeSkillList(rawCompat.writingSkills);
    if (mode === 'replace') target.writingSkills = skills;
    else for (const skill of skills) mergeSkill(target, skill);
    acc.writingSkills += skills.length;
  }
  if (typeof rawCompat.styleReferenceSample === 'string') {
    target.styleReferenceSample = rawCompat.styleReferenceSample.slice(0, MAX_STYLE_SAMPLE_CHARS);
  }
  if (typeof rawCompat.importedFrom === 'string') target.importedFrom = rawCompat.importedFrom;
  if (typeof rawCompat.updatedAt === 'string') target.updatedAt = rawCompat.updatedAt;
}

function applyDshObject(
  target: DshTavernCompatConfig,
  raw: Record<string, unknown>,
  mode: 'merge' | 'replace',
  acc: ImportAccumulator,
  localPrompts: Record<string, unknown> | undefined,
): void {
  // Settings mapped from DSH fields first; an explicit `features` object is more
  // specific and therefore applied afterwards.
  applyDshSettingsMappings(target, raw, acc.appliedFeatures);
  if (isRecord(raw.features)) {
    for (const definition of DSH_FEATURE_DEFINITIONS) {
      if (!own(raw.features, definition.id)) continue;
      if (applyFeatureValue(target, definition.id, raw.features[definition.id])) {
        acc.appliedFeatures.add(definition.id);
      }
    }
  }

  const setsInput = readPromptSetsInput(raw.promptSets);
  collectSetIgnored(setsInput.rawSets, acc.noteIgnored);
  if (setsInput.sets.length > 0) {
    applyIncomingPromptSets(target, setsInput.sets, mode);
    acc.promptSets += setsInput.sets.length;
  }
  const wantedActive =
    typeof raw.activePromptSetId === 'string' && raw.activePromptSetId.trim()
      ? raw.activePromptSetId.trim()
      : setsInput.activeId;
  if (wantedActive && target.promptSets.some((set) => set.id === wantedActive)) {
    target.activePromptSetId = wantedActive;
  }
  ensureActiveSetId(target);
  const activeSet = getActivePromptSet(target);

  // local prompts are the least specific source; JSON sources are applied in
  // increasing specificity: prompts map -> systemPrompts -> promptOverrides.
  if (localPrompts) {
    writePromptEntries(promptEntriesFrom(localPrompts), activeSet.prompts, acc.writtenIds, acc.noteIgnored);
  }
  reapplyIncomingActiveSet(activeSet, setsInput.sets, acc);
  if (!looksLikeDshSettings(raw) && !looksLikeFeatureCenterJson(raw)) {
    // Plain `{ promptId: text }` mapping (form 3).
    writePromptEntries(promptEntriesFrom(raw), activeSet.prompts, acc.writtenIds, acc.noteIgnored);
  } else {
    for (const source of [raw.prompts, raw.systemPrompts, raw.promptOverrides]) {
      if (source === undefined) continue;
      writePromptEntries(promptEntriesFrom(source), activeSet.prompts, acc.writtenIds, acc.noteIgnored);
    }
  }

  if (Array.isArray(raw.guides)) {
    const guides = normalizeGuideList(raw.guides);
    if (mode === 'replace') target.guides = guides;
    else for (const guide of guides) mergeGuide(target, guide);
    acc.guides += guides.length;
  }
  if (Array.isArray(raw.writingSkills)) {
    const skills = normalizeSkillList(raw.writingSkills);
    if (mode === 'replace') target.writingSkills = skills;
    else for (const skill of skills) mergeSkill(target, skill);
    acc.writingSkills += skills.length;
  }
  if (typeof raw.styleReferenceSample === 'string') {
    target.styleReferenceSample = raw.styleReferenceSample.slice(0, MAX_STYLE_SAMPLE_CHARS);
  }
}

function looksLikeDshSettings(raw: Record<string, unknown>): boolean {
  return [
    'prompts',
    'promptOverrides',
    'systemPrompts',
    'promptSets',
    'backgroundTasks',
    'candidateDismissMode',
    'candidateAutoGenerate',
    'systemAppendEnabled',
    'statusBarMode',
    'writerCommitMode',
    'autoOptionsInReply',
    'imageGeneration',
    'longPressSendRegenerate',
    'storyGenerationMode',
  ].some((key) => own(raw, key));
}

function looksLikeFeatureCenterJson(raw: Record<string, unknown>): boolean {
  return ['features', 'guides', 'writingSkills', 'styleReferenceSample', 'activePromptSetId', 'enabled'].some(
    (key) => own(raw, key),
  );
}

/**
 * Imports DSH Tavern settings / prompt exports, a TavernInAGY compat bundle, a plain
 * prompt map, or a mixed feature-center payload.
 *
 * - `localPrompts` (promptId -> text read from a local DSH install) is applied first;
 *   values from `json` override it.
 * - `mode: 'merge'` (default) merges into `current`; `'replace'` starts from defaults.
 * - Unknown prompt ids are reported in `result.ignored`; unknown other keys are ignored.
 */
export function parseDshCompatImport(input: {
  json?: string;
  localPrompts?: Record<string, string>;
  current?: DshTavernCompatConfig;
  mode?: 'merge' | 'replace';
}): { compat: DshTavernCompatConfig; result: DshImportResult } {
  const mode: 'merge' | 'replace' = input?.mode === 'replace' ? 'replace' : 'merge';
  const localPrompts: Record<string, unknown> | undefined = isRecord(input?.localPrompts)
    ? input.localPrompts
    : undefined;
  const localUsed = Boolean(localPrompts && Object.keys(localPrompts).length > 0);

  let parsed: Record<string, unknown> | null = null;
  const jsonText = typeof input?.json === 'string' ? input.json.trim() : '';
  if (jsonText) {
    let value: unknown;
    try {
      value = JSON.parse(jsonText);
    } catch {
      throw new Error('DSH 配置导入内容不是有效的 JSON');
    }
    if (!isRecord(value)) throw new Error('DSH 配置导入内容必须是 JSON 对象');
    parsed = value;
  }

  const base = mode === 'replace' ? normalizeDshTavernCompat(undefined) : normalizeDshTavernCompat(input?.current);
  const target = normalizeDshTavernCompat(base);

  const ignored: string[] = [];
  const ignoredSeen = new Set<string>();
  const noteIgnored = (id: string): void => {
    if (!id || ignoredSeen.has(id)) return;
    ignoredSeen.add(id);
    ignored.push(id);
  };
  const acc: ImportAccumulator = {
    writtenIds: new Set<string>(),
    appliedFeatures: new Set<string>(),
    promptSets: 0,
    guides: 0,
    writingSkills: 0,
    noteIgnored,
  };

  let jsonSource: string | null = null;

  if (parsed) {
    const oursBundle = parsed.format === 'tavern-in-agy-dsh-compat' && isRecord(parsed.compat);
    let effective = parsed;
    if (oursBundle) {
      jsonSource = 'tavern-in-agy-dsh-compat';
    } else if (parsed.spec === 'dsh-tavern.bundle' && isRecord(parsed.systemPrompts)) {
      effective = parsed.systemPrompts;
      jsonSource = 'dsh-tavern.bundle';
    } else if (parsed.spec === 'dsh-tavern.system-prompts') {
      jsonSource = 'dsh-tavern.system-prompts';
    } else if (looksLikeDshSettings(parsed)) {
      jsonSource = 'dsh-tavern-settings';
    } else if (looksLikeFeatureCenterJson(parsed)) {
      jsonSource = 'feature-center-json';
    } else {
      jsonSource = 'prompts';
    }

    if (oursBundle) {
      applyCompatObject(target, parsed.compat as Record<string, unknown>, mode, acc, localPrompts);
    } else {
      applyDshObject(target, effective, mode, acc, localPrompts);
    }
  } else if (localPrompts) {
    writePromptEntries(
      promptEntriesFrom(localPrompts),
      getActivePromptSet(target).prompts,
      acc.writtenIds,
      noteIgnored,
    );
  }

  const source = jsonSource
    ? localUsed
      ? `${jsonSource}+local-prompts`
      : jsonSource
    : localUsed
      ? 'local-prompts'
      : 'none';

  const compat = normalizeDshTavernCompat(target);
  const result: DshImportResult = {
    prompts: acc.writtenIds.size,
    guides: acc.guides,
    writingSkills: acc.writingSkills,
    settings: acc.appliedFeatures.size,
    promptSets: acc.promptSets,
    ignored,
    source,
  };
  return { compat, result };
}

/** Serializes the compat configuration as a portable bundle JSON string. */
export function exportDshCompatBundle(compat: DshTavernCompatConfig): string {
  return JSON.stringify(
    {
      format: 'tavern-in-agy-dsh-compat',
      version: 1,
      exportedAt: new Date().toISOString(),
      compat: normalizeDshTavernCompat(compat),
    },
    null,
    2,
  );
}
