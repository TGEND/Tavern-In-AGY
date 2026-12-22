import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPanelBridge, buildProseBeautifierSrcDoc, buildSandboxedSrcDoc, proseTextToStMesHtml } from '../src/ui/sandbox-shim';

const require = createRequire(import.meta.url);
const distribution = readFileSync(require.resolve('jquery/dist/jquery.min.js'), 'utf8');
const opts = { widgetId: 'fixture', charName: 'Fixture', userName: 'User', statData: {} };

function firstScript(srcDoc: string) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(srcDoc);
  expect(script).toBeTruthy();
  return script![1];
}

describe('offline jQuery installation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('executes the shared library in each normal widget document before card code', () => {
    const host = {};
    vi.stubGlobal('window', host);
    const markup = '<html><head><script>window.fixtureVersion = jQuery.fn.jquery;</script></head></html>';
    const srcDoc = buildSandboxedSrcDoc(markup, opts);
    const bootstrap = firstScript(srcDoc);
    expect(srcDoc).not.toContain(distribution);
    expect(srcDoc.indexOf(bootstrap)).toBeLessThan(srcDoc.indexOf('window.fixtureVersion'));

    for (let i = 0; i < 2; i++) {
      let installed = '';
      const script = { textContent: '', remove: vi.fn() };
      const document = {
        createElement: () => script,
        head: { appendChild: (element: typeof script) => { installed = element.textContent; } },
      };
      runInNewContext(bootstrap, { window: { parent: host }, document });
      expect(installed).toContain(distribution);
      expect(script.remove).toHaveBeenCalledOnce();
    }
    expect(host).not.toHaveProperty('jQuery');
  });

  it('scopes panel globals to the live helper iframe and preserves existing host properties', () => {
    const host = { $: vi.fn(), z: { existing: true } };
    vi.stubGlobal('window', host);
    const frame = { contentWindow: { Mvu: { stage: 1 }, TavernHelper: {} } };
    const remove = installPanelBridge(frame as unknown as HTMLIFrameElement);
    expect(host).toHaveProperty('Mvu.stage', 1);
    frame.contentWindow = { Mvu: { stage: 2 }, TavernHelper: {} };
    expect(host).toHaveProperty('Mvu.stage', 2);
    Object.defineProperty(host, 'TavernHelper', { value: 'replacement' });
    remove();
    expect(host).not.toHaveProperty('Mvu');
    expect(host).toHaveProperty('TavernHelper', 'replacement');
    expect(host).toHaveProperty('z.existing', true);
    expect(host.$).toBeTypeOf('function');
  });

  it('includes the distribution locally in opaque prose frames', () => {
    vi.stubGlobal('window', {});
    const srcDoc = buildProseBeautifierSrcDoc('Some prose', [], opts);
    expect(firstScript(srcDoc)).toContain(distribution);
    expect(srcDoc.indexOf(distribution)).toBeLessThan(srcDoc.indexOf('id="chat"'));
  });

  it('shows quoted speech and the formatted clock without printing its private HTML comment', () => {
    const html = proseTextToStMesHtml('> **起：亥时** <!--wave-clock:1-->\n“到此。”\n<ordinary> & text', true);
    expect(html).toBe('<blockquote class="story-quote"><strong>起：亥时</strong></blockquote>\n<p><q>“到此。”</q></p>\n<p>&lt;ordinary&gt; &amp; text</p>');
    expect(proseTextToStMesHtml('``a`b\n<!--keep-->`` · <!--hide-->').trim())
      .toBe('<p><code>a`b &lt;!--keep--&gt;</code> ·</p>');
  });

  it('renders safe inline formatting HTML and drops unsafe attributes or tags', () => {
    const html = proseTextToStMesHtml(
      '<span style="color: #c99b6d; font-weight: bold;">房东婶婶:</span> 喂\n' +
      '<b>粗体</b><script>alert(1)</script>' +
      '<span onclick="alert(1)" style="color: red; background-image: url(javascript:alert(1))">x</span><br/>',
      true,
    );
    expect(html).toBe(
      '<p><span style="color: #c99b6d; font-weight: bold">房东婶婶:</span> 喂</p>\n' +
      '<p><b>粗体</b>&lt;script&gt;alert(1)&lt;/script&gt;<span style="color: red">x</span><br></p>',
    );
    expect(proseTextToStMesHtml('`<span style="color:red">x</span>`', true).trim())
      .toBe('<p><code>&lt;span style=&quot;color:red&quot;&gt;x&lt;/span&gt;</code></p>');
  });

  it('keeps lone kaomoji backticks literal instead of swallowing later inline spans as code', () => {
    const html = proseTextToStMesHtml(
      '<span style="color: #5c7080; font-weight: bold;">巴尔克·索恩:</span> 放这儿成。 ( `·ω·´ )\n\n' +
      '他拍了拍手。\n\n' +
      '<span style="color: #9e8a6b; font-weight: bold;">老厨子格伦:</span> 丫头，鞋往西头看。 ( `·ω·´ )',
      true,
    );
    expect(html).toBe(
      '<p><span style="color: #5c7080; font-weight: bold">巴尔克·索恩:</span> 放这儿成。 ( `·ω·´ )</p>\n' +
      '<p>他拍了拍手。</p>\n' +
      '<p><span style="color: #9e8a6b; font-weight: bold">老厨子格伦:</span> 丫头，鞋往西头看。 ( `·ω·´ )</p>',
    );
  });
});
