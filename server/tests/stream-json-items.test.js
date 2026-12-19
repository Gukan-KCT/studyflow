import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { createJsonItemStreamParser } from '../src/services/ai/streamJsonItems.js';

const CardSchema = z.object({
  front: z.string().trim().min(3),
  back: z.string().trim().min(1),
});

describe('streamJsonItems — incremental JSON item parser', () => {
  it('parses complete JSON objects in a single chunk (including markdown fences)', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (obj) => CardSchema.safeParse(obj),
      onItem: (item) => emitted.push(item),
    });

    parser.push('```json\n{"cards":[{"front":"What is RAM?","back":"Volatile memory"},{"front":"What is ROM?","back":"Non-volatile memory"}]}\n```');
    const summary = parser.flush();

    expect(emitted).toHaveLength(2);
    expect(emitted[0].front).toBe('What is RAM?');
    expect(emitted[1].front).toBe('What is ROM?');
    expect(summary.complete).toBe(true);
    expect(summary.truncated).toBe(false);
    expect(summary.malformedCount).toBe(0);
    expect(summary.invalidCount).toBe(0);
  });

  it('handles objects split across arbitrary 1-char stream boundaries and emits each immediately', () => {
    const payload = '{"cards":[{"front":"First Q?","back":"First A."},{"front":"Second Q?","back":"Second A."}]}';
    const emittedAt = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (obj) => CardSchema.safeParse(obj),
      onItem: (item) => emittedAt.push({ item, pos: idx }),
    });

    let idx = 0;
    for (; idx < payload.length; idx += 1) {
      parser.push(payload[idx]);
    }
    const summary = parser.flush();

    expect(emittedAt).toHaveLength(2);
    // First card emitted well before the end of the stream!
    expect(emittedAt[0].pos).toBeLessThan(payload.length - 20);
    expect(emittedAt[0].item.front).toBe('First Q?');
    expect(emittedAt[1].item.front).toBe('Second Q?');
    expect(summary.complete).toBe(true);
  });

  it('handles nested arrays, nested objects, escaped quotes, backslashes, and braces inside strings', () => {
    const QuizSchema = z.object({
      type: z.enum(['MCQ', 'SHORT_ANSWER']),
      prompt: z.string(),
      options: z.array(z.string()).optional(),
      meta: z.object({ tags: z.array(z.string()) }).optional(),
    });
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'questions',
      validate: (o) => QuizSchema.safeParse(o),
      onItem: (q) => emitted.push(q),
    });

    const raw = JSON.stringify({
      questions: [
        {
          type: 'MCQ',
          prompt: 'What does `const f = () => { return "a\\"b\\\\c"; };` return?',
          options: ['"a"b\\c', '{not: json}', '[{nested}]'],
          meta: { tags: ['js', 'syntax'] },
        },
        {
          type: 'SHORT_ANSWER',
          prompt: 'Explain JSON escaping for {"key": [1, 2]}.',
        },
      ],
    });

    // Feed in uneven 7-char chunks
    for (let i = 0; i < raw.length; i += 7) {
      parser.push(raw.slice(i, i + 7));
    }
    const summary = parser.flush();

    expect(summary.complete).toBe(true);
    expect(emitted).toHaveLength(2);
    expect(emitted[0].options).toContain('{not: json}');
    expect(emitted[0].meta.tags).toEqual(['js', 'syntax']);
    expect(emitted[1].prompt).toContain('{"key": [1, 2]}');
  });

  it('handles whitespace, line breaks, and partial UTF-8 multi-byte characters safely', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (o) => CardSchema.safeParse(o),
      onItem: (c) => emitted.push(c),
    });

    const text = '{\n  "cards" : [\n    {\n      "front": "What is O(n²)?",\n      "back": "Quadratic time — 🚀 α ≤ β"\n    }\n  ]\n}';
    const bytes = new TextEncoder().encode(text);
    // Feed 1 byte at a time so multi-byte UTF-8 sequences are split mid-character!
    for (let i = 0; i < bytes.length; i += 1) {
      parser.push(bytes.slice(i, i + 1));
    }
    const summary = parser.flush();

    expect(summary.complete).toBe(true);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].front).toBe('What is O(n²)?');
    expect(emitted[0].back).toBe('Quadratic time — 🚀 α ≤ β');
  });

  it('skips schema-invalid items without aborting valid siblings', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (o) => CardSchema.safeParse(o),
      onItem: (c) => emitted.push(c),
    });

    parser.push('{"cards":[{"front":"x","back":"too short front"},{"front":"Valid question?","back":"Valid answer."}]}');
    const summary = parser.flush();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].front).toBe('Valid question?');
    expect(summary.invalidCount).toBe(1);
    expect(summary.complete).toBe(true);
  });

  it('detects incomplete/truncated JSON at stream end and never emits partial items', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (o) => CardSchema.safeParse(o),
      onItem: (c) => emitted.push(c),
    });

    parser.push('{"cards":[{"front":"Complete card?","back":"Complete answer."},{"front":"Cut off');
    const summary = parser.flush();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].front).toBe('Complete card?');
    expect(summary.truncated).toBe(true);
    expect(summary.complete).toBe(false);
  });

  it('handles malformed JSON safely without fabricating items', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      validate: (o) => CardSchema.safeParse(o),
      onItem: (c) => emitted.push(c),
    });

    parser.push('{"cards":[{not valid json},{"front":"Good card?","back":"Good answer."}]}');
    const summary = parser.flush();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].front).toBe('Good card?');
    expect(summary.malformedCount).toBe(1);
    expect(summary.complete).toBe(false);

    const garbage = createJsonItemStreamParser({ arrayKey: 'cards' });
    garbage.push('Sorry, I cannot help with that.');
    const gRes = garbage.flush();
    expect(gRes.items).toHaveLength(0);
    expect(gRes.truncated).toBe(true);
  });

  it('enforces maxBufferChars limit safely without unbounded buffering', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: 'cards',
      maxBufferChars: 64,
      onItem: (c) => emitted.push(c),
    });

    parser.push('{"cards":[{"front":"' + 'a'.repeat(200) + '","back":"b"}]}');
    const summary = parser.flush();

    expect(summary.overflowed).toBe(true);
    expect(summary.truncated).toBe(true);
    expect(summary.complete).toBe(false);
    expect(emitted).toHaveLength(0);
  });

  it('supports root-array mode when arrayKey is null and ignores nested "cards" keys inside item strings', () => {
    const emitted = [];
    const parser = createJsonItemStreamParser({
      arrayKey: null,
      validate: (o) => CardSchema.safeParse(o),
      onItem: (c) => emitted.push(c),
    });
    parser.push('[{"front":"A card","back":"Mentions \\"cards\\": [{\\"front\\":\\"fake\\"}]"}]');
    const summary = parser.flush();
    expect(summary.complete).toBe(true);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].front).toBe('A card');
  });
});
