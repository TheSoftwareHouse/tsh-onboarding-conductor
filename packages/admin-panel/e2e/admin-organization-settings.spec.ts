import { expect, test, type Page } from '@playwright/test';
import { APP_URL, MANAGER_EMAIL, SWITCHER_EMAIL, signInWithTwoFactor } from './auth-helpers';

const SETTING_LABEL = 'When customer data is sent on';

async function openOrganization(page: Page) {
  await page.goto(`${APP_URL}/organization`);
  await expect(page.getByRole('heading', { name: 'Customer data', level: 2 })).toBeVisible();
}

test.describe('admin organization settings @auth-enabled', () => {
  test('should keep the chosen customer data setting after a reload when an admin changes it', async ({
    page,
  }) => {
    await signInWithTwoFactor(page, SWITCHER_EMAIL);
    await openOrganization(page);

    const select = page.getByRole('combobox', { name: SETTING_LABEL });
    await expect(select).toHaveValue('full');

    await select.selectOption({ label: 'Keep essentials only' });

    await expect(page.getByText('Customer data setting saved')).toBeVisible();

    await page.reload();

    await expect(page.getByRole('combobox', { name: SETTING_LABEL })).toHaveValue('essentials');
  });

  test('should show the setting as text and no select when the operator may only read it', async ({
    page,
  }) => {
    await signInWithTwoFactor(page, MANAGER_EMAIL);
    await openOrganization(page);

    const section = page.getByRole('region', { name: 'Customer data' });
    await expect(section.getByText(SETTING_LABEL)).toBeVisible();
    await expect(section.getByText('Keep the full record')).toBeVisible();
    await expect(section.getByRole('combobox')).toHaveCount(0);
  });
});
