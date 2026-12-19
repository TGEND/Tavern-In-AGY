import type { TavernConfig, StoryTurn } from '../core/types.js';
import type { TavernStorage } from '../core/storage.js';
import { StoryLogStore, resolveStoryKey, storyTurnText } from '../core/story-log.js';
import {
  SceneImageError,
  SceneImageStore,
  generateWithComfyUi,
  resolveSceneImageConfig,
  sceneImageDataUrl,
  type SceneImageConfig,
  type SceneImageFetch,
  type SceneImageRecord,
} from '../core/scene-image.js';

/**
 * MCP action handlers for scene / CG image generation.
 *
 * Registration (Lead):
 *   story_app_generate_scene_image -> generateSceneImage(storage, params)
 *   story_app_list_scene_images    -> listSceneImages(storage, params)
 *   story_app_get_scene_image      -> getSceneImage(storage, params)
 *   story_app_delete_scene_image   -> deleteSceneImage(storage, params)
 *
 * Every handler returns a plain JSON-serializable object and never throws for expected failures:
 *   success -> payload (`{ image, dataUrl }`, `{ images }`, `{ ok: true }`)
 *   failure -> `{ error: string }` with a readable Chinese message (or English detail from fetch/OS).
 * Wrap into MCP as: on `'error' in result` return `{ isError: true, content: [...], structuredContent: result }`,
 * otherwise return `{ content: [{ type: 'text', text: 'ok' }], structuredContent: result }`.
 */

export const SCENE_IMAGE_ACTION_NAMES = {
  generate: 'story_app_generate_scene_image',
  list: 'story_app_list_scene_images',
  get: 'story_app_get_scene_image',
  delete: 'story_app_delete_scene_image',
} as const;

export const SCENE_IMAGE_TURN_PROMPT_MAX_CHARS = 1200;

export interface SceneImageActionError {
  error: string;
}

export interface SceneImageActionDeps {
  /** Injectable fetch forwarded to generateWithComfyUi (tests / custom transports). */
  fetch?: SceneImageFetch;
  /** Injectable sleep forwarded to generateWithComfyUi (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export interface GenerateSceneImageParams {
  turnId?: string;
  prompt?: string;
  negativePrompt?: string;
  seed?: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
}

export interface ListSceneImagesParams {
  turnId?: string;
  limit?: number;
}

export interface GetSceneImageParams {
  id?: string;
}

export interface DeleteSceneImageParams {
  id?: string;
}

export interface GenerateSceneImageSuccess {
  image: SceneImageRecord;
  dataUrl: string;
}

export interface GetSceneImageSuccess {
  image: SceneImageRecord;
  dataUrl: string;
}

export interface ListSceneImagesSuccess {
  images: SceneImageRecord[];
}

export interface DeleteSceneImageSuccess {
  ok: boolean;
  /** Whether a record/file actually existed (absent ids are ignored). */
  deleted?: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asFiniteNumberParam(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function activeStoryKeyForConfig(config: TavernConfig): string {
  const cardId = config.activeCardId || 'default';
  const slotId = config.activeChatSlots?.[cardId] || 'default';
  return resolveStoryKey(cardId, slotId);
}

/**
 * Derives an image prompt from a story turn:
 *   1. `turn.scenePrompt` (optional field some story producers may attach) when non-empty
 *   2. the turn narrative (memory-summary tags stripped), truncated to 1200 chars
 *   3. fallback: `turn.userMessage`, truncated to 1200 chars
 */
export function deriveScenePromptFromTurn(turn: StoryTurn | Record<string, unknown>): string {
  const record = (turn && typeof turn === 'object' ? turn : {}) as Record<string, unknown>;
  const scenePrompt = typeof record.scenePrompt === 'string' ? record.scenePrompt.trim() : '';
  if (scenePrompt) return scenePrompt.slice(0, SCENE_IMAGE_TURN_PROMPT_MAX_CHARS);

  const narrativeRaw = typeof record.narrative === 'string' ? record.narrative : '';
  const narrative = narrativeRaw ? storyTurnText(narrativeRaw).narrative.trim() : '';
  if (narrative) return narrative.slice(0, SCENE_IMAGE_TURN_PROMPT_MAX_CHARS);

  const userMessage = typeof record.userMessage === 'string' ? record.userMessage.trim() : '';
  if (userMessage) return userMessage.slice(0, SCENE_IMAGE_TURN_PROMPT_MAX_CHARS);

  return '';
}

interface ResolvedGenerationPrompt {
  prompt?: string;
  turnId?: string;
  error?: string;
}

function resolveGenerationPrompt(
  storage: TavernStorage,
  config: TavernConfig,
  params: GenerateSceneImageParams,
): ResolvedGenerationPrompt {
  const explicitPrompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
  const explicitTurnId = asTrimmedString(params.turnId);

  let turns: StoryTurn[] = [];
  try {
    const storyLog = new StoryLogStore(storage.rootDir);
    turns = storyLog.readTurns(activeStoryKeyForConfig(config));
  } catch {
    turns = [];
  }

  if (explicitPrompt) {
    let turnId = explicitTurnId;
    if (!turnId) {
      // Best-effort association: attach the newest usable turn so gallery filtering works.
      const latest = [...turns].reverse().find((turn) => deriveScenePromptFromTurn(turn).length > 0);
      turnId = latest?.turnId;
    }
    return { prompt: explicitPrompt, turnId };
  }

  let turn: StoryTurn | undefined;
  if (explicitTurnId) {
    turn = turns.find((item) => item.turnId === explicitTurnId);
  } else {
    turn =
      [...turns].reverse().find((item) => deriveScenePromptFromTurn(item).length > 0) ??
      turns[turns.length - 1];
  }
  if (!turn) {
    return {
      error: explicitTurnId
        ? `找不到指定的剧情回合（turnId=${explicitTurnId}），且未提供提示词；请填写提示词或检查回合 id`
        : '当前剧情还没有可用的回合文本，请先推进剧情或直接填写提示词',
    };
  }
  const derived = deriveScenePromptFromTurn(turn);
  if (!derived) {
    return {
      error: `回合 ${turn.turnId ?? ''} 没有可用的场景/叙述文本，请直接填写提示词`.trim(),
    };
  }
  return { prompt: derived, turnId: explicitTurnId ?? turn.turnId };
}

/**
 * Generates a scene image, stores it in the gallery, and returns record metadata + data URL.
 *
 * - When `params.prompt` is empty, the prompt is derived from `params.turnId` or the latest story turn.
 * - `params.negativePrompt` omitted -> imageGeneration.styleNegative (if set), else the workflow's
 *   original negative prompt is preserved. Pass '' to explicitly clear the negative prompt.
 * - `imageGeneration.enabled === false` blocks new generations with a readable error.
 */
export async function generateSceneImage(
  storage: TavernStorage,
  params: GenerateSceneImageParams = {},
  deps: SceneImageActionDeps = {},
): Promise<GenerateSceneImageSuccess | SceneImageActionError> {
  try {
    const args: GenerateSceneImageParams = params && typeof params === 'object' ? params : {};
    const config = storage.getConfig();
    const imageConfig: SceneImageConfig = resolveSceneImageConfig(config.imageGeneration);
    if (!imageConfig.enabled) {
      return { error: '场景/CG 生图已关闭（imageGeneration.enabled=false），请在设置中开启后再生成' };
    }

    const resolved = resolveGenerationPrompt(storage, config, args);
    if (resolved.error) return { error: resolved.error };
    if (!resolved.prompt) return { error: '没有可用的场景提示词，请填写提示词后重试' };

    const negativePrompt =
      typeof args.negativePrompt === 'string'
        ? args.negativePrompt
        : imageConfig.styleNegative || undefined;

    const result = await generateWithComfyUi(
      imageConfig,
      {
        prompt: resolved.prompt,
        negativePrompt,
        seed: asFiniteNumberParam(args.seed),
        width: asFiniteNumberParam(args.width),
        height: asFiniteNumberParam(args.height),
        steps: asFiniteNumberParam(args.steps),
        cfg: asFiniteNumberParam(args.cfg),
      },
      { fetch: deps.fetch, sleep: deps.sleep },
    );

    const store = new SceneImageStore(storage.rootDir);
    const record = store.save({
      bytes: result.bytes,
      prompt: result.prompt,
      negativePrompt: result.negativePrompt || undefined,
      turnId: resolved.turnId,
      mime: result.mime,
      width: result.width,
      height: result.height,
      workflow: imageConfig.workflowPath,
      seed: result.seed,
      promptId: result.promptId,
    });
    try {
      store.prune(imageConfig.maxImages);
    } catch {
      // A prune failure must not discard an image that was generated successfully.
    }
    return { image: record, dataUrl: sceneImageDataUrl(record, result.bytes) };
  } catch (err) {
    if (err instanceof SceneImageError) return { error: err.message };
    return { error: `生成场景图失败：${errorMessage(err)}` };
  }
}

/** Lists gallery records (newest first), optionally filtered by exact turnId and limited. */
export async function listSceneImages(
  storage: TavernStorage,
  params: ListSceneImagesParams = {},
): Promise<ListSceneImagesSuccess | SceneImageActionError> {
  try {
    const store = new SceneImageStore(storage.rootDir);
    const turnId = asTrimmedString(params?.turnId);
    const limitRaw = asFiniteNumberParam(params?.limit);
    const limit = limitRaw !== undefined && limitRaw > 0 ? Math.floor(limitRaw) : undefined;
    return { images: store.list({ turnId, limit }) };
  } catch (err) {
    if (err instanceof SceneImageError) return { error: err.message };
    return { error: `读取场景图库失败：${errorMessage(err)}` };
  }
}

/** Returns one record + data URL, or a readable `{ error }` when missing/corrupt. */
export async function getSceneImage(
  storage: TavernStorage,
  params: GetSceneImageParams = {},
): Promise<GetSceneImageSuccess | SceneImageActionError> {
  try {
    const id = asTrimmedString(params?.id);
    if (!id) return { error: '缺少场景图 id' };
    const store = new SceneImageStore(storage.rootDir);
    const found = store.getImage(id);
    if (!found) return { error: `找不到场景图：${id}` };
    return { image: found.record, dataUrl: sceneImageDataUrl(found.record, found.bytes) };
  } catch (err) {
    if (err instanceof SceneImageError) return { error: err.message };
    return { error: `读取场景图失败：${errorMessage(err)}` };
  }
}

/** Deletes one gallery image (record + file). Nonexistent ids are ignored (ok: true, deleted: false). */
export async function deleteSceneImage(
  storage: TavernStorage,
  params: DeleteSceneImageParams = {},
): Promise<DeleteSceneImageSuccess | SceneImageActionError> {
  try {
    const id = asTrimmedString(params?.id);
    if (!id) return { error: '缺少场景图 id' };
    const store = new SceneImageStore(storage.rootDir);
    const deleted = store.delete(id);
    return { ok: true, deleted };
  } catch (err) {
    if (err instanceof SceneImageError) return { error: err.message };
    return { error: `删除场景图失败：${errorMessage(err)}` };
  }
}
