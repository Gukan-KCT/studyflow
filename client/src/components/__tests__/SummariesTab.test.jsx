import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test/test-utils.jsx';
import SummariesTab from '../SummariesTab.jsx';
import { api } from '../../api.js';

// Mock useDocumentJobs and api
vi.mock('../../lib/useJobs.js', () => ({
  useDocumentJobs: () => ({
    jobs: [],
    getActiveJob: () => null,
    cancelJob: vi.fn(),
    isCancelling: vi.fn(() => false),
  }),
}));

vi.mock('../../lib/useJobStream.js', () => ({
  useJobStream: () => ({
    status: 'idle',
    progress: { percent: 0 },
    streamedText: '',
  }),
}));

vi.mock('../../api.js', () => ({
  api: {
    get: vi.fn().mockResolvedValue([]),
    getSummaries: vi.fn().mockResolvedValue([]),
    generateSummary: vi.fn(),
  },
  ApiError: class ApiError extends Error {},
}));

describe('SummariesTab Component — React Testing Library', () => {
  const mockDoc = { id: 'doc-123', title: 'Sample Notes' };

  it('renders generate cards when no summaries exist', async () => {
    const queryKey = JSON.stringify(['summaries', mockDoc.id]);
    api.get.mockResolvedValue({ summaries: [] });

    renderWithProviders(<SummariesTab document={mockDoc} />, {
      queryData: {
        [queryKey]: { summaries: [] },
      },
    });

    expect(screen.getByText('Compact summary')).toBeInTheDocument();
    expect(screen.getByText('Detailed summary')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /generate/i })).toHaveLength(2);
  });

  it('renders saved summary content and metadata when present', async () => {
    const savedSummaries = [
      {
        id: 'sum-1',
        kind: 'COMPACT',
        content: '# Compact Notes\n\n- Key concept 1: Photosynthesis converts light into chemical energy.\n- Key concept 2: Chlorophyll absorbs blue and red wavelengths.',
        model: 'gemini-1.5-flash',
        updatedAt: '2026-10-30T12:00:00.000Z',
      },
    ];
    api.get.mockResolvedValue({ summaries: savedSummaries });

    const queryKey = JSON.stringify(['summaries', mockDoc.id]);

    renderWithProviders(<SummariesTab document={mockDoc} />, {
      queryData: {
        [queryKey]: { summaries: savedSummaries },
      },
    });

    // Verify markdown rendered
    await waitFor(() => {
      expect(screen.getByText(/Key concept 1: Photosynthesis/)).toBeInTheDocument();
    });
    expect(screen.getByText('Compact summary')).toBeInTheDocument();
    expect(screen.getByText('gemini-1.5-flash')).toBeInTheDocument();

    // The other kind (Detailed) should still offer Generate
    expect(screen.getByText('Detailed summary')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /regenerate/i })).toBeInTheDocument();
  });

  it('allows clicking the generate button', async () => {
    const queryKey = JSON.stringify(['summaries', mockDoc.id]);
    api.get.mockResolvedValue({ summaries: [] });

    const { user } = renderWithProviders(<SummariesTab document={mockDoc} />, {
      queryData: {
        [queryKey]: { summaries: [] },
      },
    });

    const generateButtons = screen.getAllByRole('button', { name: /generate/i });
    expect(generateButtons[0]).toBeInTheDocument();
    await user.click(generateButtons[0]);
  });
});
//
