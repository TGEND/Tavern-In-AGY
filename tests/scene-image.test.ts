import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SCENE_IMAGE_CONFIG,
  SceneImageError,
  SceneImageStore,
  generateWithComfyUi,
  loadComfyWorkflow,
  normalizeSceneImageDimension,
  parseComfyWorkflow,
  patchComfyWorkflow,
  resolveSceneImageConfig,
  sceneImageDataUrl,
  type SceneImageConfig,
  type SceneImageFetch,
  type SceneImageRecord,
  type SceneImageWorkflow,
} from '../src/core/scene-image.js';
import {
  deleteSceneImage,
  deriveScenePromptFromTurn,
  generateSceneImage,
  getSceneImage,
  listSceneImages,
} from '../src/agy/scene-image-actions.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';

const ENV_KEY = 'TAVERN_COMFY_WORKFLOW';
let savedEnv: string | undefined;
const tempDirs: string[] = [];

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-scene-image-'));
  tempDirs.push(dir);
  return dir;
}

beforeAll(() => {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
});

afterAll(() => {
  if (savedEnv === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = savedEnv;
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup on Windows (locked files)
    }
  }
});

function makeWorkflow(overrides: Record<string, unknown> = {}): SceneImageWorkflow {
  const workflow: SceneImageWorkflow = {
    pos: { class_type: 'CLIPTextEncode', inputs: { text: 'a cat', clip: ['clip', 0] } },
    neg: { class_type: 'CLIPTextEncode', inputs: { text: 'worst quality, lowres', clip: ['clip', 0] } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    sampler: {
      class_type: 'KSampler',
      inputs: {
        seed: 1,
        steps: 20,
        cfg: 8,
        positive: ['pos', 0],
        negative: ['neg', 0],
        latent_image: ['latent', 0],
        model: ['model', 0],
      },
    },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'x', type: 'qwen_image' } },
    model: { class_type: 'UNETLoader', inputs: { unet_name: 'x' } },
    decoder: { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0] } },
    save: { class_type: 'SaveImage', inputs: { images: ['decoder', 0], filename_prefix: 'test' } },
  };
  Object.assign(workflow, overrides);
  return workflow;
}

function writeWorkflowFile(root: string, workflow: unknown = makeWorkflow(), name = 'workflow.json'): string {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, JSON.stringify(workflow), 'utf8');
  return filePath;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

interface MockComfyOptions {
  historyUntilDone?: number;
  images?: Array<{ filename: string; subfolder: string; type: string }>;
  png?: Buffer;
  promptId?: string;
}

function makeMockFetch(options: MockComfyOptions = {}) {
  const promptId = options.promptId ?? 'pid-123';
  const png = options.png ?? PNG_BYTES;
  const images = options.images ?? [
    { filename: 'temp_00001_.png', subfolder: '', type: 'temp' },
    { filename: 'scene_00001_.png', subfolder: 'tavern/sub', type: 'output' },
  ];
  const state = {
    submitted: null as null | { prompt: SceneImageWorkflow; client_id?: string },
    historyCalls: 0,
    viewUrls: [] as string[],
  };
  const fetchImpl: SceneImageFetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/prompt') && init?.method === 'POST') {
      state.submitted = JSON.parse(String(init.body)) as { prompt: SceneImageWorkflow; client_id?: string };
      return jsonResponse({ prompt_id: promptId, number: 1, node_errors: {} });
    }
    if (url.includes(`/history/${promptId}`)) {
      state.historyCalls += 1;
      if (state.historyCalls <= (options.historyUntilDone ?? 1)) return jsonResponse({});
      return jsonResponse({
        [promptId]: {
          status: { status_str: 'success', completed: true },
          outputs: { '10': { images } },
        },
      });
    }
    if (url.includes('/view?')) {
      state.viewUrls.push(url);
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  return { fetchImpl, state, png };
}

const noSleep = async (_ms: number) => {};

describe('scene-image config', () => {
  it('exposes documented defaults', () => {
    expect(DEFAULT_SCENE_IMAGE_CONFIG.enabled).toBe(true);
    expect(DEFAULT_SCENE_IMAGE_CONFIG.endpoint).toBe('http://127.0.0.1:8188');
    expect(DEFAULT_SCENE_IMAGE_CONFIG.workflowPath).toBe('');
    expect(DEFAULT_SCENE_IMAGE_CONFIG.timeoutMs).toBe(180000);
    expect(DEFAULT_SCENE_IMAGE_CONFIG.maxImages).toBe(60);
    expect(DEFAULT_SCENE_IMAGE_CONFIG.pollIntervalMs).toBe(1000);
    expect(DEFAULT_SCENE_IMAGE_CONFIG.styleNegative).toBe('');
  });

  it('resolves raw config with coercion, aliases and clamping', () => {
    const resolved = resolveSceneImageConfig({
      enabled: 'false',
      endpoint: ' http://127.0.0.1:8188/// ',
      workflowPath: '  C:/wf/workflow.json ',
      timeoutMs: '45000',
      maxImages: '12.9',
      pollIntervalMs: 25,
      styleNegative: ' lowres, watermark ',
      defaultWidth: 700,
      defaultHeight: '1216',
      defaultSteps: '8',
      defaultCfg: '4.5',
    });
    expect(resolved).toEqual({
      enabled: false,
      endpoint: 'http://127.0.0.1:8188',
      workflowPath: 'C:/wf/workflow.json',
      timeoutMs: 45000,
      maxImages: 12,
      pollIntervalMs: 25,
      styleNegative: 'lowres, watermark',
      defaultWidth: 704,
      defaultHeight: 1216,
      defaultSteps: 8,
      defaultCfg: 4.5,
    });
  });

  it('falls back to TAVERN_COMFY_WORKFLOW when workflowPath is empty, and ignores invalid values', () => {
    process.env[ENV_KEY] = '/env/wf.json';
    try {
      expect(resolveSceneImageConfig({}).workflowPath).toBe('/env/wf.json');
      expect(resolveSceneImageConfig({ workflowPath: '   ' }).workflowPath).toBe('/env/wf.json');
      expect(resolveSceneImageConfig({ workflowPath: '/cfg/wf.json' }).workflowPath).toBe('/cfg/wf.json');
    } finally {
      delete process.env[ENV_KEY];
    }
    const fallback = resolveSceneImageConfig({ enabled: 'garbage', timeoutMs: -5, maxImages: 0, pollIntervalMs: -1 });
    expect(fallback.enabled).toBe(true);
    expect(fallback.timeoutMs).toBe(180000);
    expect(fallback.maxImages).toBe(60);
    expect(fallback.pollIntervalMs).toBe(1000);
    expect(fallback.defaultWidth).toBeUndefined();
    expect(fallback.defaultSteps).toBeUndefined();
  });

  it('normalizes dimensions to multiples of 8', () => {
    expect(normalizeSceneImageDimension(512)).toBe(512);
    expect(normalizeSceneImageDimension(701)).toBe(704);
    expect(normalizeSceneImageDimension(10)).toBe(64);
    expect(normalizeSceneImageDimension(99999)).toBe(8192);
  });
});

describe('ComfyUI workflow parsing and patching', () => {
  it('accepts raw API-format maps and DSH Tavern wrapper envelopes, rejects UI format', () => {
    const workflow = makeWorkflow();
    expect(parseComfyWorkflow(workflow)).toBe(workflow);
    const wrapped = {
      format: 'dsh-tavern-image-v1',
      name: 'demo',
      prompt: workflow,
      nodeSchemas: {},
      bindings: {},
      digest: '',
    };
    expect(parseComfyWorkflow(wrapped)).toBe(workflow);

    expect(() => parseComfyWorkflow({ nodes: [], links: [] }, 'canvas.json')).toThrowError(/API 格式/);
    expect(() => parseComfyWorkflow({ '1': { inputs: {} } }, 'bad.json')).toThrowError(/节点 "1" 缺少 class_type\/inputs/);
    expect(() => parseComfyWorkflow(null)).toThrowError(/API 格式/);
    expect(() => parseComfyWorkflow({})).toThrowError(/workflow 为空/);
  });

  it('loads a workflow file and reports readable errors for missing configuration or files', () => {
    const root = tempRoot();
    const file = writeWorkflowFile(root, { format: 'dsh-tavern-image-v1', prompt: makeWorkflow() });
    const loaded = loadComfyWorkflow(file);
    expect(loaded.sampler.inputs.seed).toBe(1);

    expect(() => loadComfyWorkflow('')).toThrowError(/未配置 ComfyUI workflow/);
    expect(() => loadComfyWorkflow(path.join(root, 'missing.json'))).toThrowError(/未找到 ComfyUI workflow 文件/);
    const badJson = path.join(root, 'bad.json');
    fs.writeFileSync(badJson, '{ not json', 'utf8');
    expect(() => loadComfyWorkflow(badJson)).toThrowError(/不是有效的 JSON/);
  });

  it('patches prompts, seed, size, steps and cfg by following sampler links without fixed node ids', () => {
    const workflow = makeWorkflow();
    const snapshot = JSON.stringify(workflow);
    const patched = patchComfyWorkflow(workflow, {
      prompt: 'dragon in rain',
      negativePrompt: 'ugly, blurry',
      seed: 424242,
      width: 768,
      height: 1024,
      steps: 12,
      cfg: 4.5,
    });
    expect(patched.pos.inputs.text).toBe('dragon in rain');
    expect(patched.neg.inputs.text).toBe('ugly, blurry');
    expect(patched.sampler.inputs.seed).toBe(424242);
    expect(patched.sampler.inputs.steps).toBe(12);
    expect(patched.sampler.inputs.cfg).toBe(4.5);
    expect(patched.latent.inputs.width).toBe(768);
    expect(patched.latent.inputs.height).toBe(1024);
    expect(patched.sampler.inputs.positive).toEqual(['pos', 0]);
    // original object is untouched (deep clone)
    expect(JSON.stringify(workflow)).toBe(snapshot);
  });

  it('keeps the original negative prompt when negativePrompt is omitted, clears it for empty string', () => {
    const workflow = makeWorkflow();
    const kept = patchComfyWorkflow(workflow, { prompt: 'only positive', seed: 5 });
    expect(kept.neg.inputs.text).toBe('worst quality, lowres');
    const cleared = patchComfyWorkflow(workflow, { prompt: 'only positive', negativePrompt: '' });
    expect(cleared.neg.inputs.text).toBe('');
  });

  it('traces through intermediate conditioning nodes and SDXL text_g/text_l prompt fields', () => {
    const workflow = makeWorkflow({
      combine: {
        class_type: 'ConditioningCombine',
        inputs: { conditioning_1: ['pos', 0], conditioning_2: ['style', 0] },
      },
      sdxl_pos: {
        class_type: 'CLIPTextEncodeSDXL',
        inputs: { text_g: 'old g', text_l: 'old l', clip: ['clip', 0] },
      },
    });
    workflow.sampler.inputs.positive = ['combine', 0];
    workflow.sampler.inputs.negative = ['sdxl_pos', 0];
    const patched = patchComfyWorkflow(workflow, { prompt: 'through combine', negativePrompt: 'sdxl negative' });
    expect(patched.pos.inputs.text).toBe('through combine');
    expect(patched.sdxl_pos.inputs.text_g).toBe('sdxl negative');
    expect(patched.sdxl_pos.inputs.text_l).toBe('sdxl negative');
    expect(patched.neg.inputs.text).toBe('worst quality, lowres');
  });

  it('falls back to text heuristics when sampler links are unresolved', () => {
    const workflow = makeWorkflow();
    workflow.sampler.inputs.positive = ['missing-pos', 0];
    workflow.sampler.inputs.negative = ['missing-neg', 0];
    const patched = patchComfyWorkflow(workflow, {
      prompt: 'fallback scene',
      negativePrompt: 'fallback negative',
      seed: 5,
    });
    expect(patched.pos.inputs.text).toBe('fallback scene');
    expect(patched.neg.inputs.text).toBe('fallback negative');
  });

  it('normalizes patched latent dimensions', () => {
    const patched = patchComfyWorkflow(makeWorkflow(), { prompt: 'x', width: 701, height: 30 });
    expect(patched.latent.inputs.width).toBe(704);
    expect(patched.latent.inputs.height).toBe(64);
  });

  it('reports clear errors for missing prompt nodes, missing negative node and missing sampler', () => {
    const noText = makeWorkflow();
    delete (noText as unknown as Record<string, unknown>).pos;
    delete (noText as unknown as Record<string, unknown>).neg;
    expect(() => patchComfyWorkflow(noText, { prompt: 'x' })).toThrowError(/找不到正向提示词节点/);

    const noNeg = makeWorkflow();
    delete (noNeg as unknown as Record<string, unknown>).neg;
    noNeg.sampler.inputs.negative = ['missing', 0];
    expect(() => patchComfyWorkflow(noNeg, { prompt: 'x', negativePrompt: 'bad' })).toThrowError(
      /找不到负向提示词节点/,
    );
    // empty negative prompt needs no negative node
    expect(() => patchComfyWorkflow(noNeg, { prompt: 'x', negativePrompt: '' })).not.toThrow();

    const noSampler = makeWorkflow();
    delete (noSampler as unknown as Record<string, unknown>).sampler;
    expect(() => patchComfyWorkflow(noSampler, { prompt: 'x' })).toThrowError(/找不到 KSampler/);
  });

  it('patches KSamplerAdvanced noise_seed and leaves steps/cfg alone when absent', () => {
    const workflow = makeWorkflow();
    workflow.sampler = {
      class_type: 'KSamplerAdvanced',
      inputs: { noise_seed: 9, positive: ['pos', 0], negative: ['neg', 0], add_noise: 'enable' },
    };
    const patched = patchComfyWorkflow(workflow, { prompt: 'advanced', seed: 77, steps: 5, cfg: 3 });
    expect(patched.sampler.inputs.noise_seed).toBe(77);
    expect(patched.sampler.inputs.steps).toBeUndefined();
    expect(patched.sampler.inputs.cfg).toBeUndefined();
  });
});

describe('generateWithComfyUi (mock fetch)', () => {
  it('submits the patched workflow, polls history, prefers output images and downloads bytes', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root, {
      format: 'dsh-tavern-image-v1',
      prompt: makeWorkflow(),
    });
    const { fetchImpl, state, png } = makeMockFetch({ historyUntilDone: 1 });
    const config = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188/',
      workflowPath,
      timeoutMs: 5000,
      pollIntervalMs: 1,
    });
    const result = await generateWithComfyUi(
      config,
      {
        prompt: 'rainy bamboo forest',
        negativePrompt: 'watermark',
        seed: 987,
        width: 832,
        height: 1216,
        steps: 8,
        cfg: 4,
      },
      { fetch: fetchImpl, sleep: noSleep },
    );

    expect(result.bytes.equals(png)).toBe(true);
    expect(result.mime).toBe('image/png');
    expect(result.filename).toBe('scene_00001_.png');
    expect(result.promptId).toBe('pid-123');
    expect(result.prompt).toBe('rainy bamboo forest');
    expect(result.negativePrompt).toBe('watermark');
    expect(result.seed).toBe(987);
    expect(result.width).toBe(832);
    expect(result.height).toBe(1216);

    expect(state.submitted).not.toBeNull();
    const submitted = state.submitted as { prompt: SceneImageWorkflow; client_id?: string };
    expect(submitted.prompt.pos.inputs.text).toBe('rainy bamboo forest');
    expect(submitted.prompt.neg.inputs.text).toBe('watermark');
    expect(submitted.prompt.sampler.inputs.seed).toBe(987);
    expect(submitted.prompt.sampler.inputs.steps).toBe(8);
    expect(submitted.prompt.sampler.inputs.cfg).toBe(4);
    expect(submitted.prompt.latent.inputs.width).toBe(832);
    expect(submitted.prompt.latent.inputs.height).toBe(1216);

    expect(state.historyCalls).toBe(2);
    expect(state.viewUrls).toHaveLength(1);
    const viewUrl = new URL(state.viewUrls[0]);
    expect(viewUrl.origin + viewUrl.pathname).toBe('http://mock-comfy:8188/view');
    expect(viewUrl.searchParams.get('filename')).toBe('scene_00001_.png');
    expect(viewUrl.searchParams.get('subfolder')).toBe('tavern/sub');
    expect(viewUrl.searchParams.get('type')).toBe('output');
  });

  it('applies config defaults (styleNegative/size/steps/cfg) and preserves the workflow negative when omitted', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    const { fetchImpl, state } = makeMockFetch();
    const config = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188',
      workflowPath,
      pollIntervalMs: 1,
      defaultWidth: 640,
      defaultHeight: 960,
      defaultSteps: 10,
      defaultCfg: 3.5,
    });

    const preserved = await generateWithComfyUi(config, { prompt: 'no negative given', seed: 11 }, { fetch: fetchImpl, sleep: noSleep });
    const preservedSubmit = state.submitted as unknown as { prompt: SceneImageWorkflow };
    expect(preservedSubmit.prompt.neg.inputs.text).toBe('worst quality, lowres');
    expect(preserved.negativePrompt).toBe('worst quality, lowres');
    expect(preservedSubmit.prompt.latent.inputs.width).toBe(640);
    expect(preservedSubmit.prompt.latent.inputs.height).toBe(960);
    expect(preservedSubmit.prompt.sampler.inputs.steps).toBe(10);
    expect(preservedSubmit.prompt.sampler.inputs.cfg).toBe(3.5);

    const styled = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188',
      workflowPath,
      pollIntervalMs: 1,
      styleNegative: 'blurry, extra fingers',
    });
    const styledResult = await generateWithComfyUi(styled, { prompt: 'styled', seed: 12 }, { fetch: fetchImpl, sleep: noSleep });
    const styledSubmit = state.submitted as unknown as { prompt: SceneImageWorkflow };
    expect(styledSubmit.prompt.neg.inputs.text).toBe('blurry, extra fingers');
    expect(styledResult.negativePrompt).toBe('blurry, extra fingers');
  });

  it('falls back to temp images and picks a random seed when none is provided', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    const { fetchImpl, state } = makeMockFetch({
      images: [{ filename: 'tmp_00001_.png', subfolder: '', type: 'temp' }],
    });
    const config = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188',
      workflowPath,
      pollIntervalMs: 1,
    });
    const result = await generateWithComfyUi(config, { prompt: 'temp fallback' }, { fetch: fetchImpl, sleep: noSleep });
    expect(result.filename).toBe('tmp_00001_.png');
    expect(result.mime).toBe('image/png');
    expect(Number.isInteger(result.seed)).toBe(true);
    expect(result.seed).toBeGreaterThanOrEqual(0);
    const submitted = state.submitted as unknown as { prompt: SceneImageWorkflow };
    expect(submitted.prompt.sampler.inputs.seed).toBe(result.seed);
    const viewUrl = new URL(state.viewUrls[0]);
    expect(viewUrl.searchParams.get('type')).toBe('temp');
  });

  it('throws readable errors for missing workflow config/file and empty prompt', async () => {
    await expect(
      generateWithComfyUi(resolveSceneImageConfig({}), { prompt: 'x' }),
    ).rejects.toThrowError(/未配置 ComfyUI workflow/);

    await expect(
      generateWithComfyUi(
        resolveSceneImageConfig({ workflowPath: path.join(os.tmpdir(), 'definitely-missing-scene-wf.json') }),
        { prompt: 'x' },
      ),
    ).rejects.toThrowError(/未找到 ComfyUI workflow 文件/);

    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    await expect(
      generateWithComfyUi(resolveSceneImageConfig({ workflowPath }), { prompt: '   ' }),
    ).rejects.toThrowError(/提示词（prompt）为空/);
  });

  it('surfaces HTTP errors from /prompt with ComfyUI error details', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    const fetchImpl: SceneImageFetch = async () => {
      return jsonResponse(
        {
          error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: 'bad node' },
          node_errors: { '5': { errors: [{ message: 'Value not in list', details: 'ckpt_name' }] } },
        },
        400,
      );
    };
    const config = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188',
      workflowPath,
      timeoutMs: 2000,
    });
    try {
      await generateWithComfyUi(config, { prompt: 'x', seed: 1 }, { fetch: fetchImpl, sleep: noSleep });
      throw new Error('expected generateWithComfyUi to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(SceneImageError);
      const sceneError = err as SceneImageError;
      expect(sceneError.code).toBe('COMFYUI_HTTP');
      expect(sceneError.message).toContain('HTTP 400');
      expect(sceneError.message).toContain('Prompt outputs failed validation');
      expect(sceneError.message).toContain('node 5');
    }
  });

  it('reports ComfyUI execution errors from history', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    const fetchImpl: SceneImageFetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'pid-err' });
      if (url.includes('/history/pid-err')) {
        return jsonResponse({
          'pid-err': {
            status: {
              status_str: 'error',
              completed: false,
              messages: [
                ['execution_error', { node_type: 'KSampler', exception_message: 'CUDA out of memory', exception_type: 'RuntimeError' }],
              ],
            },
            outputs: {},
          },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const config = resolveSceneImageConfig({ endpoint: 'http://mock-comfy:8188', workflowPath, timeoutMs: 2000, pollIntervalMs: 1 });
    await expect(
      generateWithComfyUi(config, { prompt: 'x', seed: 1 }, { fetch: fetchImpl, sleep: noSleep }),
    ).rejects.toThrowError(/CUDA out of memory/);
  });

  it('times out with a clear error when history never completes', async () => {
    const root = tempRoot();
    const workflowPath = writeWorkflowFile(root);
    const fetchImpl: SceneImageFetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'pid-slow' });
      if (url.includes('/history/pid-slow')) return jsonResponse({});
      throw new Error(`unexpected fetch: ${url}`);
    };
    const config = resolveSceneImageConfig({
      endpoint: 'http://mock-comfy:8188',
      workflowPath,
      timeoutMs: 40,
      pollIntervalMs: 5,
    });
    try {
      await generateWithComfyUi(config, { prompt: 'x', seed: 1 }, { fetch: fetchImpl });
      throw new Error('expected timeout');
    } catch (err) {
      expect(err).toBeInstanceOf(SceneImageError);
      expect((err as SceneImageError).code).toBe('COMFYUI_TIMEOUT');
      expect((err as SceneImageError).message).toContain('ComfyUI 生成超时');
      expect((err as SceneImageError).message).toContain('pid-slow');
    }
  });
});

describe('SceneImageStore', () => {
  it('stores under <root>/images with index.json and saves metadata + sha256', () => {
    const root = tempRoot();
    const store = new SceneImageStore(root);
    const record = store.save({
      bytes: Buffer.from('png-a'),
      prompt: '  scene A  ',
      turnId: 'turn-1',
      negativePrompt: 'lowres',
      mime: 'image/png',
      width: 512,
      height: 768,
      workflow: '/wf.json',
      seed: 7,
      promptId: 'p1',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(fs.existsSync(path.join(root, 'images', 'index.json'))).toBe(true);
    expect(record.id).toMatch(/^[a-f0-9]{16}$/);
    expect(record.fileName).toBe(`${record.id}.png`);
    expect(record.prompt).toBe('scene A');
    expect(record.turnId).toBe('turn-1');
    expect(record.negativePrompt).toBe('lowres');
    expect(record.width).toBe(512);
    expect(record.height).toBe(768);
    expect(record.workflow).toBe('/wf.json');
    expect(record.seed).toBe(7);
    expect(record.promptId).toBe('p1');
    expect(record.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(record.bytes).toBe(5);
    const fileBytes = fs.readFileSync(path.join(root, 'images', record.fileName));
    expect(fileBytes.equals(Buffer.from('png-a'))).toBe(true);
    const index = JSON.parse(fs.readFileSync(path.join(root, 'images', 'index.json'), 'utf8')) as SceneImageRecord[];
    expect(index.map((item) => item.id)).toEqual([record.id]);
  });

  it('lists newest first with turnId filter and limit, reads bytes and builds data URLs', () => {
    const root = tempRoot();
    const store = new SceneImageStore(root);
    const a = store.save({ bytes: Buffer.from('img-a'), prompt: 'scene A', turnId: 't1', createdAt: '2026-01-01T00:00:00.000Z' });
    const b = store.save({ bytes: Buffer.from('img-b'), prompt: 'scene B', turnId: 't2', createdAt: '2026-01-02T00:00:00.000Z' });
    const c = store.save({ bytes: Buffer.from('img-c'), prompt: 'scene C', turnId: 't2', createdAt: '2026-01-03T00:00:00.000Z' });
    expect(store.list().map((item) => item.id)).toEqual([c.id, b.id, a.id]);
    expect(store.list({ turnId: 't2' }).map((item) => item.id)).toEqual([c.id, b.id]);
    expect(store.list({ turnId: 'missing' })).toEqual([]);
    expect(store.list({ limit: 1 }).map((item) => item.id)).toEqual([c.id]);
    expect(store.list({ turnId: 't2', limit: 1 }).map((item) => item.id)).toEqual([c.id]);

    const found = store.getImage(a.id);
    expect(found).not.toBeNull();
    expect(found?.record.id).toBe(a.id);
    expect(found?.bytes.equals(Buffer.from('img-a'))).toBe(true);
    expect(sceneImageDataUrl(found!.record, found!.bytes)).toBe(
      `data:image/png;base64,${Buffer.from('img-a').toString('base64')}`,
    );
    expect(store.getImage('nope')).toBeNull();
    expect(store.get('nope')).toBeNull();
    expect(sceneImageDataUrl({ mime: 'image/jpeg' }, Buffer.from('jpg'))).toBe(
      `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`,
    );
  });

  it('uses unique ids/files for identical bytes and ignoring missing deletions', () => {
    const root = tempRoot();
    const store = new SceneImageStore(root);
    const first = store.save({ bytes: Buffer.from('same-bytes'), prompt: 'one' });
    const second = store.save({ bytes: Buffer.from('same-bytes'), prompt: 'two' });
    expect(first.id).not.toBe(second.id);
    expect(first.fileName).not.toBe(second.fileName);
    expect(store.list()).toHaveLength(2);
    expect(store.delete(first.id)).toBe(true);
    expect(store.delete(first.id)).toBe(false);
    expect(fs.existsSync(path.join(root, 'images', first.fileName))).toBe(false);
    expect(fs.existsSync(path.join(root, 'images', second.fileName))).toBe(true);
    expect(store.list().map((item) => item.id)).toEqual([second.id]);
  });

  it('prunes the oldest records when exceeding maxImages', () => {
    const root = tempRoot();
    const store = new SceneImageStore(root);
    const a = store.save({ bytes: Buffer.from('prune-a'), prompt: 'a', createdAt: '2026-01-01T00:00:00.000Z' });
    const b = store.save({ bytes: Buffer.from('prune-b'), prompt: 'b', createdAt: '2026-01-02T00:00:00.000Z' });
    const c = store.save({ bytes: Buffer.from('prune-c'), prompt: 'c', createdAt: '2026-01-03T00:00:00.000Z' });
    const d = store.save({ bytes: Buffer.from('prune-d'), prompt: 'd', createdAt: '2026-01-04T00:00:00.000Z' });
    expect(store.prune(2).sort()).toEqual([a.id, b.id].sort());
    expect(store.list().map((item) => item.id)).toEqual([d.id, c.id]);
    expect(fs.existsSync(path.join(root, 'images', a.fileName))).toBe(false);
    expect(fs.existsSync(path.join(root, 'images', b.fileName))).toBe(false);
    expect(fs.existsSync(path.join(root, 'images', c.fileName))).toBe(true);
    expect(store.prune(2)).toEqual([]);
  });

  it('reports a corrupt index instead of silently overwriting it', () => {
    const root = tempRoot();
    const store = new SceneImageStore(root);
    fs.mkdirSync(path.join(root, 'images'), { recursive: true });
    fs.writeFileSync(path.join(root, 'images', 'index.json'), '{ broken', 'utf8');
    expect(() => store.list()).toThrowError(/场景图库索引损坏/);
  });
});

describe('scene-image actions', () => {
  it('returns a readable error when workflowPath is not configured or the file is missing', async () => {
    const storage = new TavernStorage(tempRoot());
    storage.saveConfig({ imageGeneration: { enabled: true } });
    const notConfigured = await generateSceneImage(storage, { prompt: 'a cat' });
    expect(notConfigured).toHaveProperty('error');
    expect((notConfigured as { error: string }).error).toContain('未配置 ComfyUI workflow');

    storage.saveConfig({
      imageGeneration: { enabled: true, workflowPath: path.join(storage.rootDir, 'nope.json') },
    });
    const missingFile = await generateSceneImage(storage, { prompt: 'a cat' });
    expect(missingFile).toHaveProperty('error');
    expect((missingFile as { error: string }).error).toContain('未找到 ComfyUI workflow 文件');

    storage.saveConfig({ imageGeneration: { enabled: false, workflowPath: path.join(storage.rootDir, 'nope.json') } });
    const disabled = await generateSceneImage(storage, { prompt: 'a cat' });
    expect((disabled as { error: string }).error).toContain('已关闭');
  });

  it('generates from the latest story turn, stores metadata, lists, gets and deletes', async () => {
    const root = tempRoot();
    const storage = new TavernStorage(root);
    const workflowPath = writeWorkflowFile(root);
    storage.saveConfig({
      activeCardId: 'card-rain',
      activeChatSlots: {},
      imageGeneration: {
        endpoint: 'http://mock-comfy:8188',
        workflowPath,
        timeoutMs: 5000,
        pollIntervalMs: 1,
        maxImages: 10,
      },
    });
    const storyLog = new StoryLogStore(root);
    const turn = storyLog.appendTurn('card-rain', { narrative: '雨夜的竹林里，少女回头望向灯火。' });
    const { fetchImpl, state, png } = makeMockFetch();

    const saved = await generateSceneImage(storage, {}, { fetch: fetchImpl, sleep: noSleep });
    expect(saved).not.toHaveProperty('error');
    const ok = saved as { image: SceneImageRecord; dataUrl: string };
    expect(ok.image.turnId).toBe(turn.turnId);
    expect(ok.image.prompt).toBe('雨夜的竹林里，少女回头望向灯火。');
    expect(ok.image.width).toBe(512);
    expect(ok.image.height).toBe(512);
    expect(ok.image.workflow).toBe(workflowPath);
    expect(ok.image.promptId).toBe('pid-123');
    expect(Number.isInteger(ok.image.seed)).toBe(true);
    expect(ok.image.bytes).toBe(png.length);
    expect(ok.dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    expect(fs.existsSync(path.join(root, 'images', ok.image.fileName))).toBe(true);

    const submitted = state.submitted as unknown as { prompt: SceneImageWorkflow };
    expect(submitted.prompt.pos.inputs.text).toBe('雨夜的竹林里，少女回头望向灯火。');
    expect(submitted.prompt.neg.inputs.text).toBe('worst quality, lowres');
    expect(submitted.prompt.sampler.inputs.seed).toBe(ok.image.seed);

    expect(await listSceneImages(storage, {})).toEqual({ images: [ok.image] });
    const byTurn = (await listSceneImages(storage, { turnId: turn.turnId })) as { images: SceneImageRecord[] };
    expect(byTurn.images.map((item) => item.id)).toEqual([ok.image.id]);
    expect(await listSceneImages(storage, { turnId: 'other-turn' })).toEqual({ images: [] });

    const got = await getSceneImage(storage, { id: ok.image.id });
    expect(got).toHaveProperty('image.id', ok.image.id);
    expect((got as { dataUrl: string }).dataUrl).toBe(ok.dataUrl);
    expect(await getSceneImage(storage, { id: 'missing-id' })).toHaveProperty('error');
    expect(await getSceneImage(storage, {})).toHaveProperty('error');

    const deleted = await deleteSceneImage(storage, { id: ok.image.id });
    expect(deleted).toEqual({ ok: true, deleted: true });
    expect(fs.existsSync(path.join(root, 'images', ok.image.fileName))).toBe(false);
    expect(await listSceneImages(storage, {})).toEqual({ images: [] });
    expect(await deleteSceneImage(storage, { id: ok.image.id })).toEqual({ ok: true, deleted: false });
  });

  it('prefers turn.scenePrompt, resolves explicit turnId, and attaches the latest turn to explicit prompts', async () => {
    const root = tempRoot();
    const storage = new TavernStorage(root);
    const workflowPath = writeWorkflowFile(root);
    storage.saveConfig({
      activeCardId: 'card-scene',
      activeChatSlots: {},
      imageGeneration: {
        endpoint: 'http://mock-comfy:8188',
        workflowPath,
        timeoutMs: 5000,
        pollIntervalMs: 1,
      },
    });
    const storyLog = new StoryLogStore(root);
    const first = storyLog.appendTurn('card-scene', {
      narrative: '第一回合叙述',
      scenePrompt: '自定义场景提示词，雨夜灯火',
    } as Parameters<StoryLogStore['appendTurn']>[1]);
    const second = storyLog.appendTurn('card-scene', { narrative: '第二回合叙述' });
    expect(deriveScenePromptFromTurn(first)).toBe('自定义场景提示词，雨夜灯火');

    const mock1 = makeMockFetch();
    const res1 = (await generateSceneImage(storage, { turnId: first.turnId }, { fetch: mock1.fetchImpl, sleep: noSleep })) as {
      image: SceneImageRecord;
    };
    expect(res1.image.prompt).toBe('自定义场景提示词，雨夜灯火');
    expect(res1.image.turnId).toBe(first.turnId);

    const mock2 = makeMockFetch({ png: Buffer.from('second-image-bytes'), promptId: 'pid-2' });
    const res2 = (await generateSceneImage(storage, { prompt: '手动提示词' }, { fetch: mock2.fetchImpl, sleep: noSleep })) as {
      image: SceneImageRecord;
    };
    expect(res2.image.prompt).toBe('手动提示词');
    expect(res2.image.turnId).toBe(second.turnId);

    // explicit turnId with explicit prompt keeps the given turnId even if it is not in the log
    const mock3 = makeMockFetch({ png: Buffer.from('third-image-bytes'), promptId: 'pid-3' });
    const res3 = (await generateSceneImage(storage, { prompt: '手动', turnId: 'turn-custom' }, { fetch: mock3.fetchImpl, sleep: noSleep })) as {
      image: SceneImageRecord;
    };
    expect(res3.image.turnId).toBe('turn-custom');

    const missingTurn = await generateSceneImage(storage, { turnId: 'turn-not-found' });
    expect(missingTurn).toHaveProperty('error');
    expect((missingTurn as { error: string }).error).toContain('找不到指定的剧情回合');
  });

  it('reports no-story errors and prunes to maxImages after successful generations', async () => {
    const root = tempRoot();
    const storage = new TavernStorage(root);
    const workflowPath = writeWorkflowFile(root);
    storage.saveConfig({
      activeCardId: 'card-empty',
      imageGeneration: {
        endpoint: 'http://mock-comfy:8188',
        workflowPath,
        timeoutMs: 5000,
        pollIntervalMs: 1,
        maxImages: 2,
      },
    });
    const noStory = await generateSceneImage(storage, {});
    expect(noStory).toHaveProperty('error');
    expect((noStory as { error: string }).error).toContain('当前剧情还没有可用的回合文本');

    const storyLog = new StoryLogStore(root);
    const turn = storyLog.appendTurn('card-empty', { narrative: '场景叙述文本' });
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const mock = makeMockFetch({ png: Buffer.from(`prune-img-${index}`), promptId: `pid-${index}` });
      const result = (await generateSceneImage(
        storage,
        { prompt: `prompt-${index}`, turnId: turn.turnId },
        { fetch: mock.fetchImpl, sleep: noSleep },
      )) as { image: SceneImageRecord };
      ids.push(result.image.id);
    }
    const listed = (await listSceneImages(storage, {})) as { images: SceneImageRecord[] };
    expect(listed.images.map((item) => item.id)).toEqual([ids[2], ids[1]]);
    expect(fs.existsSync(path.join(root, 'images', `${ids[0]}.png`))).toBe(false);
  });
});

// Live compatibility test with a real local ComfyUI; opt-in only so normal test runs stay hermetic.
// Usage (PowerShell):
//   $env:TAVERN_COMFY_LIVE='1'; $env:TAVERN_COMFY_WORKFLOW='C:\path\to\workflow.json';
//   npx vitest run tests/scene-image.test.ts -t "live ComfyUI"
const LIVE_WORKFLOW = process.env.TAVERN_COMFY_WORKFLOW;
const LIVE_ENDPOINT = process.env.TAVERN_COMFY_ENDPOINT || 'http://127.0.0.1:8188';
const LIVE_ENABLED = process.env.TAVERN_COMFY_LIVE === '1' && !!LIVE_WORKFLOW;

describe.skipIf(!LIVE_ENABLED)('live ComfyUI compatibility', () => {
  it('generates a real image with the configured workflow', async () => {
    const config = resolveSceneImageConfig({
      workflowPath: LIVE_WORKFLOW,
      endpoint: LIVE_ENDPOINT,
      timeoutMs: 240000,
      pollIntervalMs: 1000,
    });
    const result = await generateWithComfyUi(config, {
      prompt: 'masterpiece, best quality, 1girl, solo, night, rain, bamboo forest, warm lantern light',
      negativePrompt: 'worst quality, low quality, watermark, text',
      seed: 123456789,
      width: 768,
      height: 1024,
      steps: 12,
      cfg: 4,
    });
    expect(result.bytes.length).toBeGreaterThan(1000);
    expect(result.mime).toBe('image/png');
    expect(result.promptId).toBeTruthy();
    expect(result.width).toBe(768);
    expect(result.height).toBe(1024);
  }, 300000);
});
