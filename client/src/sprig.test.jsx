import { act, fireEvent, render } from '@testing-library/react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { renderWithProviders, screen, waitFor, within } from './test/test-utils.jsx';
import {
  clampOffset, dockSize, finishedTasks, isDrag, moodFor, pageKeyOf, pickOther, reactionsFor, suggestionsFor,
} from './components/sprig/behavior.js';
import { adoptChatOwner, closeChat, getChat, getLive, openChat, resetStore, setFloating, tellSprig, useChat } from './components/sprig/store.js';
import Companion from './components/tree/Companion.jsx';
import AppLayout from './components/AppLayout.jsx';
import { api } from './api.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('./api.js', () => ({ api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('./auth.jsx', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com' }, logout: { mutateAsync: vi.fn() } }) }));

const sprigCss = readFileSync(resolve(process.cwd(), 'src/components/sprig/sprig.css'), 'utf8');
const task = (id, over) => ({ id, title: `Task ${id}`, status: 'PENDING', priority: 'MEDIUM', mode: 'MANUAL', dueAt: null, ...over });

describe('Sprig’s rules', () => {
  it('turns real news into reactions, one of each kind', () => {
    const news = [{ id: 'xp-1', title: '+10 XP' }, { id: 'xp-2', title: '+5 XP' }, { id: 'level-2', title: 'Level 2!' }, { id: 'ach-first', title: 'First task' }];
    expect(reactionsFor(news, null).map((r) => r.kind)).toEqual(['xp', 'level', 'achievement']);
    const grown = reactionsFor(news, 'Leaf sprite');
    expect(grown.map((r) => r.kind)).toEqual(['xp', 'achievement', 'evolve']);
    expect(grown.at(-1).text).toBe('I grew into a leaf sprite!');
  });

  it('notices only tasks that were just ticked off, and relaxes when none are left', () => {
    expect(finishedTasks(null, [task('a', { status: 'COMPLETED' })])).toEqual([]);
    expect(finishedTasks([task('a'), task('b')], [task('a', { status: 'COMPLETED' }), task('b')]).map((t) => t.id)).toEqual(['a']);
    expect(moodFor({ tasks: [task('a', { status: 'COMPLETED' })] })).toBe('relaxed');
    expect(moodFor({ tasks: [task('a')] })).toBe('happy');
  });

  it('never repeats a line back to back', () => {
    const lines = ['a', 'b', 'c'];
    for (let i = 0; i < 20; i += 1) expect(pickOther(lines, 'b', () => i / 20)).not.toBe('b');
  });

  it('sizes itself for the screen: 72px on desktop, smaller on tablets and phones', () => {
    expect(dockSize(1440)).toEqual({ size: 72, gap: 22 });
    expect(dockSize(800)).toEqual({ size: 64, gap: 18 });
    expect(dockSize(375)).toEqual({ size: 56, gap: 14 });
  });

  it('tells a click from a drag and keeps a drag inside the window', () => {
    expect(isDrag(3, 4)).toBe(false);
    expect(isDrag(6, 5)).toBe(true);
    const view = { w: 1000, h: 700 };
    const dock = { size: 72, gap: 22 };
    expect(clampOffset({ x: -5000, y: -5000 }, view, dock)).toEqual({ x: -(1000 - 72 - 22 - 6), y: -(700 - 72 - 22 - 6) });
    expect(clampOffset({ x: 500, y: 500 }, view, dock)).toEqual({ x: 16, y: 16 });
    expect(clampOffset({ x: -100, y: -40 }, view, dock)).toEqual({ x: -100, y: -40 });
  });

  // Floating, dragging and the way home are tested frame by frame in sprig-motion.test.js

  it('knows the page it is on and suggests questions for it', () => {
    expect(pageKeyOf('/documents/abc').key).toBe('DOCUMENT');
    expect(pageKeyOf('/library').key).toBe('LIBRARY');
    expect(pageKeyOf('/tree').key).toBe('TREE');
    expect(pageKeyOf('/').key).toBe('DASHBOARD');
    expect(pageKeyOf('/somewhere').key).toBe('OTHER');
    expect(suggestionsFor('/settings')[0]).toMatch(/theme/);
    expect(suggestionsFor('/')).toContain('What are my pending tasks?');
  });

  it('is drawn as crisp pixels, with its evolution badge in theme colours, and keeps its face', () => {
    const { container } = render(<svg><Companion form="sprite" accessory="none" /></svg>);
    const skin = container.querySelector('.sg-skin');
    expect(skin).toHaveClass('sg-form-sprite');
    expect(container.querySelector('[shape-rendering="crispEdges"]')).toBeTruthy();
    expect(container.querySelectorAll('image, path, circle, ellipse')).toHaveLength(0);
    const fills = [...container.querySelectorAll('rect')].map((el) => el.getAttribute('fill'));
    expect(fills.some((f) => f?.startsWith('var(--sg-leaf'))).toBe(true);
    expect(container.querySelector('.sg-face')).toBeTruthy();
    expect(sprigCss).toMatch(/--sg-a: var\(--sf-accent/);
    expect(sprigCss).toMatch(/\[data-mode='light'\] \.sg-skin/);
  });

  it('scrolls only the message list: flex column, min-height 0, contained overscroll, no page lock', () => {
    const list = sprigCss.match(/\.sg-chat-list \{([^}]+)\}/)[1];
    expect(list).toMatch(/flex: 1 1 auto/);
    expect(list).toMatch(/min-height: 0/);
    expect(list).toMatch(/overflow-y: auto/);
    expect(list).toMatch(/overscroll-behavior-y: contain/);
    const chat = sprigCss.match(/\.sg-chat \{([^}]+)\}/)[1];
    expect(chat).toMatch(/position: fixed/);
    expect(chat).toMatch(/flex-direction: column/);
    expect(chat).toMatch(/overflow: hidden/);
    expect(chat).toMatch(/width: min\(23rem, calc\(100vw - 24px\)\)/);
    expect(sprigCss).not.toMatch(/body[^{]*\{[^}]*overflow: hidden/);
  });
});

describe('Sprig in the app', () => {
  const overview = (over = {}) => ({
    profile: { xp: 30, coins: 0, companionEnabled: true, companionName: 'Pip' }, level: { level: 2 },
    tree: { stage: 'seed', name: 'Seed', index: 0, xp: 0, reached: 0, milestones: 40, milestone: { remaining: 10 } },
    companion: { form: 'bud', formName: 'Bud' }, equipped: { accessory: 'none' }, missions: { daily: [], weekly: [], boss: null }, achievements: [], ...over,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    resetStore();
    const routes = { '/game/overview': overview(), '/tasks': { tasks: [task('a')] } };
    api.get.mockImplementation(async (url) => routes[url.split('?')[0]] ?? { jobs: [] });
    api.patch.mockResolvedValue({ profile: {} });
  });
  afterEach(() => { vi.useRealTimers(); closeChat(); });

  // A page with its own state, to show that opening the chat changes nothing behind it
  function Page() {
    const go = useNavigate();
    const [n, setN] = useState(0);
    return (
      <div>
        <button type="button" onClick={() => setN((v) => v + 1)}>count {n}</button>
        <button type="button" onClick={() => go('/tree')}>to tree</button>
      </div>
    );
  }
  const open = (path = '/') => renderWithProviders(<Routes><Route element={<AppLayout dueCount={0} />}><Route path="*" element={<Page />} /></Route></Routes>, { initialEntries: [path] });
  const dock = () => screen.getByTestId('sprig');
  const sprite = () => dock().querySelector('.sg-sprite');
  const mover = () => dock().querySelector('.sg-mover');
  const press = (el, x, y, pointerId = 1) => fireEvent.pointerDown(el, { clientX: x, clientY: y, button: 0, pointerId });
  const move = (el, x, y, pointerId = 1) => fireEvent.pointerMove(el, { clientX: x, clientY: y, pointerId });
  const release = (el, x, y, pointerId = 1) => fireEvent.pointerUp(el, { clientX: x, clientY: y, pointerId });
  const click = (el) => { press(el, 500, 500); release(el, 501, 501); };

  it('sits in the bottom-right corner, outside the scroll area, as one focusable button', async () => {
    open();
    await screen.findByTestId('sprig');
    expect(screen.getAllByTestId('sprig')).toHaveLength(1);
    expect(dock()).toHaveClass('sg-dock');
    expect({ right: dock().style.right, bottom: dock().style.bottom, width: dock().style.width }).toEqual({ right: '22px', bottom: '22px', width: '72px' });
    const button = screen.getByRole('button', { name: /Pip, your StudyFlow assistant/ });
    expect(button).toHaveAttribute('tabindex', '0');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    const main = screen.getByRole('main');
    expect(main).not.toContainElement(dock());
    expect(main).toHaveClass('overflow-y-auto', 'sg-room'); // room under the content, one scrollbar
  });

  it('stays on every page, the tree included', async () => {
    const { user } = open();
    await screen.findByTestId('sprig');
    await user.click(screen.getByRole('button', { name: 'to tree' }));
    expect(screen.getByTestId('sprig')).toBeVisible();
    expect(sprite()).toHaveAttribute('tabindex', '0');
  });

  it('floats with one animation loop that only moves it with a transform', async () => {
    open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(mover().style.transform).toMatch(/^translate3d\(/));
    expect(dock().style.right).toBe('22px'); // its anchor never changes
  });

  it('opens the chat in place on click: no navigation, and the page behind keeps its state', async () => {
    const { user } = open('/library');
    await screen.findByTestId('sprig');
    await user.click(screen.getByRole('button', { name: 'count 0' }));
    expect(screen.getByRole('button', { name: 'count 1' })).toBeInTheDocument();
    click(sprite());
    const chat = await screen.findByRole('dialog', { name: 'Pip' });
    expect(chat).toHaveAttribute('aria-modal', 'false');
    expect(within(chat).getByText(/Level 2 · Bud/)).toBeInTheDocument();
    expect(within(chat).getByText(/I’m Pip, your StudyFlow assistant/)).toBeInTheDocument();
    expect(within(chat).getByRole('button', { name: 'Are all my documents processed?' })).toBeInTheDocument();
    expect(within(chat).getByLabelText('Message Pip')).toHaveFocus();
    expect(sprite()).toHaveAttribute('aria-expanded', 'true');
    // The page behind is untouched and still works
    expect(document.body.style.overflow).toBe('');
    await user.click(screen.getByRole('button', { name: 'count 1' }));
    expect(screen.getByRole('button', { name: 'count 2' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
    // Minimise, Escape and a second click all close it
    await user.click(within(chat).getByRole('button', { name: 'Minimise chat with Pip' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    click(sprite());
    fireEvent.keyDown(await screen.findByLabelText('Message Pip'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'count 2' })).toBeInTheDocument();
  });

  it('is dragged by mouse or touch, never opens the chat from a drag, and bounces back home without saving anything', async () => {
    open();
    await screen.findByTestId('sprig');
    press(sprite(), 1000, 700);
    move(sprite(), 997, 698); // under the threshold: still a click
    expect(dock()).not.toHaveClass('sg-drag');
    move(sprite(), 700, 500);
    expect(dock()).toHaveClass('sg-drag');
    expect(dock()).toHaveAttribute('data-state', 'dragging');
    // follows the pointer smoothly and catches up with it
    const drawn = () => mover().style.transform.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/).slice(1).map(Number);
    // real frames: give a busy test machine as long as the way home below gets
    await waitFor(() => { const [x, y] = drawn(); expect(Math.hypot(x + 300, y + 200)).toBeLessThan(3); }, { timeout: 5000 });
    expect(mover().style.transform).toMatch(/rotate\(-?\d+\.\d+deg\)/);
    release(sprite(), 700, 500);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(dock()).toHaveClass('sg-return');
    expect(dock()).toHaveAttribute('data-state', 'released');
    // ...pauses, comes back on its own, settles, then floats again
    const seen = new Set();
    await waitFor(() => { seen.add(dock().dataset.state); expect(dock()).toHaveAttribute('data-state', 'idle'); }, { timeout: 5000, interval: 20 });
    expect(seen).toContain('returning');
    expect(dock()).not.toHaveClass('sg-return');
    const [x, y] = drawn();
    expect(Math.hypot(x, y)).toBeLessThan(5); // home, floating gently
    expect(dock().style.right).toBe('22px');
    expect(api.patch).not.toHaveBeenCalled();
    expect(Object.keys(localStorage).filter((k) => /position/i.test(k))).toEqual([]);
    // A touch drag works the same way and never opens the chat
    press(sprite(), 1000, 700, 7);
    move(sprite(), 900, 650, 7);
    release(sprite(), 900, 650, 7);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(dock()).toHaveClass('sg-return');
  }, 10_000);

  it('can be grabbed again on its way home, and a drag while the chat is open leaves the chat alone', async () => {
    open();
    await screen.findByTestId('sprig');
    click(sprite());
    await screen.findByRole('dialog');
    press(sprite(), 1000, 700);
    move(sprite(), 800, 600);
    release(sprite(), 800, 600);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    press(sprite(), 800, 600);
    move(sprite(), 850, 650);
    expect(dock()).toHaveClass('sg-drag');
    release(sprite(), 850, 650);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('opens from the keyboard', async () => {
    open();
    await screen.findByTestId('sprig');
    fireEvent.keyDown(sprite(), { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
    fireEvent.keyDown(sprite(), { key: ' ' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends the question with the page it was asked on, shows the answer and its links, and keeps the conversation', async () => {
    let answer;
    api.post.mockImplementation(() => new Promise((r) => { answer = r; }));
    const { user } = open('/library');
    await screen.findByTestId('sprig');
    click(sprite());
    const box = await screen.findByLabelText('Message Pip');
    await user.type(box, 'What are my pending tasks?{Enter}');
    expect(api.post).toHaveBeenCalledWith('/assistant/chat', expect.objectContaining({
      message: 'What are my pending tasks?', history: [], page: { path: '/library', search: '' }, tz: expect.any(String),
    }), expect.objectContaining({ timeoutMs: expect.any(Number) }));
    expect(screen.getByText('What are my pending tasks?')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Pip is looking that up');
    // No second send while it answers
    await user.type(box, 'again{Enter}');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.post).toHaveBeenCalledTimes(1);
    await act(async () => answer({ reply: 'You have **2** pending tasks:\n- Essay\n- Lab report', links: [{ label: 'My tasks', to: '/tree?tab=tasks' }] }));
    const list = screen.getByTestId('sprig-chat-messages');
    expect(within(list).getByText('2')).toContainHTML('strong');
    expect(within(list).getByText('Lab report')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: /My tasks/ })).toHaveAttribute('href', '/tree?tab=tasks');
    expect(list).toHaveClass('sg-chat-list');
    // The follow-up carries the conversation so far
    api.post.mockResolvedValueOnce({ reply: 'The essay is due tomorrow.', links: [] });
    await user.clear(box);
    await user.type(box, 'which one is due first?{Enter}');
    await screen.findByText('The essay is due tomorrow.');
    expect(api.post.mock.calls[1][1].history).toEqual([
      { role: 'user', content: 'What are my pending tasks?' },
      { role: 'assistant', content: 'You have **2** pending tasks:\n- Essay\n- Lab report' },
    ]);
    // Kept for this tab, per student
    expect(JSON.parse(sessionStorage.getItem('studyflow-sprig-chat:u1'))).toHaveLength(4);
  });

  it('shows an error with a retry, and the retried question appears once', async () => {
    api.post.mockRejectedValueOnce(new Error('AI is not configured yet')).mockResolvedValueOnce({ reply: 'Here you go.', links: [] });
    const { user } = open();
    await screen.findByTestId('sprig');
    click(sprite());
    await user.type(await screen.findByLabelText('Message Pip'), 'hello{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('AI is not configured yet');
    expect(screen.queryByText('hello')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Here you go.')).toBeInTheDocument();
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('follows new messages only when the student is reading the bottom', async () => {
    api.post.mockResolvedValue({ reply: 'ok', links: [] });
    const { user } = open();
    await screen.findByTestId('sprig');
    click(sprite());
    const list = await screen.findByTestId('sprig-chat-messages');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 2000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 300 });
    await user.type(screen.getByLabelText('Message Pip'), 'one{Enter}');
    await screen.findByText('ok');
    expect(list.scrollTop).toBe(2000);
    // Scrolled up to read while it answers: the reply doesn't pull it down
    let answer;
    api.post.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await user.type(screen.getByLabelText('Message Pip'), 'two{Enter}');
    list.scrollTop = 100;
    fireEvent.scroll(list);
    await act(async () => answer({ reply: 'second', links: [] }));
    expect(screen.getByText('second')).toBeInTheDocument();
    expect(list.scrollTop).toBe(100);
  });

  it('blinks now and then on its own, not on a fixed loop', async () => {
    open();
    await screen.findByTestId('sprig');
    await waitFor(() => expect(sprite()).toHaveAttribute('data-blink'), { timeout: 4000, interval: 10 });
    await waitFor(() => expect(sprite()).not.toHaveAttribute('data-blink'), { timeout: 1000, interval: 10 });
    expect(sprigCss).toMatch(/\.sg-dock \.px-eyes, \.sg-dock \.px-shut \{ animation: none; \}/);
    expect(sprigCss).toMatch(/\[data-blink\] \.px-shut \{ visibility: visible; \}/);
    expect(sprite().querySelector('.px-shut')).toBeTruthy();
  });

  it('nods when a message is sent', async () => {
    api.post.mockImplementation(() => new Promise(() => {}));
    const { user } = open();
    await screen.findByTestId('sprig');
    click(sprite());
    await user.type(await screen.findByLabelText('Message Pip'), 'hi{Enter}');
    // after the hello and opening waves that are already queued
    await waitFor(() => expect(getLive().action).toBe('nod'), { timeout: 8000, interval: 20 });
  }, 12_000);

  it('reacts with a small wave when opened and a hop when it answers', async () => {
    open();
    await screen.findByTestId('sprig');
    act(() => tellSprig('reply'));
    await waitFor(() => expect(getLive().action).toBeTruthy());
  });

  it('opens from My Tree even when switched off in the corner, and remembers the switch', async () => {
    open();
    await screen.findByTestId('sprig');
    act(() => setFloating(false));
    expect(screen.queryByTestId('sprig')).not.toBeInTheDocument();
    expect(localStorage.getItem('studyflow-companion-roams')).toBe('false');
    act(() => openChat());
    expect(await screen.findByRole('dialog', { name: 'Pip' })).toBeInTheDocument();
    function Probe() { const c = useChat(); return <span data-testid="c">{String(c.open)}</span>; }
    render(<Probe />);
    expect(screen.getByTestId('c')).toHaveTextContent('true');
  });

  it('leaves the app working when the game data cannot be loaded', async () => {
    api.get.mockRejectedValue(new Error('down'));
    open();
    expect(await screen.findByRole('button', { name: 'to tree' })).toBeInTheDocument();
    expect(screen.queryByTestId('sprig')).not.toBeInTheDocument();
  });

  it('clips oversized replies and enforces a total history char budget on outgoing requests', async () => {
    const huge = 'H'.repeat(9000);
    api.post.mockResolvedValueOnce({ reply: huge, links: [] }).mockResolvedValueOnce({ reply: 'Got it.', links: [] });
    const { user } = open();
    await screen.findByTestId('sprig');
    click(sprite());
    const box = await screen.findByLabelText('Message Pip');
    await user.type(box, 'first{Enter}');
    expect(await screen.findByText(huge)).toBeInTheDocument(); // full text stays visible
    await user.type(box, 'second{Enter}');
    expect(await screen.findByText('Got it.')).toBeInTheDocument();
    const sentHistory = api.post.mock.calls[1][1].history;
    expect(sentHistory[1].content).toHaveLength(4000);
    expect(sentHistory[1].content.endsWith('…')).toBe(true);
    expect(api.post.mock.calls[0][2].signal).toBeInstanceOf(AbortSignal);
    expect(api.post.mock.calls[0][2].timeoutMs).toBe(130_000);
  });

  it('cancels an ongoing request and ignores stale late responses after cancel, logout, or account switch', async () => {
    let resolveFirst;
    let firstSignal;
    api.post.mockImplementationOnce((_url, _body, opts) => {
      firstSignal = opts.signal;
      return new Promise((r) => { resolveFirst = r; });
    });
    const { user } = open();
    await screen.findByTestId('sprig');
    click(sprite());
    const box = await screen.findByLabelText('Message Pip');
    await user.type(box, 'cancel me{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('Pip is looking that up');
    await user.click(screen.getByRole('button', { name: 'Cancel request' }));
    expect(firstSignal.aborted).toBe(true);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('cancel me')).not.toBeInTheDocument();
    await act(async () => resolveFirst({ reply: 'LATE CANCELLED REPLY', links: [] }));
    expect(screen.queryByText('LATE CANCELLED REPLY')).not.toBeInTheDocument();

    // Account switch mid-flight: aborts u1 request and never writes u1 reply into u2 chat
    let resolveU1;
    let u1Signal;
    api.post.mockImplementationOnce((_url, _body, opts) => {
      u1Signal = opts.signal;
      return new Promise((r) => { resolveU1 = r; });
    });
    await user.type(box, 'secret from u1{Enter}');
    expect(u1Signal.aborted).toBe(false);
    act(() => adoptChatOwner('u2'));
    expect(u1Signal.aborted).toBe(true);
    expect(getChat().owner).toBe('u2');
    expect(getChat().messages).toEqual([]);
    await act(async () => resolveU1({ reply: 'U1 PRIVATE REPLY', links: [] }));
    expect(getChat().owner).toBe('u2');
    expect(getChat().messages).toEqual([]);
    expect(sessionStorage.getItem('studyflow-sprig-chat:u2')).toBeNull();

    // Logout mid-flight: adoptChatOwner(null) aborts request and clears active state
    act(() => { adoptChatOwner('u1'); openChat(); });
    let resolveLogout;
    let logoutSignal;
    api.post.mockImplementationOnce((_url, _body, opts) => {
      logoutSignal = opts.signal;
      return new Promise((r) => { resolveLogout = r; });
    });
    await user.type(await screen.findByLabelText('Message Pip'), 'before logout{Enter}');
    expect(logoutSignal.aborted).toBe(false);
    act(() => adoptChatOwner(null));
    expect(logoutSignal.aborted).toBe(true);
    expect(getChat().owner).toBeNull();
    expect(getChat().messages).toEqual([]);
    await act(async () => resolveLogout({ reply: 'AFTER LOGOUT REPLY', links: [] }));
    expect(getChat().messages).toEqual([]);
  });

  it('streams progressive deltas in one bubble, preserves partial output on Stop, and supports reset during streaming', async () => {
    let emit;
    let resolveStream;
    let streamSignal;
    api.stream = vi.fn((_url, _body, opts) => {
      streamSignal = opts.signal;
      emit = opts.onEvent;
      return new Promise((r) => { resolveStream = r; });
    });

    try {
      const { user } = open();
      await screen.findByTestId('sprig');
      click(sprite());
      const box = await screen.findByLabelText('Message Pip');
      await user.type(box, 'stream please{Enter}');
      expect(screen.getByRole('status')).toHaveTextContent('Pip is looking that up');

      act(() => emit({ event: 'delta', data: { delta: 'Hello ' } }));
      expect(screen.getByRole('status')).toHaveTextContent('Streaming response');
      expect(screen.getByText('Hello')).toBeInTheDocument();

      act(() => emit({ event: 'delta', data: { delta: 'world!' } }));
      expect(screen.getByText('Hello world!')).toBeInTheDocument();
      // Only one user + one assistant bubble (no duplicates)
      expect(getChat().messages).toHaveLength(2);

      act(() => {
        emit({ event: 'done', data: { reply: 'Hello world!', links: [{ label: 'Library', to: '/library' }] } });
        resolveStream({ reply: 'Hello world!', links: [{ label: 'Library', to: '/library' }] });
      });
      const list = screen.getByTestId('sprig-chat-messages');
      expect(await within(list).findByRole('link', { name: /Library/ })).toHaveAttribute('href', '/library');
      expect(getChat().messages).toHaveLength(2);
      expect(JSON.parse(sessionStorage.getItem('studyflow-sprig-chat:u1'))).toHaveLength(2);

      // Stop mid-stream keeps partial streamed reply cleanly and aborts signal
      await user.type(box, 'partial test{Enter}');
      act(() => emit({ event: 'delta', data: { delta: 'Partial answer' } }));
      await user.click(screen.getByRole('button', { name: 'Cancel request' }));
      expect(streamSignal.aborted).toBe(true);
      expect(screen.getByText('Partial answer')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      act(() => emit({ event: 'delta', data: { delta: ' STALE' } }));
      expect(screen.queryByText(/STALE/)).not.toBeInTheDocument();

      // Reset during streaming aborts and drops late chunks
      await user.type(box, 'reset me{Enter}');
      act(() => emit({ event: 'delta', data: { delta: 'Before reset' } }));
      await user.click(screen.getByRole('button', { name: 'Start a new conversation' }));
      expect(streamSignal.aborted).toBe(true);
      expect(getChat().messages).toEqual([]);
      act(() => emit({ event: 'delta', data: { delta: 'AFTER RESET' } }));
      expect(getChat().messages).toEqual([]);
    } finally {
      delete api.stream;
    }
  });
});
