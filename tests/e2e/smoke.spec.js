import { test, expect } from '@playwright/test';

test.describe('E2E Smoke Suite — Application Health & Navigation', () => {
  test('unauthenticated root visit redirects to /login', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/.*\/login/);
    await expect(page.locator('h1')).toHaveText('StudyFlow');
  });

  test('login page displays authentication tabs and form inputs', async ({ page }) => {
    await page.goto('/login');

    // Header and description
    await expect(page.getByRole('heading', { name: 'StudyFlow' })).toBeVisible();
    await expect(page.getByText('Your personal AI study workspace')).toBeVisible();

    // Tabs
    const signInTab = page.getByRole('tab', { name: 'Sign in' });
    const createAccountTab = page.getByRole('tab', { name: 'Create account' });
    await expect(signInTab).toBeVisible();
    await expect(createAccountTab).toBeVisible();

    // Inputs in Login mode
    await expect(page.getByLabel(/email/i)).toBeVisible();
    await expect(page.getByLabel(/password/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

    // Toggle to Create account mode
    await createAccountTab.click();
    await expect(page.getByLabel(/Name/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible();
  });

  test('protected application routes redirect to /login', async ({ page }) => {
    const protectedRoutes = ['/tree', '/library', '/review', '/progress', '/usage', '/settings'];
    for (const route of protectedRoutes) {
      await page.goto(route);
      await expect(page).toHaveURL(/.*\/login/);
    }
  });

  test('public shared quiz page loads without authentication redirect', async ({ page }) => {
    // Visiting a public shared quiz route must stay on that route without redirecting to /login
    await page.goto('/shared/quiz/sample-token-12345');
    await expect(page).toHaveURL(/.*\/shared\/quiz\/sample-token-12345/);
    // Page displays shared quiz view or loading indicator
    await expect(page.getByText(/Loading shared quiz|shared quiz/i).first()).toBeVisible();
  });
});

//
//
