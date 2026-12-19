import { useEffect, useRef, useState } from 'react';

/**
 * Bud: a tiny pixel seedling that sits on the top edge of the chat input, legs over
 * the border. Purely visual: it never takes clicks or focus, so typing and sending
 * work exactly as before. Its mood comes from the chat's real state (see useChatMood).
 *
 * Moods: idle · typing (watches what you write) · thinking (the reply is on its way)
 * · happy (your message went out) · reply (the answer arrived) · oops (sending failed).
 */
export const MOODS = ['idle', 'typing', 'thinking', 'happy', 'reply', 'oops'];

/** How long the one-off reactions last before it settles back, in ms. */
export const REACTION_MS = { happy: 900, reply: 1400, oops: 1600 };
/** Typing counts as typing until this long after the last keystroke. */
export const TYPING_IDLE_MS = 1500;

/* ── The art: one cell is one pixel of the sprite. The legs hang below the ledge. ──
   k outline · g body · l highlight · a arm · L leaf · s stem · f leg            */
const BODY = [
  '...............',
  '.......s.......',
  '....kkkkkkk....',
  '...kllgggggk...',
  '..kllgggggggk..',
  '..klggggggggk..',
  '..kgggggggggk..',
  '..kgggggggggk..',
  '..kgggggggggk..',
  '.aakgggggggkaa.',
  '.aa.kkkkkkk.aa.',
];
const LEAVES = ['.....LL.LL.....', '....LLLsLLL....'];
const LEGS = ['.....ff.ff.....', '.....ff.ff.....'];
const W = 15;
const Y = 3; // BODY row r is drawn at y = Y + r; above it, room for leaves, thought dots and sparkle
const LEDGE = Y + BODY.length; // 14: the first row below its bottom, where the input's border starts
const H = LEDGE + LEGS.length; // 16

const FILL = { k: 'var(--mc-ink)', g: 'var(--mc-body)', l: 'var(--mc-light)', a: 'var(--mc-body)', L: 'var(--mc-leaf)', s: 'var(--mc-leaf)', f: 'var(--mc-leg)' };

/** Runs of one colour per row become one rect: few nodes, crisp edges. */
function cells(rows, y0) {
  const out = [];
  rows.forEach((row, dy) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let n = 1;
      while (row[x + n] === c) n += 1;
      if (c !== '.') out.push(<rect key={`${x}-${dy}`} x={x} y={y0 + dy} width={n} height={1} fill={FILL[c]} />);
      x += n;
    }
  });
  return out;
}
const px = (list, fill = 'var(--mc-ink)') => list.map(([x, y, w = 1, h = 1]) => <rect key={`${x},${y},${w},${h}`} x={x} y={y} width={w} height={h} fill={fill} />);

// Faces, in sprite cells: eyes on row E, cheeks below them, mouth under that
const E = Y + 4;
const FACES = {
  idle: { eyes: [[5, E, 1, 2], [9, E, 1, 2]], mouth: [[7, E + 3]] },
  typing: { eyes: [[5, E + 1], [9, E + 1]], mouth: [[7, E + 3]] }, // looking down at the words
  thinking: { eyes: [[6, E], [10, E]], mouth: [[7, E + 3, 2, 1]] }, // up and away, lips pressed
  happy: { eyes: [[4, E + 1], [5, E], [6, E + 1], [8, E + 1], [9, E], [10, E + 1]], mouth: [[6, E + 3], [8, E + 3], [7, E + 4]] },
  reply: { eyes: [[4, E, 2, 2], [9, E, 2, 2]], shine: [[4, E], [9, E]], mouth: [[7, E + 3, 1, 2]] },
  oops: { eyes: [[5, E + 1], [9, E + 1]], brows: [[4, E - 1], [10, E - 1]], mouth: [[6, E + 4], [7, E + 3], [8, E + 4]] },
};
const CHEEKS = [[4, E + 2], [10, E + 2]];

export default function MiniCompanion({ mood = 'idle', scale = 2 }) {
  const face = FACES[mood] ?? FACES.idle;
  return (
    <span className="mc" data-mood={mood} data-testid="mini-companion" aria-hidden style={{ '--mc-legs': `${LEG_ROWS * scale}px` }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width={W * scale}
        height={H * scale}
        shapeRendering="crispEdges"
        className="mc-svg"
        focusable="false"
      >
        <g className="mc-body">
          <g className="mc-leaves">{cells(LEAVES, Y - 1)}</g>
          {cells(BODY, Y)}
          <g className="mc-cheeks">{px(CHEEKS, 'var(--mc-cheek)')}</g>
          <g className="mc-face">
            {mood === 'idle' ? (
              <>
                <g className="mc-eyes-open">{px(face.eyes)}</g>
                <g className="mc-eyes-shut">{px([[5, E + 1], [9, E + 1]])}</g>
              </>
            ) : (
              px(face.eyes)
            )}
            {face.shine && px(face.shine, 'var(--mc-shine)')}
            {face.brows && px(face.brows)}
            {px(face.mouth)}
          </g>
        </g>
        <g className="mc-legs">{cells(LEGS, LEDGE)}</g>
        {mood === 'thinking' && (
          <g className="mc-dots">
            {px([[11, 2]], 'var(--mc-dot)')}
            {px([[12, 0]], 'var(--mc-dot)')}
            {px([[14, 1]], 'var(--mc-dot)')}
          </g>
        )}
        {mood === 'reply' && <g className="mc-sparkle">{px([[1, 1], [0, 2], [2, 2], [1, 3]], 'var(--mc-shine-out)')}</g>}
      </svg>
    </span>
  );
}

/** Cells of the sprite below the ledge: how far its legs hang over the input's border. */
export const LEG_ROWS = H - LEDGE;

/**
 * What the companion feels, from the chat's own state: what is being typed, whether
 * a reply is pending, the messages and the last error. One-off reactions (a message
 * sent, an answer arrived, a failure) play once and then it settles back.
 */
export function useChatMood({ text, pending, messages, error }) {
  const [typing, setTyping] = useState(false);
  const [reaction, setReaction] = useState(null);
  const timers = useRef({});
  const later = (key, ms, fn) => {
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(fn, ms);
  };
  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);

  // Typing: from a keystroke until a pause, or until the box is emptied (sent or cleared)
  const firstText = useRef(true);
  useEffect(() => {
    if (firstText.current) { firstText.current = false; return; }
    if (!text.trim()) { setTyping(false); clearTimeout(timers.current.typing); return; }
    setTyping(true);
    later('typing', TYPING_IDLE_MS, () => setTyping(false));
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const react = (kind) => {
    setReaction(kind);
    later('reaction', REACTION_MS[kind], () => setReaction((r) => (r === kind ? null : r)));
  };

  // Sent: the chat starts waiting for an answer
  const wasPending = useRef(pending);
  useEffect(() => {
    if (pending && !wasPending.current) react('happy');
    wasPending.current = pending;
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  // An answer arrived: a new assistant message, not one already there when the chat opened.
  // A streamed answer counts once it is complete, not from its first words.
  const lastAnswer = useRef(undefined);
  const latest = [...(messages ?? [])].reverse().find((m) => m.role === 'assistant')?.id ?? null;
  useEffect(() => {
    if (pending && lastAnswer.current !== undefined) return;
    if (lastAnswer.current !== undefined && latest && latest !== lastAnswer.current) react('reply');
    lastAnswer.current = latest;
  }, [latest, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sending failed
  const lastError = useRef(error);
  useEffect(() => {
    if (error && error !== lastError.current) react('oops');
    lastError.current = error;
  }, [error]); // eslint-disable-line react-hooks/exhaustive-deps

  if (reaction === 'happy') return 'happy';
  if (pending) return 'thinking';
  if (reaction) return reaction;
  return typing ? 'typing' : 'idle';
}
