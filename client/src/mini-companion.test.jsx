import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent } from '@testing-library/react';
import { renderWithProviders, screen, waitFor } from './test/test-utils.jsx';
import SprigChat from './components/sprig/SprigChat.jsx';
import MiniCompanion, { LEG_ROWS, MOODS, REACTION_MS, TYPING_IDLE_MS } from './components/sprig/MiniCompanion.jsx';
import { addMessage, resetStore } from './components/sprig/store.js';
import { api } from './api.js';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));

const open = () => renderWithProviders(
  <SprigChat name="Pip" level={2} formName="Bud" form="bud" right={16} bottom={16} onClose={() => {}} />,
);
const bud = () => screen.getByTestId('mini-companion');
const mood = () => bud().dataset.mood;
const box = () => screen.getByLabelText('Message Pip');
const type = (value) => fireEvent.change(box(), { target: { value } });
const enter = () => fireEvent.keyDown(box(), { key: 'Enter' });
/** A reply the test answers by hand. */
function deferReply() {
  let answer;
  let fail;
  api.post.mockImplementationOnce(() => new Promise((res, rej) => { answer = res; fail = rej; }));
  return { answer: (reply) => act(async () => answer({ reply, links: [] })), fail: (msg) => act(async () => fail(new Error(msg))) };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => resetStore());

describe('the drawing', () => {
  it('is crisp pixel art, small, purely decorative, and never takes focus or clicks', () => {
    for (const m of MOODS) {
      const { unmount } = renderWithProviders(<MiniCompanion mood={m} />);
      const svg = bud().querySelector('svg');
      expect(svg).toHaveAttribute('shape-rendering', 'crispEdges');
      expect(Number(svg.getAttribute('width'))).toBe(30);
      expect(Number(svg.getAttribute('height'))).toBe(32);
      expect(bud()).toHaveAttribute('aria-hidden');
      expect(bud().querySelectorAll('a, button, input, [tabindex]')).toHaveLength(0);
      // whole sprite pixels only: every rect sits on the grid
      for (const r of svg.querySelectorAll('rect')) {
        for (const a of ['x', 'y', 'width', 'height']) expect(Number.isInteger(Number(r.getAttribute(a)))).toBe(true);
      }
      unmount();
    }
    // its legs hang over the border by exactly the legs' height
    renderWithProviders(<MiniCompanion />);
    expect(bud().style.getPropertyValue('--mc-legs')).toBe(`${LEG_ROWS * 2}px`);
  });

  it('shows a different face for every mood', () => {
    const faces = new Set();
    for (const m of MOODS) {
      const { unmount } = renderWithProviders(<MiniCompanion mood={m} />);
      faces.add(bud().querySelector('.mc-face').innerHTML);
      unmount();
    }
    expect(faces.size).toBe(MOODS.length);
  });
});

describe('on the chat input', () => {
  it('sits on the input box, once, and only in the assistant chat', () => {
    open();
    const wrap = box().parentElement;
    expect(wrap).toHaveClass('sg-input');
    expect(wrap.contains(bud())).toBe(true);
    expect(wrap.firstElementChild).toBe(bud());
    expect(screen.getAllByTestId('mini-companion')).toHaveLength(1);
    expect(mood()).toBe('idle');
  });

  it('watches while you type, then settles back after a pause', async () => {
    open();
    type('What is');
    expect(mood()).toBe('typing');
    type('What is osmosis');
    expect(mood()).toBe('typing');
    await waitFor(() => expect(mood()).toBe('idle'), { timeout: TYPING_IDLE_MS + 1500 });
    type('x');
    expect(mood()).toBe('typing');
    type('');
    expect(mood()).toBe('idle'); // emptied: nothing being typed
  });

  it('is happy when the message goes out, thinks while the reply is on its way, reacts when it arrives, then sits normally', async () => {
    open();
    const reply = deferReply();
    type('What is osmosis?');
    enter();
    expect(api.post).toHaveBeenCalledWith('/assistant/chat', expect.objectContaining({ message: 'What is osmosis?' }), expect.anything());
    expect(box()).toHaveValue(''); // sending works as before
    expect(mood()).toBe('happy');
    await waitFor(() => expect(mood()).toBe('thinking'), { timeout: REACTION_MS.happy + 1000 });
    expect(bud().querySelectorAll('.mc-dots rect')).toHaveLength(3);
    await reply.answer('Osmosis is the movement of water…');
    expect(screen.getByText(/movement of water/)).toBeInTheDocument();
    expect(mood()).toBe('reply');
    expect(bud().querySelector('.mc-sparkle')).not.toBeNull();
    await waitFor(() => expect(mood()).toBe('idle'), { timeout: REACTION_MS.reply + 1000 });
  });

  it('a quick answer still gets its reaction, and it never gets stuck thinking', async () => {
    open();
    const reply = deferReply();
    type('hi');
    enter();
    await reply.answer('Hello!');
    expect(mood()).toBe('reply');
    await waitFor(() => expect(mood()).toBe('idle'), { timeout: REACTION_MS.reply + 1000 });
  });

  it('droops a little when sending fails, then sits normally again', async () => {
    open();
    const reply = deferReply();
    type('hi');
    enter();
    await reply.fail('Network down');
    expect(screen.getByRole('alert')).toHaveTextContent('Network down');
    expect(mood()).toBe('oops');
    await waitFor(() => expect(mood()).toBe('idle'), { timeout: REACTION_MS.oops + 1000 });
  });

  it('does not react to answers that were already there when the chat opened', () => {
    addMessage({ role: 'user', content: 'earlier question' });
    addMessage({ role: 'assistant', content: 'earlier answer' });
    open();
    expect(mood()).toBe('idle');
  });

  it('leaves the controls alone: the input takes focus and text, Send stays clickable', async () => {
    open();
    expect(box()).toHaveFocus();
    const reply = deferReply();
    type('Explain photosynthesis');
    const sendButton = screen.getByRole('button', { name: 'Send' });
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);
    expect(api.post).toHaveBeenCalledTimes(1);
    await reply.answer('Sure.');
  });
});
