import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

const { api } = await import('./api.js');
const { default: TutorTab } = await import('./components/TutorTab.jsx');
Element.prototype.scrollTo ??= function scrollTo() {}; // not implemented in jsdom

const QUESTION = 'Why is benzene so stable?';
const userMessage = { id: 'u1', role: 'USER', content: QUESTION, citations: null, createdAt: '2026-12-17T07:00:00Z' };
const assistantMessage = { id: 'a1', role: 'ASSISTANT', content: 'Because of resonance.', citations: [], createdAt: '2026-12-17T07:00:05Z' };

// A controllable SSE body: the test decides when the answer finishes.
function sseStream() {
  const enc = new TextEncoder();
  let controller;
  const body = new ReadableStream({ start(c) { controller = c; } });
  const send = (event, data) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  return { body, send, close: () => controller.close() };
}

describe('TutorTab — one bubble per question', () => {
  let stream;
  beforeEach(() => {
    stream = sseStream();
    global.fetch = vi.fn().mockResolvedValue({ ok: true, body: stream.body });
    // The server has already saved the question when the stream starts.
    let saved = [userMessage];
    api.get.mockImplementation((url) => {
      if (url.startsWith('/chat/sessions?')) return Promise.resolve({ sessions: [] });
      if (url === '/chat/sessions/s1') return Promise.resolve({ session: { id: 's1', messages: saved } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    stream.finish = () => {
      saved = [userMessage, assistantMessage];
      stream.send('message_completed', { sessionId: 's1', userMessage, assistantMessage });
      stream.close();
    };
  });
  afterEach(() => { delete global.fetch; });

  it('shows the question once while the answer streams and after it completes', async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TutorTab document={{ id: 'doc1', title: 'Chemistry' }} onJumpToPage={() => {}} />
      </QueryClientProvider>
    );

    await user.type(screen.getByRole('textbox'), QUESTION);
    await user.keyboard('{Enter}');

    // Stream starts: the session (already holding the saved question) gets fetched
    stream.send('session_info', { sessionId: 's1', userMessage });
    stream.send('text_delta', { delta: 'Because of ' });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/chat/sessions/s1'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);

    stream.finish();
    await screen.findByText('Because of resonance.');
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);
  });
});
