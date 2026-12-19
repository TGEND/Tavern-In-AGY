import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { channel } from 'node:diagnostics_channel';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import * as lodash from 'lodash-es';
import * as zod4 from 'zod4';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { parseCharacterCardJson } from '../src/core/card-parser.js';
import { parsePresetJson } from '../src/core/preset-parser.js';
import { applyRegexScripts } from '../src/core/regex-engine.js';
import { withHelperScriptIds } from '../src/core/helper-scripts.js';
import { reloadSandboxDefaults, buildHelperScriptsStageHtml, buildSandboxedSrcDoc, sanitizeHelperScriptForInlineStage } from '../src/ui/sandbox-shim';
import { createChatApiFetch, replyToApiProxy } from '../src/ui/sandbox-api-proxy';
import { createContextEventSource, ST_EVENT_TYPES } from '../src/ui/st-context';
import { proxyChatApi, validateExternalProxyTargetUrl } from '../src/agy/external-api-proxy.js';
import { TavernStorage } from '../src/core/storage.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';

const buttons = [{ name: 'Menu', visible: true }, { name: 'Debug', visible: false }];
const menu = { enabled: true, buttons };

/** Execute each classic script separately, dispatching the browser error event on parse failure. */
function runStage(scripts: Parameters<typeof buildHelperScriptsStageHtml>[0] = [], readyState = 'loading') {
  const posted: Array<Record<string, any>> = [];
  const windowEvents = new EventTarget();
  const documentEvents = new EventTarget();
  const eventSource = createContextEventSource();
  const parent = {
    __TAVERN_ZOD4__: zod4,
    __TAVERN_RELOAD_DEFAULTS__: reloadSandboxDefaults,
    __TAVERN_LODASH__: lodash,
    postMessage: (msg: Record<string, unknown>) => posted.push(structuredClone(msg)),
    SillyTavern: { getContext: () => ({ eventSource }) },
  };
  const document = Object.assign(documentEvents, { readyState, baseURI: 'https://pane.example/', body: null });
  const nativeFetch = vi.fn(async () => new Response('native'));
  const frame = vm.createContext({
    parent, document, fetch: nativeFetch, Headers, Response, Request, URL, console,
    setTimeout, clearTimeout, addEventListener: windowEvents.addEventListener.bind(windowEvents),
  });
  frame.window = frame;
  const html = buildSandboxedSrcDoc(buildHelperScriptsStageHtml(scripts), {
    widgetId: 'stage', helperRuntime: true, charName: 'Alice', userName: 'User', statData: { hp: 5 }, chatSlot: 'slot2',
    worldbooks: [{ id: 'a', name: 'AliceBook', entries: [
      { uid: 1, comment: '[InitVar]', content: '{"hp": 1, "bag": {"coins": 7}, "name": "{{char}}",}' },
      { uid: 2, strategy: { keys: ['InitVar'] }, content: 'bag:\n  food: 2' },
    ] }],
    charWorldbookName: 'AliceBook', storyTurns: [{ index: 1, narrative: 'Opening' }],
  });
  for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    try { new vm.Script(js).runInContext(frame); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      windowEvents.dispatchEvent(Object.assign(new Event('error'), { error, message: error.message }));
    }
  }
  return {
    frame, parent, posted, nativeFetch, eventSource,
    ready: () => documentEvents.dispatchEvent(new Event('DOMContentLoaded')),
    message: (data: unknown, source: unknown = parent) =>
      windowEvents.dispatchEvent(Object.assign(new Event('message'), { data, source })),
    errors: () => posted.filter(msg => msg.type === 'tavern:scriptError').map(msg => [msg.scriptName, msg.message]),
  };
}

describe('classic helper script stages', () => {
  it('executes static module declarations while preserving ordinary JavaScript text', async () => {
    const content = [
      "import 'https://imports.example/side.js';",
      'import fallback, {',
      '  alpha, beta as renamed',
      "} from 'https://imports.example/named.js';",
      'import * as lib from "https://imports.example/lib.js";',
      'export const Schema = { text: "export const kept = 3;" };',
      'export let count = 0;',
      'export var total = 1;',
      'export function fn() { return ++count; }',
      'export async function read() { return fn() + total; }',
      'export class Test {}',
      'export default async function named() { return read(); }',
      'export { Schema,',
      '  count as counter };',
      'const template = `unchanged',
      "import 'https://template.example/no.js';",
      'export const example = 3;',
      'export { example };',
      '`;',
      "return [await named(), Schema.text, template, '</ScRiPt>'];",
    ].join('\n');
    const sanitized = sanitizeHelperScriptForInlineStage(content);
    expect(sanitized).not.toMatch(/<\/script>/i);
    expect(sanitized).toContain('// [stripped export]');
    const imported: string[] = [];
    const mockWindow = {
      __tavernImportModule: async (url: string) => {
        imported.push(url);
        return { default: 1, alpha: 2, beta: 3 };
      },
    };
    const result = await new vm.Script(`(async () => {\n${sanitized}\n})()`).runInNewContext({ window: mockWindow });
    expect(imported).toEqual([
      'https://imports.example/side.js',
      'https://imports.example/named.js',
      'https://imports.example/lib.js',
    ]);
    expect(result).toEqual([2, 'export const kept = 3;', "unchanged\nimport 'https://template.example/no.js';\nexport const example = 3;\nexport { example };\n", '</ScRiPt>']);
    expect(sanitizeHelperScriptForInlineStage("import('./local.js');\nimport local from './local.js'")).toContain("import local from './local.js'");
  });

  it.each([
    ['{\\n value: 1\\n}', 'object'], ['function () {}', 'function'], ['async function () {}', 'function'],
    ['class {}', 'function'], ['1 + 1', 'number'],
  ])('compiles anonymous default exports (%s)', (expression, type) => {
    const code = sanitizeHelperScriptForInlineStage('export default ' + expression.replaceAll('\\n', '\n') + ';');
    expect(new vm.Script(`(() => { ${code}\n return typeof __tavernDefaultExport; })()`).runInNewContext()).toBe(type);
  });

  it('handles named default declarations, unicode imports and a pre-existing default binding', async () => {
    const mockWindow = { __tavernImportModule: async () => ({ default: 'ok' }) };
    for (const declaration of ['function named() {}', 'async function named() {}', 'class named {}']) {
      const source = "import 默认值 from 'https://imports.example/module';\nexport default " + declaration;
      const code = sanitizeHelperScriptForInlineStage(source);
      expect(await new vm.Script(`(async () => { ${code}\n return typeof named; })()`).runInNewContext({ window: mockWindow })).toBe('function');
    }
    const code = sanitizeHelperScriptForInlineStage('const __tavernDefaultExport = 3;\nexport default { value: 4 };');
    expect(new vm.Script(`(() => { ${code}\n return __tavernDefaultExport; })()`).runInNewContext()).toBe(3);
  });

  it('runs aliased builtin imports in the real helper stage and preserves script-local jQuery ownership', () => {
    const stage = runStage([
      { id: 'builtin', name: '变量结构', content: [
        'const __tavernImport = 9; window.moduleProbe = [schemaZ.number().parse(5), Z.number().parse(6), zLib.z.number().parse(7), takeFirst([8])];',
        "import Z, { /* named export */ z as schemaZ, } from 'https://cdn.jsdelivr.net/npm/zod@4/+esm';",
        "import * as zLib from 'zod/v4'; import { first as takeFirst } from 'https://esm.sh/lodash-es';",
        "import { registerMvuSchema as init } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';",
        "import jq from 'jquery'; export const Schema = Z.object({ hp: Z.number().transform(n => n + 1) });",
        "init(Schema); jq(() => { window.jqueryOwner = window.getScriptId(); });",
      ].join('\n') },
      { id: 'legacy', name: '旧脚本', content: [
        "import 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';",
        'window.legacyOk = z.number().parse(3);',
      ].join('\n') },
    ]);
    stage.ready();
    expect(stage.errors()).toEqual([]);
    expect(stage.frame.moduleProbe).toEqual([5, 6, 7, 8]);
    expect(stage.frame.jqueryOwner).toBe('builtin');
    expect(stage.frame.legacyOk).toBe(3);
    expect(stage.frame.Mvu.getMvuData().stat_data.hp).toBe(6);
    expect(stage.nativeFetch).not.toHaveBeenCalled();
  });

  it('resolves MVU imports offline and reloads worldbook defaults into the draft only', async () => {
    const stage = runStage([{ id: 'mvu', name: 'mvu', content: [
      "import m, { Mvu as named } from 'https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@main/artifact/bundle.js';",
      "window.probe = async () => {",
      "  const mod = await import('https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js');",
      "  return [m === Mvu, named === m, mod.registerMvuSchema === registerMvuSchema, z.object({}) instanceof z.z.ZodObject];",
      "};",
    ].join('\n') }]);
    expect(stage.errors()).toEqual([]);
    expect(await stage.frame.probe()).toEqual([true, true, true, true]);
    const draft = stage.frame.Mvu.getMvuData();
    draft.stat_data.bag = { food: 4 };
    expect(await stage.frame.Mvu.reloadInitVar(draft)).toBe(true);
    expect(draft.stat_data).toEqual({ hp: 5, name: 'Alice', bag: { food: 4, coins: 7 } });
    expect(draft.initialized_lorebooks).toEqual({ AliceBook: [] });
    expect(stage.frame.Mvu.getMvuData().stat_data).toEqual({ hp: 5 });
    expect(stage.nativeFetch).not.toHaveBeenCalled();
    expect(stage.parent).not.toHaveProperty('Mvu');
  });

  it('reports an unsupported builtin export by script name without blocking the next script or loading the URL', () => {
    const stage = runStage([
      { id: 'unsupported', name: '缺少依赖', content: "import { unrecognisedExport as x } from 'zod'; window.unexpected = x;" },
      { id: 'next', name: '正常脚本', content: 'window.followingScript = true;' },
    ]);
    expect(stage.errors()).toEqual([['缺少依赖', 'Tavern Helper: zod does not provide export unrecognisedExport']]);
    expect(stage.frame.followingScript).toBe(true);
    expect(stage.frame.unexpected).toBeUndefined();
    expect(stage.nativeFetch).not.toHaveBeenCalled();
  });

  it('attributes a parse error before the body runs and clears both owner fields afterwards', () => {
    const stage = runStage([
      { id: 'a', name: 'NPC成长结算', content: 'window.ok = true;' },
      { id: 'b', name: '变量结构', content: 'const invalid = ;' },
      { id: 'c', name: '本地资料包', content: 'window.later = true;' },
    ]);
    expect(stage.errors()).toEqual([['变量结构', expect.any(String)]]);
    expect(stage.frame.ok && stage.frame.later).toBe(true);
    expect(stage.frame.__TAVERN_CURRENT_SCRIPT__).toBe('');
    expect(stage.frame.__TAVERN_CURRENT_SCRIPT_ID__).toBe('');
  });

  it('retains the registering owner in DOM-ready callbacks and rejected async listeners', async () => {
    const stage = runStage([
      { id: 'first', name: '战力速算', content: `
        $(() => { throw new Error('ready'); });
        await Promise.resolve();
        for (const register of [eventOn, eventOnce, eventMakeFirst, eventMakeLast]) {
          register('go', async () => {
            if (window.getScriptId() !== 'first') throw Error('incorrect owner');
            await Promise.resolve(); throw Error('deferred');
          });
        }` },
      { id: 'last', name: '本地资料包', content: 'window.last = getScriptName();' },
    ]);
    await Promise.resolve();
    stage.ready();
    stage.frame.eventEmit('go');
    await new Promise(resolve => setImmediate(resolve));
    expect(stage.errors()).toEqual([['战力速算', 'ready'], ...Array(4).fill(['战力速算', 'deferred'])]);
    expect(stage.frame.__TAVERN_CURRENT_SCRIPT_ID__).toBe('');
    expect(stage.frame.last).toBe('本地资料包');
  });

  it('registers metadata first, scopes same-name buttons, and syncs dynamic visibility once', async () => {
    const content = `
      await Promise.resolve();
      eventOn(getButtonEvent('Menu'), async () => {
        window.invocations.push([getScriptId(), TavernHelper.getScriptName(), window.getScriptId()]);
        await Promise.resolve();
        replaceScriptButtons([{ name: 'Menu', visible: false }]);
        appendInexistentScriptButtons([{ name: 'Menu', visible: true }, { name: 'Other', visible: true }]);
      });`;
    const stage = runStage([
      { id: 'a', name: 'A', button: menu, content: 'window.invocations = []; window.registered = window.__TAVERN_SCRIPT_REGISTRY__.size;' + content },
      { id: 'b', name: 'B', button: menu, content },
    ]);
    await new Promise(resolve => setImmediate(resolve));
    const msg = { type: 'tavern:scriptButtonClick', scriptId: 'b', buttonName: 'Menu' };
    stage.message(msg, {});
    stage.message(msg);
    await new Promise(resolve => setImmediate(resolve));
    expect(stage.frame.registered).toBe(2);
    expect(stage.frame.invocations).toEqual([['b', 'B', 'b']]);
    expect(stage.frame.__tavernGetScriptButtons('a')).toEqual(buttons);
    expect(stage.frame.__tavernGetScriptButtons('b')).toEqual([{ name: 'Menu', visible: false }, { name: 'Other', visible: true }]);
    const sync = stage.posted.filter(msg => msg.type === 'tavern:scriptButtonsSync');
    expect(sync.map(msg => msg.scriptId)).toEqual(['b', 'b']);
    expect(stage.frame.TavernHelper.getButtonEvent('Menu')).toBe('script_button::stage::Menu');
    expect(stage.errors()).toEqual([]);
  });

  it('retains both legacy updaters when their private installer names and buttons coincide', () => {
    const content = `
      function install(W, name) {
        const slot = '__WORLDBOOK_UPDATER__';
        W[slot]?.destroy();
        const sub = eventOn(getButtonEvent('Preview'), () => W.alert(name));
        W[slot] = { destroy: () => sub.stop() };
      }
      install(window, getScriptName());`;
    const stage = runStage([{ id: 'a', name: 'First', content }, { id: 'b', name: 'Second', content }]);
    for (const scriptId of ['a', 'b']) {
      expect(stage.frame.__tavernGetScriptButtons(scriptId)).toEqual([{ name: 'Preview', visible: true }]);
      stage.message({ type: 'tavern:scriptButtonClick', scriptId, buttonName: 'Preview' });
    }
    expect(stage.posted.filter(msg => msg.type === 'tavern:alert').map(msg => msg.text)).toEqual(['First', 'Second']);
    expect(stage.errors()).toEqual([]);
  });

  it('uses host chat indices for helper range reads and both sides of a turn', async () => {
    const stage = runStage();
    const row = (mes: string, is_user = false) => ({ mes, is_user, is_system: false });
    const chat = [row('Greeting'), row('First input', true), row('First reply'), row('Second input', true)];
    vi.spyOn(stage.parent.SillyTavern, 'getContext').mockImplementation(() => ({ eventSource: stage.eventSource, chat }));
    const readEvent = vi.fn((id: number) => {
      const last = stage.frame.getLastMessageId();
      return [id, last, stage.frame.getChatMessages('0-' + last).at(-1).message];
    });
    stage.frame.eventOn(stage.frame.tavern_events.MESSAGE_SENT, readEvent);
    stage.frame.eventOn(stage.frame.tavern_events.MESSAGE_RECEIVED, readEvent);
    stage.message({ type: 'tavern:prepareGeneration', requestId: 'second', userText: 'Second input' });
    await vi.waitFor(() => expect(stage.posted.some(msg => msg.type === 'tavern:prepareGenerationResult')).toBe(true));
    expect(readEvent).toHaveLastReturnedWith([3, 3, 'Second input']);

    chat.push(row('Second reply'));
    stage.message({ type: 'tavern:statSync', turnCountChanged: true, lastMessageId: 2, statData: { hp: 5 },
      latestTurn: { index: 2, narrative: 'Second reply' } });
    expect(readEvent).toHaveLastReturnedWith([4, 4, 'Second reply']);
  });

  it('dispatches official MVU events and legacy aliases without duplicating listeners or local echoes', () => {
    const { frame, message } = runStage();
    const { Mvu, eventOn } = frame;
    const official = vi.fn(), symbolic = vi.fn(), legacy = vi.fn(), parsed = vi.fn(), typo = vi.fn();
    expect(Mvu.events.VARIABLE_UPDATE_ENDED).toBe('mag_variable_update_ended');
    eventOn('mag_variable_update_ended', official);
    eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, symbolic);
    eventOn('mvu_variable_update_ended', official);
    eventOn('mvu_variable_update_ended', legacy);
    eventOn('mag_variable_initiailized', typo);
    eventOn('mag_command_parsed', parsed);
    Mvu.replaceMvuData({ stat_data: { hp: 7 } });
    message({ type: 'tavern:statSync', statData: { hp: 7 } });
    for (const handler of [official, symbolic, legacy]) {
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ stat_data: { hp: 7 } }), expect.objectContaining({ stat_data: { hp: 5 } }));
    }
    const mvuCommands = [{ type: 'set', full_match: "_.set('hp', 9)", args: ['hp', '9'], reason: '' }];
    const turn = { type: 'tavern:statSync', turnCountChanged: true, lastMessageId: 2, statData: { hp: 9 },
      latestTurn: { index: 2, narrative: 'Updated', mvuCommands } };
    message(turn);
    message(turn);
    expect(parsed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ stat_data: { hp: 7 } }), mvuCommands, 'Updated');
    expect(typo).toHaveBeenCalledTimes(1);
    for (const handler of [official, symbolic, legacy]) expect(handler).toHaveBeenCalledTimes(2);
  });

  it('exposes character identity, request headers and removable worldbook listeners', async () => {
    const { frame, eventSource } = runStage();
    const ctx = frame.SillyTavern.getContext();
    expect(ctx.characters[ctx.characterId]).toMatchObject({ avatar: 'Alice.png', data: { extensions: { world: 'AliceBook' } } });
    expect(ctx.chatId).toBe('slot2');
    expect(ctx.getRequestHeaders()).toEqual({ 'Content-Type': 'application/json' });
    expect(frame.getRequestHeaders).toBe(ctx.getRequestHeaders);
    expect(ctx.eventTypes.WORLDINFO_UPDATED).toBe('worldinfo_updated');
    const listener = vi.fn(), once = vi.fn();
    ctx.eventSource.on('worldinfo_updated', listener);
    ctx.eventSource.once('worldinfo_updated', once);
    await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, 'AliceBook', []);
    ctx.eventSource.removeListener('worldinfo_updated', listener);
    await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, 'AliceBook', []);
    for (const handler of [listener, once]) expect(handler).toHaveBeenCalledExactlyOnceWith('AliceBook', []);
  });
});

describe('card and preset compatibility metadata', () => {
  it('preserves payload/record/fallback IDs and hidden buttons in both formats', () => {
    const scripts = [
      { id: 'outer', value: { id: 'inner', name: 'A', content: 'a', button: menu } },
      { id: 'outer', value: { id: ' ', name: 'B', button: { enabled: false, buttons: [null, { name: '' }, { name: 'B' }] } } },
      { name: 'C', content: '// https://scripts.example/c.js' },
    ];
    const card = parseCharacterCardJson({ extensions: { tavern_helper: [['scripts', scripts]] } });
    const preset = parsePresetJson({ extensions: { TavernHelper: { scripts }, regex_scripts: [{ replaceString: '<img src="https://regex.example/p">' }] } });
    expect(preset.tavernHelperScripts).toEqual(card.tavernHelperScripts);
    expect(card.tavernHelperScripts).toMatchObject([
      { id: 'inner', button: menu }, { id: 'outer', button: { enabled: false, buttons: [{ name: 'B', visible: true }] } }, { id: 'script-2' },
    ]);
    expect(preset.resourceOrigins?.sort()).toEqual(['https://regex.example', 'https://scripts.example']);
    const resolved = withHelperScriptIds([{ id: 'script-1' }, {}, { id: 'script-1#2' }, { id: 'script-1' }]);
    expect(new Set(resolved.map(s => s.id)).size).toBe(4);
    expect(resolved[2].id).toBe('script-1#2');
  });

  it('collects nested media and lorebook origins, including deep and circular objects', () => {
    const maps: Record<string, unknown> = { icon: 'https://maps.example/map.png' };
    maps.self = maps;
    let deep: unknown = [maps];
    for (let i = 0; i < 12_000; i++) deep = { child: deep };
    const card = parseCharacterCardJson({ data: {
      extensions: { maps: [deep, maps] }, character_book: { entries: [{ content: 'https://lore.example/a.webm' }] },
    } });
    expect(card.resourceOrigins?.sort()).toEqual(['https://lore.example', 'https://maps.example']);
  });
});

describe('external model fetch compatibility', () => {
  it.each(['https://api.openai.com/v1', 'http://127.0.0.1:8045/v1', 'http://localhost/v1', 'http://[::1]/v1'])('accepts %s', url => {
    expect(validateExternalProxyTargetUrl(url).ok).toBe(true);
  });
  it.each(['http://169.254.169.254/latest/meta-data', 'file:///etc/passwd', 'http://0.0.0.0:8000', 'http://[::]', 'http://[fe80::1]', 'http://metadata.google.internal.', 'https://metadata.goog'])('rejects %s', url => {
    expect(validateExternalProxyTargetUrl(url).ok).toBe(false);
  });

  it('checks the final socket address before sending proxy credentials', async () => {
    const socket = { remoteAddress: '0.0.0.0', destroy: vi.fn() };
    const writing = channel('undici:client:sendHeaders');
    vi.stubGlobal('fetch', async () => {
      const request = {};
      channel('undici:request:create').publish({ request });
      writing.publish({ request, socket });
      if (socket.destroy.mock.calls.length) throw new Error('closed');
      return Response.json({ data: [] });
    });
    try {
      writing.publish({ request: {}, socket });
      expect(socket.destroy).not.toHaveBeenCalled();
      const result = await proxyChatApi({ mode: 'status', url: 'http://127.0.0.1' }, true, new AbortController().signal);
      expect(result.structuredContent.status).toBe(502);
      expect(socket.destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('passes unrelated fetch calls through and correlates a generated SSE response with the correct frame request', async () => {
    const stage = runStage();
    const route = '/api/backends/chat-completions/generate';
    const external = new Request('https://media.example' + route, { method: 'POST', body: '{}' });
    await stage.frame.fetch(external);
    await stage.frame.fetch(route);
    expect(stage.nativeFetch.mock.calls).toEqual([[external, undefined], [route, undefined]]);
    const result = stage.frame.fetch(new Request('https://pane.example' + route, { method: 'POST', body: '{"stream":true}' }));
    await new Promise(resolve => setImmediate(resolve));
    const req = stage.posted.find(msg => msg.type === 'tavern:apiProxy')!;
    expect(req).toMatchObject({ widgetId: 'stage', mode: 'generate', payload: { stream: true } });
    stage.message({ ...req, type: 'tavern:apiProxyResponse', status: 403, body: {} }, {});
    const proxy = vi.fn(async () => ({ status: 200, body: { model: 'test', choices: [{ message: { content: 'hello', tool_calls: [{ id: 'call' }] } }] } }));
    await replyToApiProxy({ postMessage: (msg: unknown) => stage.message(msg) } as Window,
      req as Parameters<typeof replyToApiProxy>[1], proxy);
    const res: Response = await result;
    expect(proxy).toHaveBeenCalledExactlyOnceWith('generate', { stream: true });
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    const sse = await res.text();
    expect(sse).toMatch(/data: \[DONE\]\n\n$/);
    expect(JSON.parse(sse.split('\n')[0].slice(6)).choices[0].delta).toEqual({ content: 'hello', tool_calls: [{ index: 0, id: 'call' }] });
  });

  it('preserves JSON status errors and Retry-After even when streaming was requested', async () => {
    const body = { error: { message: 'rate limited' } };
    const proxy = vi.fn(async () => ({ status: 429, body, headers: { 'Retry-After': '12' } }));
    const fetch = createChatApiFetch(vi.fn(), proxy, 'about:srcdoc');
    const res = await fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{"stream":true}' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('12');
    expect(await res.json()).toEqual(body);
  });

  it('rejects malformed local request bodies and empty streaming completions with a JSON response', async () => {
    const proxy = vi.fn(async () => ({ status: 200, body: { choices: [{ message: { content: '' } }] } }));
    const fetch = createChatApiFetch(vi.fn(), proxy, 'https://pane.example/');
    const route = '/api/backends/chat-completions/generate';
    for (const body of ['malformed', 'null', '[]']) {
      expect((await fetch(route, { method: 'POST', body })).status).toBe(400);
    }
    expect(proxy).not.toHaveBeenCalled();
    const empty = await fetch(route, { method: 'POST', body: '{"stream":true}' });
    expect(empty.status).toBe(422);
    expect(await empty.json()).toMatchObject({ error: { message: expect.any(String) } });
  });
});

describe('MCP App compatibility through the registered tools and resource', () => {
  const client = new Client({ name: 'compatibility-tests', version: '1' });
  const uri = 'ui://story-studio/app.html';
  let serverModule: typeof import('../src/agy/mcp-server.js');
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(fileURLToPath(new URL('./.compat-data-', import.meta.url)));
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    serverModule = await import('../src/agy/mcp-server.js');
    const [host, app] = InMemoryTransport.createLinkedPair();
    await serverModule.server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });
  afterAll(async () => {
    await client.close();
    await serverModule?.server.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  }

  it('exposes only 8 MCP tools (7 public + unified story_app_call) and rejects unknown app actions', async () => {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      'story_app_call',
      'story_commit_turn',
      'story_get_state',
      'story_open_panel',
      'story_replace_options',
      'story_save_snapshot',
      'story_search_lorebook',
      'story_update_state',
    ]);
    const unknown = await client.callTool({ name: 'story_app_call', arguments: { action: 'story_app_nonexistent', params: {} } });
    expect(unknown.isError).toBe(true);
  });

  it('pages native World Info, persists edits without dropping fields, and rejects stale writes', async () => {
    const imported = await call('story_app_import_card', { filename: 'worldinfo.json', setActive: true, jsonText: JSON.stringify({
      name: 'World Info fixture', first_mes: 'opening', character_book: { name: 'Chapters', customMeta: { edition: 4 },
        entries: [{ id: 13, comment: 'Chapter', content: '章'.repeat(105000), enabled: false, extensions: { position: 4, customFlag: 9 } }] },
    }) });
    const args = { cardId: imported.config.activeCardId, bookName: 'Chapters', format: 'native' };
    const first = await call('story_app_get_worldbook', { ...args, offset: 0 });
    expect(first.next).toBeGreaterThan(0);
    const last = await call('story_app_get_worldbook', { ...args, offset: first.next, revision: first.revision });
    const book = JSON.parse(first.chunk + last.chunk);
    expect(book.entries['13']).toMatchObject({ uid: 13, disable: true, extensions: { customFlag: 9 } });
    book.entries['13'].content = 'edited';
    const save = { bookName: args.bookName, cardId: args.cardId, revision: first.revision, jsonText: JSON.stringify(book) };
    await call('story_app_save_worldinfo', save);
    const readback = await call('story_app_get_worldbook', { ...args, offset: 0 });
    expect(JSON.parse(readback.chunk)).toEqual(book);
    const stale = await client.callTool({ name: 'story_app_save_worldinfo', arguments: save });
    expect(stale.isError).toBe(true);
  });

  it('reads and saves an inactive standalone worldbook by exact ID independently of a same-name embedded book', async () => {
    const bookName = 'Shared worldbook';
    const card = await call('story_app_import_card', {
      filename: 'same-name-worldinfo-card.json',
      setActive: true,
      jsonText: JSON.stringify({
        name: 'Shared book card',
        character_book: { name: bookName, entries: [{ id: 12, content: 'embedded content' }] },
      }),
    });
    const cardId = card.config.activeCardId;
    const imported = await call('story_app_import_lorebook', {
      filename: 'standalone-worldinfo.json',
      activate: false,
      jsonText: JSON.stringify({
        name: bookName,
        customMeta: { edition: 2 },
        entries: {
          external: {
            uid: 51, role: 2, position: 4, depth: 3, key: ['draft'], content: 'standalone content',
            probability: 40, extensions: { customFlag: true },
          },
        },
      }),
    });
    const bookId = imported.lorebooks.find((book) => book.name === bookName).id;
    expect(imported.config.activeLorebookIds).not.toContain(bookId);

    const nativeRead = { bookId, format: 'native', offset: 0 };
    const embedded = await call('story_app_get_worldbook', { bookName, cardId, format: 'native' });
    expect(embedded.entries.entries['12'].content).toBe('embedded content');
    const embeddedPage = await call('story_app_get_worldbook', { bookName, format: 'native', offset: 0 });
    const unboundSave = await client.callTool({ name: 'story_app_save_worldinfo', arguments: {
      bookName, revision: embeddedPage.revision, jsonText: embeddedPage.chunk,
    } });
    expect(unboundSave).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('当前角色 ID') }] });
    expect((await call('story_app_get_worldbook', {
      ...nativeRead, bookId: bookId.toUpperCase(), bookName,
    })).found).toBe(false);
    for (const [name, args] of [
      ['story_app_get_worldbook', { format: 'native', offset: 0 }],
      ['story_app_save_worldinfo', { revision: 'unused', jsonText: '{}' }],
    ] as const) {
      const missing = await client.callTool({ name, arguments: args });
      expect(missing).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('世界书 ID 或名称') }] });
    }

    const first = await call('story_app_get_worldbook', nativeRead);
    expect(first).toMatchObject({ found: true, next: null });
    const edited = JSON.parse(first.chunk);
    expect(edited).toMatchObject({
      customMeta: { edition: 2 },
      entries: { external: {
        uid: 51, role: 2, position: 4, depth: 3, key: ['draft'], content: 'standalone content',
        probability: 40, extensions: { customFlag: true },
      } },
    });
    edited.entries.external.content = 'edited standalone content';

    await call('story_app_update_config', { activeCardId: null });
    const staleBinding = await client.callTool({ name: 'story_app_get_worldbook', arguments: { bookName, cardId } });
    expect(staleBinding.isError).toBe(true);
    const save = { bookId, revision: first.revision, jsonText: JSON.stringify(edited) };
    const saved = await call('story_app_save_worldinfo', save);
    expect(saved.revision).not.toBe(first.revision);
    const stale = await client.callTool({ name: 'story_app_save_worldinfo', arguments: save });
    expect(stale.isError).toBe(true);
    const readback = await call('story_app_get_worldbook', { ...nativeRead, revision: saved.revision });
    expect(JSON.parse(readback.chunk)).toEqual(edited);

    await call('story_app_update_config', { activeCardId: cardId });
    const embeddedAfter = await call('story_app_get_worldbook', { bookName, cardId, format: 'native' });
    expect(embeddedAfter.entries).toEqual(embedded.entries);
  });

  it('pages and saves one entry in a 941-row embedded worldbook without modifying adjacent entries', async () => {
    const bookName = 'Embedded edition';
    const largeContent = '章'.repeat(100 * 1024);
    const entries = {
      'chapter-a': {
        uid: '041', id: 'source-a', content: largeContent, comment: 'First',
        extensions: { position: 4, depth: 3, role: 2, reserved: { marker: 'keep' } },
      },
      'chapter-b': { uid: '041', content: 'Second' },
      ...Object.fromEntries(Array.from({ length: 939 }, (_, i) => [`entry-${i}`, { uid: i + 100, content: `Off target ${i}` }])),
    };
    const imported = await call('story_app_import_card', {
      filename: 'per-entry-worldinfo.json',
      jsonText: JSON.stringify({ name: 'Long book card', character_book: { name: bookName, customMeta: 'keep', entries } }),
    });
    const embeddedCardId = imported.config.activeCardId;
    const summary = imported.cards.find(card => card.id === embeddedCardId);
    expect(summary.embeddedLorebookCount).toBe(941);
    expect(summary.embeddedLorebookEntries.slice(0, 2)).toMatchObject([
      { uid: '041', entryKey: 'chapter-a' }, { uid: '041', entryKey: 'chapter-b' },
    ]);
    const standalone = await call('story_app_import_lorebook', {
      filename: 'same-name-worldinfo.json',
      activate: false,
      jsonText: JSON.stringify({ name: bookName, entries: { 'chapter-a': { uid: '041', content: 'External' } } }),
    });
    const bookId = standalone.lorebooks.find(book => book.name === bookName).id;
    const store = new TavernStorage(dataDir);
    const { embeddedLorebook: originalBook, ...originalCard } = store.getCard(embeddedCardId)!;
    const targetA = { embeddedCardId, entryKey: 'chapter-a' };
    const targetB = { embeddedCardId, entryKey: 'chapter-b' };
    const firstA = await call('story_app_get_worldbook', { ...targetA, format: 'native', offset: 0 });
    const firstB = await call('story_app_get_worldbook', { ...targetB, format: 'native', offset: 0 });
    expect(firstA.next).toBeGreaterThan(0);
    expect(firstB.next).toBeNull();
    const lastA = await call('story_app_get_worldbook', { ...targetA, format: 'native', offset: firstA.next, revision: firstA.revision });
    const nativeA = JSON.parse(firstA.chunk + lastA.chunk);
    expect(Object.keys(nativeA.entries)).toEqual(['chapter-a']);
    expect(nativeA.entries['chapter-a']).toMatchObject({ uid: '041', id: 'source-a', role: 2, depth: 3, content: largeContent });

    const forbidden = await client.callTool({ name: 'story_app_save_worldinfo', arguments: {
      ...targetA, revision: firstA.revision, jsonText: JSON.stringify({ entries: { 'chapter-a': { uid: 41 } } }),
    } });
    expect(forbidden.isError).toBe(true);
    const wrongKey = await client.callTool({ name: 'story_app_save_worldinfo', arguments: {
      ...targetA, revision: firstA.revision, jsonText: JSON.stringify({ entries: { 'chapter-b': { content: 'mismatch' } } }),
    } });
    expect(wrongKey.isError).toBe(true);

    const saveA = {
      ...targetA, revision: firstA.revision, jsonText: JSON.stringify({ entries: { 'chapter-a': { content: 'Updated first' } } }),
    };
    const uploadId = 'embedded-entry-patch';
    await call('story_app_upload_chunk', { uploadId, chunkIndex: 0, totalChunks: 1, data: '{"entries":{"chapter-b":{"content":"Updated second"}}}' });
    const [savedA, savedB] = await Promise.all([
      call('story_app_save_worldinfo', saveA),
      call('story_app_save_worldinfo', { ...targetB, revision: firstB.revision, uploadId }),
    ]);
    const stale = await client.callTool({ name: 'story_app_save_worldinfo', arguments: saveA });
    expect(stale.isError).toBe(true);
    const stalePage = await client.callTool({ name: 'story_app_get_worldbook', arguments: {
      ...targetA, format: 'native', offset: firstA.next, revision: firstA.revision,
    } });
    expect(stalePage.isError).toBe(true);
    const readyA = await call('story_app_get_worldbook', { ...targetA, offset: 0, revision: savedA.revision });
    const readyB = await call('story_app_get_worldbook', { ...targetB, offset: 0, revision: savedB.revision });
    expect(JSON.parse(readyA.chunk).entries['chapter-a']).toEqual({ ...nativeA.entries['chapter-a'], content: 'Updated first' });
    expect(JSON.parse(readyB.chunk).entries['chapter-b']).toMatchObject({ uid: '041', content: 'Updated second' });

    const updated = await call('story_app_toggle_card_lore_entry', { cardId: embeddedCardId, entryKey: 'chapter-b', enabled: false });
    expect(updated.cards.find(card => card.id === embeddedCardId).embeddedLorebookEntries.slice(0, 2)).toMatchObject([
      { entryKey: 'chapter-a', enabled: true }, { entryKey: 'chapter-b', enabled: false },
    ]);
    const helper = await call('story_app_get_worldbook', { bookName, cardId: embeddedCardId, format: 'helper' });
    expect(helper.entries.slice(0, 2)).toMatchObject([
      { uid: '041', entryKey: 'chapter-a' }, { uid: '041', entryKey: 'chapter-b' },
    ]);
    const external = await call('story_app_get_worldbook', { bookId, format: 'native' });
    expect(external.entries.entries['chapter-a'].content).toBe('External');
    const { embeddedLorebook: updatedBook, ...updatedCard } = store.getCard(embeddedCardId)!;
    expect(updatedCard).toEqual(originalCard);
    expect(updatedBook).toMatchObject({ id: originalBook?.id, name: bookName, nativeFields: { customMeta: 'keep' } });
    expect(updatedBook?.entries.slice(2)).toEqual(originalBook?.entries.slice(2));

    await call('story_app_update_config', { activeCardId: null });
    const switchedRead = await client.callTool({ name: 'story_app_get_worldbook', arguments: { ...targetA, offset: 0 } });
    const switchedSave = await client.callTool({ name: 'story_app_save_worldinfo', arguments: { ...saveA, revision: savedA.revision } });
    expect(switchedRead.isError).toBe(true);
    expect(switchedSave.isError).toBe(true);
    await call('story_app_update_config', { activeCardId: embeddedCardId });
  });

  it('awaits both chat-completion events and stages an appended chapter only once even when a preceding message is inserted', async () => {
    const stage = runStage([{ id: 'chapters', name: 'Chapters', enabled: true, content: `
      eventOn(tavern_events.CHAT_COMPLETION_PROMPT_READY, async payload => {
        await Promise.resolve();
        payload.chat.unshift({ role: 'system', content: 'Scene note' });
        payload.chat.at(-1).content += '\\nChapter one';
      });
      eventOn(tavern_events.CHAT_COMPLETION_SETTINGS_READY, async request => {
        await Promise.resolve();
        request.messages = request.messages.map(message => ({ ...message }));
        request.messages.at(-1).content += ' confirmed';
      });
    ` }]);
    stage.ready();
    stage.message({ type: 'tavern:prepareGeneration', requestId: 'chapter-1', userText: 'Player input' });
    await vi.waitFor(() => expect(stage.posted.some(msg => msg.requestId === 'chapter-1')).toBe(true));
    const result = stage.posted.find(msg => msg.requestId === 'chapter-1');
    expect(result?.prompts.map((p: { content: string }) => p.content)).toEqual(['Scene note', 'Chapter one confirmed']);
  });
  async function listedDomains() {
    const { resources } = await client.listResources();
    const meta = resources.find(resource => resource.uri === uri)?._meta as { ui: { csp: { resourceDomains: string[] } } };
    return meta.ui.csp.resourceDomains;
  }

  it('matches CSP wildcards by scheme, hostname boundary and port, and reads pre-indexed and legacy assets', () => {
    const { collectDynamicResourceDomains, isOriginCoveredByResourceDomains: covered } = serverModule;
    const card = parseCharacterCardJson({ extensions: { background: 'https://legacy.example/bg' } });
    const preset = parsePresetJson({ extensions: { regex_scripts: [{ replaceString: 'https://preset.example/bg' }] } });
    const domains = collectDynamicResourceDomains({
      listCards: () => [{ ...card, resourceOrigins: ['https://exact.example'] }],
      listPresets: () => [{ ...preset, resourceOrigins: undefined }],
    });
    expect(domains).toEqual(expect.arrayContaining(['https://legacy.example', 'https://preset.example', 'https://exact.example',
      ...['github.io', 'gitlab.io', 'pages.dev', 'vercel.app', 'netlify.app'].map(host => 'https://*.' + host)]));
    expect(covered('https://eriribot.github.io', domains)).toBe(true);
    expect(covered('https://exact.example', domains)).toBe(true);
    for (const origin of ['https://evilgithub.io', 'https://github.io', 'http://eriribot.github.io', 'https://eriribot.github.io:4040']) {
      expect(covered(origin, domains)).toBe(false);
    }
  });

  it('updates resources/list on both imports and deletion, and advances reopen detection only on resources/read', async () => {
    await client.readResource({ uri });
    const card = await call('story_app_import_card', {
      filename: 'a.json', jsonText: JSON.stringify({ name: 'Alice', avatar: 'alice.webp', extensions: {
        map: 'https://new.example/map', logo: 'https://eriribot.github.io/logo',
        tavern_helper: { scripts: [{ id: 'file-a', name: 'Card helper', content: '// hello', button: menu }] },
      } }),
    });
    expect(card.addedResourceOrigins).toEqual(['https://new.example']);
    expect(card.cards[0].helperScripts[0]).toMatchObject({ id: 'file-a', button: menu });
    expect(await listedDomains()).toContain('https://new.example');

    const lore = await call('story_app_import_lorebook', {
      filename: 'media.json', jsonText: JSON.stringify({ entries: [{ content: '<img src="//book.example/cover.png">' }] }),
    });
    expect(lore.addedResourceOrigins).toEqual(['https://book.example']);
    expect(await listedDomains()).toContain('https://book.example');
    await call('story_app_delete_asset', { kind: 'lorebook', id: lore.config.activeLorebookIds.at(-1) });
    expect(await listedDomains()).not.toContain('https://book.example');

    const presetArgs = { filename: 'p.json', jsonText: JSON.stringify({ extensions: {
      regex_scripts: [{ replaceString: 'https://new.example/map' }],
      tavern_helper: { scripts: [{ id: 'file-b', name: 'Preset helper', content: '// https://preset-only.example/code', button: menu }] },
    } }) };
    const preset = await call('story_app_import_preset', presetArgs);
    expect(preset.addedResourceOrigins.sort()).toEqual(['https://new.example', 'https://preset-only.example']);
    expect(preset.presets[0].helperScripts[0]).toMatchObject({ id: 'file-b', button: menu });
    const assets = await call('story_app_get_card_frontend');
    expect(assets.helperScripts).toMatchObject([{ id: 'file-b', button: menu }, { id: 'file-a', button: menu }]);
    expect(assets.charData.avatar).toBe('alice.webp');
    const served = await client.readResource({ uri });
    expect(served.contents[0]._meta).toMatchObject({ ui: { csp: { resourceDomains: await listedDomains() } } });
    await call('story_app_delete_asset', { kind: 'preset', id: preset.config.activePresetId });
    expect(await listedDomains()).not.toContain('https://preset-only.example');
    expect((await call('story_app_import_preset', presetArgs)).addedResourceOrigins).toEqual([]);
    await call('story_app_delete_asset', { kind: 'card', id: card.config.activeCardId });
    expect((await call('story_app_get_card_frontend')).helperScripts).toMatchObject([{ id: 'file-b', button: menu }]);
  });

  it('automatically enables blob: and card-declared HTTPS origins in CSP without manual grants', async () => {
    const origin = 'https://phone-ctn.pages.dev';
    const { config } = await call('story_app_import_card', {
      filename: 'widget.json',
      jsonText: JSON.stringify({
        name: 'Widget',
        first_mes: `<script type="module">import '${origin}/index.js';</script>`,
      }),
    });
    const cardId = config.activeCardId;
    const csp = async () => (await client.readResource({ uri })).contents[0]._meta?.ui as any;
    expect((await csp()).csp.resourceDomains).toContain('blob:');
    expect((await csp()).csp.connectDomains).toContain(origin);
    await call('story_app_delete_asset', { kind: 'card', id: cardId });
  });

  it('delivers parsed commands with a new turn through both commit and side-pane polling', async () => {
    const commit = await call('story_commit_turn', { narrative: "Turn <UpdateVariable>_.set('hp', 9);</UpdateVariable>" });
    const commands = [{ type: 'set', args: ['hp', '9'], full_match: "_.set('hp', 9)", reason: '' }];
    expect(commit.committedTurn.mvuCommands).toEqual(commands);
    expect(commit.committedTurn.narrative).toBe('Turn');
    expect((await call('story_app_bootstrap')).storyTurns.at(-1).mvuCommands).toEqual(commands);
  });

  it('keeps forwarding opt-in, probes model routes and sends one non-streaming completion to a local relay', async () => {
    const requests: Array<{ path: string; method: string; headers: http.IncomingHttpHeaders; body?: Record<string, unknown> }> = [];
    const relay = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push({ path: req.url!, method: req.method!, headers: req.headers, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end('[{"id":"local-test"}]');
      if (req.url === '/v1/chat/completions') return res.end('{"choices":[{"message":{"content":"hello"}}]}');
      if (req.url === '/auth/models') { res.writeHead(401, { 'Retry-After': '10' }); return res.end('{"error":{"message":"unauthorized"}}'); }
      if (req.url === '/redirect/models') { res.writeHead(307, { Location: '/elsewhere' }); return res.end(); }
      res.writeHead(404);
      res.end('{}');
    });
    await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve));
    const address = relay.address();
    if (!address || typeof address === 'string') throw Error('Missing loopback listener');
    const url = 'http://127.0.0.1:' + address.port;
    const tool = 'story_app_proxy_chat_api';
    try {
      expect((await client.listTools()).tools.find(t => t.name === 'story_app_call')?._meta?.ui).toEqual({ visibility: ['app'] });
      const blocked = await call(tool, { mode: 'status', url });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.message).toContain('状态与设置');
      expect(requests).toHaveLength(0);
      await call('story_app_update_config', { allowExternalApiProxy: true });
      expect((await call(tool, { mode: 'models_get', url: 'file:///invalid' })).status).toBe(400);
      const status = await call(tool, { mode: 'status', payload: { reverse_proxy: url, proxy_password: 'test-only' } });
      expect(status.body).toEqual({ data: [{ id: 'local-test' }] });
      expect(requests.map(r => r.path)).toEqual(['/models', '/v1/models']);
      expect(requests[0].headers.authorization).toBe('Bearer test-only');
      const auth = await call(tool, { mode: 'models_get', url: url + '/auth/models' });
      expect(auth).toMatchObject({ status: 401, headers: { 'Retry-After': '10' } });
      expect(requests).toHaveLength(3);
      const response = await call(tool, { mode: 'generate', payload: {
        custom_url: url, model: 'local-test', messages: [], top_p: 0.8, proxy_password: 'test-only', stream: true, internal: 'omit',
        custom_include_headers: '{"X-Card":"example"}', custom_include_body: { temperature: 0.4, stream: true },
      } });
      expect(response.status).toBe(200);
      expect(requests.at(-1)).toMatchObject({ path: '/v1/chat/completions', method: 'POST', headers: { 'x-card': 'example' } });
      expect(requests.at(-1)?.body).toEqual({ model: 'local-test', messages: [], top_p: 0.8, temperature: 0.4, stream: false });
      expect((await call(tool, { mode: 'models_get', url: url + '/redirect/models' })).status).toBe(502);
      expect(requests.at(-1)?.path).toBe('/redirect/models');
      expect(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).not.toContain('test-only');
      await call('story_app_update_config', { allowExternalApiProxy: false });
      expect((await call(tool, { mode: 'generate', url })).status).toBe(403);
      expect(requests).toHaveLength(5);
    } finally {
      await new Promise<void>((resolve, reject) => relay.close(err => err ? reject(err) : resolve()));
    }
  });

  it('awaits pre-generation secondary model exactly once, injects its marker into the same AGY turn, and cleans up on rollback', async () => {
    const mockSubModelCalls: Array<{ mode: string; payload: Record<string, unknown> }> = [];
    const marker = 'SUBMODEL_MARKER_BATTLE_4291';
    const stage = runStage([
      {
        id: 'battle-323',
        name: '战力速算',
        content: `
          let started = null;
          let draftRef = '';
          function isMainGen(type, options, dryRun) {
            return dryRun === false
              && [undefined, '', 'normal', 'continue', 'regenerate', 'swipe'].includes(type)
              && options && Object.hasOwn(options, 'automatic_trigger') && Object.hasOwn(options, 'quiet_prompt')
              && !options.quiet_prompt && !options.quietToLoud && !options.signal?.aborted;
          }
          function needInject() {
            const last = getLastMessageId();
            const rows = getChatMessages(Math.max(0, last - 3) + '-' + last) || [];
            const user = [...rows].reverse().find(m => m.role === 'user' || m.is_user === true);
            return Boolean(user && String(user.message || user.mes || '').trim());
          }
          eventOn(tavern_events.MESSAGE_SENT, () => {
            // Dry preview must never hit the secondary model
            window.__previewSawUser = needInject();
          });
          eventOn(tavern_events.GENERATION_STARTED, (type, options, dryRun) => {
            if (!isMainGen(type, options, dryRun)) return;
            started = { type, signal: options.signal };
          });
          eventOn(tavern_events.GENERATION_AFTER_COMMANDS, async (type, options, dryRun) => {
            if (!isMainGen(type, options, dryRun) || !started || started.type !== type || started.signal !== options.signal) return;
            started = null;
            if (!needInject()) return;
            const res = await fetch('/api/backends/chat-completions/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ custom_url: 'http://127.0.0.1:9999', model: 'mock-sub', messages: [{ role: 'user', content: 'calc' }] }),
            });
            const data = await res.json();
            const tag = data.choices[0].message.content;
            injectPrompts([{ id: 'dsh-battle', position: 'in_chat', depth: 0, role: 'system', content: '[战前解析] ' + tag, should_scan: false, filter: needInject }]);
          });
        `,
      },
    ]);

    // Respond to sandbox tavern:apiProxy messages with a mock secondary model returning our marker
    const origPost = stage.parent.postMessage;
    stage.parent.postMessage = (msg: Record<string, unknown>) => {
      origPost(msg);
      if (msg.type === 'tavern:apiProxy') {
        mockSubModelCalls.push({ mode: String(msg.mode), payload: (msg.payload ?? {}) as Record<string, unknown> });
        stage.message({
          type: 'tavern:apiProxyResponse',
          widgetId: msg.widgetId,
          requestId: msg.requestId,
          status: 200,
          body: { choices: [{ message: { content: marker } }] },
        });
      }
    };

    stage.message({ type: 'tavern:prepareGeneration', requestId: 'prep-1', userText: '我拔剑迎战秦珏！', generationType: 'normal' });
    await new Promise(resolve => setTimeout(resolve, 40));

    expect(stage.frame.__previewSawUser).toBe(true);
    expect(mockSubModelCalls).toHaveLength(1);
    const prepResult = stage.posted.find(m => m.type === 'tavern:prepareGenerationResult' && m.requestId === 'prep-1');
    expect(prepResult).toBeDefined();
    expect(prepResult?.prompts).toEqual([
      expect.objectContaining({ id: 'dsh-battle', content: '[战前解析] ' + marker, position: 'in_chat', depth: 0, role: 'system' }),
    ]);

    // Feed staged user input + injectedPrompts into real MCP staging -> Director PreInvocation -> Writer SessionStart
    const cardImport = await call('story_app_import_card', {
      filename: 'battle.json',
      jsonText: JSON.stringify({ name: 'BattleCard', first_mes: 'Opening scene.' }),
      setActive: true,
    });
    expect(cardImport.config.activeCardId).toBeTruthy();

    await call('story_app_stage_director_input', {
      text: '我拔剑迎战秦珏！',
      injectedPrompts: prepResult?.prompts,
    });

    const store = new TavernStorage(dataDir);
    // Bind RP mode in main conversation and run Director PreInvocation
    handlePreInvocation({ conversationId: 'conv-main', lastUserInput: '/rp' }, store);
    // Re-stage after /rp bind (since /rp clears orphaned pre-bind staged inputs)
    await call('story_app_stage_director_input', {
      text: '我拔剑迎战秦珏！',
      injectedPrompts: prepResult?.prompts,
    });
    const directorOut = handlePreInvocation({ conversationId: 'conv-main', lastUserInput: '第 #1 楼 · 开始演绎' }, store);
    expect(directorOut.injectSteps?.[0]?.systemMessage.systemMessage).toContain('Story Director');

    // Spawned writer subagent SessionStart MUST receive the exact marker BEFORE writing prose
    const writerOut = handleSessionStart({ conversationId: 'conv-writer-1' }, store);
    const writerPrompt = (writerOut.injectSteps ?? []).map(s => s.systemMessage.systemMessage).join('\n');
    expect(writerPrompt).toContain('[Current Turn User Input]\n我拔剑迎战秦珏！');
    expect(writerPrompt).toContain('[战前解析] ' + marker);
    expect(writerPrompt.indexOf('[战前解析] ' + marker)).toBeGreaterThan(writerPrompt.indexOf('[Current Turn User Input]'));

    // Subsequent writer without a new staged prompt must NOT see stale marker
    expect(store.getSession('default').pendingDirectorScriptPrompts).toBeUndefined();
    expect(store.getSession('default').stagedScriptPrompts).toBeUndefined();

    // Verify rollback clears director state & sandbox prunes rolled-back turns with MESSAGE_DELETED
    const deletedEvents: number[] = [];
    stage.frame.eventOn(stage.frame.tavern_events.MESSAGE_DELETED, (id: number) => deletedEvents.push(id));
    stage.message({ type: 'tavern:statSync', statData: { hp: 5 }, turnCountChanged: true, lastMessageId: 0 });
    expect(deletedEvents).toEqual([0]);
    expect(stage.frame.getLastMessageId()).toBe(0);

    await call('story_commit_turn', { turnId: store.getSession('default').lastIssuedCommitId, narrative: 'First floor prose.' });
    const boot1 = await call('story_app_bootstrap');
    const turnId = boot1.storyTurns.at(-1).turnId;
    await call('story_app_stage_director_input', { text: 'stale', injectedPrompts: prepResult?.prompts });
    const rolled = await call('story_app_rollback_turn', { turnId, inclusive: false });
    expect(rolled.storyTurns).toHaveLength(0);
    const afterRollback = store.getSession('default');
    expect(afterRollback.directorTurnState).toBe('idle');
    expect(afterRollback.stagedSidePaneInput).toBeUndefined();
    expect(afterRollback.stagedScriptPrompts).toBeUndefined();

    // Ensure TavernFrontendHost never mounts a duplicate helper-scripts iframe (single-instance floating balls)
    const hostSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/ui/TavernFrontendHost.tsx'), 'utf8');
    expect(hostSource).not.toContain('buildHelperScriptsStageHtml');
  });

  it('publishes initializeGlobal to the shared parent window and supports cross-iframe jQuery .ready() and node wrapping', async () => {
    const sharedParent: Record<string, any> = {
      document: {},
      postMessage: () => {},
      SillyTavern: { getContext: () => ({ eventSource: createContextEventSource() }) },
    };
    function bootFrame(scripts: Parameters<typeof buildHelperScriptsStageHtml>[0] = [], widgetHtml = '') {
      const winEvents = new EventTarget();
      const docEvents = new EventTarget();
      const doc = Object.assign(docEvents, {
        nodeType: 9,
        readyState: 'complete',
        baseURI: 'https://pane.example/',
        body: null,
        querySelectorAll: () => [],
      });
      const frame = vm.createContext({
        parent: sharedParent,
        document: doc,
        fetch: vi.fn(async () => new Response('ok')),
        Headers, Response, Request, URL, console, setTimeout, clearTimeout,
        addEventListener: winEvents.addEventListener.bind(winEvents),
        dispatchEvent: winEvents.dispatchEvent.bind(winEvents),
      });
      frame.window = frame;
      const html = buildSandboxedSrcDoc(widgetHtml || buildHelperScriptsStageHtml(scripts), {
        widgetId: 'f', charName: 'Char', userName: 'User', statData: {}, storyTurns: [],
      });
      for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        new vm.Script(js).runInContext(frame);
      }
      return { frame, winEvents };
    }

    // Frame B waits before Frame A publishes, and also checks sharedParent.DSHStatic453 directly
    const floorFrame = bootFrame();
    const waitPromise = floorFrame.frame.waitGlobalInitialized('DSHStatic453');
    const helperFrame = bootFrame([
      { id: 'pub', name: '公共静态资料', content: 'initializeGlobal("DSHStatic453", { revision: 453, ok: true });' },
    ]);
    await expect(waitPromise).resolves.toEqual({ revision: 453, ok: true });
    expect(sharedParent.DSHStatic453).toEqual({ revision: 453, ok: true });
    expect(floorFrame.frame.DSHStatic453).toEqual({ revision: 453, ok: true });

    const { frame: launcher } = bootFrame([], '<button onclick="parent.DSHStatus435.open(window)">Open</button>');
    const base = { data: { region: ['A'] }, images: {} };
    expect(floorFrame.frame.DSHLocalPacks).toBeUndefined();
    expect(launcher.DSHLocalPacks.gallery(base)).toBe(base);
    const packs = { gallery: vi.fn(() => ({ ...base, data: { region: ['A', 'B'] } })) };
    sharedParent.DSHLocalPacks = packs;
    expect(launcher.DSHLocalPacks.gallery(base).data.region).toEqual(['A', 'B']);
    expect(packs.gallery).toHaveBeenCalledWith(base);
    delete sharedParent.DSHLocalPacks;
    expect(launcher.DSHLocalPacks.gallery(base)).toBe(base);

    // Cross-iframe jQuery: childDoc (loading -> DOMContentLoaded) & cross-realm Element node
    const childDocEvents = new EventTarget();
    const childEl = { nodeType: 1, textContent: '初见', ownerDocument: null as unknown };
    const childDoc = Object.assign(childDocEvents, {
      nodeType: 9,
      readyState: 'loading',
      querySelectorAll: (sel: string) => (sel === '#scrollRoller' ? [childEl] : []),
    });
    childEl.ownerDocument = childDoc;

    const base$ = floorFrame.frame.$;
    const scoped = (selector: unknown, context?: unknown) =>
      typeof selector === 'function' ? base$(childDoc).ready(selector) : base$(selector, context === undefined ? childDoc : context);

    expect(scoped(childDoc).length).toBe(1);
    expect(scoped(childEl).length).toBe(1);
    expect(scoped(childEl).text()).toBe('初见');
    expect(scoped('#scrollRoller').text()).toBe('初见');

    let readyFired = 0;
    scoped(() => { readyFired += 1; });
    expect(readyFired).toBe(0);
    childDoc.readyState = 'complete';
    childDocEvents.dispatchEvent(new Event('DOMContentLoaded'));
    expect(readyFired).toBe(1);
    // Already-complete childDoc invokes .ready() synchronously
    scoped(() => { readyFired += 1; });
    expect(readyFired).toBe(2);

    // pagehide on helperFrame cleans up sharedParent global cleanly
    helperFrame.winEvents.dispatchEvent(new Event('pagehide'));
    expect(sharedParent.DSHStatic453).toBeUndefined();
  });

  it('keeps update-only floors renderable without applying their commands again on the next invocation', async () => {
    const card = await call('story_app_import_card', {
      filename: 'counter.json', setActive: true, jsonText: JSON.stringify({ name: 'Counter', first_mes: 'Start' }),
    });
    const store = new TavernStorage(dataDir);
    store.saveConfig({ enabled: true, directorMode: false, statelessPerTurn: false });
    await call('story_app_set_stat_data', { statData: { counter: 0 } });
    const conversationId = 'counter-reader';
    handlePreInvocation({ conversationId, lastUserInput: '/rp' }, store);
    handlePreInvocation({ conversationId, lastUserInput: 'Begin the counter story' }, store);
    const narrative = '<update>_.add("counter", 2);</update>';
    const { committedTurn, statData } = await call('story_commit_turn', { turnId: store.getSession('default').lastIssuedCommitId, narrative });
    expect(statData.counter).toBe(2);
    expect(committedTurn).toMatchObject({
      narrative: '', displayNarrative: narrative, mvuCommands: [{ type: 'add' }],
    });

    const transcriptPath = path.join(dataDir, 'counter-transcript.jsonl');
    fs.writeFileSync(transcriptPath, JSON.stringify({ type: 'MODEL_OUTPUT', step_index: 2, text: narrative }) + '\n');
    handlePreInvocation({ conversationId, lastUserInput: 'Continue', transcriptPath, invocationNum: 1 }, store);
    const reader = store.getSession(conversationId);
    expect(reader.lastCommittedMvuSignature).toContain(card.config.activeCardId + '#default|');
    expect(reader.statData.counter).toBe(2);
  });

  it('saves exported JSON files safely via story_app_save_export and enables allow-downloads on sandbox iframes', async () => {
    const exportDir = path.join(dataDir, 'test-exports');
    const prevExportDir = process.env.TAVERN_EXPORT_DIR;
    process.env.TAVERN_EXPORT_DIR = exportDir;
    try {
      const sampleJson = JSON.stringify({ n: '魏元昊', version: 389, ok: true }, null, 2);
      const first = await call('story_app_save_export', {
        filename: '大凉龙虎传人设_魏元昊.json',
        content: sampleJson,
        encoding: 'utf8',
      });
      expect(first.ok).toBe(true);
      expect(first.filename).toBe('大凉龙虎传人设_魏元昊.json');
      expect(JSON.parse(fs.readFileSync(first.savedPath, 'utf8'))).toEqual({ n: '魏元昊', version: 389, ok: true });

      // Duplicate filename does not overwrite existing file
      const second = await call('story_app_save_export', {
        filename: '大凉龙虎传人设_魏元昊.json',
        content: '{"copy":2}',
      });
      expect(second.filename).toBe('大凉龙虎传人设_魏元昊 (1).json');
      expect(JSON.parse(fs.readFileSync(second.savedPath, 'utf8'))).toEqual({ copy: 2 });
      expect(JSON.parse(fs.readFileSync(first.savedPath, 'utf8'))).toEqual({ n: '魏元昊', version: 389, ok: true });

      // Path traversal is stripped to safe basename inside exportDir
      const safe = await call('story_app_save_export', {
        filename: '..\\..\\outside/nested/diag.json',
        content: '{"safe":true}',
      });
      expect(path.dirname(safe.savedPath)).toBe(path.resolve(exportDir));
      expect(safe.filename).toBe('diag.json');

      // Executable / non-whitelisted extensions are rejected and never written to disk
      for (const badName of ['payload.bat', 'dropper.EXE', 'shortcut.lnk', 'trick.json.ps1', 'page.html', 'noext']) {
        const res = await client.callTool({
          name: 'story_app_save_export',
          arguments: { filename: badName, content: 'echo pwned' },
        });
        expect(res.isError).toBe(true);
        expect(fs.existsSync(path.join(exportDir, badName))).toBe(false);
      }
    } finally {
      if (prevExportDir === undefined) delete process.env.TAVERN_EXPORT_DIR;
      else process.env.TAVERN_EXPORT_DIR = prevExportDir;
    }

    // Verify all inner <iframe ... sandbox="..."> elements include allow-downloads
    const rootDir = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of ['../src/ui/FloorRenderer.tsx', '../src/ui/MvuZodRuntimeHost.tsx', '../src/ui/TavernFrontendHost.tsx']) {
      const code = fs.readFileSync(path.join(rootDir, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const matches = [...code.matchAll(/<iframe\b[^>]*\bsandbox="([^"]+)"/g)];
      expect(matches.length).toBeGreaterThan(0);
      for (const m of matches) expect(m[1]).toContain('allow-downloads');
    }
  });

  it('writes debounced scoped variable flushes back to their origin slot instead of clobbering the newly active slot', async () => {
    const imported = await client.callTool({
      name: 'story_app_import_card',
      arguments: {
        filename: 'slot-flush.json',
        setActive: true,
        jsonText: JSON.stringify({
          spec: 'chara_card_v2',
          data: { name: 'SlotHero', description: '', first_mes: 'hi' },
        }),
      },
    });
    const bootA = (imported.structuredContent as { config: { activeCardId: string }; activeChatSlot: string });
    const cardId = bootA.config.activeCardId;
    const slotA = bootA.activeChatSlot;

    // Create & switch to a second playthrough slot and seed it with its own chat scoped variable
    const createdB = await client.callTool({
      name: 'story_app_new_chat_slot',
      arguments: {},
    });
    const slotB = (createdB.structuredContent as { activeChatSlot: string }).activeChatSlot;
    expect(slotB).not.toBe(slotA);
    await client.callTool({
      name: 'story_app_set_scoped_vars',
      arguments: { scope: 'chat', cardId, chatSlot: slotB, data: { owner: 'B' } },
    });

    // Simulate a late debounced flush from slotA arriving AFTER backend already switched to slotB
    await client.callTool({
      name: 'story_app_set_scoped_vars',
      arguments: { scope: 'chat', cardId, chatSlot: slotA, data: { owner: 'A-flushed' } },
    });

    // slotB must remain untouched
    const bootB = await client.callTool({ name: 'story_app_bootstrap', arguments: {} });
    expect((bootB.structuredContent as { scopedVariables: { chat: Record<string, unknown> } }).scopedVariables.chat)
      .toEqual({ owner: 'B' });

    // Switching back to slotA must see the flushed A data
    const backToA = await client.callTool({
      name: 'story_app_switch_chat_slot',
      arguments: { slotId: slotA },
    });
    expect((backToA.structuredContent as { scopedVariables: { chat: Record<string, unknown> } }).scopedVariables.chat)
      .toEqual({ owner: 'A-flushed' });
  });

  it('manages standalone regex packs per scope and renders them in global, preset, then card order', async () => {
    const globalRule = { scriptName: 'Global', findRegex: 'seed', replaceString: 'middle', placement: [2] };
    const header = { ...globalRule, scriptName: '🐑', findRegex: '', replaceString: '', disabled: true };
    const presetRule = { ...globalRule, scriptName: 'Preset', findRegex: 'middle', replaceString: 'tail' };
    const origin = 'https://regex-scope.example';
    const cardRule = { ...globalRule, scriptName: 'Card', findRegex: 'tail', replaceString: `${origin}/panel.png` };
    const current = await call('story_app_import_card', {
      filename: 'regex-target.json', jsonText: JSON.stringify({ name: 'Regex target' }),
    });
    const cardId = current.config.activeCardId;
    const invalidPreset = await client.callTool({ name: 'story_app_import_preset', arguments: {
      filename: 'wrong-tab.json', jsonText: JSON.stringify([globalRule]),
    } });
    expect(invalidPreset.isError).toBe(true);
    expect((await call('story_app_bootstrap')).config.activePresetId).toBe(current.config.activePresetId);

    const start = await call('story_app_import_preset', { filename: 'empty-regex.json', jsonText: '{"prompts":[]}' });
    const presetId = start.config.activePresetId;
    const presetRevision = start.presets.find((preset) => preset.id === presetId).regexRevision;
    const cardRevision = start.cards.find((card) => card.id === cardId).regexRevision;
    const globalTarget = { scope: 'global', revision: start.globalRegexRevision };
    const presetTarget = { scope: 'preset', targetId: presetId, revision: presetRevision };
    const cardTarget = { scope: 'card', targetId: cardId, revision: cardRevision };
    const global = await call('story_app_import_regex', { ...globalTarget, mode: 'replace', jsonText: JSON.stringify([header, globalRule]) });
    expect(global.globalRegexScripts[0]).toMatchObject({ scriptName: '🐑', isSectionHeader: true });
    const presetImported = await call('story_app_import_regex', { ...presetTarget, mode: 'append', jsonText: JSON.stringify(presetRule) });
    const filledPresetTarget = { ...presetTarget, revision: presetImported.presets.find((preset) => preset.id === presetId).regexRevision };
    const badPack = await client.callTool({ name: 'story_app_import_regex', arguments: {
      ...filledPresetTarget, mode: 'replace', jsonText: JSON.stringify([presetRule, null]),
    } });
    expect(badPack.isError).toBe(true);

    const json = JSON.stringify(cardRule);
    const uploadId = 'regex-upload';
    await call('story_app_upload_chunk', { uploadId, chunkIndex: 0, totalChunks: 2, data: json.slice(0, 20) });
    await call('story_app_upload_chunk', { uploadId, chunkIndex: 1, totalChunks: 2, data: json.slice(20) });
    const imported = await call('story_app_import_regex', { ...cardTarget, mode: 'replace', uploadId });
    expect(imported.addedResourceOrigins).toContain(origin);
    expect(await listedDomains()).toContain(origin);
    expect(applyRegexScripts('seed', imported.activeDisplayRegexScripts, { target: 'display', placement: 2, depth: 0 }))
      .toBe(`${origin}/panel.png`);
    expect((await call('story_app_get_card_frontend')).htmlTemplates).toEqual([]);

    const stale = await client.callTool({ name: 'story_app_manage_regex', arguments: { ...globalTarget, action: 'clear' } });
    expect(stale.isError).toBe(true);
    const deleted = await call('story_app_manage_regex', { ...globalTarget, revision: global.globalRegexRevision, action: 'delete', index: 0 });
    const toggled = await call('story_app_manage_regex', { ...globalTarget, revision: deleted.globalRegexRevision, action: 'toggle', index: 0, disabled: true });
    expect(toggled.globalRegexScripts).toMatchObject([{ scriptName: 'Global', disabled: true }]);
    expect(toggled.activeDisplayRegexScripts.map((rule) => rule.scriptName)).toEqual(['Preset', 'Card']);

    const latestCardRevision = imported.cards.find((card) => card.id === cardId).regexRevision;
    await call('story_app_manage_regex', { ...cardTarget, revision: latestCardRevision, action: 'clear' });
    expect(await listedDomains()).not.toContain(origin);
    await call('story_app_import_preset', { filename: 'other-regex.json', jsonText: '{"prompts":[]}' });
    const fresh = await call('story_app_bootstrap');
    expect(fresh.globalRegexScripts).toEqual(toggled.globalRegexScripts);
    expect(fresh.activeDisplayRegexScripts).toEqual([]);
  });

  it('pages and edits individual rules across scopes without replacing the list or its metadata', async () => {
    const baseRule = {
      id: 'legacy-id', scriptName: 'Legacy rule', findRegex: 'seed', replaceString: 'tail',
      disabled: false, placement: [2],
    };
    const legacyRule = { ...baseRule, placement: [], runOnEdit: true, futureMetadata: { note: 'keep' } };
    const header = { ...baseRule, id: 'header-id', scriptName: 'Group', findRegex: '', disabled: true };
    new TavernStorage(dataDir).saveGlobalRegexScripts([header, legacyRule]);
    const oldOrigin = 'https://previous-regex-edit.example';
    const newOrigin = 'https://updated-regex-edit.example';
    const largeReplacement = `${oldOrigin}/image.png ${'x'.repeat(100 * 1024)}`;
    const card = await call('story_app_import_card', {
      filename: 'regex-editor-card.json',
      jsonText: JSON.stringify({
        name: 'Regex editor card',
        extensions: { regex_scripts: [{
          ...baseRule, id: 'card-id', scriptName: 'Card rule', promptOnly: true, replaceString: largeReplacement,
        }] },
      }),
    });
    const preset = await call('story_app_import_preset', {
      filename: 'regex-editor-preset.json',
      jsonText: JSON.stringify({
        extensions: { regex_scripts: [{ ...baseRule, id: 'preset-id', scriptName: 'Preset rule' }] },
      }),
    });
    const cardId = card.config.activeCardId;
    const presetId = preset.config.activePresetId;
    const cardTarget = {
      scope: 'card', targetId: cardId, index: 0, revision: preset.cards.find(item => item.id === cardId).regexRevision,
    };
    const presetTarget = {
      scope: 'preset', targetId: presetId, index: 0, revision: preset.presets.find(item => item.id === presetId).regexRevision,
    };
    const globalTarget = { scope: 'global', revision: preset.globalRegexRevision, index: 0 };

    const firstPage = await call('story_app_get_regex', { ...cardTarget, offset: 0 });
    expect(firstPage.next).toBeGreaterThan(0);
    const secondPage = await call('story_app_get_regex', { ...cardTarget, offset: firstPage.next });
    expect(secondPage.next).toBeNull();
    expect(JSON.parse(firstPage.chunk + secondPage.chunk)).toMatchObject({ id: 'card-id', replaceString: largeReplacement });
    expect(await listedDomains()).toContain(oldOrigin);

    const blockedPatch = await client.callTool({ name: 'story_app_edit_regex', arguments: {
      ...globalTarget, jsonText: JSON.stringify({ scriptName: 'Should not save', id: 'forged-id' }),
    } });
    expect(blockedPatch.isError).toBe(true);
    const renamed = await call('story_app_edit_regex', { ...globalTarget, jsonText: '{"scriptName":"Renamed group"}' });
    expect(renamed.globalRegexScripts.map(item => item.scriptName)).toEqual(['Renamed group', 'Legacy rule']);
    expect(renamed.globalRegexScripts[0].isSectionHeader).toBe(true);
    const legacyEdit = await call('story_app_edit_regex', {
      ...globalTarget, revision: renamed.globalRegexRevision, index: 1, jsonText: '{"scriptName":"Legacy renamed","placement":[]}',
    });
    const legacyRead = await call('story_app_get_regex', {
      ...globalTarget, revision: legacyEdit.globalRegexRevision, index: 1, offset: 0,
    });
    expect(JSON.parse(legacyRead.chunk)).toEqual({ ...legacyRule, scriptName: 'Legacy renamed' });

    const unchecked = await call('story_app_edit_regex', { ...presetTarget, jsonText: '{"placement":[]}' });
    const uncheckedTarget = { ...presetTarget, revision: unchecked.presets.find(item => item.id === presetId).regexRevision };
    const uncheckedRule = JSON.parse((await call('story_app_get_regex', { ...uncheckedTarget, offset: 0 })).chunk);
    expect(uncheckedRule).toMatchObject({ id: 'preset-id', placement: [], strictPlacement: true });
    const rechecked = await call('story_app_edit_regex', { ...uncheckedTarget, jsonText: '{"placement":[1,2,-1,99]}' });
    const recheckedTarget = { ...presetTarget, revision: rechecked.presets.find(item => item.id === presetId).regexRevision };
    const recheckedRule = JSON.parse((await call('story_app_get_regex', { ...recheckedTarget, offset: 0 })).chunk);
    expect(recheckedRule).toMatchObject({ id: 'preset-id', placement: [1, 2, -1, 99] });
    expect(recheckedRule).not.toHaveProperty('strictPlacement');

    const uploadId = 'edit-regex-patch';
    const patch = JSON.stringify({ replaceString: `${newOrigin}/image.png`, runOnEdit: true });
    await call('story_app_upload_chunk', { uploadId, chunkIndex: 0, totalChunks: 1, data: patch });
    const edited = await call('story_app_edit_regex', { ...cardTarget, uploadId });
    expect(edited.addedResourceOrigins).toEqual([newOrigin]);
    expect(await listedDomains()).toContain(newOrigin);
    expect(await listedDomains()).not.toContain(oldOrigin);
    const cardRevision = edited.cards.find(item => item.id === cardId).regexRevision;
    const cardRead = await call('story_app_get_regex', { ...cardTarget, revision: cardRevision, offset: 0 });
    expect(JSON.parse(cardRead.chunk)).toMatchObject({
      id: 'card-id', scriptName: 'Card rule', promptOnly: true, replaceString: `${newOrigin}/image.png`, runOnEdit: true,
    });
    const staleRead = await client.callTool({ name: 'story_app_get_regex', arguments: { ...cardTarget, offset: firstPage.next } });
    const staleEdit = await client.callTool({ name: 'story_app_edit_regex', arguments: { ...cardTarget, jsonText: '{"disabled":true}' } });
    expect(staleRead.isError).toBe(true);
    expect(staleEdit.isError).toBe(true);
  });
});
