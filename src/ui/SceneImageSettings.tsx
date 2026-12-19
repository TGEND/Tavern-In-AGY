import React, { useEffect, useState } from 'react';

interface SceneImageSettingsProps {
  config?: Record<string, unknown>;
  onSave: (next: Record<string, unknown>) => Promise<unknown> | unknown;
}

/**
 * Compact settings for the ComfyUI scene/CG generator.
 * Stored under config.imageGeneration and read by src/core/scene-image.ts.
 */
export function SceneImageSettings({ config, onSave }: SceneImageSettingsProps) {
  const raw = config ?? {};
  const [enabled, setEnabled] = useState(raw.enabled !== false);
  const [endpoint, setEndpoint] = useState(
    typeof raw.endpoint === 'string' && raw.endpoint.trim() ? raw.endpoint : 'http://127.0.0.1:8188',
  );
  const [workflowPath, setWorkflowPath] = useState(
    typeof raw.workflowPath === 'string' ? raw.workflowPath : '',
  );
  const [timeoutMs, setTimeoutMs] = useState(
    typeof raw.timeoutMs === 'number' && raw.timeoutMs > 0 ? String(raw.timeoutMs) : '180000',
  );
  const [maxImages, setMaxImages] = useState(
    typeof raw.maxImages === 'number' && raw.maxImages > 0 ? String(raw.maxImages) : '60',
  );
  const [styleNegative, setStyleNegative] = useState(
    typeof raw.styleNegative === 'string' ? raw.styleNegative : '',
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const configKey = JSON.stringify(config ?? {});
  useEffect(() => {
    const current = (JSON.parse(configKey) ?? {}) as Record<string, unknown>;
    setEnabled(current.enabled !== false);
    setEndpoint(typeof current.endpoint === 'string' && current.endpoint.trim() ? current.endpoint : 'http://127.0.0.1:8188');
    setWorkflowPath(typeof current.workflowPath === 'string' ? current.workflowPath : '');
    setTimeoutMs(typeof current.timeoutMs === 'number' && current.timeoutMs > 0 ? String(current.timeoutMs) : '180000');
    setMaxImages(typeof current.maxImages === 'number' && current.maxImages > 0 ? String(current.maxImages) : '60');
    setStyleNegative(typeof current.styleNegative === 'string' ? current.styleNegative : '');
  }, [configKey]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setMessage('');
    try {
      const timeout = Number.parseInt(timeoutMs, 10);
      const max = Number.parseInt(maxImages, 10);
      const next: Record<string, unknown> = {
        ...raw,
        enabled,
        endpoint: endpoint.trim() || 'http://127.0.0.1:8188',
        workflowPath: workflowPath.trim(),
        timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 180000,
        maxImages: Number.isFinite(max) && max > 0 ? max : 60,
        styleNegative,
      };
      await onSave(next);
      setMessage('已保存。场景图生成使用本地 ComfyUI，不消耗 Antigravity 模型额度。');
    } catch (err) {
      setMessage(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="card-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div>
        <strong>场景 / CG 生图（本地 ComfyUI）</strong>
        <div className="muted" style={{ marginTop: 3 }}>
          填入 ComfyUI 的 API-format workflow 文件路径；DSH 酒馆导出的 `.tavern-comfy-v1.json` 包装格式也可直接使用。
          在右侧栏切到「场景图」页即可按当前楼层生成、查看图库。
        </div>
      </div>
      <div className="row">
        <span>启用生图功能</span>
        <label className="st-switch">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span className="st-slider" />
        </label>
      </div>
      <div className="row">
        <span style={{ width: 130, flexShrink: 0 }}>ComfyUI 地址</span>
        <input
          className="input"
          style={{ flex: 1, minWidth: 180 }}
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="http://127.0.0.1:8188"
        />
      </div>
      <div className="row">
        <span style={{ width: 130, flexShrink: 0 }}>Workflow 文件路径</span>
        <input
          className="input"
          style={{ flex: 1, minWidth: 180 }}
          value={workflowPath}
          onChange={(e) => setWorkflowPath(e.target.value)}
          placeholder="例如 C:/path/to/workflow.json 或 DSH 的 .tavern-comfy-v1.json"
        />
      </div>
      <div className="row">
        <span style={{ width: 130, flexShrink: 0 }}>超时（毫秒）/ 最多保留</span>
        <input className="input" style={{ width: 90 }} type="number" min={5000} step={1000} value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} />
        <input className="input" style={{ width: 70 }} type="number" min={1} max={500} value={maxImages} onChange={(e) => setMaxImages(e.target.value)} />
      </div>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <span style={{ width: 130, flexShrink: 0 }}>默认负向提示词</span>
        <textarea
          className="textarea"
          style={{ flex: 1, minHeight: 58 }}
          value={styleNegative}
          onChange={(e) => setStyleNegative(e.target.value)}
          placeholder="留空则保留 workflow 原有负向提示词"
        />
      </div>
      <div className="row">
        <button className="btn btn-primary" type="button" disabled={saving} onClick={() => void save()}>
          {saving ? '保存中…' : '保存生图设置'}
        </button>
        {message && <span className="muted">{message}</span>}
      </div>
    </div>
  );
}
