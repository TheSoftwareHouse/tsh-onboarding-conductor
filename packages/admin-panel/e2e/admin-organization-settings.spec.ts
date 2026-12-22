import { expect, test, type Page } from '@playwright/test';
import { APP_URL, MANAGER_EMAIL, SWITCHER_EMAIL, signInWithTwoFactor } from './auth-helpers';

const SETTING_LABEL = 'When customer data is sent on';

/**
 * Opens the page through the sidebar rather than `page.goto`: the link only renders once sign-in
 * has finished, whereas a goto straight after the two-factor step could abort the verify request
 * still in flight and land on the sign-in screen.
 */
async function openOrganization(page: Page) {
  await page.getByRole('link', { name: 'Organization', exact: true }).click();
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

  test('should show the new name in the header and keep it after a reload when an admin renames the organization', async ({
    page,
  }) => {
    await signInWithTwoFactor(page, SWITCHER_EMAIL);
    await openOrganization(page);

    const section = page.getByRole('region', { name: 'General' });
    await section.getByRole('textbox', { name: 'Name' }).fill('Alpha Renamed');
    await section.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Organization renamed')).toBeVisible();
    await expect(page.getByRole('main').getByText('Alpha Renamed', { exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Organization' })).toHaveText('Alpha Renamed');

    await page.reload();

    await expect(section.getByRole('textbox', { name: 'Name' })).toHaveValue('Alpha Renamed');
  });

  test('should rename the organization on screen when another tab has switched to a different one', async ({
    context,
    page,
  }) => {
    await signInWithTwoFactor(page, SWITCHER_EMAIL);
    await openOrganization(page);
    const section = page.getByRole('region', { name: 'General' });
    await expect(section.getByRole('textbox', { name: 'Name' })).toHaveValue('Alpha');

    const otherTab = await context.newPage();
    await otherTab.goto(APP_URL);
    await otherTab.getByRole('combobox', { name: 'Organization' }).click();
    await otherTab.getByRole('option', { name: 'Beta', exact: true }).click();
    await expect(otherTab.getByRole('combobox', { name: 'Organization' })).toHaveText('Beta');

    await section.getByRole('textbox', { name: 'Name' }).fill('Alpha Renamed');
    await section.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Organization renamed')).toBeVisible();

    await otherTab.reload();
    const switcher = otherTab.getByRole('combobox', { name: 'Organization' });
    await expect(switcher).toHaveText('Beta');
    await switcher.click();
    await expect(
      otherTab.getByRole('option', { name: 'Alpha Renamed', exact: true }),
    ).toBeVisible();
  });

  test('should show the name as text and no textbox when the operator may not rename', async ({
    page,
  }) => {
    await signInWithTwoFactor(page, MANAGER_EMAIL);
    await openOrganization(page);

    const section = page.getByRole('region', { name: 'General' });
    await expect(section.getByText('Alpha', { exact: true })).toBeVisible();
    await expect(section.getByRole('textbox')).toHaveCount(0);
  });
});
