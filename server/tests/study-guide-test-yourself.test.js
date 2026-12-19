import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

const store = {
  guide: null,
  sections: new Map(),
  questions: [],
  job: { id: 'job-1', status: 'RUNNING' },
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    documentMarkdown: { findUnique: vi.fn() },
    documentChunk: { findMany: vi.fn() },
    studyGuide: {
      findUnique: vi.fn(),
      update: vi.fn(async ({ where, data }) => Object.assign(store.guide ?? {}, data)),
    },
    studyGuideSection: {
      findUnique: vi.fn(async ({ where: { guideId_key } }) => store.sections.get(guideId_key.key) ?? null),
      upsert: vi.fn(async ({ where: { guideId_key }, create }) => {
        const row = { ...(store.sections.get(guideId_key.key) ?? {}), key: guideId_key.key, ...create };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      update: vi.fn(async ({ where: { guideId_key }, data }) => {
        const row = { ...(store.sections.get(guideId_key.key) ?? {}), key: guideId_key.key, ...data };
        store.sections.set(guideId_key.key, row);
        return row;
      }),
      deleteMany: vi.fn(async () => store.sections.clear()),
    },
    studyGuideQuestion: {
      deleteMany: vi.fn(async () => {
        store.questions = [];
      }),
      createMany: vi.fn(async ({ data }) => {
        store.questions = data.map((q, i) => ({ id: `q${i}`, ...q }));
        return { count: data.length };
      }),
    },
    generationJob: { findFirst: vi.fn(async () => store.job) },
    $transaction: vi.fn(async (fns) => Promise.all(fns)),
  },
  waitForDatabase: vi.fn(),
}));

const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: (...a) => chatMock(...a),
}));

const {
  runStudyGuideGeneration,
  generateTestYourself,
  parseOrRecoverQuestions,
  deduplicateQuestions,
} = await import('../src/services/studyGuide.js');

const {
  effectiveSectionMaxTokens,
  calculateItemTokenBudget,
  providerTokenCeiling,
} = await import('../src/services/ai/config.js');

const { prisma } = await import('../src/lib/prisma.js');

const GUIDE = {
  id: 'guide-unit3',
  documentId: 'doc-unit3',
  userId: 'user-unit3',
  sourceHash: 'hash-unit3',
  converterVersion: 'md-v1',
  promptVersion: 'sg-v1',
  provider: 'openai',
  model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_K_M',
  status: 'PENDING',
};

const CHUNKS = [
  {
    idx: 0,
    heading: 'Binary Trees',
    content:
      'A binary tree is a hierarchical non-linear data structure where each node has at most two children: left and right. Traversal can be in-order, pre-order, or post-order.',
    pageStart: 1,
    pageEnd: 2,
    charCount: 150,
  },
  {
    idx: 1,
    heading: 'Binary Search Trees',
    content:
      'A binary search tree maintains sorted ordering where left keys are strictly smaller than root and right keys are greater. Search time complexity is O(h) where h is height.',
    pageStart: 3,
    pageEnd: 4,
    charCount: 170,
  },
];

function exhaustedReasoningError() {
  const err = new Error(
    'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count'
  );
  err.kind = 'provider';
  err.transient = true;
  err.status = 502;
  return err;
}

beforeEach(() => {
  store.guide = { ...GUIDE };
  store.sections = new Map();
  store.questions = [];
  store.job = { id: 'job-1', status: 'RUNNING' };
  vi.clearAllMocks();
  prisma.documentMarkdown.findUnique.mockResolvedValue({
    status: 'READY',
    contentHash: 'hash-unit3',
    converterVersion: 'md-v1',
  });
  prisma.documentChunk.findMany.mockResolvedValue(CHUNKS);
  prisma.studyGuide.findUnique.mockImplementation(async () => ({
    ...store.guide,
    sections: [...store.sections.values()].map((s) => ({ ...s })),
    questions: store.questions.map((q) => ({ ...q })),
  }));
});

describe('Study Guide Test Yourself — Parser & Recovery Suite', () => {
  it('parses clean JSON response containing questions array', () => {
    const raw = JSON.stringify({
      questions: [
        {
          question: 'What is the maximum number of children in a binary tree node?',
          answer: 'At most two children: left and right.',
        },
      ],
    });
    const parsed = parseOrRecoverQuestions(raw);
    expect(parsed.length).toBe(1);
    expect(parsed[0].question).toContain('binary tree');
    expect(parsed[0].answer).toContain('two children');
  });

  it('handles markdown fences wrapping the JSON object', () => {
    const raw =
      '```json\n{\n  "questions": [\n    {\n      "question": "What is the search time complexity of a binary search tree?",\n      "answer": "O(h) where h is the tree height."\n    }\n  ]\n}\n```';
    const parsed = parseOrRecoverQuestions(raw);
    expect(parsed.length).toBe(1);
    expect(parsed[0].question).toContain('search time complexity');
  });

  it('recovers valid completed question objects from truncated JSON cutoff', () => {
    // Model cuts off mid-array before closing bracket/brace
    const truncated =
      '{"questions":[{"question":"How does in-order traversal visit binary tree nodes?","answer":"Left child, then root, then right child."},{"question":"What property distinguishes binary search tree","answer":';
    const recovered = parseOrRecoverQuestions(truncated, 'length');
    expect(recovered.length).toBe(1);
    expect(recovered[0].question).toContain('in-order traversal');
    expect(recovered.isTruncated).toBe(true);
  });

  it('filters out malformed questions that fail minimum schema bounds', () => {
    const raw = JSON.stringify({
      questions: [
        { question: 'What is a binary tree in data structures?', answer: 'A hierarchical node structure.' },
        { question: 'tiny', answer: 'val' }, // too short
        { question: 'missing answer' }, // missing answer
        { invalid: 'shape' },
      ],
    });
    const parsed = parseOrRecoverQuestions(raw);
    expect(parsed.length).toBe(1);
  });

  it('throws provider error when no questions can be extracted', () => {
    expect(() => parseOrRecoverQuestions('The model returned plain text with no JSON at all.')).toThrow(
      /No valid questions/
    );
  });
});

describe('Study Guide Test Yourself — Deduplication Suite', () => {
  it('deduplicates identical and near-identical questions regardless of casing and punctuation', () => {
    const list = [
      { question: 'What is a binary tree?', answer: 'Hierarchical node structure.' },
      { question: 'what is a binary tree', answer: 'Different phrasing but duplicate.' },
      { question: 'What is a binary search tree (BST)?', answer: 'Keys ordered strictly.' },
    ];
    const deduped = deduplicateQuestions(list);
    expect(deduped.length).toBe(2);
    expect(deduped[0].question).toBe('What is a binary tree?');
    expect(deduped[1].question).toBe('What is a binary search tree (BST)?');
  });
});

describe('Study Guide Test Yourself — Token Budget Calculation', () => {
  it('allocates at least 16384 tokens for local endpoints', () => {
    const ceiling = providerTokenCeiling({
      provider: 'openai',
      baseUrl: 'http://127.0.0.1:8888/v1',
      isLocal: true,
    });
    expect(ceiling).toBe(16_384);

    const sectionMax = effectiveSectionMaxTokens({
      provider: 'openai',
      baseUrl: 'http://127.0.0.1:8888/v1',
      isLocal: true,
    });
    expect(sectionMax).toBe(16_384);
  });

  it('calculates proper item token budget scaling with question count and reasoning overhead', () => {
    const budgetStandard = calculateItemTokenBudget({
      feature: 'study-guide',
      itemCount: 5,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    });
    // 1024 + 5 * 560 = 3824, min floor 3072
    expect(budgetStandard).toBe(3824);

    const budgetReasoning = calculateItemTokenBudget({
      feature: 'study-guide',
      itemCount: 5,
      provider: 'openai-compatible',
      baseUrl: 'https://api.darkbloom.dev/v1',
    });
    // baseOverhead 4096 + 5 * 560 = 6896, floor 6144
    expect(budgetReasoning).toBe(6896);
  });
});

describe('Study Guide Test Yourself — Multi-Tier Escalation & Recovery', () => {
  it('recovers from reasoning token exhaustion on attempt 1 by escalating to split batches', async () => {
    const attempts = [];
    chatMock.mockImplementation(async ({ messages, maxTokens }) => {
      attempts.push({ prompt: messages[0].content, maxTokens });
      if (attempts.length === 1) {
        // Attempt 1 fails with token exhaustion error from provider
        throw exhaustedReasoningError();
      }
      // Attempt 2 (split batch 1 & 2) succeeds
      if (messages[0].content.includes('Create exactly 3 retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              {
                question: 'What is a binary tree and its node children?',
                answer: 'A hierarchical structure where each node has at most two children.',
              },
              {
                question: 'What are the main binary tree traversal methods?',
                answer: 'In-order, pre-order, and post-order traversals.',
              },
            ],
          }),
        };
      }
      return {
        text: JSON.stringify({
          questions: [
            {
              question: 'What is the search time complexity of a binary search tree?',
              answer: 'Search time is O(h) where h represents the height of the tree.',
            },
          ],
        }),
      };
    });

    const res = await generateTestYourself({
      cfg: {
        provider: 'openai',
        baseUrl: 'http://127.0.0.1:8888/v1',
        isLocal: true,
        model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_K_M',
      },
      chunks: CHUNKS,
      headingsSummary: 'Binary Trees; Binary Search Trees',
      count: 5,
    });

    expect(res.questions.length).toBe(3);
    // Escalation occurred: 1 failed attempt + 2 split batch requests
    expect(attempts.length).toBe(3);
    expect(attempts[0].maxTokens).toBe(16_384); // Base local budget
    expect(attempts[1].maxTokens).toBe(16_384); // Respects local providerTokenCeiling (16,384)
  });

  it('deduplicates overlapping questions produced across split batches', async () => {
    chatMock.mockImplementation(async ({ messages }) => {
      if (messages[0].content.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              {
                question: 'What is a binary tree in data structures?',
                answer: 'A hierarchical structure where each node has at most two children.',
              },
            ],
          }),
        };
      }
      return { text: '' };
    });

    const res = await generateTestYourself({
      cfg: { provider: 'openai', baseUrl: 'https://api.openai.com/v1' },
      chunks: CHUNKS,
      count: 3,
    });

    expect(res.questions.length).toBe(1);
  });
});

describe('Study Guide Test Yourself — Resumption of Failed 24CSI024_UNIT 3 Guide', () => {
  it('preserves existing COMPLETED sections and executes only the failed Test Yourself section', async () => {
    // Setup state matching document 24CSI024_UNIT 3:
    // Every written section is COMPLETED with full content, Practice Questions is FAILED
    const done = (key, title, idx, content) => store.sections.set(key, { key, title, idx, status: 'COMPLETED', content });
    done('overview', 'Topic Overview', 0, 'This document centers on trees as a core non-linear data structure.');
    done('core-concepts', 'Core Concepts', 1, '1. A tree is a non-linear data structure with hierarchical node ordering.');
    done('definitions', 'Key Definitions', 2, '| Term | Definition |\n| --- | --- |\n| Binary tree | Each node has at most two children |');
    done('formulas', 'Formulas & Syntax', 3, 'Search in a binary search tree takes O(h) time.');
    done('compare', 'Comparisons', 4, '| Binary Tree | BST |\n| --- | --- |\n| Unordered | Ordered |');
    done('exam-focus', 'Exam Focus & Common Mistakes', 5, '1. A binary tree is not automatically a binary search tree.');
    done('quick-revision', 'Quick Revision', 6, '- **Tree**: hierarchical, non-linear.');
    store.sections.set('test-yourself', {
      key: 'test-yourself',
      title: 'Practice Questions',
      idx: 7,
      status: 'FAILED',
      errorMessage:
        'OpenAI-compatible provider spent its output-token budget on reasoning without producing visible text — raise the token budget or reduce item count',
    });

    const calledPrompts = [];
    chatMock.mockImplementation(async ({ messages }) => {
      calledPrompts.push(messages[0].content);
      if (messages[0].content.includes('retrieval-practice questions')) {
        return {
          text: JSON.stringify({
            questions: [
              {
                question: 'What defines a binary tree in this document?',
                answer: 'A hierarchical structure where each node has at most two children.',
              },
              {
                question: 'What is the search complexity of a binary search tree?',
                answer: 'The time complexity is O(h) where h is the tree height.',
              },
              {
                question: 'What are the main traversal methods for a binary tree?',
                answer: 'In-order, pre-order, and post-order traversal methods.',
              },
              {
                question: 'How are keys organized in a binary search tree?',
                answer: 'Left keys are strictly smaller than root and right keys are greater.',
              },
              {
                question: 'Why is a binary tree called a non-linear data structure?',
                answer: 'Because nodes form a hierarchical tree rather than a sequential line.',
              },
            ],
          }),
        };
      }
      throw new Error('Sections 0-3 should not be called');
    });

    store.guide = {
      ...GUIDE,
      id: '87b41e7f-b233-4c43-9327-88783b0ba182',
      documentId: '553f8909-1bd2-4bcd-bc92-086bc7d25bb9',
      status: 'FAILED',
    };

    const progressReports = [];
    const result = await runStudyGuideGeneration({
      guide: store.guide,
      cfg: {
        provider: 'openai',
        model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_K_M',
        baseUrl: 'http://127.0.0.1:8888/v1',
        isLocal: true,
      },
      onProgress: (p) => progressReports.push(p),
      jobId: 'resume-job-1',
    });

    // 1. Guide completed successfully
    expect(result.status).toBe('COMPLETED');
    expect(store.guide.status).toBe('COMPLETED');

    // 2. Sections 0-3 were NEVER called
    expect(calledPrompts.length).toBe(1);
    expect(calledPrompts[0]).toContain('retrieval-practice questions');

    // 3. Completed sections remain preserved and unchanged
    expect(store.sections.get('overview')?.content).toContain('centers on trees');
    expect(store.sections.get('core-concepts')?.content).toContain('hierarchical node ordering');
    expect(store.sections.get('compare')?.content).toContain('Binary Tree | BST');
    expect(store.sections.get('exam-focus')?.content).toContain('not automatically a binary search tree');

    // 4. Test Yourself is now COMPLETED with clean questions
    expect(store.sections.get('test-yourself')?.status).toBe('COMPLETED');
    expect(store.sections.get('test-yourself')?.errorMessage).toBeNull();
    expect(store.questions.length).toBe(5);
    expect(store.questions[0].idx).toBe(0);
    expect(store.questions[4].idx).toBe(4);

    // 5. Timing reflects the reused written sections and 1 newly generated section
    //    (no formulas/code in this source, so Formulas & Syntax is not planned)
    const reused = result.timing.sections.filter((s) => s.reused).map((s) => s.key);
    expect(reused).toEqual(['overview', 'core-concepts', 'definitions', 'compare', 'exam-focus', 'quick-revision']);
    const newSection = result.timing.sections.find((s) => !s.reused);
    expect(newSection?.key).toBe('test-yourself');
  });
});
//
