import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSillyTavernChatJsonl } from '../src/core/st-chat-importer.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';

describe('parseSillyTavernChatJsonl', () => {
  it('parses standard ST jsonl, deduplicates matched alternate greeting, and extracts stat_data & reasoning', () => {
    const greetings = [
      'Opening zero text that is long enough to be distinct from others.',
      'Opening one text in the bamboo courtyard under warm afternoon sun.',
    ];
    const lines = [
      JSON.stringify({ user_name: 'Alice', character_name: 'Bob', chat_metadata: {} }),
      JSON.stringify({
        name: 'Bob',
        is_user: false,
        is_system: false,
        swipe_id: 1,
        mes: 'Opening one text in the bamboo courtyard under warm afternoon sun.',
        send_date: '2026-11-25T10:00:00.000Z',
      }),
      JSON.stringify({
        name: 'System',
        is_user: false,
        is_system: true,
        mes: 'Hidden system note',
      }),
      JSON.stringify({
        name: 'Alice',
        is_user: true,
        is_system: false,
        mes: 'Hello Bob!',
        send_date: '2026-11-25T10:01:00.000Z',
      }),
      JSON.stringify({
        name: 'Bob',
        is_user: false,
        is_system: false,
        swipe_id: 1,
        mes: 'Nice to see you.<memory_summary>Met Alice in the courtyard.</memory_summary>',
        send_date: '2026-11-25T10:02:00.000Z',
        extra: { reasoning: 'Check mood and reply warmly.' },
        variables: [
          { stat_data: { affection: 1 } },
          { stat_data: { affection: 10, __proto__: { polluted: true }, mood: 'happy' } },
        ],
      }),
    ];

    const res = parseSillyTavernChatJsonl(lines.join('\n'), { greetings });
    expect(res.greetingIndex).toBe(1);
    expect(res.characterName).toBe('Bob');
    expect(res.userName).toBe('Alice');
    expect(res.skippedSystemCount).toBe(1);
    expect(res.skippedInvalidLines).toBe(0);
    expect(res.statDataTurnCount).toBe(1);
    expect(res.turns).toHaveLength(1);

    const turn = res.turns[0];
    expect(turn.index).toBe(1);
    expect(turn.userMessage).toBe('Hello Bob!');
    expect(turn.narrative).toBe('Nice to see you.');
    expect(turn.memorySummary).toBe('Met Alice in the courtyard.');
    expect(turn.thought).toBe('Check mood and reply warmly.');
    expect(turn.statData).toEqual({ affection: 10, mood: 'happy' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(turn.createdAt).toBe('2026-11-25T10:02:00.000Z');
  });

  it('preserves first AI message as turn #1 when it does not match any card greeting', () => {
    const lines = [
      JSON.stringify({ user_name: 'unused', character_name: 'unused' }),
      JSON.stringify({
        is_user: false,
        mes: 'A completely custom opening rewritten by the player.',
        send_date: '2026-11-26T08:00:00.000Z',
      }),
      JSON.stringify({
        is_user: true,
        mes: 'First reply',
      }),
      JSON.stringify({
        is_user: false,
        mes: 'Second AI message',
      }),
    ];

    const res = parseSillyTavernChatJsonl(lines.join('\n'), {
      greetings: ['Unrelated default opening text on the card.'],
    });
    expect(res.greetingIndex).toBeUndefined();
    expect(res.turns).toHaveLength(2);
    expect(res.turns[0].userMessage).toBeUndefined();
    expect(res.turns[0].narrative).toBe('A completely custom opening rewritten by the player.');
    expect(res.turns[1].userMessage).toBe('First reply');
    expect(res.turns[1].narrative).toBe('Second AI message');
  });

  it('merges consecutive user messages and tolerates malformed lines', () => {
    const lines = [
      'not valid json',
      JSON.stringify({ is_user: true, mes: 'Part one' }),
      JSON.stringify({ is_user: true, mes: 'Part two' }),
      JSON.stringify({ is_user: false, mes: 'Combined answer' }),
    ];

    const res = parseSillyTavernChatJsonl(lines.join('\n'));
    expect(res.skippedInvalidLines).toBe(1);
    expect(res.turns).toHaveLength(1);
    expect(res.turns[0].userMessage).toBe('Part one\n\nPart two');
    expect(res.turns[0].narrative).toBe('Combined answer');
  });

  it('rejects empty, non-JSONL, and oversized inputs', () => {
    expect(() => parseSillyTavernChatJsonl('   ')).toThrow(/empty/i);
    expect(() => parseSillyTavernChatJsonl('plain text without json')).toThrow(/No valid JSONL/i);
    expect(() => parseSillyTavernChatJsonl('{"is_user":false,"mes":"hi"}', { maxBytes: 5 })).toThrow(
      /size limit/i,
    );
  });

  it('imports per-turn candidate choices (including action/scene types)', () => {
    const lines = [
      JSON.stringify({ is_user: true, mes: 'Open the gate.' }),
      JSON.stringify({
        is_user: false,
        mes: 'The gate creaks open.',
        options: [
          { type: 'action', text: 'Step through cautiously.' },
          { type: 'scene', text: 'Cut to the moonlit courtyard.' },
          'Ask who is inside.',
        ],
      }),
    ];
    const res = parseSillyTavernChatJsonl(lines.join('\n'));
    expect(res.turns).toHaveLength(1);
    expect(res.turns[0].options).toEqual([
      { label: 'action', category: 'action', text: 'Step through cautiously.' },
      { label: 'scene', category: 'scene', text: 'Cut to the moonlit courtyard.' },
      { label: '选项 3', category: '行动', text: 'Ask who is inside.' },
    ]);
  });

  it('imports swipe versions, selected swipe narrative, and swipe-aligned options', () => {
    const lines = [
      JSON.stringify({ is_user: true, mes: 'Continue.' }),
      JSON.stringify({
        is_user: false,
        swipe_id: 1,
        swipes: ['Old draft<memory_summary>Old summary.</memory_summary>', 'Selected reply.'],
        mes: 'Selected reply.',
        options: [{ type: 'action', text: 'Move on.' }],
      }),
    ];
    const res = parseSillyTavernChatJsonl(lines.join('\n'));
    expect(res.turns).toHaveLength(1);
    const turn = res.turns[0];
    expect(turn.narrative).toBe('Selected reply.');
    expect(turn.memorySummary).toBeUndefined();
    expect(turn.swipes).toEqual(['Old draft<memory_summary>Old summary.</memory_summary>', 'Selected reply.']);
    expect(turn.swipeId).toBe(1);
    expect(turn.options).toEqual([{ label: 'action', category: 'action', text: 'Move on.' }]);
    expect(turn.swipeOptions).toEqual([
      null,
      [{ label: 'action', category: 'action', text: 'Move on.' }],
    ]);
  });

  it('persists imported turns cleanly via StoryLogStore.replaceTurns', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-st-import-'));
    try {
      const store = new StoryLogStore(tmpDir);
      const { slotId, storyKey } = store.createSlot('card-a');
      const parsed = parseSillyTavernChatJsonl(
        [
          JSON.stringify({ is_user: true, mes: 'Hi' }),
          JSON.stringify({ is_user: false, mes: 'Hello there' }),
        ].join('\n'),
      );
      store.replaceTurns(storyKey, parsed.turns);
      const readBack = store.readTurns(resolveStoryKey('card-a', slotId));
      expect(readBack).toHaveLength(1);
      expect(readBack[0].userMessage).toBe('Hi');
      expect(readBack[0].narrative).toBe('Hello there');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
