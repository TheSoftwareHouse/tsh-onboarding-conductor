import { expect, test, type Page } from '@playwright/test';
import { APP_URL } from './auth-helpers';

const CUSTOMER_ID = '018f1e2a-c001-7000-8000-000000000001';
const APPROVED_ONBOARDING_ID = '018f1e2a-d001-7000-8000-000000000001';
const TERMLESS_CUSTOMER_ID = '018f1e2a-c002-7000-8000-000000000002';
const UNKNOWN_EXPIRY_CUSTOMER_ID = '018f1e2a-c003-7000-8000-000000000003';
const UNKNOWN_CUSTOMER_ID = '018f1e2a-c999-7000-8000-000000000999';

async function openDetails(page: Page, customerId = CUSTOMER_ID) {
  await page.goto(`${APP_URL}/customers/${customerId}`);
}

test.describe('admin customer details', () => {
  test('should open the details when a customer row of the list is clicked', async ({ page }) => {
    await page.goto(`${APP_URL}/customers`);

    await page.getByRole('link', { name: CUSTOMER_ID }).click();

    await expect(page).toHaveURL(new RegExp(`/customers/${CUSTOMER_ID}`));
    await expect(page.getByRole('heading', { name: CUSTOMER_ID, level: 1 })).toBeVisible();
  });

  test('should show the ID, external ID and the document expiry date when the details open', async ({
    page,
  }) => {
    await openDetails(page);

    await expect(page.getByRole('heading', { name: CUSTOMER_ID, level: 1 })).toBeVisible();
    await expect(page.getByText('acme-alpha-001')).toBeVisible();
    await expect(page.getByText('Document expiry')).toBeVisible();
    await expect(page.getByText('15 May 2030')).toBeVisible();
  });

  test('should show "No expiry" when the customer document is termless', async ({ page }) => {
    await openDetails(page, TERMLESS_CUSTOMER_ID);

    await expect(page.getByText('Document expiry')).toBeVisible();
    await expect(page.getByText('No expiry')).toBeVisible();
  });

  test('should show "Not known" when the document expiry is not known', async ({ page }) => {
    await openDetails(page, UNKNOWN_EXPIRY_CUSTOMER_ID);

    await expect(page.getByText('Document expiry')).toBeVisible();
    await expect(page.getByText('Not known')).toBeVisible();
  });

  test('should list the onboardings and agreements of the customer', async ({ page }) => {
    await openDetails(page);

    const onboardings = page.getByRole('table', { name: 'Onboardings of this customer' });
    await expect(onboardings.getByRole('row')).toHaveCount(3);
    await expect(onboardings.getByRole('row').filter({ hasText: 'kyc-standard' })).toContainText(
      'v2',
    );
    await expect(onboardings.getByRole('row').filter({ hasText: 'kyc-basic' })).toContainText('v1');

    const agreements = page.getByRole('table', { name: 'Agreements accepted by this customer' });
    await expect(agreements.getByRole('row')).toHaveCount(2);
    await expect(agreements.getByRole('row').filter({ hasText: 'terms-of-service' })).toContainText(
      'v3',
    );
  });

  test('should navigate to the onboarding when an onboarding row is clicked', async ({ page }) => {
    // The onboarding page is not under test and the fixture does not serve its reads.
    await page.route(`**/v1/onboardings/${APPROVED_ONBOARDING_ID}**`, (route) => route.abort());
    await page.route('**/v1/admin/audit**', (route) => route.abort());
    await openDetails(page);

    await page.getByRole('link', { name: 'kyc-standard' }).click();

    await expect(page).toHaveURL(new RegExp(`/onboardings/${APPROVED_ONBOARDING_ID}`));
  });

  test('should show the labels and values of the collected data', async ({ page }) => {
    await openDetails(page);

    await expect(page.getByRole('heading', { name: 'Collected data' })).toBeVisible();
    await expect(page.getByText('First name')).toBeVisible();
    await expect(page.getByText('Ada')).toBeVisible();
    await expect(page.getByText('Consent')).toBeVisible();
    await expect(page.getByText('Other data')).toBeVisible();
    await expect(page.getByText('legacy_flag')).toBeVisible();
    await expect(page.getByText('kept')).toBeVisible();
  });

  test('should show the not found state when the customer does not exist', async ({ page }) => {
    await openDetails(page, UNKNOWN_CUSTOMER_ID);

    await expect(page.getByText('Customer not found')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to customers' })).toBeVisible();
  });
});
