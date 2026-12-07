import { DropAgreementsWorkflowId0007 } from './migrations/0007_drop_agreements_workflow_id';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new DropAgreementsWorkflowId0007()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0007_drop_agreements_workflow_id', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(DropAgreementsWorkflowId0007.name).toBe('DropAgreementsWorkflowId0007');
    expect(new DropAgreementsWorkflowId0007().name).toBe(
      '0007_drop_agreements_workflow_id_2056406400000',
    );
  });

  it('sets lock_timeout before anything else in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('locks the table so nothing is written between the guard and the drop', async () => {
    expect((await runMigration('up'))[1]).toBe('LOCK TABLE agreements IN ACCESS EXCLUSIVE MODE');
  });

  it('fails loudly when a row holds a value, before dropping anything', async () => {
    const statements = await runMigration('up');

    expect(statements[2]).toMatch(
      /^DO \$\$ BEGIN IF EXISTS \(SELECT 1 FROM agreements WHERE workflow_id IS NOT NULL\) THEN RAISE EXCEPTION/,
    );
  });

  it('drops the foreign key, then the column', async () => {
    const statements = await runMigration('up');

    expect(statements.slice(3)).toEqual([
      'ALTER TABLE agreements DROP CONSTRAINT fk_agreements_workflow',
      'ALTER TABLE agreements DROP COLUMN workflow_id',
    ]);
  });

  it('restores the nullable column and its foreign key in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE agreements ADD COLUMN workflow_id UUID',
      'ALTER TABLE agreements ADD CONSTRAINT fk_agreements_workflow FOREIGN KEY (workflow_id) REFERENCES workflows (workflow_id) ON DELETE SET NULL',
    ]);
  });
});
