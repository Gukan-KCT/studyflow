import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';

vi.mock('../../src/lib/prisma.js', () => ({
  prisma: {
    quizShare: {
      findUnique: vi.fn(),
    },
    sharedQuizAttempt: {
      create: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

const { prisma } = await import('../../src/lib/prisma.js');

describe('Integration — Public Quiz Sharing API Endpoints', () => {
  const app = createApp();

  it('GET /api/shared/quiz/:token returns public quiz with answers concealed', async () => {
    const validShare = {
      token: 'valid-share-token-1234',
      isActive: true,
      expiresAt: new Date(Date.now() + 86400000),
      quiz: {
        id: 'quiz-1',
        title: 'Cell Biology Quiz',
        questions: [
          {
            id: 'q1',
            idx: 0,
            type: 'MULTIPLE_CHOICE',
            prompt: 'Which organelle produces ATP?',
            options: ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi'],
            correctIndex: 1, // MUST BE CONCEALED
            explanation: 'Mitochondria generates ATP via oxidative phosphorylation.',
          },
          {
            id: 'q2',
            idx: 1,
            type: 'SHORT_ANSWER',
            prompt: 'Define osmosis in one sentence.',
            options: [],
            referenceAnswer: 'Diffusion of water across a semipermeable membrane.', // MUST BE CONCEALED
          },
        ],
      },
    };

    prisma.quizShare.findUnique.mockResolvedValueOnce(validShare);

    const res = await request(app).get('/api/shared/quiz/valid-share-token-1234');
    expect(res.status).toBe(200);
    expect(res.body.quiz).toBeDefined();
    expect(res.body.quiz.title).toBe('Cell Biology Quiz');
    expect(res.body.quiz.questions).toHaveLength(2);

    // SECURITY ASSERTION: Answer keys must never leak in pre-submission API responses
    const q1 = res.body.quiz.questions[0];
    expect(q1.correctIndex).toBeUndefined();
    expect(q1.prompt).toBe('Which organelle produces ATP?');

    const q2 = res.body.quiz.questions[1];
    expect(q2.referenceAnswer).toBeUndefined();
    expect(q2.prompt).toBe('Define osmosis in one sentence.');
  });

  it('GET /api/shared/quiz/:token returns 404 for invalid or inactive tokens', async () => {
    prisma.quizShare.findUnique.mockResolvedValueOnce(null);

    const res = await request(app).get('/api/shared/quiz/nonexistent-token');
    expect(res.status).toBe(404);
  });
});

//
