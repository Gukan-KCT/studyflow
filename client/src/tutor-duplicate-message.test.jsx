import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('./api.js', () => {
  class ApiError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { ApiError, api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), stream: vi.fn() } };
});

const { api } = await import('./api.js');
const { default: TutorTab } = await import('./components/TutorTab.jsx');
Element.prototype.scrollTo ??= function scrollTo() {};

const QUESTION = 'Why is benzene so stable?';
const userMessage = { id: 'u1', role: 'USER', content: QUESTION, citations: null, createdAt: '2026-12-17T07:00:00Z' };
const assistantMessage = { id: 'a1', role: 'ASSISTANT', content: 'Because of resonance.', citations: [], createdAt: '2026-12-17T07:00:05Z' };

function createWrapper(userId = 'alice') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], { user: { id: userId } });
  return {
    client,
    wrap: (ui) => <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  };
}

describe('TutorTab — Stage 2 Option A streaming, unmount survival & explicit cancel', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.clearAllMocks();
    api.savedMessages = [userMessage];
    api.get.mockImplementation((url) => {
      if (url.startsWith('/chat/sessions?')) return Promise.resolve({ sessions: [] });
      if (url === '/chat/sessions/s1') return Promise.resolve({ session: { id: 's1', messages: api.savedMessages }, activeRequest: null });
      if (url.startsWith('/chat/requests/')) {
        return Promise.resolve({
          requestId: url.split('/').pop(),
          status: 'COMPLETED',
          sessionId: 's1',
          userMessage,
          assistantMessage,
          text: assistantMessage.content,
        });
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    api.post.mockResolvedValue({ status: 'CANCELLED', cancelled: true, assistantMessage: null });
    api.stream.mockImplementation(async (_url, _body, { onEvent }) => {
      onEvent({ event: 'status', data: { phase: 'thinking' } });
      onEvent({ event: 'start', data: { sessionId: 's1', userMessage } });
      onEvent({ event: 'delta', data: { delta: 'Because of ' } });
      await new Promise((r) => setTimeout(r, 30));
      api.savedMessages = [userMessage, assistantMessage];
      onEvent({ event: 'done', data: { sessionId: 's1', userMessage, assistantMessage } });
      return { sessionId: 's1', userMessage, assistantMessage };
    });
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it('shows the question once while the answer streams and after it completes', async () => {
    const user = userEvent.setup();
    const { wrap } = createWrapper();
    render(wrap(<TutorTab document={{ id: 'doc1', title: 'Chemistry' }} onJumpToPage={() => {}} />));

    await user.type(screen.getByRole('textbox'), QUESTION);
    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/chat/sessions/s1'));
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);

    await screen.findByText('Because of resonance.');
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);
  });

  it('does NOT call /chat/cancel on unmount (Option A), and restores completed answer on return', async () => {
    let finishStream;
    api.stream.mockImplementationOnce(async (_url, body, { onEvent }) => {
      onEvent({ event: 'start', data: { requestId: body.requestId, sessionId: 's1', userMessage } });
      onEvent({ event: 'delta', data: { requestId: body.requestId, delta: 'Partial ' } });
      return new Promise((resolve) => { finishStream = resolve; });
    });

    const user = userEvent.setup();
    const { wrap } = createWrapper('alice');
    const view = render(wrap(<TutorTab document={{ id: 'doc1', title: 'Chemistry' }} onJumpToPage={() => {}} />));

    await user.type(screen.getByRole('textbox'), QUESTION);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(1));

    // Unmount (simulate switching tabs / jumping to a citation)
    view.unmount();
    expect(api.post).not.toHaveBeenCalledWith('/chat/cancel', expect.anything());

    // Backend completed & persisted the answer while the user was on another tab
    api.savedMessages = [userMessage, assistantMessage];

    // Remount — restores via GET /chat/requests/:requestId and renders completed answer
    const reqId = api.stream.mock.calls[0][1].requestId;
    render(wrap(<TutorTab document={{ id: 'doc1', title: 'Chemistry' }} onJumpToPage={() => {}} />));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/chat/requests/${reqId}`));
    await screen.findByText('Because of resonance.');
    finishStream?.(null);
  });

  it('calls POST /api/chat/cancel explicitly when Stop Generation is clicked and allows immediate follow-up', async () => {
    api.stream.mockImplementationOnce(async (_url, body, { onEvent, signal }) => {
      onEvent({ event: 'start', data: { requestId: body.requestId, sessionId: 's1', userMessage } });
      onEvent({ event: 'delta', data: { requestId: body.requestId, delta: 'Stopping soon...' } });
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      });
    });

    const user = userEvent.setup();
    const { wrap } = createWrapper('alice');
    render(wrap(<TutorTab document={{ id: 'doc1', title: 'Chemistry' }} onJumpToPage={() => {}} />));

    await user.type(screen.getByRole('textbox'), QUESTION);
    await user.keyboard('{Enter}');
    const stopBtn = await screen.findByRole('button', { name: /Stop generation/i });
    const reqId = api.stream.mock.calls[0][1].requestId;

    await user.click(stopBtn);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/chat/cancel', { requestId: reqId }));

    // Immediately send a follow-up question
    await user.type(screen.getByRole('textbox'), 'What about toluene?');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(2));
  });
});
