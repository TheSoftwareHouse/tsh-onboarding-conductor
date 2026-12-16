import type { ReactElement } from 'react';
import { Link } from 'react-router';
import type { AdminCustomerDetail, DocumentExpiry } from '@/api/customers/admin-customer-details';
import { MetaStrip, MetaStripItem } from '@/components/ui/MetaStrip/MetaStrip';
import { Typography } from '@/components/ui/Typography/Typography';
import { ADMIN_ROUTES } from '@/constants/routes';
import { formatDate, formatDateTime } from '@/lib/format-date-time';

export interface CustomerDetailsHeaderProps {
  customerId: string;
  /** Null while loading, or when no customer matches this id. */
  customer: AdminCustomerDetail | null;
  /** Query string the list handed over, carried by the breadcrumb's back link. */
  backSearch: string;
}

function formatDocumentExpiry(expiry: DocumentExpiry | null): string {
  if (expiry === null) {
    return 'Not known';
  }
  // `expiresAt` is a calendar date (YYYY-MM-DD). Parsed bare it would be UTC midnight and show the
  // day before in a timezone west of UTC, so it is read as local midnight instead.
  return expiry.termless || expiry.expiresAt === null
    ? 'No expiry'
    : formatDate(`${expiry.expiresAt}T00:00:00`);
}

/** The details header band; the customer's own fields render once the customer has loaded. */
export function CustomerDetailsHeader({
  customerId,
  customer,
  backSearch,
}: CustomerDetailsHeaderProps): ReactElement {
  return (
    <>
      <header className="flex flex-none flex-col gap-2 border-b border-border-rule px-8 py-5">
        <div className="flex items-center gap-2">
          <Typography
            as={Link}
            to={{ pathname: ADMIN_ROUTES.customers.root, search: backSearch }}
            variant="caps-tiny"
            className="text-fg-4 no-underline hover:underline"
          >
            Customers
          </Typography>
          <Typography variant="caps-tiny" as="span" className="text-fg-4">
            /
          </Typography>
          <Typography variant="caps-tiny" as="span" className="text-fg-1">
            Detail
          </Typography>
        </div>
        <Typography
          variant="h6"
          as="h1"
          className="max-w-full min-w-0 truncate font-mono font-normal"
        >
          {customerId}
        </Typography>
      </header>
      {customer !== null && (
        <MetaStrip>
          <MetaStripItem label="External ID" value={customer.externalId ?? 'Not set'} />
          <MetaStripItem label="Created" value={formatDateTime(customer.createdAt)} />
          <MetaStripItem
            label="Document expiry"
            value={formatDocumentExpiry(customer.documentExpiry)}
          />
        </MetaStrip>
      )}
    </>
  );
}
