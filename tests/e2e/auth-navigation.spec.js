import { test, expect } from '@playwright/test';

test.describe('E2E Journey 1 — Authentication Flows & Validation', () => {
  test('submitting invalid credentials displays an actionable error message', async ({ page }) => {
    await page.goto('/login');

    await page.getByLabel(/email/i).fill('unknown-user@studyflow.local');
    await page.getByLabel(/password/i).fill('wrong-password-1234');
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Verify error banner is surfaced to user
    await expect(page.getByText(/invalid email or password/i)).toBeVisible();
  });

  test('form prevents submission when password is too short in register mode', async ({ page }) => {
    await page.goto('/login');

    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel(/email/i).fill('new-user@studyflow.local');
    await page.getByLabel(/password/i).fill('short');

    // Password field has minLength 8
    const passwordInput = page.getByLabel(/password/i);
    const isValid = await passwordInput.evaluate((el) => el.checkValidity());
    expect(isValid).toBe(false);
  });
});

//
