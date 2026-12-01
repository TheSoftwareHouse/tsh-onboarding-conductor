import type { ReactElement } from 'react';
import { NuqsAdapter } from 'nuqs/adapters/react-router/v8';
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouterProvider,
  type RouteObject,
} from 'react-router';
import { AcceptInvitationPage } from './accept-invitation/AcceptInvitationPage';
import { AuthGate } from './providers/AuthProvider/AuthGate/AuthGate';
import { AppProviders } from './providers/AppProviders';
import { AdminLayout } from './layout/AdminLayout';
import { PageHeader } from '@/components/ui/PageHeader/PageHeader';
import { PermissionGate } from '@/components/ui/PermissionGate/PermissionGate';
import { ADMIN_ROUTES } from '@/constants/routes';
import {
  ADMIN_DETAIL_ROUTES,
  ADMIN_SECTIONS,
  DEFAULT_ADMIN_PATH,
  findAdminSection,
  type AdminSection,
} from './navigation';

/** Wraps a page in its section's access check; a refused page keeps its own header band. */
function gateBySection(section: AdminSection | undefined, page: ReactElement): ReactElement {
  if (!section?.requires) {
    return page;
  }

  return (
    <PermissionGate
      requires={section.requires}
      fallback="denied"
      subject={section.label.toLowerCase()}
      header={<PageHeader eyebrow={section.group} title={section.label} />}
    >
      {page}
    </PermissionGate>
  );
}

// A data router, so a page can block navigation with `useBlocker`; nuqs's adapter reads the router, so it sits in the root route.
// The admin sections sit behind the sign-in gate; the invitation link does not, because the person opening it has no account yet.
export const routes: RouteObject[] = [
  {
    element: (
      <NuqsAdapter>
        <Outlet />
      </NuqsAdapter>
    ),
    children: [
      { path: ADMIN_ROUTES.acceptInvitation.pattern, element: <AcceptInvitationPage /> },
      {
        element: (
          <AuthGate>
            <AdminLayout />
          </AuthGate>
        ),
        children: [
          ...ADMIN_SECTIONS.map((section) => ({
            path: section.path,
            element: gateBySection(
              section,
              <section.Component eyebrow={section.group} title={section.label} />,
            ),
          })),
          ...ADMIN_DETAIL_ROUTES.map((route) => ({
            path: route.path,
            element: gateBySection(findAdminSection(route.path), route.element),
          })),
          { path: '*', element: <Navigate to={DEFAULT_ADMIN_PATH} replace /> },
        ],
      },
    ],
  },
];

const router = createBrowserRouter(routes);

/** Application root: app-wide providers and the router. */
export function App(): ReactElement {
  return (
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
