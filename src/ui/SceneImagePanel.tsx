import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SceneImageRecord } from '../core/scene-image';

/**
 * Scene / CG image panel for the TavernInAGY side pane.
 *
 * Wiring (Lead):
 *   <SceneImagePanel
 *     callAction={(action, params) => callAppTool(appRef.current!, action, params)}
 *     turnId={latestTurnId}
 *     promptSeed={latestScenePrompt}
 *   />
 *
 * The component never imports app-rpc or any host global; all effects go through `callAction`
 * using these four action names:
 *   story_app_generate_scene_image / story_app_list_scene_images /
 *   story_app_get_scene_image / story_app_delete_scene_image
 *
 * All visual rules use `.scene-image-*` classes. A scoped <style> block is embedded so the panel
 * works out of the box; styles.css / theme rules can override any of them.
 */

export interface SceneImageActionResponse {
  isError?: boolean;
  structuredContent?: unknown;
  error?: string;
  content?: Array<{ type?: string; text?: string }>;
  [key: string]: unknown;
}

export interface SceneImagePanelProps {
  callAction: (
    action: string,
    params?: Record<string, unknown>,
  ) => Promise<SceneImageActionResponse | null | undefined>;
  /** Current story turn id: filters the gallery and is attached to generated images. */
  turnId?: string;
  /** Initial prompt text (typically the latest turn's scene/narrative excerpt). */
  promptSeed?: string;
  disabled?: boolean;
  className?: string;
}

const ACTIONS = {
  generate: 'story_app_generate_scene_image',
  list: 'story_app_list_scene_images',
  get: 'story_app_get_scene_image',
  delete: 'story_app_delete_scene_image',
} as const;

const MAX_PROMPT_LENGTH = 1500;
const DATA_URL_CACHE_LIMIT = 8;

const PANEL_CSS = `
.scene-image-panel { display:flex; flex-direction:column; gap:8px; padding:10px; border:1px solid rgba(127,127,127,.28); border-radius:10px; background:rgba(127,127,127,.06); color:inherit; font-size:13px; box-sizing:border-box; }
.scene-image-panel * { box-sizing:border-box; }
.scene-image-header { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.scene-image-title { font-size:14px; }
.scene-image-actions { display:flex; gap:6px; flex-wrap:wrap; }
.scene-image-btn { padding:4px 10px; border-radius:6px; border:1px solid rgba(127,127,127,.4); background:transparent; color:inherit; cursor:pointer; font-size:12px; line-height:1.5; }
.scene-image-btn:disabled { opacity:.5; cursor:not-allowed; }
.scene-image-btn-primary { background:rgba(99,102,241,.9); border-color:transparent; color:#fff; }
.scene-image-btn-danger { color:#ef4444; }
.scene-image-error { padding:6px 8px; border-radius:6px; background:rgba(239,68,68,.12); color:#ef4444; white-space:pre-wrap; word-break:break-word; font-size:12px; }
.scene-image-notice { padding:6px 8px; border-radius:6px; background:rgba(34,197,94,.12); color:#16a34a; font-size:12px; }
.scene-image-stage { position:relative; min-height:120px; display:flex; align-items:center; justify-content:center; background:rgba(0,0,0,.25); border-radius:8px; overflow:hidden; }
.scene-image-current { display:block; width:auto; max-width:100%; height:auto; max-height:70vh; object-fit:contain; }
.scene-image-placeholder, .scene-image-gallery-empty { padding:24px 12px; color:#888; text-align:center; font-size:12px; }
.scene-image-loading { position:absolute; right:8px; bottom:8px; padding:2px 8px; border-radius:999px; background:rgba(0,0,0,.6); color:#fff; font-size:11px; }
.scene-image-meta { color:#888; font-size:11px; word-break:break-word; }
.scene-image-prompt-label { font-size:12px; color:#999; }
.scene-image-prompt { width:100%; resize:vertical; min-height:64px; padding:8px; border-radius:6px; border:1px solid rgba(127,127,127,.4); background:rgba(0,0,0,.2); color:inherit; font:inherit; font-size:12px; line-height:1.5; }
.scene-image-prompt-footer { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.scene-image-counter { color:#888; font-size:11px; }
.scene-image-gallery-head { font-size:12px; color:#999; }
.scene-image-gallery { display:flex; gap:6px; overflow-x:auto; padding-bottom:4px; }
.scene-image-thumb { flex:0 0 150px; display:flex; flex-direction:column; align-items:flex-start; gap:4px; text-align:left; padding:6px 8px; border-radius:6px; border:1px solid rgba(127,127,127,.3); background:transparent; color:inherit; cursor:pointer; font-size:11px; }
.scene-image-thumb.active { border-color:#6366f1; background:rgba(99,102,241,.15); }
.scene-image-thumb:disabled { opacity:.5; cursor:not-allowed; }
.scene-image-thumb-prompt { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; line-height:1.35; word-break:break-word; }
.scene-image-thumb-meta { color:#888; font-size:10px; }
`;

function textOfError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return '未知错误';
}

function truncatePrompt(text: string): string {
  return typeof text === 'string' ? text.slice(0, MAX_PROMPT_LENGTH) : '';
}

function formatTime(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 19);
  try {
    return date.toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso.slice(0, 19);
  }
}

function shortId(id: unknown): string {
  const text = typeof id === 'string' ? id : '';
  return text.length > 14 ? `${text.slice(0, 12)}…` : text;
}

/** Extracts the handler payload from an MCP app-action response (structuredContent or JSON text). */
function readPayload(response: SceneImageActionResponse | null | undefined): Record<string, unknown> | null {
  if (!response || typeof response !== 'object') return null;
  const structured = response.structuredContent;
  if (structured && typeof structured === 'object' && !Array.isArray(structured)) {
    let payload = structured as Record<string, unknown>;
    if (payload.result && typeof payload.result === 'object' && !Array.isArray(payload.result)) {
      payload = payload.result as Record<string, unknown>;
    } else if (
      payload.data &&
      typeof payload.data === 'object' &&
      !Array.isArray(payload.data) &&
      !('image' in payload) &&
      !('images' in payload) &&
      !('ok' in payload) &&
      !('error' in payload)
    ) {
      payload = payload.data as Record<string, unknown>;
    }
    return payload;
  }
  if (Array.isArray(response.content)) {
    for (const item of response.content) {
      if (item && item.type === 'text' && typeof item.text === 'string') {
        try {
          const parsed: unknown = JSON.parse(item.text);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // plain text error, handled below
        }
      }
    }
  }
  if (typeof response.error === 'string' && response.error) return { error: response.error };
  return null;
}

function payloadError(
  response: SceneImageActionResponse | null | undefined,
  payload: Record<string, unknown> | null,
): string | null {
  if (payload && typeof payload.error === 'string' && payload.error) return payload.error;
  if (response && typeof response.error === 'string' && response.error) return response.error;
  if (response?.isError) {
    if (Array.isArray(response.content)) {
      for (const item of response.content) {
        if (item && item.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
          return item.text.trim();
        }
      }
    }
    return '操作失败（服务端返回 isError）';
  }
  return null;
}

function isRecord(value: unknown): value is SceneImageRecord {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string';
}

export function SceneImagePanel({
  callAction,
  turnId,
  promptSeed,
  disabled = false,
  className,
}: SceneImagePanelProps) {
  const [images, setImages] = useState<SceneImageRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [current, setCurrent] = useState<{ image: SceneImageRecord; dataUrl: string } | null>(null);
  const [prompt, setPrompt] = useState<string>(() => truncatePrompt(promptSeed ?? ''));
  const [loadingList, setLoadingList] = useState(false);
  const [loadingImage, setLoadingImage] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showingAll, setShowingAll] = useState(false);
  const promptFieldId = useId();

  const callActionRef = useRef(callAction);
  callActionRef.current = callAction;
  const promptSeedRef = useRef(promptSeed);
  promptSeedRef.current = promptSeed;
  const mountedRef = useRef(true);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const promptDirtyRef = useRef(false);
  const listSeqRef = useRef(0);
  const selectSeqRef = useRef(0);
  const dataUrlCacheRef = useRef<Map<string, string>>(new Map());

  const rememberDataUrl = useCallback((id: string, dataUrl: string) => {
    const cache = dataUrlCacheRef.current;
    cache.delete(id);
    cache.set(id, dataUrl);
    while (cache.size > DATA_URL_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (typeof oldest !== 'string') break;
      cache.delete(oldest);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // promptSeed changes (e.g. new turn text from the parent) prefill the prompt field.
  useEffect(() => {
    promptDirtyRef.current = false;
    setPrompt(truncatePrompt(promptSeed ?? ''));
  }, [promptSeed]);

  // Selecting an image: load its dataUrl (or use the small cache) and optionally prefill prompt.
  const selectImage = useCallback(
    async (id: string, applyPrompt: boolean) => {
      const seq = ++selectSeqRef.current;
      setSelectedId(id);
      selectedIdRef.current = id;
      setError(null);

      const cached = dataUrlCacheRef.current.get(id);
      const cachedRecord = imagesRef.current.find((item) => item.id === id);
      if (cached && cachedRecord) {
        setCurrent({ image: cachedRecord, dataUrl: cached });
        setLoadingImage(false);
        if (applyPrompt || (!promptSeedRef.current?.trim() && !promptDirtyRef.current)) {
          setPrompt(truncatePrompt(cachedRecord.prompt ?? ''));
          promptDirtyRef.current = false;
        }
        return;
      }

      setLoadingImage(true);
      try {
        const response = await callActionRef.current(ACTIONS.get, { id });
        if (!mountedRef.current || seq !== selectSeqRef.current) return;
        const payload = readPayload(response);
        const err = payloadError(response, payload);
        if (err) {
          setError(`加载场景图失败：${err}`);
          return;
        }
        if (!payload || !isRecord(payload.image) || typeof payload.dataUrl !== 'string') {
          setError('加载场景图失败：服务端返回格式不正确');
          return;
        }
        const image = payload.image;
        const dataUrl = payload.dataUrl;
        rememberDataUrl(image.id, dataUrl);
        setCurrent({ image, dataUrl });
        setSelectedId(image.id);
        selectedIdRef.current = image.id;
        if (applyPrompt || (!promptSeedRef.current?.trim() && !promptDirtyRef.current)) {
          setPrompt(truncatePrompt(image.prompt ?? ''));
          promptDirtyRef.current = false;
        }
      } catch (caught) {
        if (mountedRef.current && seq === selectSeqRef.current) {
          setError(`加载场景图失败：${textOfError(caught)}`);
        }
      } finally {
        if (mountedRef.current && seq === selectSeqRef.current) setLoadingImage(false);
      }
    },
    [rememberDataUrl],
  );

  // Lists the gallery (filtered by turnId); falls back to all recent images when the turn has none.
  const loadList = useCallback(
    async (options: { preferId?: string | null } = {}) => {
      const seq = ++listSeqRef.current;
      setLoadingList(true);
      setError(null);
      try {
        const params: Record<string, unknown> = {};
        if (turnId) params.turnId = turnId;
        let response = await callActionRef.current(ACTIONS.list, params);
        let payload = readPayload(response);
        let err = payloadError(response, payload);
        if (err) {
          if (mountedRef.current && seq === listSeqRef.current) setError(`加载图库失败：${err}`);
          return;
        }
        let list: unknown[] = Array.isArray(payload?.images) ? (payload.images as unknown[]) : [];
        let fallbackToAll = false;
        if (list.length === 0 && turnId) {
          response = await callActionRef.current(ACTIONS.list, {});
          payload = readPayload(response);
          err = payloadError(response, payload);
          if (err) {
            if (mountedRef.current && seq === listSeqRef.current) setError(`加载图库失败：${err}`);
            return;
          }
          list = Array.isArray(payload?.images) ? (payload.images as unknown[]) : [];
          fallbackToAll = true;
        }
        if (!mountedRef.current || seq !== listSeqRef.current) return;
        const nextImages = list.filter(isRecord);
        setImages(nextImages);
        imagesRef.current = nextImages;
        setShowingAll(fallbackToAll);

        const preferred = options.preferId ?? selectedIdRef.current;
        let nextId: string | null = null;
        if (preferred && nextImages.some((item) => item.id === preferred)) {
          nextId = preferred;
        } else {
          const sameTurn = turnId ? nextImages.find((item) => item.turnId === turnId) : undefined;
          nextId = sameTurn?.id ?? nextImages[0]?.id ?? null;
        }
        if (!nextId) {
          selectSeqRef.current += 1;
          setSelectedId(null);
          selectedIdRef.current = null;
          setCurrent(null);
          setLoadingImage(false);
        } else {
          await selectImage(nextId, false);
        }
      } catch (caught) {
        if (mountedRef.current && seq === listSeqRef.current) {
          setError(`加载图库失败：${textOfError(caught)}`);
        }
      } finally {
        if (mountedRef.current && seq === listSeqRef.current) setLoadingList(false);
      }
    },
    [turnId, selectImage],
  );

  // Turn changes reset local selection/prompt state.
  useEffect(() => {
    selectedIdRef.current = null;
    setSelectedId(null);
    setCurrent(null);
    setImages([]);
    imagesRef.current = [];
    setShowingAll(false);
    setError(null);
    setNotice(null);
    promptDirtyRef.current = false;
    setPrompt(truncatePrompt(promptSeedRef.current ?? ''));
  }, [turnId]);

  // Load/reload the gallery when the turn changes, the panel becomes enabled, or on mount.
  useEffect(() => {
    if (disabled) return;
    void loadList({ preferId: null });
  }, [turnId, disabled, loadList]);

  const handleRefresh = () => {
    if (disabled || loadingList || generating || deleting) return;
    setNotice(null);
    void loadList({ preferId: selectedIdRef.current });
  };

  const handleGenerate = async () => {
    if (disabled || generating || deleting) return;
    const text = prompt.trim();
    const params: Record<string, unknown> = {};
    if (turnId) params.turnId = turnId;
    if (text) params.prompt = text;
    setGenerating(true);
    setError(null);
    setNotice('正在请求本地 ComfyUI 生成场景图，请稍候…');
    try {
      const response = await callActionRef.current(ACTIONS.generate, params);
      if (!mountedRef.current) return;
      const payload = readPayload(response);
      const err = payloadError(response, payload);
      if (err) {
        setError(`生成失败：${err}`);
        setNotice(null);
        return;
      }
      if (!payload || !isRecord(payload.image) || typeof payload.dataUrl !== 'string') {
        setError('生成失败：服务端返回格式不正确');
        setNotice(null);
        return;
      }
      const image = payload.image;
      const dataUrl = payload.dataUrl;
      const nextImages = [image, ...imagesRef.current.filter((item) => item.id !== image.id)];
      rememberDataUrl(image.id, dataUrl);
      setImages(nextImages);
      imagesRef.current = nextImages;
      setSelectedId(image.id);
      selectedIdRef.current = image.id;
      setCurrent({ image, dataUrl });
      setPrompt(truncatePrompt(image.prompt ?? text));
      promptDirtyRef.current = false;
      setShowingAll(false);
      setNotice('场景图已生成');
      setError(null);
    } catch (caught) {
      if (mountedRef.current) {
        setError(`生成失败：${textOfError(caught)}`);
        setNotice(null);
      }
    } finally {
      if (mountedRef.current) setGenerating(false);
    }
  };

  const handleDelete = async () => {
    const target =
      current?.image ?? (selectedIdRef.current ? imagesRef.current.find((item) => item.id === selectedIdRef.current) : undefined);
    if (!target || disabled || deleting || generating) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await callActionRef.current(ACTIONS.delete, { id: target.id });
      if (!mountedRef.current) return;
      const payload = readPayload(response);
      const err = payloadError(response, payload);
      if (err) {
        setError(`删除失败：${err}`);
        return;
      }
      if (!payload || payload.ok !== true) {
        setError('删除失败：服务端未确认删除');
        return;
      }
      dataUrlCacheRef.current.delete(target.id);
      const remaining = imagesRef.current.filter((item) => item.id !== target.id);
      setImages(remaining);
      imagesRef.current = remaining;
      setNotice('已删除当前场景图');
      if (remaining.length > 0) {
        await selectImage(remaining[0].id, false);
      } else {
        selectSeqRef.current += 1;
        setSelectedId(null);
        selectedIdRef.current = null;
        setCurrent(null);
        setLoadingImage(false);
      }
    } catch (caught) {
      if (mountedRef.current) setError(`删除失败：${textOfError(caught)}`);
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  const busy = loadingList || generating || deleting;
  const selected = current?.image.id === selectedId ? current.image : null;

  return (
    <section
      className={`scene-image-panel${className ? ` ${className}` : ''}`}
      aria-label="场景/CG 生图"
    >
      <style>{PANEL_CSS}</style>
      <header className="scene-image-header">
        <strong className="scene-image-title">场景 / CG 生图</strong>
        <div className="scene-image-actions">
          <button
            type="button"
            className="scene-image-btn"
            onClick={handleRefresh}
            disabled={disabled || busy}
            title="刷新图库"
          >
            {loadingList ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="scene-image-btn scene-image-btn-danger"
            onClick={() => void handleDelete()}
            disabled={disabled || !current || generating || deleting}
            title="删除当前场景图"
          >
            {deleting ? '删除中…' : '删除当前图'}
          </button>
        </div>
      </header>

      {error && (
        <div className="scene-image-error" role="alert">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="scene-image-notice" role="status">
          {notice}
        </div>
      )}

      <div className="scene-image-stage">
        {current ? (
          <img
            className="scene-image-current"
            src={current.dataUrl}
            alt={current.image.prompt || '场景图'}
            style={{ maxWidth: '100%', height: 'auto' }}
          />
        ) : (
          <div className="scene-image-placeholder">
            {loadingImage || loadingList
              ? '正在加载场景图…'
              : showingAll || !turnId
                ? '还没有场景图，输入提示词后点击「生成场景图」。'
                : '本回合还没有场景图，输入提示词后点击「生成场景图」。'}
          </div>
        )}
        {loadingImage && current && <div className="scene-image-loading">正在加载图片…</div>}
      </div>

      {current && (
        <div className="scene-image-meta">
          <span>生成于 {formatTime(current.image.createdAt)}</span>
          {current.image.width && current.image.height ? (
            <span>
              {' '}
              · {current.image.width}×{current.image.height}
            </span>
          ) : null}
          {typeof current.image.seed === 'number' ? <span> · seed {current.image.seed}</span> : null}
          {current.image.turnId ? <span> · 回合 {shortId(current.image.turnId)}</span> : null}
        </div>
      )}

      <label className="scene-image-prompt-label" htmlFor={promptFieldId}>
        提示词
      </label>
      <textarea
        id={promptFieldId}
        className="scene-image-prompt"
        value={prompt}
        onChange={(event) => {
          promptDirtyRef.current = true;
          setPrompt(event.target.value);
        }}
        placeholder="描述想生成的场景画面…留空则自动使用当前回合的场景/叙述文本"
        disabled={disabled || generating}
        rows={4}
        maxLength={MAX_PROMPT_LENGTH}
      />
      <div className="scene-image-prompt-footer">
        <span className="scene-image-counter">
          {prompt.length} / {MAX_PROMPT_LENGTH}
        </span>
        <button
          type="button"
          className="scene-image-btn scene-image-btn-primary"
          onClick={() => void handleGenerate()}
          disabled={disabled || generating || deleting}
        >
          {generating ? '生成中…' : selected || current ? '重新生成' : '生成场景图'}
        </button>
      </div>

      <div className="scene-image-gallery-head">
        <span>
          {showingAll ? '全部最近图库' : turnId ? '当前回合图库' : '图库'}（{images.length}）
        </span>
      </div>
      {images.length === 0 ? (
        <div className="scene-image-gallery-empty">暂无图片</div>
      ) : (
        <div className="scene-image-gallery" role="list" aria-label="场景图库">
          {images.map((image) => (
            <button
              key={image.id}
              type="button"
              role="listitem"
              className={`scene-image-thumb${selectedId === image.id ? ' active' : ''}`}
              onClick={() => {
                promptDirtyRef.current = false;
                void selectImage(image.id, true);
              }}
              disabled={disabled || generating || deleting}
              title={image.prompt || '(无提示词)'}
            >
              <span className="scene-image-thumb-prompt">{image.prompt || '(无提示词)'}</span>
              <span className="scene-image-thumb-meta">
                {formatTime(image.createdAt)}
                {image.turnId ? ` · ${shortId(image.turnId)}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export default SceneImagePanel;
