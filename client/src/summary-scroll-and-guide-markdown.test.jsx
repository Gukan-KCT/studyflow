import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MarkdownLite from './components/MarkdownLite.jsx';

vi.mock('./api.js', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  ApiError: class ApiError extends Error {},
}));
vi.mock('./lib/useJobStream.js', () => ({ useJobStream: vi.fn(() => ({})) }));
vi.mock('./lib/useJobs.js', () => ({
  useDocumentJobs: vi.fn(() => ({ getActiveJob: () => null, cancelJob: vi.fn(), isCancelling: false })),
}));

const { default: SummariesTab } = await import('./components/SummariesTab.jsx');

const longDetailed = Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\n- Point about topic ${i + 1}`).join('\n\n');

function renderSummaries(summaries) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  queryClient.setQueryData(['summaries', 'doc-1'], { summaries });
  return render(
    <QueryClientProvider client={queryClient}>
      <SummariesTab document={{ id: 'doc-1', title: 'Doc' }} />
    </QueryClientProvider>
  );
}

describe('Detailed summary scroll area', () => {
  it('scrolls the detailed summary inside its card, keeping the header and Regenerate outside it', () => {
    renderSummaries([
      { id: 's1', kind: 'COMPACT', content: '- Short compact point', model: 'm', updatedAt: '2026-12-17T08:00:00Z' },
      { id: 's2', kind: 'DETAILED', content: longDetailed, model: 'm', updatedAt: '2026-12-17T08:00:00Z' },
    ]);

    const region = screen.getByRole('region', { name: 'Detailed summary' });
    expect(region.className).toMatch(/overflow-y-auto/);
    expect(region.className).toMatch(/max-h-\[60vh\]/); // viewport-relative, never a fixed pixel clip
    expect(region.tabIndex).toBe(0); // keyboard users can scroll it
    expect(within(region).getByText('Section 40')).toBeTruthy(); // nothing is cut out of the content

    // the card header and its Regenerate button are not inside the scrolling area
    expect(within(region).queryByText('Detailed summary')).toBeNull();
    expect(within(region).queryByRole('button')).toBeNull();

    // only the detailed summary scrolls: the compact one renders normally
    expect(screen.getAllByRole('region', { name: 'Detailed summary' })).toHaveLength(1);
    const compactPoint = screen.getByText('Short compact point');
    expect(compactPoint.closest('[role="region"]')).toBeNull();
  });
});

describe('MarkdownLite fenced code blocks', () => {
  it('renders ``` blocks as code with the language label and keeps indentation', () => {
    const { container } = render(
      <MarkdownLite content={'Before\n\n```sql\nSELECT name\n  FROM students;\n```\n\nAfter'} />
    );
    const code = container.querySelector('pre code');
    expect(code.textContent).toBe('SELECT name\n  FROM students;');
    expect(screen.getByText('sql')).toBeTruthy();
    expect(screen.getByText('After')).toBeTruthy();
  });

  it('does not turn code lines into lists or headings', () => {
    const { container } = render(<MarkdownLite content={'```python\n# comment\n- not a bullet\n```'} />);
    expect(container.querySelector('h2, h3, ul, li')).toBeNull();
    expect(container.querySelector('pre code').textContent).toBe('# comment\n- not a bullet');
  });
});
