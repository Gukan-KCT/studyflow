import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { issueSessionToken, COOKIE_NAME } from '../src/middleware/auth.js';

process.env.NODE_ENV = 'test';

const userAlice = { id: '00000000-0000-0000-0000-000000000001', email: 'alice@example.com' };
const gradeShortAnswerMock = vi.fn(async ({ given }) => {
  if (given && given.toLowerCase().includes("multiple threads")) {
    return { score: 1, feedback: "Accurate explanation of thread concurrency and timing dependency." };
  }
  return { score: 0, feedback: "Incomplete or missing key concurrency concepts." };
});
const userBob = { id: '00000000-0000-0000-0000-000000000002', email: 'bob@example.com' };

const quiz1 = {
  id: '22222222-2222-2222-2222-222222222222',
  userId: userAlice.id,
  documentId: '11111111-1111-1111-1111-111111111111',
  title: 'Operating Systems — Concurrency Quiz',
  questions: [
    {
      id: '33333333-3333-3333-3333-333333333331',
      quizId: '22222222-2222-2222-2222-222222222222',
      idx: 0,
      type: 'MCQ',
      prompt: 'Which condition is NOT required for a deadlock to occur?',
      options: ['Mutual exclusion', 'Hold and wait', 'Preemption allowed', 'Circular wait'],
      correctIndex: 2,
      explanation: 'Deadlock requires NO preemption; allowing preemption prevents deadlock.',
    },
    {
      id: '33333333-3333-3333-3333-333333333332',
      quizId: '22222222-2222-2222-2222-222222222222',
      idx: 1,
      type: 'SHORT_ANSWER',
      prompt: 'Explain what a race condition is in concurrent computing.',
      referenceAnswer: 'A race condition occurs when multiple threads access shared data concurrently and the outcome depends on the timing or interleaving of execution.',
      explanation: 'Proper synchronization is required to eliminate race conditions.',
    },
  ],
};

let sharesDb = [];
let attemptsDb = [];

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === userAlice.id) return userAlice;
        if (where.id === userBob.id) return userBob;
        return null;
      }),
    },
    quiz: {
      findUnique: vi.fn(async ({ where }) => {
        if (where.id === quiz1.id) return quiz1;
        return null;
      }),
    },
    quizQuestion: {
      findMany: vi.fn(async ({ where }) => {
        if (where.quizId === quiz1.id) return quiz1.questions;
        return [];
      }),
    },
    quizShare: {
      findFirst: vi.fn(async ({ where }) => {
        return (
          sharesDb
            .filter((s) => {
              if (where.quizId && s.quizId !== where.quizId) return false;
              if (where.isActive !== undefined && s.isActive !== where.isActive) return false;
              return true;
            })
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null
        );
      }),
      findUnique: vi.fn(async ({ where }) => {
        const s = sharesDb.find((item) => item.token === where.token);
        if (!s) return null;
        return {
          ...s,
          quiz: quiz1,
        };
      }),
      create: vi.fn(async ({ data }) => {
        const record = {
          id: `share-${sharesDb.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          revokedAt: null,
          expiresAt: null,
          allowRetry: true,
          allowAiGrading: true,
          ...data,
        };
        sharesDb.push(record);
        return record;
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = sharesDb.findIndex((item) => item.id === where.id);
        if (idx === -1) throw new Error('share not found');
        sharesDb[idx] = { ...sharesDb[idx], ...data };
        return sharesDb[idx];
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        let count = 0;
        for (const s of sharesDb) {
          if (where.quizId && s.quizId !== where.quizId) continue;
          if (where.isActive !== undefined && s.isActive !== where.isActive) continue;
          Object.assign(s, data);
          count++;
        }
        return { count };
      }),
    },
    sharedQuizAttempt: {
      create: vi.fn(async ({ data }) => {
        const record = {
          id: '55555555-5555-5555-5555-' + String(attemptsDb.length + 1).padStart(12, '0'),
          score: null,
          correctCount: 0,
          startedAt: new Date(),
          finishedAt: null,
          ...data,
        };
        attemptsDb.push(record);
        return record;
      }),
      findUnique: vi.fn(async ({ where }) => {
        return attemptsDb.find((item) => item.id === where.id) || null;
      }),
      update: vi.fn(async ({ where, data }) => {
        const idx = attemptsDb.findIndex((item) => item.id === where.id);
        if (idx === -1) return null;
        attemptsDb[idx] = { ...attemptsDb[idx], ...data };
        return attemptsDb[idx];
      }),
      findMany: vi.fn(async ({ where }) => {
        return attemptsDb
          .filter((item) => {
            if (where.quizId && item.quizId !== where.quizId) return false;
            return true;
          })
          .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
      }),
      count: vi.fn(async ({ where }) => {
        return attemptsDb.filter((item) => {
          if (where.quizId && item.quizId !== where.quizId) return false;
          if (where.status && item.status !== where.status) return false;
          return true;
        }).length;
      }),
    },
  },
  waitForDatabase: vi.fn(),
}));

vi.mock('../src/services/ai/quiz.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    gradeShortAnswer: gradeShortAnswerMock,
  };
});

const { createApp } = await import('../src/app.js');
const app = createApp();

const tokenAlice = issueSessionToken(userAlice);
const tokenBob = issueSessionToken(userBob);

beforeEach(() => {
  sharesDb = [];
  attemptsDb = [];
});

function shareAlice() {
  return request(app)
    .post(`/api/quizzes/${quiz1.id}/share`)
    .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
    .expect(201);
}

describe('StudyFlow — Shareable Quiz Links & Server-Side Grading', () => {
  describe('1. Quiz owner link creation & reuse', () => {
    it('generates a secure unguessable public share link for an owned quiz', async () => {
      const res = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

      expect(res.status).toBe(201);
      expect(res.body.created).toBe(true);
      expect(res.body.share).toBeDefined();
      expect(res.body.share.token).toBeTypeOf('string');
      expect(res.body.share.token.length).toBeGreaterThanOrEqual(24);
      expect(res.body.share.isActive).toBe(true);
      expect(res.body.shareUrl).toContain(`/shared/quiz/${res.body.share.token}`);
    });

    it('reuses existing active share link instead of creating duplicate records', async () => {
      // First call creates
      const first = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      expect(first.status).toBe(201);
      expect(first.body.created).toBe(true);
      const token = first.body.share.token;

      // Second call reuses
      const second = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      expect(second.status).toBe(200);
      expect(second.body.created).toBe(false);
      expect(second.body.share.token).toBe(token);
      expect(sharesDb.length).toBe(1);
    });

    it('rejects attempt to share another user quiz with 404', async () => {
      const res = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenBob}`);

      expect(res.status).toBe(404);
    });

    it('rejects unauthenticated share requests with 401', async () => {
      const res = await request(app).post(`/api/quizzes/${quiz1.id}/share`);
      expect(res.status).toBe(401);
    });
  });

  describe('2. Public unauthenticated quiz-taking & answer key protection', () => {
    it('allows public access to the shared quiz without logging in', async () => {
      // Create share as Alice
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      // Access without any cookie or auth header
      const res = await request(app).get(`/api/shared/quiz/${shareToken}`);
      expect(res.status).toBe(200);
      expect(res.body.quiz.title).toBe(quiz1.title);
      expect(res.body.quiz.questions).toHaveLength(2);
      expect(res.body.quiz.questions[0].prompt).toBe(quiz1.questions[0].prompt);
      expect(res.body.quiz.questions[0].options).toEqual(quiz1.questions[0].options);
    });

    it('CRITICAL SECURITY: Strips all answer keys, reference answers, and explanations pre-submission', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      const res = await request(app).get(`/api/shared/quiz/${shareToken}`);
      expect(res.status).toBe(200);

      for (const q of res.body.quiz.questions) {
        expect(q.correctIndex).toBeUndefined();
        expect(q.referenceAnswer).toBeUndefined();
        expect(q.explanation).toBeUndefined();
        expect(q.answer).toBeUndefined();
      }
    });

    it('rejects invalid or non-existent token with 404', async () => {
      const res = await request(app).get('/api/shared/quiz/nonexistent-token-xyz');
      expect(res.status).toBe(404);
    });
  });

  describe('3. Revocation & regeneration behavior', () => {
    it('revokes public link and rejects subsequent public access', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      // Revoke as owner
      const revokeRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share/revoke`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.success).toBe(true);

      // Public access should now be rejected
      const publicRes = await request(app).get(`/api/shared/quiz/${shareToken}`);
      expect(publicRes.status).toBe(404);
    });

    it('regenerates a new token after revocation while keeping old token rejected', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const oldToken = createRes.body.share.token;

      // Regenerate as owner
      const regenRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share/regenerate`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      expect(regenRes.status).toBe(201);
      const newToken = regenRes.body.share.token;
      expect(newToken).not.toBe(oldToken);

      // Old token remains rejected
      const oldRes = await request(app).get(`/api/shared/quiz/${oldToken}`);
      expect(oldRes.status).toBe(404);

      // New token works
      const newRes = await request(app).get(`/api/shared/quiz/${newToken}`);
      expect(newRes.status).toBe(200);
    });
  });

  describe('4. Server-side grading, scoring integrity & double-submission prevention', () => {
    it('starts an attempt and grades MCQ and SHORT_ANSWER server-side', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      // 1. Start attempt with display name
      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({ participantName: 'Charlie Classmate' });
      expect(startRes.status).toBe(201);
      expect(startRes.body.attempt.id).toBeDefined();
      expect(startRes.body.attempt.participantName).toBe('Charlie Classmate');
      const attemptId = startRes.body.attempt.id;

      // 2. Submit answers (Q1 correct option 2, Q2 correct short answer)
      const submitRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${attemptId}/submit`)
        .send({
          answers: [
            { questionId: quiz1.questions[0].id, given: 2 },
            { questionId: quiz1.questions[1].id, given: 'Race conditions occur when multiple threads access data concurrently' },
          ],
        });

      expect(submitRes.status).toBe(200);
      const attempt = submitRes.body.attempt;
      expect(attempt.status).toBe('COMPLETED');
      expect(attempt.score).toBe(100);
      expect(attempt.correctCount).toBe(2);
      expect(attempt.answers).toHaveLength(2);
      expect(attempt.answers[0].correct).toBe(true);
      expect(attempt.answers[1].correct).toBe(true);
      // Explanations are now revealed post-submission
      expect(attempt.answers[0].explanation).toBe(quiz1.questions[0].explanation);
    });

    it('grades incorrect MCQ and failing short answer accurately without trusting client', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({});
      const attemptId = startRes.body.attempt.id;

      // Submit incorrect option 0, and blank short answer
      const submitRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${attemptId}/submit`)
        .send({
          answers: [
            { questionId: quiz1.questions[0].id, given: 0 },
            { questionId: quiz1.questions[1].id, given: '' },
          ],
          score: 100, // malicious client attempting to forge score
        });

      expect(submitRes.status).toBe(200);
      const attempt = submitRes.body.attempt;
      expect(attempt.score).toBe(0);
      expect(attempt.correctCount).toBe(0);
      expect(attempt.answers[0].correct).toBe(false);
      expect(attempt.answers[1].correct).toBe(false);
    });

    it('prevents duplicate submissions and returns existing completed attempt safely', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({ participantName: 'Dave' });
      const attemptId = startRes.body.attempt.id;

      // First submit
      await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${attemptId}/submit`)
        .send({
          answers: [
            { questionId: quiz1.questions[0].id, given: 2 },
          ],
        });

      // Second submit attempt
      const secondSubmit = await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${attemptId}/submit`)
        .send({
          answers: [
            { questionId: quiz1.questions[0].id, given: 0 },
          ],
        });

      expect(secondSubmit.status).toBe(200);
      // Score was preserved from the first submission
      expect(secondSubmit.body.attempt.status).toBe('COMPLETED');
      expect(secondSubmit.body.attempt.correctCount).toBe(1);
    });

    it('supports direct retrieval of completed attempt on page refresh', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({ participantName: 'Eve' });
      const attemptId = startRes.body.attempt.id;

      await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${attemptId}/submit`)
        .send({
          answers: [{ questionId: quiz1.questions[0].id, given: 2 }],
        });

      // Refresh / direct GET attempt
      const refreshRes = await request(app)
        .get(`/api/shared/quiz/${shareToken}/attempts/${attemptId}`);

      expect(refreshRes.status).toBe(200);
      expect(refreshRes.body.attempt.id).toBe(attemptId);
      expect(refreshRes.body.attempt.status).toBe('COMPLETED');
      expect(refreshRes.body.attempt.participantName).toBe('Eve');
    });
  });

  describe('5. Owner attempt review & access control', () => {
    it('allows quiz owner to inspect all shared participant attempts', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      // Participant takes quiz
      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({ participantName: 'Frank' });
      await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${startRes.body.attempt.id}/submit`)
        .send({
          answers: [
            { questionId: quiz1.questions[0].id, given: 2 },
            { questionId: quiz1.questions[1].id, given: 'multiple threads' },
          ],
        });

      // Owner fetches attempts
      const ownerRes = await request(app)
        .get(`/api/quizzes/${quiz1.id}/shared-attempts`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.attempts).toHaveLength(1);
      expect(ownerRes.body.attempts[0].participantName).toBe('Frank');
      expect(ownerRes.body.attempts[0].score).toBe(100);
      expect(ownerRes.body.attempts[0].answers).toBeDefined();
    });

    it('rejects other users from accessing participant attempts history with 404', async () => {
      const res = await request(app)
        .get(`/api/quizzes/${quiz1.id}/shared-attempts`)
        .set('Cookie', `${COOKIE_NAME}=${tokenBob}`);

      expect(res.status).toBe(404);
    });

    it('rejects unauthenticated requests to attempt history with 401', async () => {
      const res = await request(app).get(`/api/quizzes/${quiz1.id}/shared-attempts`);
      expect(res.status).toBe(401);
    });

    it('keeps existing attempts visible to owner even after link revocation', async () => {
      const createRes = await request(app)
        .post(`/api/quizzes/${quiz1.id}/share`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);
      const shareToken = createRes.body.share.token;

      // Participant takes quiz
      const startRes = await request(app)
        .post(`/api/shared/quiz/${shareToken}/start`)
        .send({ participantName: 'Grace' });
      await request(app)
        .post(`/api/shared/quiz/${shareToken}/attempts/${startRes.body.attempt.id}/submit`)
        .send({
          answers: [{ questionId: quiz1.questions[0].id, given: 2 }],
        });

      // Owner revokes the link
      await request(app)
        .post(`/api/quizzes/${quiz1.id}/share/revoke`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

      // Owner can still view the attempts
      const attemptsRes = await request(app)
        .get(`/api/quizzes/${quiz1.id}/shared-attempts`)
        .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`);

      expect(attemptsRes.status).toBe(200);
      expect(attemptsRes.body.attempts).toHaveLength(1);
      expect(attemptsRes.body.attempts[0].participantName).toBe('Grace');
    });
  });
});

describe('StudyFlow — Owner sharing permissions & public attempt controls', () => {
  function shareAlice() {
    return request(app)
      .post(`/api/quizzes/${quiz1.id}/share`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .expect(201);
  }

  it('a quiz that has never been shared returns 404 for anonymous visitors (private quiz protection)', async () => {
    const res = await request(app).get('/api/shared/quiz/00000000-not-shared-token-000000');
    expect(res.status).toBe(404);
  });

  it('public quiz and attempt responses never expose owner data, API keys, or provider config', async () => {
    await shareAlice();
    const token = sharesDb[0].token;
    const res = await request(app).get(`/api/shared/quiz/${token}`).expect(200);
    const bodyText = JSON.stringify(res.body).toLowerCase();
    expect(bodyText).not.toContain('apikey');
    expect(bodyText).not.toContain('api_key');
    expect(bodyText).not.toContain('authorization');
    expect(bodyText).not.toContain('baseurl');
    expect(bodyText).not.toContain(userAlice.email);
    expect(res.body.quiz.questions[0].correctIndex).toBeUndefined();
    expect(res.body.quiz.questions[1].referenceAnswer).toBeUndefined();
  });

  it('owner can update sharing permissions; non-owners cannot', async () => {
    await shareAlice();

    const res = await request(app)
      .patch(`/api/quizzes/${quiz1.id}/share/settings`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ allowRetry: false, allowAiGrading: false })
      .expect(200);
    expect(res.body.share.allowRetry).toBe(false);
    expect(res.body.share.allowAiGrading).toBe(false);

    // non-owner cannot change settings (quiz lookup is owner-scoped → 404)
    await request(app)
      .patch(`/api/quizzes/${quiz1.id}/share/settings`)
      .set('Cookie', `${COOKIE_NAME}=${tokenBob}`)
      .send({ allowRetry: true })
      .expect(404);

    // settings endpoint requires an active share
    await request(app)
      .post(`/api/quizzes/${quiz1.id}/share/revoke`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .expect(200);
    await request(app)
      .patch(`/api/quizzes/${quiz1.id}/share/settings`)
      .set('Cookie', `${COOKIE_NAME}=${tokenAlice}`)
      .send({ allowRetry: true })
      .expect(404);
  });

  it('allowRetry=false blocks a second attempt from the same browser and returns the recorded one', async () => {
    await shareAlice();
    sharesDb[0].allowRetry = false;
    const token = sharesDb[0].token;

    // first attempt allowed; anonymous cookie returned
    const start1 = await request(app)
      .post(`/api/shared/quiz/${token}/start`)
      .send({ participantName: 'Visitor' })
      .expect(201);
    const cookie = start1.headers['set-cookie'].find((c) => c.startsWith('sq_'));
    expect(cookie).toBeTruthy();

    // complete it
    await request(app)
      .post(`/api/shared/quiz/${token}/attempts/${start1.body.attempt.id}/submit`)
      .set('Cookie', cookie)
      .send({ answers: [{ questionId: quiz1.questions[0].id, given: 2 }] })
      .expect(200);

    // second start from the same browser → 409 with the recorded attempt
    const start2 = await request(app)
      .post(`/api/shared/quiz/${token}/start`)
      .set('Cookie', cookie)
      .send({})
      .expect(409);
    expect(start2.body.error.code).toBe('RETRY_DISABLED');
    expect(start2.body.attempt.id).toBe(start1.body.attempt.id);

    // a different attempt id from the same browser → 404 (unknown attempt)
    await request(app)
      .post(`/api/shared/quiz/${token}/attempts/55555555-5555-5555-5555-999999999999/submit`)
      .set('Cookie', cookie)
      .send({ answers: [] })
      .expect(404);
  });

  it('allowRetry=true (default) still permits multiple attempts (backward compatible)', async () => {
    await shareAlice();
    const token = sharesDb[0].token;
    await request(app).post(`/api/shared/quiz/${token}/start`).expect(201);
    await request(app).post(`/api/shared/quiz/${token}/start`).expect(201);
  });

  it('allowAiGrading=false grades non-exact short answers deterministically WITHOUT consuming the owner AI quota', async () => {
    await shareAlice();
    sharesDb[0].allowAiGrading = false;
    const token = sharesDb[0].token;

    const start = await request(app)
      .post(`/api/shared/quiz/${token}/start`)
      .send({})
      .expect(201);

    const aiCallsBefore = gradeShortAnswerMock.mock.calls.length;
    const submit = await request(app)
      .post(`/api/shared/quiz/${token}/attempts/${start.body.attempt.id}/submit`)
      .send({
        answers: [
          { questionId: quiz1.questions[0].id, given: 2 },
          { questionId: quiz1.questions[1].id, given: 'Threads racing on shared data with timing-dependent outcomes.' },
        ],
      })
      .expect(200);

    expect(gradeShortAnswerMock.mock.calls.length).toBe(aiCallsBefore); // no AI grading call
    const shortAnswer = submit.body.attempt.answers.find((a) => a.type === 'SHORT_ANSWER');
    expect(shortAnswer.correct).toBe(false);
    expect(shortAnswer.points).toBe(0);
    expect(shortAnswer.feedback).toMatch(/AI-assisted grading is disabled/i);
  });

  it('allowAiGrading=true (default) still AI-grades non-exact short answers (backward compatible)', async () => {
    await shareAlice();
    const token = sharesDb[0].token;
    const start = await request(app).post(`/api/shared/quiz/${token}/start`).send({}).expect(201);
    const aiCallsBefore = gradeShortAnswerMock.mock.calls.length;

    await request(app)
      .post(`/api/shared/quiz/${token}/attempts/${start.body.attempt.id}/submit`)
      .send({
        answers: [{ questionId: quiz1.questions[1].id, given: 'multiple threads access shared data and the outcome depends on timing.' }],
      })
      .expect(200);

    expect(gradeShortAnswerMock.mock.calls.length).toBe(aiCallsBefore + 1);
  });
});

describe('StudyFlow — Public submission recovery after grading failures', () => {
  const SA = quiz1.questions[1].id;
  const MCQ = quiz1.questions[0].id;

  async function startAttempt() {
    const start = await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/start`)
      .send({ participantName: 'Recovery tester' })
      .expect(201);
    return start.body.attempt.id;
  }

  function exhaustedReasoningError() {
    const err = new Error('Darkbloom returned 502 — temporary upstream failure');
    err.kind = 'provider';
    err.status = 502;
    return err;
  }

  it('persists submitted answers BEFORE grading and stays recoverable when the AI grader fails transiently', async () => {
    await shareAlice();
    const attemptId = await startAttempt();

    gradeShortAnswerMock.mockImplementationOnce(async () => { throw exhaustedReasoningError(); });

    const res = await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({
        answers: [
          { questionId: MCQ, given: 2 },
          { questionId: SA, given: 'Threads racing on shared data with timing-dependent outcomes.' },
        ],
      })
      .expect(200);

    expect(res.body.gradingIncomplete).toBe(true);
    expect(res.body.attempt.status).toBe('IN_PROGRESS');
    expect(res.body.attempt.answers.submitted).toHaveLength(2);
    const saResult = res.body.attempt.answers.graded.find((g) => g.questionId === SA);
    expect(saResult.gradePending).toBe(true);
    expect(saResult.feedback).toMatch(/grading could not finish|temporarily unavailable/i);

    const row = attemptsDb.find((a) => a.id === attemptId);
    expect(row.status).toBe('IN_PROGRESS');
    expect(row.score).toBeNull();
  });

  it('resubmit finishes ONLY the pending grade, reusing the completed one', async () => {
    await shareAlice();
    const attemptId = await startAttempt();

    gradeShortAnswerMock.mockImplementationOnce(async () => { throw exhaustedReasoningError(); });
    await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({ answers: [{ questionId: MCQ, given: 2 }, { questionId: SA, given: 'multiple threads access shared data and the outcome depends on timing.' }] })
      .expect(200);
    const callsAfterFailure = gradeShortAnswerMock.mock.calls.length;

    const res = await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({})
      .expect(200);

    expect(res.body.attempt.status).toBe('COMPLETED');
    expect(res.body.attempt.score).toBe(100);
    expect(gradeShortAnswerMock.mock.calls.length).toBe(callsAfterFailure + 1); // exactly one re-grade
    const completed = attemptsDb.find((a) => a.id === attemptId);
    expect(Array.isArray(completed.answers)).toBe(true);
    expect(completed.answers.find((g) => g.questionId === MCQ).correct).toBe(true);
  });

  it('retry ignores freshly supplied answer changes (grades come from the persisted submission)', async () => {
    await shareAlice();
    const attemptId = await startAttempt();

    gradeShortAnswerMock.mockImplementationOnce(async () => { throw exhaustedReasoningError(); });
    await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({ answers: [{ questionId: MCQ, given: 0 }, { questionId: SA, given: 'multiple threads access shared data and the outcome depends on timing.' }] })
      .expect(200);

    // Attempt to CHANGE the MCQ answer after seeing grades — persisted submission wins
    const res = await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({ answers: [{ questionId: MCQ, given: 2 }] })
      .expect(200);
    expect(res.body.attempt.status).toBe('COMPLETED');
    const mcq = res.body.attempt.answers.find((g) => g.questionId === MCQ);
    expect(mcq.given).toBe(0);
    expect(mcq.correct).toBe(false);
  });

  it('permanent provider (auth) errors fail promptly but keep the submitted answers recoverable', async () => {
    await shareAlice();
    const attemptId = await startAttempt();

    gradeShortAnswerMock.mockImplementationOnce(async () => {
      // Mirror the real adapter: AiProviderError with kind 'auth'
      const { AiProviderError } = await import('../src/services/ai/provider.js');
      throw new AiProviderError('Invalid API key or insufficient permissions — check the key in Settings', {
        status: 502,
        kind: 'auth',
      });
    });

    const res = await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({ answers: [{ questionId: SA, given: 'Threads racing on shared data with timing-dependent outcomes.' }] })
      .expect(502);

    expect(res.body.error.message).toMatch(/Invalid API key/);
    expect(res.body.error.message).not.toMatch(/sk-|Bearer|api_key=/i);
    const row = attemptsDb.find((a) => a.id === attemptId);
    expect(row.answers.submitted).toHaveLength(1);
    expect(row.status).toBe('IN_PROGRESS');
  });

  it('an IN_PROGRESS attempt with persisted partial grades can be retrieved after a page refresh', async () => {
    await shareAlice();
    const attemptId = await startAttempt();

    gradeShortAnswerMock.mockImplementationOnce(async () => { throw exhaustedReasoningError(); });
    await request(app)
      .post(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}/submit`)
      .send({ answers: [{ questionId: MCQ, given: 2 }, { questionId: SA, given: 'multiple threads access shared data and the outcome depends on timing.' }] })
      .expect(200);

    const res = await request(app)
      .get(`/api/shared/quiz/${sharesDb[0].token}/attempts/${attemptId}`)
      .expect(200);
    expect(res.body.attempt.status).toBe('IN_PROGRESS');
    expect(res.body.attempt.gradingIncomplete).toBe(true);
    expect(res.body.attempt.answers.find((g) => g.questionId === MCQ).correct).toBe(true);
    expect(res.body.attempt.answers.find((g) => g.questionId === SA).gradePending).toBe(true);
  });
});
//
