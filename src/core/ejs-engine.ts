import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  getQuickJS,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten';
import type { CharacterCard, Lorebook, Preset } from './types.js';

export interface EjsChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface EjsTemplateContext {
  statData: Record<string, unknown>;
  vars: Record<string, string>;
  card?: CharacterCard | null;
  lorebooks?: Lorebook[];
  userName?: string;
  chatMessages?: EjsChatMessage[];
}

const UNSAFE_VAR_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EJS_TIMEOUT_MS = 200;
const EJS_MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const EJS_MAX_STACK_BYTES = 128 * 1024;
const EJS_VM_MAX_REUSE = 50;

let cachedQuickJS: QuickJSWASMModule | null = null;
let cachedBootstrapScript: string | null = null;
let initPromise: Promise<void> | null = null;

interface PooledSandboxVm {
  runtime: QuickJSRuntime;
  context: QuickJSContext;
  uses: number;
}

let pooledVm: PooledSandboxVm | null = null;
let warnedNotInitialized = false;

export function hasEjsTemplate(text?: string | null): boolean {
  return typeof text === 'string' && text.includes('<%');
}

export function hasEjsInAssets(
  card?: CharacterCard | null,
  preset?: Preset | null,
  lorebooks?: Lorebook[],
): boolean {
  if (card) {
    if (
      hasEjsTemplate(card.description) ||
      hasEjsTemplate(card.personality) ||
      hasEjsTemplate(card.scenario) ||
      hasEjsTemplate(card.systemPrompt) ||
      hasEjsTemplate(card.postHistoryInstructions) ||
      hasEjsTemplate(card.firstMessage)
    ) {
      return true;
    }
    for (const alt of card.alternateGreetings ?? []) {
      if (hasEjsTemplate(alt)) return true;
    }
    for (const entry of card.embeddedLorebook?.entries ?? []) {
      if (hasEjsTemplate(entry.content)) return true;
    }
  }
  if (preset) {
    for (const prompt of preset.prompts ?? []) {
      if (hasEjsTemplate(prompt.content)) return true;
    }
  }
  for (const book of lorebooks ?? []) {
    for (const entry of book.entries ?? []) {
      if (hasEjsTemplate(entry.content)) return true;
    }
  }
  return false;
}

export function isEjsSandboxReady(): boolean {
  return cachedQuickJS !== null && cachedBootstrapScript !== null;
}

function resolveVendorFilePaths(): { lodashPath: string; ejsPath: string } {
  const require = createRequire(import.meta.url);
  const lodashPath = require.resolve('lodash/lodash.min.js');
  const ejsEntry = require.resolve('ejs');
  const candidates = [
    path.resolve(path.dirname(ejsEntry), '../../ejs.min.js'),
    path.resolve(path.dirname(ejsEntry), '../ejs.min.js'),
    path.resolve(path.dirname(ejsEntry), 'ejs.min.js'),
  ];
  const ejsPath = candidates.find((p) => fs.existsSync(p));
  if (!ejsPath) {
    throw new Error(`Could not locate ejs.min.js near ${ejsEntry}`);
  }
  return { lodashPath, ejsPath };
}

function buildSandboxBootstrapScript(lodashSrc: string, ejsSrc: string): string {
  return `
var window = globalThis;
var self = globalThis;
${lodashSrc}
;
${ejsSrc}
;
(function () {
  var UNSAFE_KEYS = { '__proto__': true, 'constructor': true, 'prototype': true };
  var RESERVED_VIEW_KEYS = { 'stat_data': true, 'display_data': true, 'delta_data': true };

  function isArrayIndexSegment(seg) {
    return /^\\d+$/.test(seg);
  }

  function parseLodashPath(pathStr) {
    if (!pathStr) return [];
    var parts = [];
    var i = 0;
    var buf = '';
    function flush() {
      if (buf.length > 0) {
        parts.push(buf);
        buf = '';
      }
    }
    while (i < pathStr.length) {
      var ch = pathStr[i];
      if (ch === '.') {
        flush();
        i += 1;
        continue;
      }
      if (ch === '[') {
        flush();
        var close = pathStr.indexOf(']', i + 1);
        if (close === -1) {
          buf += pathStr.slice(i);
          break;
        }
        var inner = pathStr.slice(i + 1, close).trim();
        if (
          inner.length >= 2 &&
          ((inner[0] === "'" && inner[inner.length - 1] === "'") ||
            (inner[0] === '"' && inner[inner.length - 1] === '"'))
        ) {
          inner = inner.slice(1, -1).replace(/\\\\(['"\\\\])/g, '$1');
        }
        if (inner.length > 0) parts.push(inner);
        i = close + 1;
        continue;
      }
      buf += ch;
      i += 1;
    }
    flush();
    return parts;
  }

  function getByDotPath(obj, dotPath) {
    if (!dotPath) return obj;
    var parts = parseLodashPath(dotPath);
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (UNSAFE_KEYS[part]) return undefined;
      if (cur === null || cur === undefined || typeof cur !== 'object') {
        return undefined;
      }
      if (Array.isArray(cur) && isArrayIndexSegment(part)) {
        cur = cur[Number(part)];
      } else if (Object.prototype.hasOwnProperty.call(cur, part)) {
        cur = cur[part];
      } else {
        return undefined;
      }
    }
    return cur;
  }

  function setByDotPath(obj, dotPath, value) {
    var parts = parseLodashPath(dotPath);
    if (parts.length === 0) return obj;
    for (var k = 0; k < parts.length; k++) {
      if (UNSAFE_KEYS[parts[k]]) return obj;
    }
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) {
      var seg = parts[i];
      var nextSeg = parts[i + 1];
      if (Array.isArray(cur) && isArrayIndexSegment(seg)) {
        var idx = Number(seg);
        if (!cur[idx] || typeof cur[idx] !== 'object') {
          cur[idx] = isArrayIndexSegment(nextSeg) ? [] : {};
        }
        cur = cur[idx];
      } else if (cur && typeof cur === 'object') {
        if (
          !Object.prototype.hasOwnProperty.call(cur, seg) ||
          cur[seg] === null ||
          cur[seg] === undefined ||
          typeof cur[seg] !== 'object'
        ) {
          cur[seg] = isArrayIndexSegment(nextSeg) ? [] : {};
        }
        cur = cur[seg];
      } else {
        return obj;
      }
    }
    var last = parts[parts.length - 1];
    if (Array.isArray(cur) && isArrayIndexSegment(last)) {
      cur[Number(last)] = value;
    } else if (cur && typeof cur === 'object') {
      cur[last] = value;
    }
    return obj;
  }

  globalThis.__tavernRenderEjs = function (payloadJson) {
    var payload = JSON.parse(payloadJson);
    var statData = payload.statData && typeof payload.statData === 'object' ? payload.statData : {};
    var vars = payload.vars && typeof payload.vars === 'object' ? payload.vars : {};
    var wiMap = payload.wiMap && typeof payload.wiMap === 'object' ? payload.wiMap : {};
    var charObj = payload.charObj && typeof payload.charObj === 'object' ? payload.charObj : {
      name: '',
      description: '',
      personality: '',
      scenario: '',
    };
    var chatMessages = Array.isArray(payload.chatMessages) ? payload.chatMessages : [];

    var variables = {};
    var varKeys = Object.keys(vars);
    for (var i = 0; i < varKeys.length; i++) {
      var vk = varKeys[i];
      if (!UNSAFE_KEYS[vk]) {
        variables[vk] = vars[vk];
      }
    }
    variables.stat_data = statData;
    variables.display_data = statData;
    variables.delta_data = {};
    // MVU exposes this wrapper variable from startup so card templates can gate
    // initialization-only prompts. Keep it in sync with the script sandbox.
    var initializedLorebooks = Object.prototype.hasOwnProperty.call(vars, 'initialized_lorebooks')
      ? vars.initialized_lorebooks
      : {};
    variables.initialized_lorebooks = initializedLorebooks;

    function getvar(key, opts) {
      var trimmed = String(key || '').trim();
      var fallback = opts && typeof opts === 'object' ? opts.defaults : undefined;
      if (!trimmed || UNSAFE_KEYS[trimmed]) return fallback;

      if (trimmed === 'stat_data' || trimmed === 'display_data') {
        return statData;
      }
      if (trimmed === 'delta_data') {
        return {};
      }
      if (trimmed === 'initialized_lorebooks' && !Object.prototype.hasOwnProperty.call(vars, trimmed)) {
        return initializedLorebooks;
      }
      if (trimmed.indexOf('stat_data.') === 0) {
        var subVal = getByDotPath(statData, trimmed.slice(10));
        return subVal !== undefined ? subVal : fallback;
      }
      if (trimmed.indexOf('display_data.') === 0) {
        var dispVal = getByDotPath(statData, trimmed.slice(13));
        return dispVal !== undefined ? dispVal : fallback;
      }
      if (Object.prototype.hasOwnProperty.call(vars, trimmed)) {
        return vars[trimmed];
      }
      var direct = getByDotPath(statData, trimmed);
      if (direct !== undefined) return direct;
      return fallback;
    }

    // ST-Prompt-Template scope aliases. TavernInAGY merges global/local/message variable trees,
    // so cards calling getMessageVar/getLocalVar/getGlobalVar read through the same getvar.
    function getMessageVar(key, opts) { return getvar(key, opts); }
    function getLocalVar(key, opts) { return getvar(key, opts); }
    function getGlobalVar(key, opts) { return getvar(key, opts); }

    // ST-Prompt-Template matchChatMessages(pattern, { start = -2, end = null, role = null, and = false }).
    // Ranges use inclusive, zero-based indices; negative values count from the end of the chat.
    function matchChatMessages(pattern, options) {
      var opts = options && typeof options === 'object' ? options : {};
      var total = chatMessages.length;
      if (!total || pattern === null || pattern === undefined) return false;
      var start = typeof opts.start === 'number' ? opts.start : -2;
      var end = typeof opts.end === 'number' ? opts.end : null;
      if (start < 0) start = total + start;
      if (end === null) end = total - 1;
      else if (end < 0) end = total + end;
      if (start < 0) start = 0;
      if (end >= total) end = total - 1;
      if (start > end) return false;
      var role = typeof opts.role === 'string' && opts.role ? opts.role : null;
      var texts = [];
      for (var ci = start; ci <= end; ci++) {
        var msg = chatMessages[ci];
        if (!msg || (role && msg.role !== role)) continue;
        var content = msg.content;
        if (typeof content !== 'string') content = content === null || content === undefined ? '' : String(content);
        texts.push(content);
      }
      if (!texts.length) return false;
      var patterns = Array.isArray(pattern) ? pattern : [pattern];
      if (!patterns.length) return false;
      function matchesOne(p, content) {
        if (p && Object.prototype.toString.call(p) === '[object RegExp]') {
          var flags = typeof p.flags === 'string' ? p.flags.replace(/g/g, '') : '';
          var re = new RegExp(p.source, flags);
          return re.test(content);
        }
        return content.indexOf(String(p)) >= 0;
      }
      function matchesAny(p) {
        for (var ti = 0; ti < texts.length; ti++) {
          if (matchesOne(p, texts[ti])) return true;
        }
        return false;
      }
      if (opts.and) {
        for (var pi = 0; pi < patterns.length; pi++) {
          if (!matchesAny(patterns[pi])) return false;
        }
        return true;
      }
      for (var pj = 0; pj < patterns.length; pj++) {
        if (matchesAny(patterns[pj])) return true;
      }
      return false;
    }

    function setvar(key, value) {
      var trimmed = String(key || '').trim();
      if (!trimmed || UNSAFE_KEYS[trimmed]) return;
      if (trimmed === 'stat_data' && value && typeof value === 'object' && !Array.isArray(value)) {
        var entries = Object.keys(value);
        for (var j = 0; j < entries.length; j++) {
          var ek = entries[j];
          if (!UNSAFE_KEYS[ek]) {
            statData[ek] = value[ek];
          }
        }
        return;
      }
      if (trimmed.indexOf('stat_data.') === 0) {
        setByDotPath(statData, trimmed.slice(10), value);
        return;
      }
      var strVal = String(value === null || value === undefined ? '' : value);
      vars[trimmed] = strVal;
      if (!RESERVED_VIEW_KEYS[trimmed]) {
        variables[trimmed] = strVal;
      }
    }

    function getwi(title) {
      var needle = String(title || '').trim().toLowerCase();
      if (!needle) return '';
      return Object.prototype.hasOwnProperty.call(wiMap, needle) ? wiMap[needle] : '';
    }

    function getchar() {
      return {
        name: charObj.name || '',
        description: charObj.description || '',
        personality: charObj.personality || '',
        scenario: charObj.scenario || '',
      };
    }

    var rendered = globalThis.ejs.render(
      payload.template,
      {
        getvar: getvar,
        getMessageVar: getMessageVar,
        getLocalVar: getLocalVar,
        getGlobalVar: getGlobalVar,
        matchChatMessages: matchChatMessages,
        setvar: setvar,
        getwi: getwi,
        getchar: getchar,
        variables: variables,
        stat_data: statData,
        display_data: statData,
        delta_data: {},
        user: payload.user,
        char: payload.char,
        _: globalThis._,
      },
      {
        outputFunctionName: 'print',
      }
    );

    return JSON.stringify({
      output: rendered === null || rendered === undefined ? '' : String(rendered),
      statData: statData,
      vars: vars,
    });
  };
})();
`;
}

export function disposeEjsSandbox(): void {
  if (!pooledVm) return;
  const vm = pooledVm;
  pooledVm = null;
  try {
    vm.runtime.removeInterruptHandler();
    vm.runtime.setMaxStackSize(0);
    vm.runtime.setMemoryLimit(-1);
  } catch {
    // ignore
  }
  try {
    vm.context.dispose();
  } catch {
    // ignore cleanup errors
  }
  try {
    vm.runtime.dispose();
  } catch {
    // ignore cleanup errors
  }
}

function getOrCreateSandboxVm(): PooledSandboxVm {
  if (pooledVm && pooledVm.uses < EJS_VM_MAX_REUSE) {
    return pooledVm;
  }
  disposeEjsSandbox();
  if (!cachedQuickJS || !cachedBootstrapScript) {
    throw new Error('EJS sandbox not initialized');
  }
  const runtime = cachedQuickJS.newRuntime();
  runtime.setMemoryLimit(EJS_MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(EJS_MAX_STACK_BYTES);
  const context = runtime.newContext();
  const bootResult = context.evalCode(cachedBootstrapScript, 'ejs-sandbox-bootstrap.js');
  if (bootResult.error) {
    const errText = context.dump(bootResult.error);
    bootResult.error.dispose();
    context.dispose();
    runtime.dispose();
    throw new Error(`Failed to bootstrap EJS sandbox: ${String(errText)}`);
  }
  bootResult.value.dispose();
  pooledVm = { runtime, context, uses: 0 };
  return pooledVm;
}

/**
 * Asynchronously initializes the QuickJS WASM sandbox for EJS rendering.
 * Idempotent and concurrency-safe. Call before synchronous `renderEjsTemplate()`
 * whenever a card/preset/lorebook may contain `<%` templates.
 */
export async function initEjsSandbox(): Promise<void> {
  if (isEjsSandboxReady()) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const [qjs, paths] = await Promise.all([
      getQuickJS(),
      Promise.resolve().then(() => resolveVendorFilePaths()),
    ]);
    const lodashSrc = fs.readFileSync(paths.lodashPath, 'utf8');
    const ejsSrc = fs.readFileSync(paths.ejsPath, 'utf8');
    cachedBootstrapScript = buildSandboxBootstrapScript(lodashSrc, ejsSrc);
    cachedQuickJS = qjs;
  })();
  try {
    await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function sanitizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeJsonValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_VAR_KEYS.has(k)) continue;
      out[k] = sanitizeJsonValue(v);
    }
    return out;
  }
  return value;
}

function syncRecordInPlace(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(source, key)) {
      delete target[key];
    }
  }
  for (const [k, v] of Object.entries(source)) {
    if (UNSAFE_VAR_KEYS.has(k)) continue;
    target[k] = sanitizeJsonValue(v);
  }
}

function normalizeChatMessages(messages?: EjsChatMessage[]): EjsChatMessage[] {
  if (!Array.isArray(messages)) return [];
  const out: EjsChatMessage[] = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const content = typeof m.content === 'string' ? m.content : String(m.content ?? '');
    const role: EjsChatMessage['role'] =
      m.role === 'assistant' || m.role === 'system' ? m.role : 'user';
    out.push({ role, content });
  }
  return out.slice(-200);
}

function buildLorebookLookup(lorebooks?: Lorebook[]): Record<string, string> {
  const wiMap: Record<string, string> = {};
  for (const book of lorebooks ?? []) {
    for (const entry of book.entries) {
      const needle = (entry.comment || '').trim().toLowerCase();
      if (needle && !UNSAFE_VAR_KEYS.has(needle) && !Object.hasOwn(wiMap, needle)) {
        wiMap[needle] = entry.content;
      }
    }
  }
  return wiMap;
}

/**
 * Generic ST-Prompt-Template (EJS) renderer executed inside an isolated QuickJS WASM sandbox.
 * Supports `<% ... %>`, `<%- ... %>`, `<%_ ... _%>`, `print(...)`, `@@preprocessing`,
 * `getvar(key, { defaults })`, scope aliases `getMessageVar/getLocalVar/getGlobalVar`,
 * `matchChatMessages(pattern, options)`, `setvar(key, val)`, `getwi(title)`, `getchar()`, and `_` (lodash).
 *
 * Security invariants:
 * - Zero host function bridges or host object references exposed to templates.
 * - Strict 200ms execution deadline, 16MB memory limit, and 128KB stack limit.
 * - Never falls back to host `ejs.render` / `new Function` if uninitialized.
 */
export function renderEjsTemplate(template: string, ctx: EjsTemplateContext): string {
  if (!template || !template.includes('<%')) {
    return template;
  }

  // Strip ST-Prompt-Template `@@preprocessing` marker line if present
  const cleaned = template.replace(/^\s*@@preprocessing\s*\r?\n?/i, '');

  if (!isEjsSandboxReady()) {
    if (!warnedNotInitialized) {
      warnedNotInitialized = true;
      console.warn('[TavernInAGY] EJS sandbox is not initialized; skipping EJS evaluation.');
    }
    return cleaned;
  }

  let vm: PooledSandboxVm;
  try {
    vm = getOrCreateSandboxVm();
  } catch {
    return cleaned;
  }

  const payloadJson = JSON.stringify({
    template: cleaned,
    statData: ctx.statData ?? {},
    vars: ctx.vars ?? {},
    chatMessages: normalizeChatMessages(ctx.chatMessages),
    wiMap: cleaned.includes('getwi') ? buildLorebookLookup(ctx.lorebooks) : {},
    charObj: {
      name: ctx.card?.name ?? '',
      description: ctx.card?.description ?? '',
      personality: ctx.card?.personality ?? '',
      scenario: ctx.card?.scenario ?? '',
    },
    user: ctx.userName ?? 'User',
    char: ctx.card?.name ?? '',
  });

  vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + EJS_TIMEOUT_MS));
  let payloadHandle: ReturnType<QuickJSContext['newString']> | null = null;
  let evalResult: ReturnType<QuickJSContext['evalCode']> | null = null;
  let failed = false;

  try {
    payloadHandle = vm.context.newString(payloadJson);
    vm.context.setProp(vm.context.global, '__tavernPayload', payloadHandle);
    payloadHandle.dispose();
    payloadHandle = null;

    evalResult = vm.context.evalCode(
      'globalThis.__tavernRenderEjs(globalThis.__tavernPayload)',
      'ejs-render.js',
    );
    if (evalResult.error) {
      failed = true;
      evalResult.error.dispose();
      evalResult = null;
      return cleaned;
    }

    const rawOut = vm.context.getString(evalResult.value);
    evalResult.value.dispose();
    evalResult = null;

    const parsed = JSON.parse(rawOut) as {
      output?: unknown;
      statData?: unknown;
      vars?: unknown;
    };

    if (parsed.statData && typeof parsed.statData === 'object' && !Array.isArray(parsed.statData)) {
      syncRecordInPlace(ctx.statData, parsed.statData as Record<string, unknown>);
    }
    if (parsed.vars && typeof parsed.vars === 'object' && !Array.isArray(parsed.vars)) {
      const nextVars: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.vars as Record<string, unknown>)) {
        if (UNSAFE_VAR_KEYS.has(k)) continue;
        nextVars[k] = String(v ?? '');
      }
      for (const k of Object.keys(ctx.vars)) {
        if (!Object.hasOwn(nextVars, k)) {
          delete ctx.vars[k];
        }
      }
      for (const [k, v] of Object.entries(nextVars)) {
        ctx.vars[k] = v;
      }
    }

    vm.uses += 1;
    return typeof parsed.output === 'string' ? parsed.output : cleaned;
  } catch {
    failed = true;
    return cleaned;
  } finally {
    if (payloadHandle) {
      try {
        payloadHandle.dispose();
      } catch {
        // ignore
      }
    }
    if (evalResult) {
      try {
        if ('value' in evalResult && evalResult.value) evalResult.value.dispose();
        if ('error' in evalResult && evalResult.error) evalResult.error.dispose();
      } catch {
        // ignore
      }
    }
    try {
      vm.runtime.removeInterruptHandler();
    } catch {
      // ignore
    }
    if (failed) {
      // Discard potentially polluted/interrupted VM immediately
      disposeEjsSandbox();
    } else {
      try {
        const clearRes = vm.context.evalCode('globalThis.__tavernPayload = "";', 'ejs-cleanup.js');
        if (clearRes.error) clearRes.error.dispose();
        else clearRes.value.dispose();
      } catch {
        disposeEjsSandbox();
      }
    }
  }
}
