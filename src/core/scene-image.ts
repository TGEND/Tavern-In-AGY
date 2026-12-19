import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renameWithRetry } from './storage.js';

/**
 * Scene / CG image generation for TavernInAGY.
 *
 * Pipeline:
 *   imageGeneration config -> ComfyUI API-format workflow -> POST /prompt -> poll /history/{id}
 *   -> download /view image bytes -> local gallery (storage.rootDir/images + index.json).
 *
 * This module is intentionally self-contained: the MCP actions live in
 * `src/agy/scene-image-actions.ts` and the side-panel UI in `src/ui/SceneImagePanel.tsx`.
 */

export class SceneImageError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SceneImageError';
    this.code = code;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface SceneImageConfig {
  /** Master switch for generating new images (listing/reading/deleting stay available). Default true. */
  enabled: boolean;
  /** ComfyUI HTTP endpoint. Default `http://127.0.0.1:8188`. */
  endpoint: string;
  /**
   * Path to a ComfyUI API-format workflow JSON (or the DSH Tavern image plugin wrapper JSON whose
   * `prompt` field holds the API graph). Empty means not configured; falls back to env
   * `TAVERN_COMFY_WORKFLOW` when the config value is empty.
   */
  workflowPath: string;
  /** Overall generation timeout in milliseconds (submit + queue + download). Default 180000. */
  timeoutMs: number;
  /** Maximum number of images kept in the local gallery; oldest images are pruned. Default 60. */
  maxImages: number;
  /** Polling interval for /history/{promptId}. Default 1000ms. */
  pollIntervalMs: number;
  /** Optional negative prompt applied when a caller does not pass `negativePrompt` explicitly. Default ''. */
  styleNegative: string;
  /** Optional width override applied to EmptyLatentImage nodes (rounded to a multiple of 8). */
  defaultWidth?: number;
  /** Optional height override applied to EmptyLatentImage nodes (rounded to a multiple of 8). */
  defaultHeight?: number;
  /** Optional steps override applied when the sampler node exposes a `steps` field. */
  defaultSteps?: number;
  /** Optional cfg override applied when the sampler node exposes a `cfg` field. */
  defaultCfg?: number;
}

export const DEFAULT_SCENE_IMAGE_CONFIG: Readonly<SceneImageConfig> = Object.freeze({
  enabled: true,
  endpoint: 'http://127.0.0.1:8188',
  workflowPath: '',
  timeoutMs: 180000,
  maxImages: 60,
  pollIntervalMs: 1000,
  styleNegative: '',
});

function pickRaw(source: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function asStringValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asBooleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return fallback;
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on', 'enabled'].includes(text)) return true;
    if (['false', '0', 'no', 'off', 'disabled'].includes(text)) return false;
  }
  return fallback;
}

function asNumberValue(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Latent dimensions must be multiples of 8; clamp to a safe range. */
export function normalizeSceneImageDimension(value: number): number {
  const clamped = Math.min(8192, Math.max(64, Math.round(value)));
  return Math.max(64, Math.round(clamped / 8) * 8);
}

export function resolveSceneImageConfig(
  raw?: Record<string, unknown> | Partial<SceneImageConfig> | null,
): SceneImageConfig {
  const source = (raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw
    : {}) as unknown as Record<string, unknown>;

  const endpointRaw = asStringValue(pickRaw(source, ['endpoint', 'comfyEndpoint', 'comfyuiEndpoint']));
  let endpoint = (endpointRaw ?? DEFAULT_SCENE_IMAGE_CONFIG.endpoint).trim() || DEFAULT_SCENE_IMAGE_CONFIG.endpoint;
  while (endpoint.endsWith('/')) endpoint = endpoint.slice(0, -1);

  const configuredWorkflow = asStringValue(pickRaw(source, ['workflowPath', 'workflow_path', 'workflow']))?.trim() ?? '';
  const envWorkflow = (process.env.TAVERN_COMFY_WORKFLOW ?? '').trim();
  const workflowPath = configuredWorkflow || envWorkflow;

  const timeout = asNumberValue(pickRaw(source, ['timeoutMs', 'timeout_ms', 'timeout']));
  const maxImages = asNumberValue(pickRaw(source, ['maxImages', 'max_images']));
  const pollInterval = asNumberValue(pickRaw(source, ['pollIntervalMs', 'poll_interval_ms', 'pollInterval']));
  const styleNegative = asStringValue(
    pickRaw(source, ['styleNegative', 'style_negative', 'negativePrompt', 'negative_prompt', 'defaultNegativePrompt']),
  );
  const width = asNumberValue(pickRaw(source, ['defaultWidth', 'width']));
  const height = asNumberValue(pickRaw(source, ['defaultHeight', 'height']));
  const steps = asNumberValue(pickRaw(source, ['defaultSteps', 'steps']));
  const cfgScale = asNumberValue(pickRaw(source, ['defaultCfg', 'cfg']));

  const config: SceneImageConfig = {
    enabled: asBooleanValue(source.enabled, true),
    endpoint,
    workflowPath,
    timeoutMs: timeout !== undefined && timeout >= 10 ? Math.min(timeout, 3_600_000) : DEFAULT_SCENE_IMAGE_CONFIG.timeoutMs,
    maxImages:
      maxImages !== undefined && maxImages >= 1
        ? Math.min(Math.floor(maxImages), 10_000)
        : DEFAULT_SCENE_IMAGE_CONFIG.maxImages,
    pollIntervalMs:
      pollInterval !== undefined && pollInterval >= 0
        ? Math.min(pollInterval, 60_000)
        : DEFAULT_SCENE_IMAGE_CONFIG.pollIntervalMs,
    styleNegative: (styleNegative ?? '').trim(),
  };
  if (width !== undefined && width > 0) config.defaultWidth = normalizeSceneImageDimension(width);
  if (height !== undefined && height > 0) config.defaultHeight = normalizeSceneImageDimension(height);
  if (steps !== undefined && steps >= 1) config.defaultSteps = Math.min(10_000, Math.floor(steps));
  if (cfgScale !== undefined && cfgScale >= 0) config.defaultCfg = Math.min(100, cfgScale);
  return config;
}

// ---------------------------------------------------------------------------
// ComfyUI workflow parsing + patching
// ---------------------------------------------------------------------------

export type SceneImageWorkflowNode = {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: Record<string, unknown>;
  [key: string]: unknown;
};

export type SceneImageWorkflow = Record<string, SceneImageWorkflowNode>;

function looksLikeWorkflowNode(value: unknown): value is SceneImageWorkflowNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const node = value as Record<string, unknown>;
  return (
    typeof node.class_type === 'string' &&
    !!node.inputs &&
    typeof node.inputs === 'object' &&
    !Array.isArray(node.inputs)
  );
}

function isWorkflowNodeMap(value: unknown): value is SceneImageWorkflow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.values(value as Record<string, unknown>);
  return entries.length > 0 && entries.every(looksLikeWorkflowNode);
}

/**
 * Validates and unwraps a ComfyUI API-format workflow.
 * Accepts:
 *  - a raw API graph `{ "<nodeId>": { class_type, inputs } }`
 *  - a request/envelope object `{ prompt: { "<nodeId>": ... } }` (includes the DSH Tavern image plugin
 *    `.tavern-comfy-v1.json` wrapper, which stores the API graph in `prompt`)
 * Rejects ComfyUI front-end canvas JSON (`nodes` / `links`).
 */
export function parseComfyWorkflow(raw: unknown, sourceLabel?: string): SceneImageWorkflow {
  const label = sourceLabel ? `（${sourceLabel}）` : '';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SceneImageError('WORKFLOW_INVALID', `ComfyUI workflow 不是 API 格式${label}：顶层必须是 JSON 对象`);
  }
  const root = raw as Record<string, unknown>;
  if (isWorkflowNodeMap(root)) return root;
  if (isWorkflowNodeMap(root.prompt)) return root.prompt;
  if (Array.isArray(root.nodes)) {
    throw new SceneImageError(
      'WORKFLOW_INVALID',
      `ComfyUI workflow 不是 API 格式${label}：这是 ComfyUI 前端画布格式（nodes/links），请在 ComfyUI 中加载工作流后用 “Save (API Format)” 导出 API 格式 JSON（或把 DSH 酒馆生图插件的 .tavern-comfy-v1.json 作为 workflowPath）`,
    );
  }
  const entries = Object.entries(root);
  if (entries.length === 0) {
    throw new SceneImageError('WORKFLOW_INVALID', `ComfyUI workflow 不是 API 格式${label}：workflow 为空`);
  }
  for (const [key, value] of entries) {
    if (!looksLikeWorkflowNode(value)) {
      const promptHint =
        root.prompt !== undefined && !isWorkflowNodeMap(root.prompt)
          ? '；其中 prompt 字段也不是有效的节点映射'
          : '';
      throw new SceneImageError(
        'WORKFLOW_INVALID',
        `ComfyUI workflow 不是 API 格式${label}：节点 "${key}" 缺少 class_type/inputs${promptHint}`,
      );
    }
  }
  throw new SceneImageError('WORKFLOW_INVALID', `ComfyUI workflow 不是 API 格式${label}`);
}

/** Reads and validates a workflow file. Throws SceneImageError with a readable message. */
export function loadComfyWorkflow(workflowPath: string): SceneImageWorkflow {
  const target = (workflowPath ?? '').trim();
  if (!target) {
    throw new SceneImageError(
      'WORKFLOW_NOT_CONFIGURED',
      '未配置 ComfyUI workflow，请在设置中填写 workflowPath（或在环境变量 TAVERN_COMFY_WORKFLOW 中指定 API 格式 workflow 文件）',
    );
  }
  let text: string;
  try {
    if (!fs.existsSync(target)) {
      throw new SceneImageError('WORKFLOW_NOT_FOUND', `未找到 ComfyUI workflow 文件：${target}`);
    }
    text = fs.readFileSync(target, 'utf8');
  } catch (err) {
    if (err instanceof SceneImageError) throw err;
    throw new SceneImageError('WORKFLOW_READ_FAILED', `读取 ComfyUI workflow 失败：${target}（${errorMessage(err)}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new SceneImageError('WORKFLOW_INVALID', `ComfyUI workflow 不是有效的 JSON：${target}（${errorMessage(err)}）`);
  }
  return parseComfyWorkflow(parsed, target);
}

type WorkflowLink = [string, number];

function isWorkflowLink(value: unknown): value is WorkflowLink {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    (typeof value[0] === 'string' || typeof value[0] === 'number') &&
    typeof value[1] === 'number'
  );
}

function collectWorkflowLinks(value: unknown, out: WorkflowLink[]): void {
  if (isWorkflowLink(value)) {
    out.push([String(value[0]), value[1]]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectWorkflowLinks(item, out);
  }
}

const TEXT_FIELDS = ['text', 'text_g', 'text_l'] as const;

function nodeTextFields(node: SceneImageWorkflowNode | undefined): Array<(typeof TEXT_FIELDS)[number]> {
  const fields: Array<(typeof TEXT_FIELDS)[number]> = [];
  if (!node || !node.inputs) return fields;
  for (const field of TEXT_FIELDS) {
    if (typeof node.inputs[field] === 'string') fields.push(field);
  }
  return fields;
}

/** Primary text value of a prompt node (text -> text_g -> text_l). */
function getNodePrimaryText(node: SceneImageWorkflowNode | undefined): string {
  if (!node || !node.inputs) return '';
  for (const field of TEXT_FIELDS) {
    const value = node.inputs[field];
    if (typeof value === 'string') return value;
  }
  return '';
}

/** All text values concatenated (used only for negative-prompt hint detection). */
function getNodeSearchText(node: SceneImageWorkflowNode | undefined): string {
  if (!node || !node.inputs) return '';
  return TEXT_FIELDS.map((field) => (typeof node.inputs[field] === 'string' ? node.inputs[field] : '')).join('\n');
}

function setNodeText(node: SceneImageWorkflowNode, value: string): void {
  let wrote = false;
  for (const field of TEXT_FIELDS) {
    if (typeof node.inputs[field] === 'string') {
      node.inputs[field] = value;
      wrote = true;
    }
  }
  if (!wrote) node.inputs.text = value;
}

/** Node classes commonly used for prompt encoding; a node qualifies if it carries a text field. */
function promptPriority(node: SceneImageWorkflowNode | undefined): number {
  const classType = node?.class_type || '';
  if (classType === 'CLIPTextEncode') return 0;
  if (/CLIPTextEncode/i.test(classType)) return 1;
  if (/TextEncode/i.test(classType)) return 2;
  return 3;
}

/** BFS upstream from a link (e.g. KSampler.inputs.positive) collecting reachable text-carrying nodes. */
function tracePromptNodeIds(workflow: SceneImageWorkflow, startValue: unknown): string[] {
  const links: WorkflowLink[] = [];
  collectWorkflowLinks(startValue, links);
  const visited = new Set<string>();
  const queue: string[] = links.map(([id]) => id);
  const found: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = workflow[id];
    if (!node || !node.inputs) continue;
    if (nodeTextFields(node).length > 0) {
      found.push(id);
      continue;
    }
    const upstream: WorkflowLink[] = [];
    for (const value of Object.values(node.inputs)) collectWorkflowLinks(value, upstream);
    for (const [nextId] of upstream) {
      if (!visited.has(nextId)) queue.push(nextId);
    }
  }
  return found;
}

function pickBestPromptNode(workflow: SceneImageWorkflow, ids: string[]): string | undefined {
  if (ids.length === 0) return undefined;
  let best = ids[0];
  for (const id of ids.slice(1)) {
    if (promptPriority(workflow[id]) < promptPriority(workflow[best])) best = id;
  }
  return best;
}

interface ResolvedPromptNodes {
  positiveIds: string[];
  negativeIds: string[];
  samplerIds: string[];
}

const NEGATIVE_HINT_PATTERN =
  /(worst quality|low quality|lowres|low-res|bad anatomy|bad hands|extra digits|fewer digits|watermark|blurry|jpeg artifacts|negative prompt|negativ)/i;

/**
 * Resolves positive/negative prompt nodes.
 * 1. Follow KSampler.inputs.positive / negative links upstream (no fixed node ids).
 * 2. Fall back to text heuristics: the node whose text contains "worst quality"/"lowres"/... is negative,
 *    the other text node is positive.
 */
function resolveWorkflowPromptNodes(workflow: SceneImageWorkflow): ResolvedPromptNodes {
  const nodeIds = Object.keys(workflow);
  const allTextIds = nodeIds.filter((id) => nodeTextFields(workflow[id]).length > 0);
  const samplerIds = nodeIds.filter((id) => {
    const node = workflow[id];
    if (!node || !node.inputs) return false;
    if (/KSampler/i.test(node.class_type || '')) return true;
    return isWorkflowLink(node.inputs.positive) && isWorkflowLink(node.inputs.negative);
  });

  const positiveIds: string[] = [];
  const negativeIds: string[] = [];
  const addUnique = (arr: string[], id: string | undefined) => {
    if (id && !arr.includes(id)) arr.push(id);
  };

  for (const samplerId of samplerIds) {
    const sampler = workflow[samplerId];
    if (!sampler?.inputs) continue;
    const positive = pickBestPromptNode(workflow, tracePromptNodeIds(workflow, sampler.inputs.positive));
    const negative = pickBestPromptNode(workflow, tracePromptNodeIds(workflow, sampler.inputs.negative));
    addUnique(positiveIds, positive);
    if (negative && negative !== positive) addUnique(negativeIds, negative);
  }

  if (positiveIds.length === 0 && allTextIds.length > 0) {
    const negativeByHint = allTextIds.filter((id) => NEGATIVE_HINT_PATTERN.test(getNodeSearchText(workflow[id])));
    const candidates = allTextIds.filter((id) => !negativeIds.includes(id));
    const pool = candidates.length > 0 ? candidates : allTextIds;
    const posCandidate = pool.find((id) => !negativeByHint.includes(id)) ?? pool[0];
    addUnique(positiveIds, posCandidate);
    if (negativeIds.length === 0) {
      const negCandidate =
        negativeByHint.find((id) => id !== posCandidate) ?? allTextIds.find((id) => id !== posCandidate);
      addUnique(negativeIds, negCandidate);
    }
  }

  if (negativeIds.length === 0 && positiveIds.length > 0) {
    const negativeByHint = allTextIds.filter(
      (id) => !positiveIds.includes(id) && NEGATIVE_HINT_PATTERN.test(getNodeSearchText(workflow[id])),
    );
    if (negativeByHint.length > 0) addUnique(negativeIds, negativeByHint[0]);
  }

  return { positiveIds, negativeIds, samplerIds };
}

export interface SceneWorkflowPatchInput {
  /** Positive prompt; replaces the positive CLIPTextEncode text node(s). */
  prompt: string;
  /**
   * Negative prompt. `undefined` keeps the workflow's original negative text unchanged;
   * an explicit string (including '') replaces it.
   */
  negativePrompt?: string;
  /** Sampler seed (KSampler.inputs.seed / KSamplerAdvanced.inputs.noise_seed). */
  seed?: number;
  /** Optional width for EmptyLatentImage nodes (rounded to a multiple of 8). */
  width?: number;
  /** Optional height for EmptyLatentImage nodes (rounded to a multiple of 8). */
  height?: number;
  /** Optional steps override when the sampler node has a `steps` input. */
  steps?: number;
  /** Optional cfg override when the sampler node has a `cfg` input. */
  cfg?: number;
}

interface WorkflowPatchOutcome {
  workflow: SceneImageWorkflow;
  positiveNodeIds: string[];
  negativeNodeIds: string[];
  negativeText: string;
  width?: number;
  height?: number;
}

function cloneWorkflow(workflow: SceneImageWorkflow): SceneImageWorkflow {
  return JSON.parse(JSON.stringify(workflow)) as SceneImageWorkflow;
}

function isLatentSizeNode(node: SceneImageWorkflowNode): boolean {
  return /Empty.*Latent/i.test(node.class_type || '');
}

function applyWorkflowPatch(workflow: SceneImageWorkflow, patch: SceneWorkflowPatchInput): WorkflowPatchOutcome {
  const next = cloneWorkflow(workflow);
  const resolved = resolveWorkflowPromptNodes(next);

  if (resolved.samplerIds.length === 0) {
    throw new SceneImageError(
      'WORKFLOW_SAMPLER_NOT_FOUND',
      '找不到 KSampler 节点：workflow 需要至少一个 KSampler（或带 positive/negative 输入的采样器）才能写入 seed',
    );
  }
  if (resolved.positiveIds.length === 0) {
    throw new SceneImageError(
      'WORKFLOW_PROMPT_NODE_NOT_FOUND',
      '找不到正向提示词节点：workflow 中需要至少一个 CLIPTextEncode（最好连接到 KSampler.positive）',
    );
  }
  if (patch.negativePrompt !== undefined && patch.negativePrompt.length > 0 && resolved.negativeIds.length === 0) {
    throw new SceneImageError(
      'WORKFLOW_NEGATIVE_NODE_NOT_FOUND',
      '找不到负向提示词节点：workflow 中需要连接到 KSampler.negative 的 CLIPTextEncode（或文本含 worst quality/lowres 的节点）',
    );
  }

  for (const id of resolved.positiveIds) setNodeText(next[id], patch.prompt);
  if (patch.negativePrompt !== undefined) {
    for (const id of resolved.negativeIds) setNodeText(next[id], patch.negativePrompt);
  }

  for (const samplerId of resolved.samplerIds) {
    const inputs = next[samplerId].inputs;
    if (patch.seed !== undefined) {
      if ('seed' in inputs) inputs.seed = patch.seed;
      else if ('noise_seed' in inputs) inputs.noise_seed = patch.seed;
      else inputs.seed = patch.seed;
    }
    if (patch.steps !== undefined && 'steps' in inputs) inputs.steps = patch.steps;
    if (patch.cfg !== undefined && 'cfg' in inputs) inputs.cfg = patch.cfg;
  }

  for (const id of Object.keys(next)) {
    const node = next[id];
    if (!node?.inputs || !isLatentSizeNode(node)) continue;
    if (patch.width !== undefined && typeof node.inputs.width === 'number') {
      node.inputs.width = normalizeSceneImageDimension(patch.width);
    }
    if (patch.height !== undefined && typeof node.inputs.height === 'number') {
      node.inputs.height = normalizeSceneImageDimension(patch.height);
    }
  }

  let width: number | undefined;
  let height: number | undefined;
  for (const id of Object.keys(next)) {
    const node = next[id];
    if (!node?.inputs || !isLatentSizeNode(node)) continue;
    if (typeof node.inputs.width === 'number' && typeof node.inputs.height === 'number') {
      width = node.inputs.width;
      height = node.inputs.height;
      break;
    }
  }

  const negativeId = resolved.negativeIds[0];
  return {
    workflow: next,
    positiveNodeIds: resolved.positiveIds,
    negativeNodeIds: resolved.negativeIds,
    negativeText: negativeId ? getNodePrimaryText(next[negativeId]) : '',
    width,
    height,
  };
}

/**
 * Returns a patched deep clone of an API-format workflow.
 * The original workflow object is never mutated.
 */
export function patchComfyWorkflow(workflow: SceneImageWorkflow, patch: SceneWorkflowPatchInput): SceneImageWorkflow {
  return applyWorkflowPatch(workflow, patch).workflow;
}

// ---------------------------------------------------------------------------
// ComfyUI HTTP client
// ---------------------------------------------------------------------------

/** Minimal fetch signature used by this module (global fetch is assignable to it). */
export type SceneImageFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ComfyUiGenerateInput {
  prompt: string;
  negativePrompt?: string;
  seed?: number;
  width?: number;
  height?: number;
  steps?: number;
  cfg?: number;
}

export interface ComfyUiGenerateDeps {
  /** Injectable fetch for tests / custom transports. Defaults to globalThis.fetch. */
  fetch?: SceneImageFetch;
  /** Injectable sleep for tests (polling delay). Defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
  /** Overrides config.pollIntervalMs (mostly for tests). */
  pollIntervalMs?: number;
}

export interface ComfyUiGenerateResult {
  bytes: Buffer;
  mime: string;
  filename: string;
  promptId: string;
  prompt: string;
  negativePrompt: string;
  seed: number;
  width?: number;
  height?: number;
}

interface ComfyImageRef {
  filename: string;
  subfolder: string;
  type: string;
}

interface ComfyHistoryEntry {
  outputs?: unknown;
  status?: { status_str?: unknown; completed?: unknown; messages?: unknown };
}

function normalizeSeed(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return undefined;
}

export function randomComfySeed(): number {
  return crypto.randomInt(0, 0x7fffffff);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeComfyErrorBody(bodyText: string): string {
  const text = (bodyText || '').trim();
  if (!text) return '无错误详情';
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error;
    if (error && typeof error === 'object') {
      const record = error as Record<string, unknown>;
      const parts = [record.message, record.details].filter(
        (part): part is string => typeof part === 'string' && part.length > 0,
      );
      let message = parts.join(' - ');
      const nodeErrors = parsed.node_errors;
      if (nodeErrors && typeof nodeErrors === 'object') {
        for (const [nodeId, info] of Object.entries(nodeErrors as Record<string, unknown>)) {
          if (!info || typeof info !== 'object') continue;
          const errors = (info as { errors?: unknown }).errors;
          if (!Array.isArray(errors)) continue;
          for (const entry of errors) {
            if (!entry || typeof entry !== 'object') continue;
            const detail = [entry.message, entry.details]
              .filter((part): part is string => typeof part === 'string' && part.length > 0)
              .join(' - ');
            if (detail) message += ` [node ${nodeId}: ${detail}]`;
          }
        }
      }
      if (message) return message;
    }
    if (typeof error === 'string' && error) return error;
  } catch {
    // not JSON; fall through to raw text
  }
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function summarizeHistoryError(entry: ComfyHistoryEntry): string {
  const messages = entry?.status?.messages;
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (!Array.isArray(item)) continue;
      const [kind, data] = item as [unknown, unknown];
      if (kind === 'execution_error' && data && typeof data === 'object') {
        const record = data as Record<string, unknown>;
        const parts = [record.node_type, record.exception_message, record.exception_type].filter(
          (part): part is string => typeof part === 'string' && part.length > 0,
        );
        if (parts.length > 0) return parts.join('：');
      }
      if (kind === 'execution_interrupted') return '任务被中断（interrupted）';
    }
  }
  if (typeof entry?.status?.status_str === 'string' && entry.status.status_str) {
    return `status=${entry.status.status_str}`;
  }
  return '未知错误（ComfyUI 未提供错误详情）';
}

function listOutputImages(outputs: unknown): ComfyImageRef[] {
  const refs: ComfyImageRef[] = [];
  if (!outputs || typeof outputs !== 'object') return refs;
  for (const nodeOutput of Object.values(outputs as Record<string, unknown>)) {
    if (!nodeOutput || typeof nodeOutput !== 'object') continue;
    const images = (nodeOutput as { images?: unknown }).images;
    if (!Array.isArray(images)) continue;
    for (const image of images) {
      if (!image || typeof image !== 'object') continue;
      const record = image as Record<string, unknown>;
      if (typeof record.filename !== 'string' || !record.filename) continue;
      refs.push({
        filename: record.filename,
        subfolder: typeof record.subfolder === 'string' ? record.subfolder : '',
        type: typeof record.type === 'string' && record.type ? record.type : 'output',
      });
    }
  }
  return refs;
}

/** Prefer final outputs, then temp previews, then whatever image exists. */
function chooseOutputImage(images: ComfyImageRef[]): ComfyImageRef | undefined {
  return images.find((image) => image.type === 'output') ?? images.find((image) => image.type === 'temp') ?? images[0];
}

function extractHistoryEntry(history: unknown, promptId: string): ComfyHistoryEntry | null {
  if (!history || typeof history !== 'object') return null;
  const map = history as Record<string, unknown>;
  const direct = map[promptId];
  if (direct && typeof direct === 'object') return direct as ComfyHistoryEntry;
  // Tolerate proxies that return the single entry without the prompt-id wrapper.
  if ('outputs' in map || 'status' in map) return map as unknown as ComfyHistoryEntry;
  return null;
}

function resolveImageMime(filename: string, contentType: string | null): string {
  if (contentType) {
    const mime = contentType.split(';')[0].trim().toLowerCase();
    if (mime.startsWith('image/')) return mime;
  }
  const extension = path.extname(filename || '').toLowerCase();
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.gif') return 'image/gif';
  return 'image/png';
}

/**
 * Generates one image through ComfyUI:
 *  - loads and patches the configured workflow (prompts / seed / size / steps / cfg)
 *  - POST {endpoint}/prompt
 *  - polls {endpoint}/history/{prompt_id} (about pollIntervalMs, bounded by timeoutMs via AbortController)
 *  - downloads the chosen output image via GET {endpoint}/view (prefers type=output, then temp)
 *
 * Throws SceneImageError with a readable message for configuration, workflow, network, HTTP,
 * execution and timeout failures.
 */
export async function generateWithComfyUi(
  config: SceneImageConfig | Partial<SceneImageConfig> | Record<string, unknown>,
  input: ComfyUiGenerateInput,
  deps: ComfyUiGenerateDeps = {},
): Promise<ComfyUiGenerateResult> {
  const cfg = resolveSceneImageConfig(config as unknown as Record<string, unknown>);
  const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) {
    throw new SceneImageError('EMPTY_PROMPT', '提示词（prompt）为空，无法生成场景图');
  }
  const workflow = loadComfyWorkflow(cfg.workflowPath);
  const seed = normalizeSeed(input.seed) ?? randomComfySeed();
  const negativePrompt =
    input.negativePrompt !== undefined ? input.negativePrompt : cfg.styleNegative || undefined;

  const outcome = applyWorkflowPatch(workflow, {
    prompt,
    negativePrompt,
    seed,
    width: input.width ?? cfg.defaultWidth,
    height: input.height ?? cfg.defaultHeight,
    steps: input.steps ?? cfg.defaultSteps,
    cfg: input.cfg ?? cfg.defaultCfg,
  });

  const fetchImpl = deps.fetch ?? (globalThis.fetch as unknown as SceneImageFetch | undefined);
  if (typeof fetchImpl !== 'function') {
    throw new SceneImageError('FETCH_UNAVAILABLE', '当前运行环境缺少 fetch，无法调用 ComfyUI');
  }
  const sleep = deps.sleep ?? defaultSleep;
  const requestedPoll = deps.pollIntervalMs ?? cfg.pollIntervalMs;
  const pollInterval = Number.isFinite(requestedPoll) ? Math.max(0, requestedPoll) : 1000;

  const controller = new AbortController();
  let timedOut = false;
  let promptId = '';
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, cfg.timeoutMs);

  const timeoutError = () =>
    new SceneImageError(
      'COMFYUI_TIMEOUT',
      `ComfyUI 生成超时（${Math.max(1, Math.round(cfg.timeoutMs / 1000))} 秒内未完成）${
        promptId ? `，promptId=${promptId}` : ''
      }。请检查 ComfyUI 队列/显存占用，或调大 imageGeneration.timeoutMs`,
    );

  const request = async (url: string, init?: RequestInit): Promise<Response> => {
    try {
      return await fetchImpl(url, { ...(init ?? {}), signal: controller.signal });
    } catch (err) {
      if (timedOut || (err as { name?: string } | null)?.name === 'AbortError') throw timeoutError();
      throw new SceneImageError(
        'COMFYUI_UNREACHABLE',
        `无法连接 ComfyUI（${cfg.endpoint}）：${errorMessage(err)}。请确认 ComfyUI 已启动且 endpoint 配置正确`,
      );
    }
  };

  try {
    const submitRes = await request(`${cfg.endpoint}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: outcome.workflow, client_id: `tavern-in-agy-${process.pid}` }),
    });
    const submitText = await submitRes.text();
    let submitJson: Record<string, unknown> = {};
    try {
      submitJson = submitText ? (JSON.parse(submitText) as Record<string, unknown>) : {};
    } catch {
      submitJson = {};
    }
    if (!submitRes.ok) {
      throw new SceneImageError(
        'COMFYUI_HTTP',
        `ComfyUI 拒绝生成任务（HTTP ${submitRes.status}）：${summarizeComfyErrorBody(submitText)}`,
      );
    }
    const submittedId = submitJson.prompt_id;
    if (typeof submittedId !== 'string' || !submittedId) {
      throw new SceneImageError(
        'COMFYUI_BAD_RESPONSE',
        `ComfyUI /prompt 响应缺少 prompt_id：${submitText.slice(0, 300) || '(空响应)'}`,
      );
    }
    promptId = submittedId;

    let chosen: ComfyImageRef | undefined;
    const startedAt = Date.now();
    for (;;) {
      if (timedOut || controller.signal.aborted) throw timeoutError();
      const historyRes = await request(`${cfg.endpoint}/history/${encodeURIComponent(promptId)}`, {
        method: 'GET',
      });
      const historyText = await historyRes.text();
      if (!historyRes.ok) {
        throw new SceneImageError(
          'COMFYUI_HTTP',
          `读取 ComfyUI 生成进度失败（HTTP ${historyRes.status}）：${summarizeComfyErrorBody(historyText)}`,
        );
      }
      let history: unknown = null;
      try {
        history = historyText ? JSON.parse(historyText) : null;
      } catch {
        history = null;
      }
      const entry = extractHistoryEntry(history, promptId);
      if (entry) {
        const statusStr = typeof entry.status?.status_str === 'string' ? entry.status.status_str : '';
        if (statusStr === 'error') {
          throw new SceneImageError(
            'COMFYUI_EXECUTION_ERROR',
            `ComfyUI 生成失败（promptId=${promptId}）：${summarizeHistoryError(entry)}`,
          );
        }
        const images = listOutputImages(entry.outputs);
        chosen = chooseOutputImage(images);
        if (chosen) break;
        if (entry.status?.completed === true) {
          throw new SceneImageError(
            'NO_OUTPUT_IMAGE',
            `ComfyUI 已完成生成，但 outputs 中没有图片（promptId=${promptId}）。请检查 workflow 是否包含 SaveImage 节点`,
          );
        }
      }
      const remaining = cfg.timeoutMs - (Date.now() - startedAt);
      if (remaining <= 0) throw timeoutError();
      await sleep(Math.min(pollInterval, remaining));
    }

    const query = new URLSearchParams({
      filename: chosen.filename,
      subfolder: chosen.subfolder ?? '',
      type: chosen.type || 'output',
    });
    const viewRes = await request(`${cfg.endpoint}/view?${query.toString()}`, { method: 'GET' });
    if (!viewRes.ok) {
      const errorText = await viewRes.text().catch(() => '');
      throw new SceneImageError(
        'COMFYUI_HTTP',
        `下载 ComfyUI 生成图片失败（HTTP ${viewRes.status}）：${summarizeComfyErrorBody(errorText)}`,
      );
    }
    const bytes = Buffer.from(await viewRes.arrayBuffer());
    if (bytes.length === 0) {
      throw new SceneImageError('COMFYUI_BAD_RESPONSE', `下载的 ComfyUI 图片为空（${chosen.filename}）`);
    }
    const headerMime = typeof viewRes.headers?.get === 'function' ? viewRes.headers.get('content-type') : null;
    const mime = resolveImageMime(chosen.filename, headerMime);

    return {
      bytes,
      mime,
      filename: chosen.filename,
      promptId,
      prompt,
      negativePrompt: outcome.negativeText,
      seed,
      ...(outcome.width !== undefined ? { width: outcome.width } : {}),
      ...(outcome.height !== undefined ? { height: outcome.height } : {}),
    };
  } catch (err) {
    if (err instanceof SceneImageError) throw err;
    if (timedOut || (err as { name?: string } | null)?.name === 'AbortError') throw timeoutError();
    throw new SceneImageError('COMFYUI_UNKNOWN', `调用 ComfyUI 失败：${errorMessage(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Local gallery store
// ---------------------------------------------------------------------------

export interface SceneImageRecord {
  id: string;
  turnId?: string;
  prompt: string;
  negativePrompt?: string;
  fileName: string;
  mime: string;
  width?: number;
  height?: number;
  workflow?: string;
  createdAt: string;
  seed?: number;
  promptId?: string;
  /** SHA-256 of the stored image bytes (hex). */
  sha256?: string;
  /** Byte size of the stored image. */
  bytes?: number;
}

export interface SceneImageSaveInput {
  bytes: Buffer | Uint8Array;
  prompt: string;
  turnId?: string;
  negativePrompt?: string;
  mime?: string;
  width?: number;
  height?: number;
  workflow?: string;
  seed?: number;
  promptId?: string;
  /** Defaults to now (ISO string). */
  createdAt?: string;
}

export interface SceneImageListOptions {
  turnId?: string;
  limit?: number;
}

const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function ensureDirectory(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // spin fallback
    }
  }
}

function normalizeRecordMime(mime: unknown): string {
  if (typeof mime === 'string') {
    const value = mime.split(';')[0].trim().toLowerCase();
    if (/^image\/[a-z0-9.+-]+$/.test(value)) return value;
  }
  return 'image/png';
}

function extensionForMime(mime: string): string {
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'png';
}

function createdAtMs(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Builds a browser-displayable data URL for a stored scene image. */
export function sceneImageDataUrl(record: Pick<SceneImageRecord, 'mime'>, bytes: Buffer | Uint8Array): string {
  const mime = normalizeRecordMime(record?.mime);
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

/**
 * Gallery stored under `<rootDir>/images/`:
 *  - `<id>.<ext>` image files
 *  - `index.json` array of SceneImageRecord (newest last; list() sorts newest first)
 */
export class SceneImageStore {
  readonly dir: string;
  readonly indexPath: string;

  constructor(rootDir: string) {
    this.dir = path.join(rootDir, 'images');
    this.indexPath = path.join(this.dir, 'index.json');
  }

  private imageFilePath(fileName: string): string {
    const safe = typeof fileName === 'string' ? fileName : '';
    if (!safe || !SAFE_FILE_NAME.test(safe) || safe.includes('..')) {
      throw new SceneImageError('STORE_INVALID_FILE', `场景图文件名不合法：${safe}`);
    }
    const root = path.resolve(this.dir);
    const target = path.resolve(root, safe);
    if (!target.startsWith(root + path.sep)) {
      throw new SceneImageError('STORE_INVALID_FILE', `场景图文件名不合法：${safe}`);
    }
    return target;
  }

  private readIndex(): SceneImageRecord[] {
    if (!fs.existsSync(this.indexPath)) return [];
    let text: string;
    try {
      text = fs.readFileSync(this.indexPath, 'utf8');
    } catch (err) {
      throw new SceneImageError('STORE_READ_FAILED', `读取场景图库索引失败：${errorMessage(err)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      throw new SceneImageError('STORE_INDEX_INVALID', `场景图库索引损坏（${this.indexPath}）：${errorMessage(err)}`);
    }
    let list: unknown;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { images?: unknown }).images)) {
      list = (parsed as { images: unknown[] }).images;
    }
    if (!Array.isArray(list)) {
      throw new SceneImageError('STORE_INDEX_INVALID', `场景图库索引格式无效：${this.indexPath}`);
    }
    return (list as unknown[]).filter(
      (item): item is SceneImageRecord =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        typeof (item as { fileName?: unknown }).fileName === 'string',
    );
  }

  private writeIndex(records: SceneImageRecord[]): void {
    ensureDirectory(this.dir);
    const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const tempPath = `${this.indexPath}.${nonce}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(records, null, 2), 'utf8');
    renameWithRetry(tempPath, this.indexPath);
  }

  private withIndexLock<T>(fn: () => T): T {
    ensureDirectory(this.dir);
    const lockPath = path.join(this.dir, '.index.lock');
    const start = Date.now();
    let fd: number | null = null;
    while (fd === null) {
      try {
        fd = fs.openSync(lockPath, 'wx');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
        try {
          const stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 15_000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() - start > 5_000) {
          throw new SceneImageError('STORE_BUSY', '场景图库正在被其他进程写入，请稍后重试');
        }
        sleepSync(15);
      }
    }
    try {
      return fn();
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }

  private sortedNewestFirst(records: SceneImageRecord[]): SceneImageRecord[] {
    return records
      .map((record, index) => ({ record, index }))
      .sort(
        (a, b) =>
          createdAtMs(b.record.createdAt) - createdAtMs(a.record.createdAt) || b.index - a.index,
      )
      .map((entry) => entry.record);
  }

  /** Lists records newest first, optionally filtered by exact turnId and limited. */
  list(options: SceneImageListOptions = {}): SceneImageRecord[] {
    let results = this.sortedNewestFirst(this.readIndex());
    if (typeof options.turnId === 'string' && options.turnId !== '') {
      results = results.filter((record) => record.turnId === options.turnId);
    }
    if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
      const limit = Math.floor(options.limit);
      results = limit > 0 ? results.slice(0, limit) : [];
    }
    return results;
  }

  get(id: string): SceneImageRecord | null {
    if (typeof id !== 'string' || !id) return null;
    return this.readIndex().find((record) => record.id === id) ?? null;
  }

  /**
   * Saves image bytes + metadata. `id` is derived from SHA-256 (16 hex chars); repeated identical
   * bytes get a new unique id so existing files/records are never overwritten.
   */
  save(input: SceneImageSaveInput): SceneImageRecord {
    if (!input || !(input.bytes instanceof Uint8Array)) {
      throw new SceneImageError('IMAGE_EMPTY', '场景图数据为空，无法保存');
    }
    const bytes = Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes);
    if (bytes.length === 0) throw new SceneImageError('IMAGE_EMPTY', '场景图数据为空，无法保存');
    const mime = normalizeRecordMime(input.mime);
    const extension = extensionForMime(mime);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';

    return this.withIndexLock(() => {
      const records = this.readIndex();
      const usedIds = new Set(records.map((record) => record.id));
      const usedFiles = new Set(records.map((record) => record.fileName));
      let id = sha256.slice(0, 16);
      let fileName = `${id}.${extension}`;
      let attempt = 0;
      while (usedIds.has(id) || usedFiles.has(fileName) || fs.existsSync(path.join(this.dir, fileName))) {
        attempt += 1;
        if (attempt > 50) {
          throw new SceneImageError('IMAGE_ID_CONFLICT', '无法为场景图生成唯一 id，请稍后重试');
        }
        const nonce = crypto
          .createHash('sha256')
          .update(`${sha256}:${Date.now()}:${process.pid}:${attempt}:${Math.random()}`)
          .digest('hex');
        id = nonce.slice(0, 16);
        fileName = `${id}.${extension}`;
      }

      const record: SceneImageRecord = {
        id,
        prompt,
        fileName,
        mime,
        createdAt:
          typeof input.createdAt === 'string' && input.createdAt ? input.createdAt : new Date().toISOString(),
        sha256,
        bytes: bytes.length,
      };
      if (typeof input.turnId === 'string' && input.turnId) record.turnId = input.turnId;
      if (typeof input.negativePrompt === 'string' && input.negativePrompt) {
        record.negativePrompt = input.negativePrompt;
      }
      if (typeof input.width === 'number' && Number.isFinite(input.width)) record.width = Math.round(input.width);
      if (typeof input.height === 'number' && Number.isFinite(input.height)) record.height = Math.round(input.height);
      if (typeof input.workflow === 'string' && input.workflow) record.workflow = input.workflow;
      if (typeof input.seed === 'number' && Number.isFinite(input.seed)) record.seed = input.seed;
      if (typeof input.promptId === 'string' && input.promptId) record.promptId = input.promptId;

      const target = this.imageFilePath(fileName);
      fs.writeFileSync(target, bytes, { flag: 'wx' });
      try {
        records.push(record);
        this.writeIndex(records);
      } catch (err) {
        try {
          fs.unlinkSync(target);
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
      return record;
    });
  }

  /** Returns record + bytes, or null when the record does not exist. Throws if the file is missing. */
  getImage(id: string): { record: SceneImageRecord; bytes: Buffer } | null {
    const record = this.get(id);
    if (!record) return null;
    const filePath = this.imageFilePath(record.fileName);
    try {
      return { record, bytes: fs.readFileSync(filePath) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new SceneImageError('IMAGE_FILE_MISSING', `场景图文件缺失或已被删除：${record.fileName}`);
      }
      throw new SceneImageError('STORE_READ_FAILED', `读取场景图文件失败：${errorMessage(err)}`);
    }
  }

  /**
   * Deletes the record and its file. Missing records/files are ignored.
   * Returns true when a record existed.
   */
  delete(id: string): boolean {
    if (typeof id !== 'string' || !id) return false;
    return this.withIndexLock(() => {
      const records = this.readIndex();
      const index = records.findIndex((record) => record.id === id);
      if (index === -1) return false;
      const [removed] = records.splice(index, 1);
      this.writeIndex(records);
      try {
        const filePath = this.imageFilePath(removed.fileName);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      }
      return true;
    });
  }

  /** Keeps the newest `maxImages` records and deletes older files. Returns deleted ids. */
  prune(maxImages: number): string[] {
    const limit = Number.isFinite(maxImages) ? Math.max(0, Math.floor(maxImages)) : 0;
    return this.withIndexLock(() => {
      const records = this.readIndex();
      if (records.length <= limit) return [];
      const sorted = this.sortedNewestFirst(records);
      const keepIds = new Set(sorted.slice(0, limit).map((record) => record.id));
      const removed = sorted.slice(limit);
      const kept = records.filter((record) => keepIds.has(record.id));
      this.writeIndex(kept);
      const removedIds: string[] = [];
      for (const record of removed) {
        try {
          const filePath = this.imageFilePath(record.fileName);
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // Orphan files are harmless; the index is the source of truth.
        }
        removedIds.push(record.id);
      }
      return removedIds;
    });
  }
}
