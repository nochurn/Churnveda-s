import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  PROD_FIREBASE_PROJECT_ID,
  PROD_FIREBASE_DATABASE_ID,
  KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS,
  isStagingRuntime,
  isSqliteAutoMigrationDisabled,
  assertStagingDatabaseSafe,
  assertStagingRazorpaySafe,
  assertStagingFirebaseSafe,
  assertStagingSecretsSafe,
  assertStagingMessagingSafe,
  assertStagingSingleInstanceSafe,
  assertStagingAppUrlSafe,
  checkStagingEmailRecipientAllowed,
  checkStagingWhatsappRecipientAllowed,
  validateStagingIsolationOrThrow
} from '../server/stagingGuard.ts';

function createValidStagingEnv(tmpDir: string): { env: NodeJS.ProcessEnv; saPath: string } {
  const saPath = path.join(tmpDir, 'firebase-staging-sa.json');
  fs.writeFileSync(
    saPath,
    JSON.stringify({ type: 'service_account', project_id: 'churnveda-staging-test' }),
    'utf8'
  );

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    CHURNVEDA_ENV: 'staging',
    DISABLE_SQLITE_AUTO_MIGRATION: 'true',
    WEB_CONCURRENCY: '1',
    STAGING_DATABASE_URL: 'postgresql://staging_user:secret@ep-staging-branch.us-east-1.aws.neon.tech/churnveda_staging?sslmode=require',
    DATABASE_URL: 'postgresql://staging_user:secret@ep-staging-branch.us-east-1.aws.neon.tech/churnveda_staging?sslmode=require',
    RAZORPAY_KEY_ID: 'rzp_test_staging_123456',
    VITE_RAZORPAY_KEY_ID: 'rzp_test_staging_123456',
    RAZORPAY_GROWTH_MONTHLY_PLAN_ID: 'plan_TEST_GROWTH_M',
    FIREBASE_PROJECT_ID: 'churnveda-staging-test',
    FIREBASE_DATABASE_ID: '(default)',
    GOOGLE_APPLICATION_CREDENTIALS: saPath,
    SESSION_SECRET: 'staging_session_secret_unique_0123456789abcdef',
    INTEGRATION_ENCRYPTION_KEY: 'staging_integration_key_unique_0123456789abcdef',
    STORAGE_SIGNING_SECRET: 'staging_storage_signing_unique_0123456789abcdef',
    CRON_SECRET: 'staging_cron_secret_unique_0123456789abcdef',
    RESEND_API_KEY: 're_staging_test_key_123456',
    RESEND_FROM_EMAIL: 'Churnveda Staging <onboarding@resend.dev>',
    STAGING_EMAIL_ALLOWLIST: 'qa-team@churnveda-test.example',
    STAGING_WHATSAPP_ALLOWLIST: '15550001234',
  };
  return { env, saPath };
}

describe('Churnveda Staging Isolation Gate — Fail-Closed Safeguards (1..8)', () => {
  test('Gate 1: Staging rejects production PostgreSQL URLs, .env leakage, and disallowed prod hosts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-db-'));
    try {
      const fakeProdUrl = 'postgresql://user:pass@ep-prod-main.us-east-1.aws.neon.tech/churnveda_prod?sslmode=require';
      fs.writeFileSync(path.join(tmpDir, '.env'), `DATABASE_URL=${fakeProdUrl}\n`, 'utf8');

      // Inherited from .env without STAGING_DATABASE_URL -> fail closed
      assert.throws(
        () =>
          assertStagingDatabaseSafe(
            fakeProdUrl,
            { CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv,
            { cwd: tmpDir }
          ),
        /Staging Isolation/
      );

      // Prod DB naming without staging marker -> fail closed
      assert.throws(
        () =>
          assertStagingDatabaseSafe(
            'postgresql://u:p@db-prod.example.com/churnveda_production',
            { CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv,
            { checkDotEnv: false }
          ),
        /production naming/
      );

      // Explicit PROD_DATABASE_URL or DISALLOWED_PROD_DB_HOSTS match -> fail closed
      assert.throws(
        () =>
          assertStagingDatabaseSafe(
            'postgresql://u:p@ep-shared.neon.tech/neondb',
            {
              CHURNVEDA_ENV: 'staging',
              DISALLOWED_PROD_DB_HOSTS: 'ep-shared.neon.tech'
            } as NodeJS.ProcessEnv,
            { checkDotEnv: false }
          ),
        /production database host/
      );

      // Localhost blocked unless STAGING_ALLOW_LOCAL_DB=true
      assert.throws(
        () =>
          assertStagingDatabaseSafe(
            'postgresql://postgres:pass@127.0.0.1:5432/churnveda_staging',
            { CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv,
            { checkDotEnv: false }
          ),
        /STAGING_ALLOW_LOCAL_DB/
      );

      // Valid isolated staging Neon URL passes
      const ok = assertStagingDatabaseSafe(
        'postgresql://u:p@ep-staging-branch.us-east-1.aws.neon.tech/churnveda_staging?sslmode=require',
        { CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv,
        { cwd: tmpDir }
      );
      assert.equal(ok.database, 'churnveda_staging');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Gate 2: Staging disables automatic data/nochurn.db import and forbids SQLite fallback', async () => {
    assert.equal(isStagingRuntime({ CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv), true);
    assert.equal(isSqliteAutoMigrationDisabled({ CHURNVEDA_ENV: 'staging' } as NodeJS.ProcessEnv), true);
    assert.equal(isSqliteAutoMigrationDisabled({ DISABLE_SQLITE_AUTO_MIGRATION: 'true' } as NodeJS.ProcessEnv), true);

    // Subprocess verifying initDatabase() and migrateSqliteFileToPostgres() fail closed in staging
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-sqlite-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'nochurn.db'), 'SQLite format 3\0');
      const checkScript = `
        import assert from 'node:assert/strict';
        import { initDatabase, migrateSqliteFileToPostgres } from './server/db.ts';
        (async () => {
          const migRes = await migrateSqliteFileToPostgres({} as any);
          assert.equal(migRes.migrated, false);
          await assert.rejects(() => initDatabase(), /Staging Isolation/);
          console.log('SQLITE_BLOCKED_OK');
        })().catch((err) => { console.error(err); process.exit(1); });
      `;
      const res = spawnSync(tsxBin, ['-e', checkScript], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          CHURNVEDA_ENV: 'staging',
          NODE_ENV: 'production',
          AIS_DEV_ENVIRONMENT: '1',
          CHURNVEDA_DATA_DIR: tmpDir,
          DATABASE_URL: '',
          STAGING_DATABASE_URL: '',
          POSTGRES_URL: '',
          PGHOST: ''
        },
        encoding: 'utf8'
      });
      assert.equal(res.status, 0, `Expected helper script exit 0, got ${res.status}: ${res.stderr}`);
      assert.ok(res.stdout.includes('SQLITE_BLOCKED_OK'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Gate 3: Staging blocks rzp_live_* keys and all 6 production Razorpay plan IDs', async () => {
    assert.throws(
      () => assertStagingRazorpaySafe({ RAZORPAY_KEY_ID: 'rzp_live_123456' } as NodeJS.ProcessEnv),
      /rzp_live_\*/
    );
    assert.throws(
      () => assertStagingRazorpaySafe({ VITE_RAZORPAY_KEY_ID: 'rzp_live_123456' } as NodeJS.ProcessEnv),
      /rzp_live_\*/
    );

    for (const prodPlanId of KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS) {
      assert.throws(
        () =>
          assertStagingRazorpaySafe({
            RAZORPAY_KEY_ID: 'rzp_test_123',
            RAZORPAY_GROWTH_MONTHLY_PLAN_ID: prodPlanId
          } as NodeJS.ProcessEnv),
        /production Razorpay plan ID/
      );
    }

    // Verify buildAuthoritativeBillingPlans() in staging omits hardcoded prod plan IDs
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    const script = `
      import assert from 'node:assert/strict';
      import { buildAuthoritativeBillingPlans } from './server/billingPlans.ts';
      const plans = buildAuthoritativeBillingPlans();
      for (const p of plans) {
        assert.equal(p.razorpay_plan_id, '', 'Expected empty plan ID without env in staging, got ' + p.razorpay_plan_id);
      }
      console.log('BILLING_STAGING_OK');
    `;
    const res = spawnSync(tsxBin, ['-e', script], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        CHURNVEDA_ENV: 'staging',
        RAZORPAY_STARTER_MONTHLY_PLAN_ID: '',
        RAZORPAY_STARTER_ANNUAL_PLAN_ID: '',
        RAZORPAY_GROWTH_MONTHLY_PLAN_ID: '',
        RAZORPAY_GROWTH_ANNUAL_PLAN_ID: '',
        RAZORPAY_ENTERPRISE_MONTHLY_PLAN_ID: '',
        RAZORPAY_ENTERPRISE_ANNUAL_PLAN_ID: '',
        RAZORPAY_PLAN_GROWTH_MONTHLY: ''
      },
      encoding: 'utf8'
    });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('BILLING_STAGING_OK'));
  });

  test('Gate 4: Staging requires separate Firebase project and service account', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-fb-'));
    try {
      const prodSaPath = path.join(tmpDir, 'prod-sa.json');
      fs.writeFileSync(prodSaPath, JSON.stringify({ project_id: PROD_FIREBASE_PROJECT_ID }), 'utf8');

      // Production project ID blocked
      assert.throws(
        () =>
          assertStagingFirebaseSafe({
            FIREBASE_PROJECT_ID: PROD_FIREBASE_PROJECT_ID,
            FIREBASE_DATABASE_ID: '(default)',
            GOOGLE_APPLICATION_CREDENTIALS: prodSaPath
          } as NodeJS.ProcessEnv),
        /production project/
      );

      // Production Firestore database ID blocked even under different project
      assert.throws(
        () =>
          assertStagingFirebaseSafe({
            FIREBASE_PROJECT_ID: 'churnveda-staging-test',
            FIREBASE_DATABASE_ID: PROD_FIREBASE_DATABASE_ID,
            STAGING_ALLOW_ADC: 'true'
          } as NodeJS.ProcessEnv),
        /Production Firestore database ID/
      );

      // Service account belonging to prod project blocked even when FIREBASE_PROJECT_ID looks staging
      assert.throws(
        () =>
          assertStagingFirebaseSafe({
            FIREBASE_PROJECT_ID: 'churnveda-staging-test',
            FIREBASE_DATABASE_ID: '(default)',
            GOOGLE_APPLICATION_CREDENTIALS: prodSaPath
          } as NodeJS.ProcessEnv),
        /belongs to production Firebase project/
      );

      // Valid isolated staging project + SA passes
      const { env } = createValidStagingEnv(tmpDir);
      assert.doesNotThrow(() => assertStagingFirebaseSafe(env));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Gate 5: Staging requires separate, strong, non-reused encryption/session/JWT/cron secrets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-sec-'));
    try {
      const { env } = createValidStagingEnv(tmpDir);
      assert.doesNotThrow(() => assertStagingSecretsSafe(env));

      // Reusing SESSION_SECRET as INTEGRATION_ENCRYPTION_KEY fails
      assert.throws(
        () =>
          assertStagingSecretsSafe({
            ...env,
            INTEGRATION_ENCRYPTION_KEY: env.SESSION_SECRET
          }),
        /must be distinct/
      );

      // Prod secret hash match fails
      const prodHash = crypto.createHash('sha256').update(env.CRON_SECRET!, 'utf8').digest('hex');
      assert.throws(
        () =>
          assertStagingSecretsSafe({
            ...env,
            PROD_SECRET_SHA256S: prodHash
          }),
        /known production secret hash/
      );

      // integrationCrypto and storageService must NOT fall back to SESSION_SECRET in staging
      const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
      const cryptoCheck = spawnSync(
        tsxBin,
        [
          '-e',
          `import assert from 'node:assert/strict';
           import { encryptIntegrationCredentials } from './server/integrationCrypto.ts';
           assert.throws(() => encryptIntegrationCredentials({ a: 1 }), /Staging Isolation/);
           console.log('CRYPTO_NO_FALLBACK_OK');`
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            CHURNVEDA_ENV: 'staging',
            INTEGRATION_ENCRYPTION_KEY: '',
            SESSION_SECRET: 'should_never_be_used_as_encryption_key_in_staging_0123456'
          },
          encoding: 'utf8'
        }
      );
      assert.equal(cryptoCheck.status, 0, cryptoCheck.stderr);
      assert.ok(cryptoCheck.stdout.includes('CRYPTO_NO_FALLBACK_OK'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Gate 6: Staging locks Resend & WhatsApp messaging to sandbox and explicit test allowlists', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-msg-'));
    try {
      const { env } = createValidStagingEnv(tmpDir);
      assert.doesNotThrow(() => assertStagingMessagingSafe(env));

      // Non-@resend.dev sender rejected in staging
      assert.throws(
        () =>
          assertStagingMessagingSafe({
            ...env,
            RESEND_FROM_EMAIL: 'founders@churnveda.com'
          }),
        /@resend\.dev/
      );

      // Outbound email to real customer blocked fail-closed
      const blockedEmail = checkStagingEmailRecipientAllowed('ceo@real-customer.com', env);
      assert.equal(blockedEmail.allowed, false);
      assert.equal(checkStagingEmailRecipientAllowed('delivered@resend.dev', env).allowed, true);
      assert.equal(checkStagingEmailRecipientAllowed('qa-team@churnveda-test.example', env).allowed, true);

      // Outbound WhatsApp to non-allowlisted phone blocked fail-closed
      assert.equal(checkStagingWhatsappRecipientAllowed('+14155559999', env).allowed, false);
      assert.equal(checkStagingWhatsappRecipientAllowed('+15550001234', env).allowed, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Gate 7: Staging enforces single web instance (WEB_CONCURRENCY=1 & render.staging.yaml numInstances: 1)', () => {
    assert.doesNotThrow(() => assertStagingSingleInstanceSafe({ WEB_CONCURRENCY: '1' } as NodeJS.ProcessEnv));
    assert.throws(
      () => assertStagingSingleInstanceSafe({ WEB_CONCURRENCY: '2' } as NodeJS.ProcessEnv),
      /in-memory/
    );
    assert.throws(
      () => assertStagingSingleInstanceSafe({ RENDER_INSTANCE_COUNT: '3' } as NodeJS.ProcessEnv),
      /in-memory/
    );
    assert.throws(
      () => assertStagingSingleInstanceSafe({ CLUSTER_MODE: 'true' } as NodeJS.ProcessEnv),
      /in-memory/
    );

    const renderYaml = fs.readFileSync(path.resolve(process.cwd(), 'render.staging.yaml'), 'utf8');
    assert.match(renderYaml, /numInstances:\s*1\b/);
    assert.match(renderYaml, /CHURNVEDA_ENV[\s\S]*value:\s*staging/);
    assert.match(renderYaml, /DISABLE_SQLITE_AUTO_MIGRATION[\s\S]*value:\s*"?true"?/);
  });

  test('Gate 8: Staging boot, migration, and verification scripts fail closed when targeting production or misconfigured', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-iso-boot-'));
    try {
      const { env } = createValidStagingEnv(tmpDir);
      const report = validateStagingIsolationOrThrow(env, { checkDotEnv: false });
      assert.equal(report.stagingActive, true);
      assert.equal(report.sqliteAutoMigrationDisabled, true);
      assert.equal(report.databaseTarget?.database, 'churnveda_staging');

      // Production URL blocked by staging URL guard
      assert.throws(() => assertStagingAppUrlSafe('https://churnveda.com'), /production URL/);
      assert.doesNotThrow(() => assertStagingAppUrlSafe('https://staging.churnveda.com'));

      // Booting server.ts with CHURNVEDA_ENV=staging + rzp_live_* MUST exit non-zero before binding port
      const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
      const bootFail = spawnSync(tsxBin, ['server.ts'], {
        cwd: process.cwd(),
        env: {
          ...env,
          PORT: '0',
          RAZORPAY_KEY_ID: 'rzp_live_blocked_on_boot'
        },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.notEqual(bootFail.status, 0, 'Expected staging server boot with rzp_live_* to exit non-zero');
      assert.match(`${bootFail.stderr}\n${bootFail.stdout}`, /Staging Isolation|rzp_live_\*/);

      // Running server/migrate.ts in staging with prod-named DB URL MUST exit non-zero before connecting
      const migrateFail = spawnSync(tsxBin, ['server/migrate.ts'], {
        cwd: process.cwd(),
        env: {
          ...env,
          STAGING_DATABASE_URL: 'postgresql://u:p@db.prod.example.com/churnveda_prod',
          DATABASE_URL: 'postgresql://u:p@db.prod.example.com/churnveda_prod',
          DATABASE_URL_UNPOOLED: 'postgresql://u:p@db.prod.example.com/churnveda_prod'
        },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.notEqual(migrateFail.status, 0, 'Expected staging migrate.ts with prod DB URL to fail closed');
      assert.match(`${migrateFail.stderr}\n${migrateFail.stdout}`, /Staging Isolation|production naming/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
