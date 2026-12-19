import { extractMemorySummary } from './memory-engine.js';
import type { StoryTurn } from './types.js';

export interface StChatImportOptions {
  /** Opening greetings of the target card (`[firstMessage, ...alternateGreetings]`) for #0 deduplication */
  greetings?: string[];
  /** Name to use only when neither a message nor the file header specifies one. */
  fallbackUserName?: string;
  /** Hard UTF-8 byte cap for raw JSONL input (default: 20 MiB) */
  maxBytes?: number;
}

export interface ImportedStChatResult {
  turns: StoryTurn[];
  greetingIndex?: number;
  skippedSystemCount: number;
  skippedInvalidLines: number;
  statDataTurnCount: number;
  characterName?: string;
  userName?: string;
}

interface RawStMessage {
  name?: unknown;
  is_user?: unknown;
  is_system?: unknown;
  send_date?: unknown;
  mes?: unknown;
  swipe_id?: unknown;
  swipes?: unknown;
  variables?: unknown;
  options?: unknown;
  extra?: unknown;
  chat_metadata?: unknown;
  user_name?: unknown;
  character_name?: unknown;
  create_date?: unknown;
}

function readUserName(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : '';
  return name || undefined;
}

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainObject(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainObject(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_KEYS.has(k)) continue;
      out[k] = sanitizePlainObject(v);
    }
    return out;
  }
  return value;
}

function normalizeGreetingText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

function greetingsMatch(a: string, b: string): boolean {
  const na = normalizeGreetingText(a);
  const nb = normalizeGreetingText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Tolerate minor macro / variable substitutions near the tail while requiring strong prefix match
  const prefixLen = Math.min(80, Math.min(na.length, nb.length));
  return prefixLen >= 24 && na.slice(0, prefixLen) === nb.slice(0, prefixLen);
}

function resolveOpeningGreetingIndex(
  msg: RawStMessage,
  greetings?: string[],
): number | undefined {
  if (!greetings || greetings.length === 0) return undefined;
  const mes = typeof msg.mes === 'string' ? msg.mes : '';
  const swipeId = typeof msg.swipe_id === 'number' && Number.isInteger(msg.swipe_id) ? msg.swipe_id : undefined;

  if (swipeId !== undefined && swipeId >= 0 && swipeId < greetings.length) {
    if (greetingsMatch(mes, greetings[swipeId])) {
      return swipeId;
    }
  }
  for (let i = 0; i < greetings.length; i += 1) {
    if (greetingsMatch(mes, greetings[i])) {
      return i;
    }
  }
  return undefined;
}

function extractStatData(msg: RawStMessage): Record<string, unknown> | undefined {
  const swipeId = typeof msg.swipe_id === 'number' && Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
  let candidate: unknown;

  if (Array.isArray(msg.variables)) {
    const slot = msg.variables[swipeId] ?? msg.variables[0];
    if (slot && typeof slot === 'object' && !Array.isArray(slot)) {
      candidate = (slot as Record<string, unknown>).stat_data;
    }
  } else if (msg.extra && typeof msg.extra === 'object' && !Array.isArray(msg.extra)) {
    const extraVars = (msg.extra as Record<string, unknown>).variables;
    if (extraVars && typeof extraVars === 'object' && !Array.isArray(extraVars)) {
      candidate = (extraVars as Record<string, unknown>).stat_data;
    }
  }

  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const clean = sanitizePlainObject(candidate) as Record<string, unknown>;
    if (Object.keys(clean).length > 0) {
      return clean;
    }
  }
  return undefined;
}

function normalizeImportedOptions(raw: unknown): Array<{ label: string; category: string; text: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ label: string; category: string; text: string }> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) out.push({ label: `选项 ${out.length + 1}`, category: '行动', text });
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const category = String(obj.category ?? obj.type ?? '行动').trim() || '行动';
    const text = String(obj.text ?? obj.message ?? obj.action ?? obj.label ?? '').trim();
    if (!text) continue;
    const label = String(obj.label ?? category).trim() || category;
    out.push({ label, category, text });
  }
  return out;
}

function extractReasoning(msg: RawStMessage): string | undefined {
  if (!msg.extra || typeof msg.extra !== 'object' || Array.isArray(msg.extra)) {
    return undefined;
  }
  const reasoning = (msg.extra as Record<string, unknown>).reasoning;
  if (typeof reasoning === 'string' && reasoning.trim()) {
    return reasoning;
  }
  return undefined;
}

function parseIsoTimestamp(raw: unknown, fallbackMs: number): string {
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  return new Date(fallbackMs).toISOString();
}

function isMetadataHeaderLine(obj: RawStMessage): boolean {
  if (typeof obj.mes === 'string') return false;
  return (
    'chat_metadata' in obj ||
    'user_name' in obj ||
    'character_name' in obj ||
    'create_date' in obj
  );
}

/**
 * Parses a SillyTavern `.jsonl` chat export into TavernInAGY `StoryTurn[]`,
 * deduplicating the opening greeting (#0) when it matches the active card's greetings
 * and preserving per-floor MVU `stat_data` snapshots and native reasoning blocks.
 */
export function parseSillyTavernChatJsonl(
  rawText: string,
  options: StChatImportOptions = {},
): ImportedStChatResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!rawText || !rawText.trim()) {
    throw new Error('Chat history file is empty.');
  }
  const byteLength = Buffer.byteLength(rawText, 'utf8');
  if (byteLength > maxBytes) {
    throw new Error(`Chat history file exceeds size limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }

  const rawLines = rawText.split(/\r?\n/);
  const parsedObjects: RawStMessage[] = [];
  let skippedInvalidLines = 0;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedObjects.push(obj as RawStMessage);
      } else {
        skippedInvalidLines += 1;
      }
    } catch {
      skippedInvalidLines += 1;
    }
  }

  if (parsedObjects.length === 0) {
    throw new Error('No valid JSONL records found. Please select a SillyTavern .jsonl chat export.');
  }

  let cursor = 0;
  let characterName: string | undefined;
  let userName: string | undefined;

  if (isMetadataHeaderLine(parsedObjects[0])) {
    const meta = parsedObjects[0];
    if (typeof meta.character_name === 'string' && meta.character_name && meta.character_name !== 'unused') {
      characterName = meta.character_name;
    }
    const headerName = readUserName(meta.user_name);
    userName = headerName === 'unused' ? undefined : headerName;
    cursor = 1;
  }

  const messages: RawStMessage[] = [];
  let skippedSystemCount = 0;
  for (let i = cursor; i < parsedObjects.length; i += 1) {
    const item = parsedObjects[i];
    if (typeof item.mes !== 'string') {
      skippedInvalidLines += 1;
      continue;
    }
    if (item.is_system === true) {
      skippedSystemCount += 1;
      continue;
    }
    messages.push(item);
  }

  if (messages.length === 0) {
    throw new Error('No chat messages found in this SillyTavern JSONL file.');
  }

  let greetingIndex: number | undefined;
  let msgStart = 0;
  if (messages[0].is_user !== true) {
    const matchedGreeting = resolveOpeningGreetingIndex(messages[0], options.greetings);
    if (matchedGreeting !== undefined) {
      greetingIndex = matchedGreeting;
      msgStart = 1;
    }
  }

  const turns: StoryTurn[] = [];
  let statDataTurnCount = 0;
  let turnIndex = 1;
  const fallbackBaseMs = Date.now();
  let pendingUserParts: string[] = [];
  let pendingUserDate: unknown;
  let pendingUserName: string | undefined;
  const defaultUserName = userName ?? readUserName(options.fallbackUserName);

  const commitTurn = (userMessage: string | undefined, aiMsg: RawStMessage | null) => {
    // SillyTavern stores alternate assistant replies in `swipes` (oldest first) with the
    // active index in `swipe_id`; `mes` mirrors the selected swipe.
    const rawSwipes =
      aiMsg && Array.isArray(aiMsg.swipes)
        ? aiMsg.swipes.filter((item): item is string => typeof item === 'string')
        : [];
    const hasSwipeVersions = rawSwipes.length > 1;
    const requestedSwipeId =
      aiMsg && typeof aiMsg.swipe_id === 'number' && Number.isInteger(aiMsg.swipe_id)
        ? aiMsg.swipe_id
        : 0;
    const selectedSwipeId = hasSwipeVersions
      ? requestedSwipeId >= 0 && requestedSwipeId < rawSwipes.length
        ? requestedSwipeId
        : 0
      : undefined;
    const rawNarrative =
      hasSwipeVersions && selectedSwipeId !== undefined
        ? rawSwipes[selectedSwipeId]
        : aiMsg && typeof aiMsg.mes === 'string'
          ? aiMsg.mes
          : '';
    const extractedMem = extractMemorySummary(rawNarrative);
    const persistedNarrative =
      extractedMem.matchedTag === 'memory_summary' ? extractedMem.strippedText : rawNarrative;
    const createdAt = parseIsoTimestamp(
      aiMsg?.send_date ?? pendingUserDate,
      fallbackBaseMs + turnIndex,
    );
    const ts = new Date(createdAt).getTime();

    const turn: StoryTurn = {
      turnId: `turn-${ts}-${turnIndex}`,
      index: turnIndex,
      ...(userMessage !== undefined ? { userMessage } : {}),
      ...(pendingUserName ? { userName: pendingUserName } : {}),
      ...(aiMsg === null ? { userOnly: true } : {}),
      narrative: persistedNarrative,
      createdAt,
    };

    if (extractedMem.summary) {
      turn.memorySummary = extractedMem.summary;
    }
    if (aiMsg) {
      const thought = extractReasoning(aiMsg);
      if (thought) {
        turn.thought = thought;
      }
      const statData = extractStatData(aiMsg);
      if (statData) {
        turn.statData = statData;
        statDataTurnCount += 1;
      }
      const importedOptions = normalizeImportedOptions(
        aiMsg.options ?? (aiMsg.extra && typeof aiMsg.extra === 'object'
          ? (aiMsg.extra as Record<string, unknown>).options
          : undefined),
      );
      if (importedOptions.length > 0) turn.options = importedOptions;
      if (hasSwipeVersions && selectedSwipeId !== undefined) {
        turn.swipes = rawSwipes;
        turn.swipeId = selectedSwipeId;
        if (importedOptions.length > 0) {
          // ST options are message-level; align them to the selected swipe and leave
          // unknown alternates as null until they are generated or imported again.
          turn.swipeOptions = rawSwipes.map((_, index) =>
            index === selectedSwipeId ? importedOptions : null,
          );
        }
      }
    }

    turns.push(turn);
    turnIndex += 1;
  };

  const flushTurn = (aiMsg: RawStMessage | null) => {
    commitTurn(pendingUserParts.length > 0 ? pendingUserParts.join('\n\n') : undefined, aiMsg);
    pendingUserParts = [];
    pendingUserDate = undefined;
    pendingUserName = undefined;
  };

  for (let i = msgStart; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.is_user === true) {
      const name = readUserName(msg.name) ?? defaultUserName;
      if (pendingUserParts.length > 0 && pendingUserName !== name) flushTurn(null);
      pendingUserName = name;
      pendingUserParts.push(typeof msg.mes === 'string' ? msg.mes : '');
      if (pendingUserDate === undefined) {
        pendingUserDate = msg.send_date;
      }
    } else {
      flushTurn(msg);
    }
  }

  if (pendingUserParts.length > 0) flushTurn(null);

  return {
    turns,
    greetingIndex,
    skippedSystemCount,
    skippedInvalidLines,
    statDataTurnCount,
    characterName,
    userName,
  };
}
