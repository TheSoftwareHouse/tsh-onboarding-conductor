import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `auth."apikey"`, the table of the better-auth api-key plugin (organisation-owned keys,
 * ADR 0064). Ported from the SQL `auth@1.7.25 generate` emits for that plugin: camelCase columns
 * untouched, the plugin's own defaults and nullability kept, since it writes the rows and
 * `better-auth migrate` is never run. Only the hash of a key is stored (`key`), plus its short
 * non-secret `start`. The foreign key is a standalone constraint (ADR 0027); organisations are
 * never deleted (ADR 0055), so the cascade only keeps the table consistent.
 * `lock_timeout` turns a blocked lock on `auth."organization"` into a failed boot instead of a hang.
 */
export class ApiKeys0009 implements MigrationInterface {
  name = '0009_api_keys_2056579200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`
      CREATE TABLE auth."apikey" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "configId" TEXT NOT NULL DEFAULT 'default',
        "name" TEXT,
        "start" TEXT,
        "referenceId" TEXT NOT NULL,
        "prefix" TEXT,
        "key" TEXT NOT NULL,
        "refillInterval" INTEGER,
        "refillAmount" INTEGER,
        "lastRefillAt" TIMESTAMPTZ,
        "enabled" BOOLEAN DEFAULT TRUE,
        "rateLimitEnabled" BOOLEAN DEFAULT TRUE,
        "rateLimitTimeWindow" INTEGER DEFAULT 86400000,
        "rateLimitMax" INTEGER DEFAULT 10,
        "requestCount" INTEGER DEFAULT 0,
        "remaining" INTEGER,
        "lastRequest" TIMESTAMPTZ,
        "expiresAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        "permissions" TEXT,
        "metadata" TEXT
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "apikey_configId_idx" ON auth."apikey" ("configId");
      CREATE INDEX "apikey_referenceId_idx" ON auth."apikey" ("referenceId");
      CREATE INDEX "apikey_key_idx" ON auth."apikey" ("key")
    `);
    await queryRunner.query(`
      ALTER TABLE auth."apikey"
        ADD CONSTRAINT fk_auth_apikey_organization
        FOREIGN KEY ("referenceId") REFERENCES auth."organization" ("id") ON DELETE CASCADE
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE auth."apikey"');
  }
}
