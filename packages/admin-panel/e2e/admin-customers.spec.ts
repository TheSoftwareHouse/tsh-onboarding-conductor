import { expect, test, type Page } from '@playwright/test';
import { APP_URL, NO_CUSTOMERS_EMAIL, signInWithTwoFactor } from './auth-helpers';

const FIRST_CUSTOMER_ID = '018f1e2a-c001-7000-8000-000000000001';
const BETA_CUSTOMER_ID = '018f1e2a-c002-7000-8000-000000000002';
/** The fixture holds four customers; the header row is one more. */
const ALL_CUSTOMER_ROWS = 5;

async function openCustomers(page: Page) {
  await page.goto(`${APP_URL}/customers`);
  await expect(page.getByRole('heading', { name: 'Customers', level: 1 })).toBeVisible();
}

async function searchFor(page: Page, term: string) {
  await page.getByLabel('Customer ID or external ID').fill(term);
  await page.getByRole('button', { name: 'Apply filters' }).click();
}

test.describe('admin customers', () => {
  test('should list the customers with their latest onboarding when the section opens', async ({
    page,
  }) => {
    await page.goto(APP_URL);
    await page.getByRole('link', { name: 'Customers', exact: true }).click();

    await expect(page).toHaveURL(/\/customers/);
    await expect(page.getByRole('row')).toHaveCount(ALL_CUSTOMER_ROWS);
    await expect(page.getByText('Showing 1–4 of 4 customers.')).toBeVisible();

    const approved = page.getByRole('row').filter({ hasText: 'acme-alpha-001' });
    await expect(approved).toContainText(FIRST_CUSTOMER_ID);
    await expect(approved).toContainText('Approved');
    await expect(page.getByRole('row').filter({ hasText: 'acme-beta-002' })).toContainText(
      'Awaiting user',
    );
    await expect(page.getByRole('row').filter({ hasText: 'Not set' })).toContainText(
      'No onboarding',
    );
  });

  test('should open the details when a customer row is clicked', async ({ page }) => {
    await openCustomers(page);

    await page.getByRole('link', { name: FIRST_CUSTOMER_ID }).click();

    await expect(page).toHaveURL(new RegExp(`/customers/${FIRST_CUSTOMER_ID}`));
    await expect(page.getByRole('heading', { name: FIRST_CUSTOMER_ID, level: 1 })).toBeVisible();
  });

  test('should narrow the rows and keep the term in the URL when a partial external ID is searched', async ({
    page,
  }) => {
    await openCustomers(page);

    await searchFor(page, 'ME-BE');

    await expect(page.getByRole('row')).toHaveCount(2);
    await expect(page.getByRole('row').filter({ hasText: 'acme-beta-002' })).toBeVisible();
    await expect(page).toHaveURL(/search=ME-BE/);

    await searchFor(page, 'acme');

    await expect(page.getByRole('row')).toHaveCount(4);
    await expect(page.getByText('Showing 1–3 of 3 customers.')).toBeVisible();
  });

  test('should show one row when an exact customer ID is searched', async ({ page }) => {
    await openCustomers(page);

    await searchFor(page, BETA_CUSTOMER_ID);

    await expect(page.getByRole('row')).toHaveCount(2);
    await expect(page.getByRole('row').filter({ hasText: BETA_CUSTOMER_ID })).toContainText(
      'acme-beta-002',
    );
  });

  test('should show the no-match state and restore the list when the filters are reset', async ({
    page,
  }) => {
    await openCustomers(page);

    await searchFor(page, 'nobody-has-this');

    await expect(page.getByText('No customers match "nobody-has-this"')).toBeVisible();
    // Only the header row remains: no customer row.
    await expect(page.getByRole('row')).toHaveCount(1);

    await page.getByRole('button', { name: 'Reset filters' }).last().click();

    await expect(page.getByRole('row')).toHaveCount(ALL_CUSTOMER_ROWS);
    await expect(page).not.toHaveURL(/search=/);
  });
});

test.describe('admin customers access @auth-enabled', () => {
  test('should hide Customers and refuse /customers when the operator may not read customers', async ({
    page,
  }) => {
    await signInWithTwoFactor(page, NO_CUSTOMERS_EMAIL);

    await expect(page.getByRole('link', { name: 'Onboardings', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Customers', exact: true })).toHaveCount(0);

    await page.goto(`${APP_URL}/customers`);

    await expect(page.getByRole('alert')).toContainText('No access to customers');
    await expect(page.getByRole('row')).toHaveCount(0);
  });
});
