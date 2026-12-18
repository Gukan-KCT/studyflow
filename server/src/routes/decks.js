import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { badRequest, notFound, unprocessable } from '../errors.js';
import { generateFlashcards } from '../services/ai/flashcards.js';
import { FLASHCARD_COUNT } from '../services/ai/limits.js';
import { scheduleCard } from '../services/srs.js';
import { enqueueJob } from '../services/jobQueue.js';

export const decksRouter = Router();
decksRouter.use(attachUser, requireAuth);

const DECK_SELECT = {
  id: true,
  name: true,
  description: true,
  documentId: true,
  document: { select: { id: true, title: true } },
  subjectId: true,
  subject: { select: { id: true, name: true, color: true } },
  createdAt: true,
  updatedAt: true,
  _count: { select: { cards: true } },
};

async function findOwnedDeck(req) {
  const deck = await prisma.deck.findUnique({ where: { id: req.params.id } });
  if (!deck || deck.userId !== req.user.id) throw notFound('Deck not found');
  return deck;
}

async function findOwnedCard(req) {
  const card = await prisma.flashcard.findUnique({ where: { id: req.params.id } });
  if (!card || card.userId !== req.user.id) throw notFound('Card not found');
  return card;
}

/* ── Listing & due counts ─────────────────────────────────────────────────── */

decksRouter.get('/decks', async (req, res, next) => {
  try {
    const { documentId } = z.object({ documentId: z.string().uuid().optional() }).parse(req.query);
    const decks = await prisma.deck.findMany({
      where: { userId: req.user.id, ...(documentId ? { documentId } : {}) },
      orderBy: { updatedAt: 'desc' },
      select: DECK_SELECT,
    });
    const dueCounts = await prisma.flashcard.groupBy({
      by: ['deckId'],
      where: { userId: req.user.id, dueAt: { lte: new Date() } },
      _count: { _all: true },
    });
    const dueByDeck = Object.fromEntries(dueCounts.map((d) => [d.deckId, d._count._all]));
    res.json({
      decks: decks.map((d) => ({ ...d, dueCount: dueByDeck[d.id] ?? 0 })),
    });
  } catch (err) {
    next(err);
  }
});

decksRouter.get('/decks/due/count', async (req, res, next) => {
  try {
    const count = await prisma.flashcard.count({
      where: { userId: req.user.id, dueAt: { lte: new Date() } },
    });
    res.json({ count });
  } catch (err) {
    next(err);
  }
});

decksRouter.get('/decks/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedDeck(req);
    const deck = await prisma.deck.findUnique({
      where: { id: owned.id },
      select: {
        ...DECK_SELECT,
        cards: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true, front: true, back: true, tags: true,
            ease: true, intervalDays: true, repetitions: true,
            dueAt: true, lastReviewedAt: true, createdAt: true,
          },
        },
      },
    });
    res.json({
      deck: {
        ...deck,
        dueCount: deck.cards.filter((c) => c.dueAt <= new Date()).length,
      },
    });
  } catch (err) {
    next(err);
  }
});

/* ── AI generation ────────────────────────────────────────────────────────── */

decksRouter.post('/documents/:id/decks/generate', aiLimiter, async (req, res, next) => {
  try {
    const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
    if (!doc || doc.userId !== req.user.id) throw notFound('Document not found');
    const { cardCount: asked, name } = z
      .object({ cardCount: z.unknown().optional(), name: z.string().trim().max(120).optional() })
      .parse(req.body ?? {});
    const cardCount = asked == null || asked === '' ? undefined : Number(asked);
    if (cardCount !== undefined && !(Number.isInteger(cardCount) && cardCount >= FLASHCARD_COUNT.min && cardCount <= FLASHCARD_COUNT.max)) {
      throw badRequest(`Choose a whole number of flashcards from ${FLASHCARD_COUNT.min} to ${FLASHCARD_COUNT.max}.`);
    }
    const job = await enqueueJob({
      userId: req.user.id,
      documentId: doc.id,
      type: 'FLASHCARDS',
      params: { cardCount, name },
    });
    res.status(202).json({ job });
  } catch (err) {
    next(err);
  }
});

/* ── Deck CRUD ────────────────────────────────────────────────────────────── */

decksRouter.patch('/decks/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedDeck(req);
    const data = z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(500).nullable().optional(),
      })
      .parse(req.body);
    const deck = await prisma.deck.update({ where: { id: owned.id }, data, select: DECK_SELECT });
    res.json({ deck });
  } catch (err) {
    next(err);
  }
});

decksRouter.delete('/decks/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedDeck(req);
    await prisma.deck.delete({ where: { id: owned.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

decksRouter.post('/decks/:id/cards', async (req, res, next) => {
  try {
    const owned = await findOwnedDeck(req);
    const data = z
      .object({
        front: z.string().trim().min(1).max(500),
        back: z.string().trim().min(1).max(1200),
      })
      .parse(req.body);
    const card = await prisma.flashcard.create({ data: { deckId: owned.id, userId: req.user.id, ...data } });
    res.status(201).json({ card });
  } catch (err) {
    next(err);
  }
});

decksRouter.patch('/cards/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedCard(req);
    const data = z
      .object({
        front: z.string().trim().min(1).max(500).optional(),
        back: z.string().trim().min(1).max(1200).optional(),
      })
      .parse(req.body);
    const card = await prisma.flashcard.update({ where: { id: owned.id }, data });
    res.json({ card });
  } catch (err) {
    next(err);
  }
});

decksRouter.delete('/cards/:id', async (req, res, next) => {
  try {
    const owned = await findOwnedCard(req);
    await prisma.flashcard.delete({ where: { id: owned.id } });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ── Review ───────────────────────────────────────────────────────────────── */

/** Rate one card (Again, Hard, Good, Easy): reschedules it and logs the review, in one transaction. */
decksRouter.post('/review/answer', async (req, res, next) => {
  try {
    const { cardId, rating } = z
      .object({ cardId: z.string().uuid(), rating: z.enum(['AGAIN', 'HARD', 'GOOD', 'EASY']) })
      .parse(req.body);
    const card = await prisma.flashcard.findUnique({ where: { id: cardId } });
    if (!card || card.userId !== req.user.id) throw notFound('Card not found');

    const scheduled = scheduleCard(card, rating);
    const [updated] = await prisma.$transaction([
      prisma.flashcard.update({
        where: { id: card.id },
        data: {
          ease: scheduled.ease,
          intervalDays: scheduled.intervalDays,
          repetitions: scheduled.repetitions,
          dueAt: scheduled.dueAt,
          lastReviewedAt: new Date(),
        },
      }),
      prisma.reviewLog.create({
        data: {
          userId: req.user.id,
          cardId: card.id,
          deckId: card.deckId,
          rating,
          intervalBefore: card.intervalDays,
          intervalAfter: scheduled.intervalDays,
          easeAfter: scheduled.ease,
        },
      }),
    ]);
    const dueCount = await prisma.flashcard.count({
      where: { userId: req.user.id, dueAt: { lte: new Date() } },
    });
    res.json({ card: updated, dueCount });
  } catch (err) {
    next(err);
  }
});
//
