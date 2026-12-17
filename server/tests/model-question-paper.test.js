import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'test';

// In-memory test store
const store = {
  document: {
    id: 'doc-test-1',
    userId: 'user-test-1',
    title: 'Data Structures and Algorithms',
    status: 'READY',
  },
  samplePapers: new Map(),
  blueprints: new Map(),
  modelPapers: new Map(),
  sections: new Map(),
  questions: new Map(),
  attempts: new Map(),
  job: { id: 'job-mp-1', status: 'RUNNING', data: {} },
};

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    document: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === 'doc-test-1') return store.document;
        return null;
      }),
    },
    documentMarkdown: {
      findUnique: vi.fn(async () => ({
        status: 'READY',
        contentHash: 'hash-dsa',
        converterVersion: 'md-v1',
      })),
    },
    documentChunk: {
      findMany: vi.fn(async () => [
        {
          idx: 0,
          heading: 'Unit I: Linear Data Structures',
          content:
            'Arrays, Stacks, and Queues. A stack follows Last In First Out (LIFO) while a queue follows First In First Out (FIFO). Applications include expression evaluation and breadth first search.',
          pageStart: 1,
          pageEnd: 10,
          charCount: 250,
        },
        {
          idx: 1,
          heading: 'Unit II: Non-Linear Structures',
          content:
            'Binary Trees and Binary Search Trees. In-order traversal of a BST yields sorted order. AVL trees maintain balance factor between -1, 0, and +1 to ensure O(log n) worst-case time complexity.',
          pageStart: 11,
          pageEnd: 25,
          charCount: 280,
        },
      ]),
    },
    sampleQuestionPaper: {
      findUnique: vi.fn(async ({ where }) => store.samplePapers.get(where.id) || null),
      findMany: vi.fn(async () => Array.from(store.samplePapers.values())),
      create: vi.fn(async ({ data }) => {
        const id = data.id || `sp-${Date.now()}`;
        const record = { id, ...data };
        store.samplePapers.set(id, record);
        return record;
      }),
      delete: vi.fn(async ({ where }) => {
        store.samplePapers.delete(where.id);
        return { id: where.id };
      }),
    },
    examBlueprint: {
      findUnique: vi.fn(async ({ where }) => store.blueprints.get(where.id) || null),
      findMany: vi.fn(async () => Array.from(store.blueprints.values())),
      create: vi.fn(async ({ data }) => {
        const id = data.id || `bp-${Date.now()}`;
        const record = { id, ...data };
        store.blueprints.set(id, record);
        return record;
      }),
      update: vi.fn(async ({ where, data }) => {
        const existing = store.blueprints.get(where.id) || {};
        const updated = { ...existing, ...data };
        store.blueprints.set(where.id, updated);
        return updated;
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
      delete: vi.fn(async ({ where }) => {
        store.blueprints.delete(where.id);
        return { id: where.id };
      }),
    },
    modelQuestionPaper: {
      findFirst: vi.fn(async ({ where } = {}) => {
        for (const p of store.modelPapers.values()) {
          if (where?.status?.in && !where.status.in.includes(p.status)) continue;
          if (where?.documentId && p.documentId !== where.documentId) continue;
          return p;
        }
        return null;
      }),
      findUnique: vi.fn(async ({ where }) => {
        const paper = store.modelPapers.get(where.id);
        if (!paper) return null;
        const allSections = Array.from(store.sections.values()).filter((s) => s.paperId === where.id);
        const allQuestions = Array.from(store.questions.values()).filter((q) => q.paperId === where.id);
        const sectionsWithQuestions = allSections.map((s) => ({
          ...s,
          questions: allQuestions.filter((q) => q.sectionKey === s.sectionKey),
        }));
        return {
          ...paper,
          sections: sectionsWithQuestions,
          questions: allQuestions,
        };
      }),
      findMany: vi.fn(async () => Array.from(store.modelPapers.values())),
      create: vi.fn(async ({ data }) => {
        const id = data.id || `mp-${Date.now()}`;
        const record = { id, ...data };
        store.modelPapers.set(id, record);
        return record;
      }),
      update: vi.fn(async ({ where, data }) => {
        const existing = store.modelPapers.get(where.id) || {};
        const updated = { ...existing, ...data };
        store.modelPapers.set(where.id, updated);
        return updated;
      }),
      delete: vi.fn(async ({ where }) => {
        store.modelPapers.delete(where.id);
        return { id: where.id };
      }),
    },
    modelPaperSection: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.paperId_sectionKey) {
          const key = `${where.paperId_sectionKey.paperId}_${where.paperId_sectionKey.sectionKey}`;
          return store.sections.get(key) || null;
        }
        return store.sections.get(where.id) || null;
      }),
      findMany: vi.fn(async () => Array.from(store.sections.values())),
      update: vi.fn(async ({ where, data }) => {
        const key = where?.paperId_sectionKey
          ? `${where.paperId_sectionKey.paperId}_${where.paperId_sectionKey.sectionKey}`
          : where.id;
        const existing = store.sections.get(key) || {};
        const updated = { ...existing, ...data };
        store.sections.set(key, updated);
        return updated;
      }),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = where?.paperId_sectionKey
          ? `${where.paperId_sectionKey.paperId}_${where.paperId_sectionKey.sectionKey}`
          : where.id || `sec-${Math.random()}`;
        const existing = store.sections.get(key);
        const record = existing ? { ...existing, ...update } : { id: key, ...create };
        store.sections.set(key, record);
        return record;
      }),
      deleteMany: vi.fn(async () => store.sections.clear()),
    },
    modelPaperQuestion: {
      findMany: vi.fn(async ({ where } = {}) => {
        let items = Array.from(store.questions.values());
        if (where?.paperId) items = items.filter((q) => q.paperId === where.paperId);
        if (where?.sectionKey) items = items.filter((q) => q.sectionKey === where.sectionKey);
        return items;
      }),
      createMany: vi.fn(async ({ data }) => {
        data.forEach((q, i) => store.questions.set(`q-${Date.now()}-${Math.random()}-${i}`, q));
        return { count: data.length };
      }),
      deleteMany: vi.fn(async ({ where } = {}) => {
        if (!where) {
          store.questions.clear();
          return { count: 0 };
        }
        for (const [id, q] of Array.from(store.questions.entries())) {
          if (where.paperId && q.paperId !== where.paperId) continue;
          if (where.sectionKey && q.sectionKey !== where.sectionKey) continue;
          store.questions.delete(id);
        }
        return { count: 1 };
      }),
    },
    modelPaperAttempt: {
      create: vi.fn(async ({ data }) => {
        const id = `att-${Date.now()}`;
        const rec = { id, ...data };
        store.attempts.set(id, rec);
        return rec;
      }),
    },
    generationJob: {
      findFirst: vi.fn(async () => store.job),
      update: vi.fn(async ({ data }) => {
        Object.assign(store.job, data);
        return store.job;
      }),
    },
    $transaction: vi.fn(async (cb) => {
      if (typeof cb === 'function') {
        const txPrisma = {
          modelQuestionPaper: {
            create: async ({ data }) => {
              const id = `mp-${Date.now()}`;
              const rec = { id, ...data };
              store.modelPapers.set(id, rec);
              return rec;
            },
            update: async ({ where, data }) => {
              const rec = store.modelPapers.get(where.id) || {};
              Object.assign(rec, data);
              return rec;
            },
          },
          modelPaperSection: {
            create: async ({ data }) => {
              const id = `sec-${Date.now()}-${Math.random()}`;
              const rec = { id, ...data };
              store.sections.set(id, rec);
              return rec;
            },
          },
          modelPaperQuestion: {
            createMany: async ({ data }) => {
              data.forEach((q, i) => store.questions.set(`q-${i}`, q));
              return { count: data.length };
            },
          },
        };
        return cb(txPrisma);
      }
      return Promise.all(cb);
    }),
  },
  waitForDatabase: vi.fn(),
}));

const chatMock = vi.fn();
vi.mock('../src/services/ai/provider.js', () => ({
  chatCompletion: (...args) => chatMock(...args),
}));

vi.mock('../src/services/ai/config.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    resolveAiConfig: vi.fn(async (userId) => ({
      provider: 'openai',
      apiKey: 'sk-test-key-000000000000',
      model: 'test-model',
      isLocal: false,
      isReasoning: false,
      userId: userId || 'user-test-1',
    })),
  };
});

// Import pattern analyzer and model paper services
const {
  validateAndReconcileBlueprint,
  analyzeSamplePaperPattern,
} = await import('../src/services/ai/patternAnalyzer.js');

const {
  generateModelPaper,
  parseOrRecoverPaperQuestions,
  deduplicatePaperQuestions,
} = await import('../src/services/ai/modelPaper.js');

describe('AI Model Question Paper Generator & Sample Paper Analysis', () => {
  beforeEach(() => {
    store.samplePapers.clear();
    store.blueprints.clear();
    store.modelPapers.clear();
    store.sections.clear();
    store.questions.clear();
    store.attempts.clear();
    store.job = { id: 'job-mp-1', status: 'RUNNING', data: {} };
    vi.clearAllMocks();
  });

  describe('1. Examination Blueprint Mathematical Marks Reconciliation', () => {
    it('correctly calculates total marks for ALL_COMPULSORY sections', () => {
      const raw = {
        title: 'Midterm Examination',
        durationMinutes: 120,
        totalMarks: 50,
        sections: [
          {
            name: 'PART A',
            questionType: 'SHORT_ANSWER',
            totalQuestions: 10,
            questionsToAttempt: 10,
            marksPerQuestion: 2,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 20,
          },
          {
            name: 'PART B',
            questionType: 'DESCRIPTIVE',
            totalQuestions: 3,
            questionsToAttempt: 3,
            marksPerQuestion: 10,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 30,
          },
        ],
      };

      const reconciled = validateAndReconcileBlueprint(raw);
      expect(reconciled.totalMarks).toBe(50);
      expect(reconciled.sections[0].totalMarks).toBe(20);
      expect(reconciled.sections[1].totalMarks).toBe(30);
    });

    it('reconciles N_OF_M choice rules correctly where attempt < total questions', () => {
      // Common university format: Answer any 5 out of 8 questions, 10 marks each.
      // Total section marks must be 5 * 10 = 50, NOT 8 * 10 = 80!
      const raw = {
        title: 'Semester End Examination',
        durationMinutes: 180,
        totalMarks: 100,
        sections: [
          {
            name: 'PART A',
            totalQuestions: 10,
            questionsToAttempt: 10,
            marksPerQuestion: 2,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 20,
          },
          {
            name: 'PART B',
            totalQuestions: 8,
            questionsToAttempt: 5, // Choice rule: Answer any 5 of 8
            marksPerQuestion: 16,
            choiceRule: 'N_OF_M',
            totalMarks: 80, // 5 * 16 = 80
          },
        ],
      };

      const reconciled = validateAndReconcileBlueprint(raw);
      expect(reconciled.sections[1].totalMarks).toBe(80);
      expect(reconciled.totalMarks).toBe(100);
    });

    it('reconciles INTERNAL_CHOICE (Either/Or) arithmetic correctly', () => {
      // 5 questions with internal OR choice (10 questions presented total, 5 to answer, 16 marks each = 80 marks)
      const raw = {
        title: 'Engineering Exam',
        durationMinutes: 180,
        totalMarks: 80,
        sections: [
          {
            name: 'PART B (Either/Or)',
            totalQuestions: 10,
            questionsToAttempt: 5,
            marksPerQuestion: 16,
            choiceRule: 'INTERNAL_CHOICE',
            totalMarks: 80,
          },
        ],
      };

      const reconciled = validateAndReconcileBlueprint(raw);
      expect(reconciled.sections[0].totalMarks).toBe(80);
      expect(reconciled.totalMarks).toBe(80);
    });

    it('auto-corrects paper totalMarks if LLM generated mismatched sum', () => {
      const raw = {
        title: 'Test Exam',
        durationMinutes: 90,
        totalMarks: 999, // Intentional hallucinated total by LLM
        sections: [
          {
            name: 'Section 1',
            totalQuestions: 5,
            questionsToAttempt: 5,
            marksPerQuestion: 5,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 25,
          },
          {
            name: 'Section 2',
            totalQuestions: 5,
            questionsToAttempt: 5,
            marksPerQuestion: 5,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 25,
          },
        ],
      };

      const reconciled = validateAndReconcileBlueprint(raw);
      // Sum is 25 + 25 = 50, not 999
      expect(reconciled.totalMarks).toBe(50);
    });
  });

  describe('2. Sample Paper Pattern Analysis Service', () => {
    it('analyzes sample paper text and produces reconciled blueprint', async () => {
      const mockLlmPattern = {
        title: 'B.E. DEGREE EXAMINATIONS - DATA STRUCTURES',
        institution: 'University Examinations',
        durationMinutes: 180,
        totalMarks: 100,
        instructions: [
          'Answer ALL questions from PART A',
          'Answer any 5 questions from PART B',
        ],
        sections: [
          {
            name: 'PART A',
            questionType: 'SHORT_ANSWER',
            totalQuestions: 10,
            questionsToAttempt: 10,
            marksPerQuestion: 2,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 20,
          },
          {
            name: 'PART B',
            questionType: 'DESCRIPTIVE',
            totalQuestions: 7,
            questionsToAttempt: 5,
            marksPerQuestion: 16,
            choiceRule: 'N_OF_M',
            totalMarks: 80,
          },
        ],
      };

      chatMock.mockResolvedValueOnce({
        text: JSON.stringify(mockLlmPattern),
      });

      const samplePaper = {
        id: 'sp-1',
        originalFilename: 'past_exam_2025.pdf',
        extractedText: 'B.E. DEGREE EXAMINATIONS PART A (10 x 2 = 20) ... PART B (5 x 16 = 80) ...',
      };

      const result = await analyzeSamplePaperPattern({
        samplePapers: [samplePaper],
        userId: 'user-test-1',
      });

      expect(result).toBeDefined();
      expect(result.title).toContain('DATA STRUCTURES');
      expect(result.durationMinutes).toBe(180);
      expect(result.totalMarks).toBe(100);
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0].marksPerQuestion).toBe(2);
      expect(result.sections[1].questionsToAttempt).toBe(5);
    });
  });

  describe('3. Robust JSON & Bracket Parsing for Model Questions', () => {
    it('parses fully valid JSON question arrays', () => {
      const json = JSON.stringify([
        {
          questionNumber: '1',
          text: 'What is a stack and what principle does it follow?',
          marks: 2,
          bloomLevel: 'REMEMBER',
          answerKey: 'A stack is a linear data structure that follows the LIFO principle.',
          markingScheme: '1 mark for definition, 1 mark for LIFO',
        },
      ]);

      const res = parseOrRecoverPaperQuestions(json);
      expect(res).toHaveLength(1);
      expect(res[0].text).toContain('stack');
      expect(res[0].marks).toBe(2);
    });

    it('recovers truncated JSON with missing closing brackets', () => {
      const truncated = `[
        {
          "questionNumber": "1",
          "text": "Explain AVL tree rotations with diagrams.",
          "marks": 16,
          "bloomLevel": "APPLY",
          "answerKey": "AVL rotations include LL, RR, LR, and RL rotations to restore balance factor.",
          "markingScheme": "4 marks per rotation type"
        },
        {
          "questionNumber": "2",
          "text": "What is the difference between Array and Linked List?",
          "marks": 16,
          "bloomLevel": "ANALYZE"
      `; // truncated mid-array

      const res = parseOrRecoverPaperQuestions(truncated);
      expect(res.length).toBeGreaterThanOrEqual(1);
      expect(res[0].text).toContain('AVL');
    });

    it('deduplicates identical questions across batches', () => {
      const questions = [
        { questionNumber: '1', text: 'Define AVL tree balance factor.' },
        { questionNumber: '2', text: 'Define AVL tree balance factor.' }, // duplicate
        { questionNumber: '3', text: 'Explain binary search complexity.' },
      ];

      const deduped = deduplicatePaperQuestions(questions);
      expect(deduped).toHaveLength(2);
    });
  });

  describe('4. Grounded Model Question Paper Generation', () => {
    it('generates a complete model question paper section by section', async () => {
      const blueprint = {
        id: 'bp-1',
        title: 'Model Examination: Data Structures',
        durationMinutes: 180,
        totalMarks: 100,
        instructions: ['Answer all questions in Part A', 'Answer either (a) or (b) in Part B'],
        sections: [
          {
            name: 'PART A',
            questionType: 'SHORT_ANSWER',
            totalQuestions: 2,
            questionsToAttempt: 2,
            marksPerQuestion: 2,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 4,
          },
          {
            name: 'PART B',
            questionType: 'DESCRIPTIVE',
            totalQuestions: 2,
            questionsToAttempt: 1,
            marksPerQuestion: 16,
            choiceRule: 'INTERNAL_CHOICE',
            totalMarks: 16,
          },
        ],
      };

      // Mock response for Part A
      chatMock.mockResolvedValueOnce({
        text: JSON.stringify([
          {
            questionNumber: '1',
            text: 'Differentiate between arrays and linear data structures like stacks with applications.',
            marks: 2,
            bloomLevel: 'REMEMBER',
            topic: 'Linear Data Structures',
            answerKey: 'Arrays provide indexed access while stacks follow Last In First Out (LIFO). Applications include expression evaluation.',
            markingScheme: '1 mark for comparison, 1 mark for applications.',
          },
          {
            questionNumber: '2',
            text: 'Explain queue applications in breadth first search and expression evaluation.',
            marks: 2,
            bloomLevel: 'UNDERSTAND',
            topic: 'Queues',
            answerKey: 'Queues follow FIFO ordering and are applied in breadth first search and job scheduling.',
            markingScheme: '1 mark for FIFO, 1 mark for applications.',
          },
        ]),
      });

      // Mock response for Part B (Internal choice OR)
      chatMock.mockResolvedValueOnce({
        text: JSON.stringify([
          {
            questionNumber: '3(a)',
            text: 'Explain in-order, pre-order, and post-order traversal algorithms for binary trees with worst-case complexity.',
            marks: 16,
            bloomLevel: 'UNDERSTAND',
            choiceType: 'OR',
            orGroup: 'Q3',
            topic: 'Binary Trees',
            answerKey: 'In-order traversal of a binary search tree yields sorted order. Complexity is O(n) where all nodes are visited.',
            markingScheme: '5 marks in-order, 5 marks pre-order, 6 marks post-order traversal.',
          },
          {
            questionNumber: '3(b)',
            text: 'Discuss AVL trees balance factor between -1, 0, and +1 to ensure O(log n) worst-case time complexity.',
            marks: 16,
            bloomLevel: 'APPLY',
            choiceType: 'OR',
            orGroup: 'Q3',
            topic: 'AVL Trees',
            answerKey: 'AVL trees maintain balance factor between -1, 0, and +1 to ensure O(log n) worst-case time complexity through single and double rotations.',
            markingScheme: '8 marks for explanation, 8 marks for step-by-step rotation diagrams.',
          },
        ]),
      });

      const onProgress = vi.fn();

      const paper = await generateModelPaper({
        documentId: 'doc-test-1',
        userId: 'user-test-1',
        blueprint,
        title: 'Model Examination: Data Structures 2026',
        onProgress,
      });

      expect(paper).toBeDefined();
      expect(paper.title).toBe('Model Examination: Data Structures 2026');
      expect(paper.sections).toHaveLength(2);
      expect(paper.sections[0].questions).toHaveLength(2);
      expect(paper.sections[1].questions).toHaveLength(2);
      expect(onProgress).toHaveBeenCalled();
    });

    it('resumes from existing completed section without re-generating it', async () => {
      const blueprint = {
        id: 'bp-resume',
        title: 'Model Examination: Data Structures',
        durationMinutes: 180,
        totalMarks: 20,
        sections: [
          {
            sectionId: 'sec-part-a',
            name: 'PART A',
            totalQuestions: 2,
            questionsToAttempt: 2,
            marksPerQuestion: 2,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 4,
          },
          {
            sectionId: 'sec-part-b',
            name: 'PART B',
            totalQuestions: 1,
            questionsToAttempt: 1,
            marksPerQuestion: 16,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 16,
          },
        ],
      };

      // Create an existing paper with section A already COMPLETED
      const existingPaper = {
        id: 'mp-existing',
        documentId: 'doc-test-1',
        userId: 'user-test-1',
        blueprintId: 'bp-resume',
        paperNumber: 1,
        title: 'Model Examination: Data Structures',
        status: 'GENERATING',
      };
      store.modelPapers.set(existingPaper.id, existingPaper);

      // Section A completed
      store.sections.set(`${existingPaper.id}_sec-part-a`, {
        id: 'sec-part-a',
        paperId: existingPaper.id,
        sectionKey: 'sec-part-a',
        title: 'PART A',
        status: 'COMPLETED',
        questionCount: 2,
      });

      // Section A questions already persisted
      store.questions.set('q-existing-1', {
        id: 'q-existing-1',
        paperId: existingPaper.id,
        sectionKey: 'sec-part-a',
        idx: 0,
        prompt: 'Existing question 1 on arrays and stacks',
        answer: 'Existing answer',
      });
      store.questions.set('q-existing-2', {
        id: 'q-existing-2',
        paperId: existingPaper.id,
        sectionKey: 'sec-part-a',
        idx: 1,
        prompt: 'Existing question 2 on queues',
        answer: 'Existing answer',
      });

      // Mock ONLY 1 response (for section B)
      chatMock.mockResolvedValueOnce({
        text: JSON.stringify([
          {
            questionNumber: '3',
            text: 'Explain binary search trees in-order traversal and evaluate search complexity.',
            marks: 16,
            bloomLevel: 'APPLY',
            topic: 'Binary Trees',
            answerKey: 'Binary search trees maintain sorted in-order traversal with logarithmic search complexity.',
            markingScheme: '8 marks explanation, 8 marks complexity.',
          },
        ]),
      });

      const paper = await generateModelPaper({
        documentId: 'doc-test-1',
        userId: 'user-test-1',
        blueprint,
      });

      expect(paper).toBeDefined();
      // chatMock should have been called only once (for section B, not section A)
      expect(chatMock).toHaveBeenCalledTimes(1);
      expect(paper.timing.sections[0].reused).toBe(true);
      expect(paper.timing.sections[1].reused).toBe(false);
    });

    it('rejects completely ungrounded or empty output', async () => {
      const blueprint = {
        id: 'bp-err',
        title: 'Failing Exam',
        durationMinutes: 60,
        totalMarks: 10,
        sections: [
          {
            name: 'PART A',
            totalQuestions: 1,
            questionsToAttempt: 1,
            marksPerQuestion: 10,
            choiceRule: 'ALL_COMPULSORY',
            totalMarks: 10,
          },
        ],
      };

      // Mock output with refusal phrasing violating assertGrounded
      chatMock.mockResolvedValueOnce({
        text: 'I am sorry, but no content was provided in the study material to generate questions.',
      });

      await expect(
        generateModelPaper({
          documentId: 'doc-test-1',
          userId: 'user-test-1',
          blueprint,
          title: 'Empty Test',
        })
      ).rejects.toThrow();
    });
  });
});
//
