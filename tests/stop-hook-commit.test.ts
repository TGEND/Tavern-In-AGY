import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { handleStopHook } from '../src/agy/hook-stop.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';

const tempDirs: string[] = [];

function createTempStorage(): { dir: string; storage: TavernStorage } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-stop-hook-'));
  tempDirs.push(dir);
  const storage = new TavernStorage(dir);
  storage.saveCard({
    id: 'card-stop-test',
    name: '诗子',
    description: '测试角色',
    personality: '温柔',
    scenario: '书房',
    firstMessage: '主人，欢迎回来。',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    importedAt: new Date().toISOString(),
  });
  storage.saveConfig({
    enabled: true,
    directorMode: true,
    activeCardId: 'card-stop-test',
  });
  return { dir, storage };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('plain-text Stop hook auto-commit', () => {
  it('stays completely inactive under default mcp_tool mode and for non-writer sessions', async () => {
    const { dir, storage } = createTempStorage();
    storage.saveConfig({ writerCommitMode: 'mcp_tool' });
    const transcriptPath = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: '测试正文' }) + '\n',
      'utf8',
    );
    const writerSession = storage.getSession('child-1');
    writerSession.isWriterSubagent = true;
    storage.saveSession(writerSession);

    expect(
      await handleStopHook(
        { conversationId: 'child-1', transcriptPath, terminationReason: 'NO_TOOL_CALL' },
        storage,
      ),
    ).toEqual({});

    storage.saveConfig({ writerCommitMode: 'plain_text_stop_hook' });
    expect(
      await handleStopHook(
        { conversationId: 'normal-coding-chat', transcriptPath, terminationReason: 'NO_TOOL_CALL' },
        storage,
      ),
    ).toEqual({});
  });

  it('commits full plain-text reply from transcript_full.jsonl on first Stop, requests 1-line receipt, and stops cleanly on second Stop', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-main-conv';
    const childConvId = 'writer-child-conv';

    // Bind main window to RP mode and trigger a user turn
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    const preRes = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: '我推开书房的门。' },
      storage,
    );
    const routerMsg = preRes.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    expect(routerMsg).toContain('严禁调用任何工具');
    const dispatchMatch = routerMsg.match(/Prompt=("[^"]+")/);
    expect(dispatchMatch).toBeTruthy();
    const dispatchPrompt = JSON.parse(dispatchMatch![1]) as string;

    // Boot writer subagent via SessionStart
    const startRes = handleSessionStart(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        lastUserInput: dispatchPrompt,
      },
      storage,
    );
    const injectedAll = (startRes.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n');
    expect(injectedAll).toContain('[Plain-Text Stop-Hook Delivery Mode Active]');

    // Simulate compact transcript.jsonl (truncated) alongside full transcript_full.jsonl
    const logDir = path.join(dir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const compactPath = path.join(logDir, 'transcript.jsonl');
    const fullPath = path.join(logDir, 'transcript_full.jsonl');
    fs.writeFileSync(
      compactPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: 'TRUNCATED_PREVIEW...',
      }) + '\n',
      'utf8',
    );
    const fullProse =
      '灯火柔和地落在案几上，诗子闻声抬眸，轻声唤道：「主人回来啦。」\n' +
      '<update>_.set("mood", "欣喜")</update>\n' +
      '<wave_options>\n1. **温柔回应**：走过去握住她的手\n2. **询问近况**：问她今天书房有什么动静\n</wave_options>';
    fs.writeFileSync(
      fullPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: fullProse,
        thinking: '简短构思：书房迎候。',
      }) + '\n',
      'utf8',
    );

    // 1st Stop: auto-commits full prose from transcript_full.jsonl and asks for 1-line receipt
    const stop1 = await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: compactPath,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      storage,
    );
    expect(stop1.decision).toBe('continue');
    expect(stop1.reason).toContain('✦ 第 #1 楼已落笔至侧边栏');

    const storyLog = new StoryLogStore(storage.rootDir);
    const storyKey = resolveStoryKey('card-stop-test', 'default');
    const turnsAfter1 = storyLog.readTurns(storyKey);
    expect(turnsAfter1).toHaveLength(1);
    expect(turnsAfter1[0].userMessage).toBe('我推开书房的门。');
    expect(turnsAfter1[0].narrative).toContain('灯火柔和地落在案几上');
    expect(turnsAfter1[0].narrative).not.toContain('TRUNCATED_PREVIEW');
    expect(turnsAfter1[0].narrative).not.toContain('<wave_options>');
    expect(turnsAfter1[0].options?.map((o) => o.text)).toEqual([
      '走过去握住她的手',
      '问她今天书房有什么动静',
    ]);
    expect(storage.getSession('default').statData?.mood).toBe('欣喜');

    // Append 2nd-round 1-line receipt and trigger 2nd Stop with continuationActive: true
    fs.appendFileSync(
      fullPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: '✦ 第 #1 楼已落笔至侧边栏',
      }) + '\n',
      'utf8',
    );
    const stop2 = await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: compactPath,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: true,
      },
      storage,
    );
    expect(stop2).toEqual({});
    // Ensure no duplicate floor was written
    expect(storyLog.readTurns(storyKey)).toHaveLength(1);
  });

  it('allows stop without committing on USER_CANCELED or ERROR', async () => {
    const { dir, storage } = createTempStorage();
    const transcriptPath = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: '半截正文' }) + '\n',
      'utf8',
    );
    const childSession = storage.getSession('child-err');
    childSession.isWriterSubagent = true;
    storage.saveSession(childSession);

    expect(
      await handleStopHook(
        { conversationId: 'child-err', transcriptPath, terminationReason: 'USER_CANCELED' },
        storage,
      ),
    ).toEqual({});
    expect(
      await handleStopHook(
        { conversationId: 'child-err', transcriptPath, terminationReason: 'ERROR' },
        storage,
      ),
    ).toEqual({});
    const storyLog = new StoryLogStore(storage.rootDir);
    expect(storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'))).toHaveLength(0);
  });
});
