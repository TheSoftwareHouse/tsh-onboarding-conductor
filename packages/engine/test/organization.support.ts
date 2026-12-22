/** Anything with pg's `query`: a `Pool`, or a TypeORM `DataSource`. */
interface Queryable {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

/** Creates an organization by SQL, the way a foreign one is seeded; the id doubles as the slug. */
export async function seedOrganization(
  db: Queryable,
  organizationId: string,
  name: string,
): Promise<void> {
  await db.query(
    `INSERT INTO auth."organization" ("id", "name", "slug", "createdAt") VALUES ($1, $2, $3, now())
     ON CONFLICT ("id") DO NOTHING`,
    [organizationId, name, organizationId],
  );
}

/**
 * Deletes everything the engine keeps for these organizations, children before parents, because
 * every key to the organization is RESTRICT. Onboardings go first: they hold the links to
 * customers, businesses and workflow versions; versions of workflows and agreements cascade. Engine tables are
 * schema-qualified because the better-auth pool's search_path is `auth`.
 */
export async function deleteOrganizationData(
  db: Queryable,
  organizationIds: string[],
): Promise<void> {
  if (organizationIds.length === 0) {
    return;
  }

  const ids = [organizationIds];
  const onboardings = 'SELECT id FROM public.onboardings WHERE organization_id = ANY($1::text[])';

  await db.query(
    'DELETE FROM public.customer_data_deliveries WHERE organization_id = ANY($1::text[])',
    ids,
  );
  await db.query(
    `DELETE FROM public.client_webhook_outbox WHERE onboarding_id IN (${onboardings})`,
    ids,
  );
  await db.query('DELETE FROM public.onboardings WHERE organization_id = ANY($1::text[])', ids);
  await db.query('DELETE FROM public.customers WHERE organization_id = ANY($1::text[])', ids);
  await db.query('DELETE FROM public.businesses WHERE organization_id = ANY($1::text[])', ids);
  await db.query(
    'DELETE FROM public.organization_settings WHERE organization_id = ANY($1::text[])',
    ids,
  );
  await db.query('DELETE FROM public.agreements WHERE organization_id = ANY($1::text[])', ids);
  await db.query('DELETE FROM public.workflows WHERE organization_id = ANY($1::text[])', ids);
}

/** Removes a seeded organization and the engine data it owns. */
export async function deleteOrganization(db: Queryable, organizationId: string): Promise<void> {
  await deleteOrganizationData(db, [organizationId]);
  await db.query('DELETE FROM auth."organization" WHERE id = $1', [organizationId]);
}
