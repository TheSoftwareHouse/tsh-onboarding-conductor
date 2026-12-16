import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router';
import { customerQueries } from '@/api/customers/customer-queries';
import { Button } from '@/components/ui/Button/Button';
import { LoadFailure } from '@/components/ui/LoadFailure/LoadFailure';
import { Loader } from '@/components/ui/Loader/Loader';
import { ADMIN_ROUTES } from '@/constants/routes';
import { CustomerAgreementsSection } from './components/CustomerAgreementsSection/CustomerAgreementsSection';
import { CustomerDataSection } from './components/CustomerDataSection/CustomerDataSection';
import { CustomerKeptDataSection } from './components/CustomerKeptDataSection/CustomerKeptDataSection';
import { CustomerDetailsHeader } from './components/CustomerDetailsHeader/CustomerDetailsHeader';
import { CustomerOnboardingsSection } from './components/CustomerOnboardingsSection/CustomerOnboardingsSection';

/** One customer: header, then onboardings, agreements, kept data and collected data, each loaded on its own. */
export function CustomerDetailsPage(): ReactElement {
  const { customerId = '' } = useParams();
  const { search } = useLocation();
  const {
    data: customer,
    error,
    isPending,
    refetch,
  } = useQuery(customerQueries.detail(customerId));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CustomerDetailsHeader
        customerId={customerId}
        customer={customer ?? null}
        backSearch={search}
      />
      {isPending && <Loader label="Loading customer…" />}
      {error !== null && (
        <LoadFailure
          error={error}
          subject="customer"
          onRetry={() => void refetch()}
          notFound={{
            title: 'Customer not found',
            body: 'No customer matches this ID.',
            actions: (
              <Button
                as={Link}
                to={{ pathname: ADMIN_ROUTES.customers.root, search }}
                variant="primary"
                size="lg"
              >
                Back to customers
              </Button>
            ),
          }}
        />
      )}
      {customer !== undefined && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <CustomerOnboardingsSection customerId={customerId} />
          <CustomerAgreementsSection customerId={customerId} />
          <CustomerKeptDataSection customerId={customerId} />
          <CustomerDataSection customerId={customerId} />
        </div>
      )}
    </div>
  );
}
