import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { attachUser, requireAuth } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { notFound, unprocessable } from '../errors.js';
import { generateFlashcards } from '../services/ai/flashcards.js';
import { scheduleCard } from '../services/srs.js';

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
    const { cardCount, name } = z
      .object({ cardCount: z.coerce.number().int().min(4).max(30).optional(), name: z.string().trim().max(120).optional() })
      .parse(req.body ?? {});
    try {
      const deck = await generateFlashcards({ userId: req.user.id, documentId: doc.id, cardCount, deckName: name });
      res.status(201).json({ deck: { ...deck, cardCount: deck.cards.length } });
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.startsWith('This document')) throw unprocessable(err.message);
        if (err.message.includes('not configured yet')) throw unprocessable(err.message);
        if (err.message.includes('could be generated') || err.message.includes('could not be parsed')) {
          throw unprocessable(err.message);
        }
      }
      throw err;
    }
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

/** Review queue: due cards for one deck or across all decks, oldest-due first. */
decksRouter.get('/review/queue', async (req, res, next) => {
  try {
    const { deckId } = z.object({ deckId: z.string().uuid().optional() }).parse(req.query);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const cards = await prisma.flashcard.findMany({
      where: {
        userId: req.user.id,
        dueAt: { lte: new Date() },
        ...(deckId ? { deckId } : {}),
      },
      orderBy: { dueAt: 'asc' },
      take: limit,
      select: {
        id: true, deckId: true, front: true, back: true,
        ease: true, intervalDays: true, repetitions: true,
      },
      // include deck name for context
    });
    const deckIds = [...new Set(cards.map((c) => c.deckId))];
    const decks = await prisma.deck.findMany({
      where: { id: { in: deckIds } },
      select: { id: true, name: true },
    });
    const deckNameById = Object.fromEntries(decks.map((d) => [d.id, d.name]));
    res.json({
      cards: cards.map((c) => ({ ...c, deckName: deckNameById[c.deckId] ?? 'Deck' })),
      total: cards.length,
    });
  } catch (err) {
    next(err);
  }
});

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
