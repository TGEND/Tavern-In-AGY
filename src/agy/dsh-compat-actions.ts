import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TavernConfig } from '../core/types.js';
import { DSH_PROMPT_DEFINITIONS } from '../core/dsh-feature-catalog.js';
import {
  normalizeDshTavernCompat,
  parseDshCompatImport,
  type DshImportResult,
  type DshTavernCompatConfig,
} from '../core/dsh-feature-center.js';
import type { TavernStorage } from '../core/storage.js';

export interface DshCompatImportInput {
  json?: string;
  fromLocal?: boolean;
  mode?: 'merge' | 'replace';
}

export interface DshCompatImportOutcome {
  compat: DshTavernCompatConfig;
  result: DshImportResult;
}

/** Candidate locations of the DSH Tavern prompt directory. */
export function localDshPromptDirectories(): string[] {
  const dirs: string[] = [];
  const env = process.env.DSH_TAVERN_PROMPTS_DIR;
  if (env && env.trim()) dirs.push(env.trim());
  dirs.push(path.join(os.homedir(), '.dsh', 'apps', 'dsh-tavern', 'tavern-plugin', 'prompts'));
  dirs.push(path.join(os.homedir(), '.dsh', 'tavern', 'tavern-plugin', 'prompts'));
  return [...new Set(dirs)];
}

/**
 * Read the installed DSH Tavern default prompts. Only known prompt ids from the shared
 * catalog are read; missing/empty files are skipped (system-append stays explicit empty).
 */
export function readLocalDshPrompts(): { dir: string | null; prompts: Record<string, string> } {
  for (const dir of localDshPromptDirectories()) {
    if (!fs.existsSync(dir)) continue;
    let isDirectory = false;
    try {
      isDirectory = fs.statSync(dir).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) continue;
    const prompts: Record<string, string> = {};
    for (const definition of DSH_PROMPT_DEFINITIONS) {
      const file = path.join(dir, `${definition.id}.md`);
      try {
        if (!fs.existsSync(file)) continue;
        const text = fs.readFileSync(file, 'utf8').trim();
        if (text.length === 0 && definition.id !== 'system-append') continue;
        prompts[definition.id] = text;
      } catch {
        // Skip unreadable prompt files.
      }
    }
    if (Object.keys(prompts).length > 0) return { dir, prompts };
  }
  return { dir: null, prompts: {} };
}

/**
 * Keeps the legacy top-level TavernConfig switches in sync with the DSH feature center.
 * This is what makes the Feature Center toggles effective in code paths that still read
 * the original config fields (auto options, scene images, status bar, writer commit mode).
 */
export function syncDshCompatToLegacyConfig(
  storage: TavernStorage,
  rawCompat: DshTavernCompatConfig,
): DshTavernCompatConfig {
  const compat = normalizeDshTavernCompat(rawCompat);
  const current: TavernConfig = storage.getConfig();
  const patch: Partial<TavernConfig> = { dshTavernCompat: compat };
  const features = compat.features;
  if (typeof features.autoOptions === 'boolean') {
    patch.autoOptionsInReply = features.autoOptions;
  }
  if (typeof features.sceneImages === 'boolean') {
    patch.imageGeneration = { ...(current.imageGeneration ?? {}), enabled: features.sceneImages };
  }
  if (
    features.statusBarMode === 'sidebar' ||
    features.statusBarMode === 'latest' ||
    features.statusBarMode === 'all' ||
    features.statusBarMode === 'off'
  ) {
    patch.statusBarMode = features.statusBarMode;
  }
  if (features.writerCommitMode === 'mcp_tool' || features.writerCommitMode === 'plain_text_stop_hook') {
    patch.writerCommitMode = features.writerCommitMode;
  }
  storage.saveConfig(patch);
  return compat;
}

/** Save a normalized feature-center document and sync legacy switches. */
export function saveDshCompatConfig(
  storage: TavernStorage,
  rawCompat: unknown,
): DshTavernCompatConfig {
  const compat = normalizeDshTavernCompat(rawCompat);
  return syncDshCompatToLegacyConfig(storage, compat);
}

/** Import prompts/settings from JSON and/or the local DSH Tavern installation. */
export function importDshCompatConfig(
  storage: TavernStorage,
  input: DshCompatImportInput,
): DshCompatImportOutcome {
  const current = normalizeDshTavernCompat(storage.getConfig().dshTavernCompat);
  let localPrompts: Record<string, string> | undefined;
  let localDir: string | null = null;
  if (input.fromLocal) {
    const local = readLocalDshPrompts();
    localDir = local.dir;
    localPrompts = local.prompts;
  }
  const { compat, result } = parseDshCompatImport({
    json: input.json,
    localPrompts,
    current,
    mode: input.mode === 'replace' ? 'replace' : 'merge',
  });
  const saved = syncDshCompatToLegacyConfig(storage, compat);
  const source = localDir ? `local:${localDir}` : result.source;
  return {
    compat: saved,
    result: {
      ...result,
      source,
      ignored: Array.from(new Set(result.ignored ?? [])),
    },
  };
}
