import { test, expect } from '@playwright/test';

test.describe('E2E Journey 2 — Deterministic Mocked AI & Isolated Data', () => {
  const mockUser = {
    id: 'usr-e2e-isolated',
    email: 'tester@studyflow.test',
    name: 'Ada Lovelace',
  };

  const mockDoc = {
    id: 'doc-e2e-ai-test',
    title: 'Operating Systems — Virtual Memory',
    originalFilename: 'virtual-memory.pdf',
    fileExt: 'pdf',
    mimeType: 'application/pdf',
    status: 'READY',
    pageCount: 15,
    charCount: 24500,
    sizeBytes: 1048576,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const mockSummary = {
    id: 'sum-e2e-001',
    documentId: mockDoc.id,
    userId: mockUser.id,
    kind: 'COMPACT',
    content: '## Key Concept: Paging and Address Translation\nVirtual memory translates virtual addresses to physical pages via page tables and TLBs.',
    partials: null,
    updatedAt: new Date().toISOString(),
  };

  test.beforeEach(async ({ page }) => {
    // 1. Mock authentication endpoint so browser is considered logged in
    await page.route('**/api/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: mockUser }),
      });
    });

    // 2. Mock document retrieval endpoint
    await page.route(`**/api/documents/${mockDoc.id}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ document: mockDoc }),
      });
    });

    // 3. Mock document jobs endpoint
    await page.route(`**/api/documents/${mockDoc.id}/jobs`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ jobs: [] }),
      });
    });
  });

  test('renders deterministic AI summary without touching external AI APIs', async ({ page }) => {
    // Mock existing summaries
    await page.route(`**/api/documents/${mockDoc.id}/summaries`, async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ summaries: [mockSummary] }),
        });
      } else {
        await route.continue();
      }
    });

    await page.goto(`/documents/${mockDoc.id}?tab=summary`);

    // Verify document title in page shell
    await expect(page.getByRole('heading', { name: 'Operating Systems — Virtual Memory' })).toBeVisible();

    // Verify deterministic AI summary markdown rendered in DOM
    await expect(page.getByText('Paging and Address Translation')).toBeVisible();
    await expect(page.getByText(/translates virtual addresses to physical pages/i)).toBeVisible();
  });

  test('handles provider rate-limit error gracefully during AI generation', async ({ page }) => {
    // Mock empty summaries initially
    await page.route(`**/api/documents/${mockDoc.id}/summaries`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ summaries: [] }),
      });
    });

    // Mock summary generation endpoint failure (e.g. 429 rate limit)
    await page.route(`**/api/documents/${mockDoc.id}/summaries/generate`, async (route) => {
      await route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { message: 'AI provider rate limit reached (429). Please retry in 10 seconds.' },
        }),
      });
    });

    await page.goto(`/documents/${mockDoc.id}?tab=summary`);

    // Locate generate button for Compact Summary
    const generateBtn = page.getByRole('button', { name: /generate compact summary/i });
    await expect(generateBtn).toBeVisible();
    await generateBtn.click();

    // Verify error notification is surfaced to user
    await expect(page.getByRole('alert')).toContainText(/rate limit/i);
  });
});
//
