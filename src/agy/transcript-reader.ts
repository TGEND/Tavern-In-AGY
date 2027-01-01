import fs from 'node:fs';
import path from 'node:path';

export interface ParsedWaveOption {
  label: string;
  category: string;
  text: string;
}

const DEFAULT_TAIL_BYTES = 1024 * 1024; // 1 MiB
const EXTENDED_STAMP_TAIL_BYTES = 4 * 1024 * 1024; // 4 MiB

/**
 * Reads up to `maxBytes` from the tail of a UTF-8 JSONL file in O(1) time/memory.
 * When reading from a non-zero offset, drops the first partial line to avoid malformed JSON/UTF-8.
 */
function readTailLines(filePath: string, maxBytes = DEFAULT_TAIL_BYTES): { lines: string[]; truncated: boolean } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    if (size === 0) return { lines: [], truncated: false };
    const startOffset = Math.max(0, size - maxBytes);
    const readLen = size - startOffset;
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    const raw = buf.subarray(0, totalRead).toString('utf8');
    let lines = raw.split(/\r?\n/);
    const truncated = startOffset > 0;
    if (truncated && lines.length > 0) {
      // Drop potentially sliced first line when seeking mid-file
      lines = lines.slice(1);
    }
    return { lines: lines.filter(Boolean), truncated };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Defensively reads recent text snippets from an Antigravity transcript.jsonl file.
 * Never throws if the file is missing or its internal schema changes in future AGY versions.
 */
export function readRecentTranscriptTexts(
  transcriptPath: string | undefined,
  maxLines = 40,
): string[] {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }
  try {
    const { lines: tailLines } = readTailLines(transcriptPath, DEFAULT_TAIL_BYTES);
    const lines = tailLines.slice(-maxLines);
    const texts: string[] = [];

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const extracted = extractTextFromRecord(obj);
        if (extracted) texts.push(extracted);
      } catch {
        // Ignore malformed lines
      }
    }
    return texts;
  } catch {
    return [];
  }
}

export interface TranscriptChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * Role-tagged variant of readRecentTranscriptTexts, used by EJS `matchChatMessages()`.
 * Antigravity transcripts mark user turns as USER_INPUT/USER_EXPLICIT and model output as MODEL/MODEL_SDK.
 */
export function readRecentTranscriptMessages(
  transcriptPath: string | undefined,
  maxLines = 40,
): TranscriptChatMessage[] {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }
  try {
    const { lines: tailLines } = readTailLines(transcriptPath, DEFAULT_TAIL_BYTES);
    const lines = tailLines.slice(-maxLines);
    const messages: TranscriptChatMessage[] = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const content = extractTextFromRecord(obj);
        if (!content) continue;
        const type = typeof obj.type === 'string' ? obj.type : '';
        const source = typeof obj.source === 'string' ? obj.source : '';
        const role: TranscriptChatMessage['role'] =
          type === 'USER_INPUT' || source === 'USER_EXPLICIT'
            ? 'user'
            : source === 'SYSTEM' || source === 'SYSTEM_SDK' || type === 'SYSTEM_MESSAGE'
              ? 'system'
              : 'assistant';
        messages.push({ role, content });
      } catch {
        // Ignore malformed lines
      }
    }
    return messages;
  } catch {
    return [];
  }
}

function extractTextFromRecord(obj: Record<string, unknown>, depth = 0): string {
  if (depth > 4) return '';
  const candidates = ['text', 'content', 'userMessage', 'assistantMessage', 'response', 'message'];
  for (const key of candidates) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = extractTextFromRecord(val as Record<string, unknown>, depth + 1);
      if (nested) return nested;
    }
  }
  return '';
}

function findLastUserInputStampInLines(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]) as Record<string, unknown>;
      if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
        const step = obj.step_index !== undefined ? String(obj.step_index) : '';
        const ts = typeof obj.created_at === 'string' ? obj.created_at : '';
        if (step || ts) {
          return `${step}|${ts}`;
        }
      }
    } catch {
      // Ignore malformed lines
    }
  }
  return null;
}

/**
 * Reads a stable stamp (`step_index|created_at`) for the most recent USER_INPUT record
 * in an Antigravity transcript.jsonl file so PreInvocation can deduplicate all follow-up
 * LLM calls within the same user turn (e.g. after invoke_subagent or manage_subagents).
 */
export function readLastUserInputStamp(transcriptPath: string | undefined): string | null {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return null;
  }
  try {
    const first = readTailLines(transcriptPath, DEFAULT_TAIL_BYTES);
    const stamp = findLastUserInputStampInLines(first.lines);
    if (stamp || !first.truncated) {
      return stamp;
    }
    const extended = readTailLines(transcriptPath, EXTENDED_STAMP_TAIL_BYTES);
    return findLastUserInputStampInLines(extended.lines);
  } catch {
    return null;
  }
}

/**
 * Extracts `<wave_options>...</wave_options>` style numbered action choices
 * from the most recent assistant message for clickable side-pane buttons.
 */
export function extractWaveOptions(texts: string[]): ParsedWaveOption[] {
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i];
    const match = t.match(/<(wave_options|行动选项)>([\s\S]*?)<\/\1>/i);
    if (!match) continue;

    const body = match[2].trim();
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const options: ParsedWaveOption[] = [];
    for (const line of lines) {
      // Matches patterns like: "1. **稳步推进**：行动文本" or "1. 稳步推进: 行动文本"
      const m = line.match(/^(\d+)[\.、]\s*\*?\*?([^：:*]+)\*?\*?[：:]\s*(.+)$/);
      if (m) {
        options.push({
          label: `${m[1]}. ${m[2].trim()}`,
          category: m[2].trim(),
          text: m[3].trim(),
        });
        continue;
      }
      // Plain numbered lines: "1. 行动文本" (no category prefix)
      const numbered = line.match(/^(\d+)[\.、]\s*(.+)$/);
      if (numbered) {
        const text = numbered[2].trim();
        if (text) options.push({ label: `选项 ${numbered[1]}`, category: '行动', text });
        continue;
      }
      // Bullet lines: "- 行动文本" / "* 行动文本" / "• 行动文本"
      const bullet = line.match(/^[-*•·]\s*(.+)$/);
      if (bullet) {
        const text = bullet[1].trim();
        if (text) options.push({ label: `选项 ${options.length + 1}`, category: '行动', text });
      }
    }
    if (options.length > 0) return options;
  }
  return [];
}

export interface LatestAssistantReply {
  content: string;
  thinking?: string;
}

function resolveFullTranscriptPath(transcriptPath: string): string {
  if (path.basename(transcriptPath) === 'transcript.jsonl') {
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return transcriptPath;
}

/**
 * Reads the most recent plain-text assistant reply (`PLANNER_RESPONSE` without tool calls)
 * from an Antigravity transcript file, preferring sibling `transcript_full.jsonl` when present
 * so long narrative turns are never truncated by `truncated_fields`.
 */
export function readLatestAssistantReplyFromTranscript(
  transcriptPath: string | undefined,
): LatestAssistantReply | null {
  if (!transcriptPath) return null;
  const targetPath = resolveFullTranscriptPath(transcriptPath);
  if (!fs.existsSync(targetPath)) return null;
  try {
    const { lines } = readTailLines(targetPath, EXTENDED_STAMP_TAIL_BYTES);
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]) as Record<string, unknown>;
      } catch {
        continue;
      }
      const isPlanner = obj.type === 'PLANNER_RESPONSE' || obj.source === 'MODEL';
      if (!isPlanner) continue;
      if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) continue;

      const rawContent =
        typeof obj.content === 'string'
          ? obj.content
          : typeof obj.response === 'string'
            ? obj.response
            : typeof obj.text === 'string'
              ? obj.text
              : '';
      const content = rawContent.trim();
      if (!content) continue;

      const thinking =
        typeof obj.thinking === 'string' && obj.thinking.trim().length > 0
          ? obj.thinking.trim()
          : undefined;
      return { content, thinking };
    }
    return null;
  } catch {
    return null;
  }
}
