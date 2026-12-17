import { prisma } from '../lib/prisma.js';

/**
 * Document retrieval over PostgreSQL full-text search.
 *
 * The public interface is deliberately provider-agnostic: callers pass a
 * question + ownership scope and receive [{chunkId, content, pageStart,
 * pageEnd, score, snippet}]. Swapping in (or adding) pgvector later means
 * changing only this file — e.g. blend ts_rank with a cosine ranking over an
 * embedding column — without touching the tutor or any route.
 */

const MAX_CANDIDATES = 40;
const RESULT_LIMIT = 6;
const SNIPPET_RADIUS = 180;

function toWebsearchQuery(question) {
  // websearch_to_tsquery understands "quoted phrases", -exclusions and OR
  return question.replace(/[<>]/g, ' ').trim().slice(0, 400);
}

function makeSnippet(content, lowerQuestion, terms) {
  const lower = content.toLowerCase();
  let at = -1;
  for (const t of terms) {
    if (t.length < 3) continue;
    at = lower.indexOf(t);
    if (at !== -1) break;
  }
  if (at === -1) return content.slice(0, SNIPPET_RADIUS * 2).trim();
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(content.length, at + SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${content.slice(start, end).trim()}${end < content.length ? '…' : ''}`;
}

export async function retrieveChunks({ userId, documentId, question, limit = RESULT_LIMIT }) {
  const websearch = toWebsearchQuery(question);
  const terms = websearch
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 2 && !['the', 'and', 'for', 'with', 'what', 'how', 'does', 'did', 'are', 'was'].includes(t));

  // Ranked FTS query scoped to this user's chunks. Parameters are explicitly
  // cast to uuid — pg sends untyped strings, which otherwise fail with
  // "operator does not exist: uuid = text". Empty/stopword-only questions fall
  // back to the document's first chunks so the tutor can still give an
  // overview instead of failing.
  const rows = await prisma.$queryRaw`
    SELECT c.id           AS "chunkId",
           c.content,
           c."pageStart",
           c."pageEnd",
           ts_rank(c.search_vector, query) AS score
      FROM "DocumentChunk" c
      CROSS JOIN websearch_to_tsquery('english', ${websearch}) query
     WHERE c."userId" = ${userId}::uuid
       AND c."documentId" = ${documentId}::uuid
       AND c.search_vector @@ query
     ORDER BY score DESC
     LIMIT ${Math.min(limit, MAX_CANDIDATES)}
  `.catch(() => []);

  if (rows.length > 0) {
    return rows.map((r) => ({
      chunkId: r.chunkId,
      content: r.content,
      pageStart: r.pageStart,
      pageEnd: r.pageEnd,
      score: Number(r.score),
      snippet: makeSnippet(r.content, websearch.toLowerCase(), terms),
    }));
  }

  // Fallback: first non-empty chunks (document overview)
  const fallback = await prisma.documentChunk.findMany({
    where: { documentId, userId },
    orderBy: { idx: 'asc' },
    take: limit,
    select: { id: true, content: true, pageStart: true, pageEnd: true },
  });
  return fallback.map((c) => ({
    chunkId: c.id,
    content: c.content,
    pageStart: c.pageStart,
    pageEnd: c.pageEnd,
    score: 0,
    snippet: makeSnippet(c.content, websearch.toLowerCase(), terms),
  }));
}
//
