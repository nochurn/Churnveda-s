import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import firebaseAppletConfig from '../firebase-applet-config.json';
import {
  resolveFrontendFirebaseSettings,
  validateViteFirebaseBuildEnv,
} from '../src/lib/firebaseConfigResolver.ts';
import {
  PROD_FIREBASE_PROJECT_ID,
  PROD_FIREBASE_DATABASE_ID,
  assertStagingFirebaseSafe,
} from '../server/stagingGuard.ts';
import { resolveBackendFirebaseConfig } from '../server/firebaseBackend.ts';

const STAGING_TEST_PROJECT_ID = 'churnveda-staging-test-991';
const STAGING_TEST_AUTH_DOMAIN = 'churnveda-staging-test-991.firebaseapp.com';
const STAGING_TEST_API_KEY = 'AIzaSyStagingTestIsolatedKey991';
const STAGING_TEST_APP_ID = '1:991000111222:web:stagingisolated991';
const STAGING_TEST_STORAGE_BUCKET = 'churnveda-staging-test-991.firebasestorage.app';
const STAGING_TEST_SENDER_ID = '991000111222';
const STAGING_SA_EMAIL_SENTINEL = 'firebase-adminsdk-staging@churnveda-staging-test-991.iam.gserviceaccount.com';
const STAGING_SA_KEY_SENTINEL = 'STAGING_SA_PRIVATE_KEY_SENTINEL_DO_NOT_LEAK';

function makeStagingFrontendEnv(overrides: Record<string, string | undefined> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    VITE_CHURNVEDA_ENV: 'staging',
    VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
    VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
    VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
    VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
    VITE_FIREBASE_DATABASE_ID: '(default)',
  };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base;
}

function createTempServiceAccount(tmpDir: string, projectId = STAGING_TEST_PROJECT_ID): string {
  const saPath = path.join(tmpDir, 'staging-sa.json');
  fs.writeFileSync(
    saPath,
    JSON.stringify({
      type: 'service_account',
      project_id: projectId,
      private_key_id: 'staging-key-id-991',
      private_key: `-----BEGIN PRIVATE KEY-----\n${STAGING_SA_KEY_SENTINEL}\n-----END PRIVATE KEY-----\n`,
      client_email: STAGING_SA_EMAIL_SENTINEL,
    }),
    'utf8'
  );
  return saPath;
}

function readBuiltJsBundleText(outDir: string): string {
  const assetsDir = path.join(outDir, 'assets');
  assert.ok(fs.existsSync(assetsDir), `Expected Vite assets directory at ${assetsDir}`);
  const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  assert.ok(jsFiles.length > 0, `Expected built JS bundles in ${assetsDir}`);
  return jsFiles.map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf8')).join('\n');
}

function runViteBuildToTempDir(outDir: string, extraEnv: NodeJS.ProcessEnv) {
  const viteBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'vite');
  return spawnSync(viteBin, ['build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 60000,
  });
}

describe('Churnveda Staging/Production Firebase Configuration Isolation', () => {
  test('1. Production firebase-applet-config.json and prod resolvers remain unchanged', () => {
    assert.equal(firebaseAppletConfig.projectId, 'gen-lang-client-0513246541');
    assert.equal(
      firebaseAppletConfig.firestoreDatabaseId,
      'ai-studio-churnshieldai-80c47efb-51f2-4a76-899e-e67e91452755'
    );
    assert.equal(firebaseAppletConfig.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');

    const frontendProd = resolveFrontendFirebaseSettings(firebaseAppletConfig, {});
    assert.equal(frontendProd.isStaging, false);
    assert.equal(frontendProd.firebaseConfig.projectId, 'gen-lang-client-0513246541');
    assert.equal(frontendProd.firebaseConfig.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');
    assert.equal(
      frontendProd.databaseId,
      'ai-studio-churnshieldai-80c47efb-51f2-4a76-899e-e67e91452755'
    );

    const backendProd = resolveBackendFirebaseConfig({ NODE_ENV: 'production' } as NodeJS.ProcessEnv);
    assert.equal(backendProd.isStaging, false);
    assert.equal(backendProd.projectId, 'gen-lang-client-0513246541');
    assert.equal(
      backendProd.databaseId,
      'ai-studio-churnshieldai-80c47efb-51f2-4a76-899e-e67e91452755'
    );
    assert.equal(backendProd.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');
  });

  test('2. Production builds & resolvers never consume staging VITE_FIREBASE_* or FIREBASE_* credentials', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-prod-build-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);

      // Even if staging VITE_FIREBASE_* vars are present in env, non-staging resolver ignores them
      const resolvedProdFrontend = resolveFrontendFirebaseSettings(firebaseAppletConfig, {
        VITE_CHURNVEDA_ENV: 'production',
        VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
        VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
        VITE_FIREBASE_DATABASE_ID: '(default)',
      });
      assert.equal(resolvedProdFrontend.isStaging, false);
      assert.equal(resolvedProdFrontend.firebaseConfig.projectId, PROD_FIREBASE_PROJECT_ID);
      assert.equal(resolvedProdFrontend.firebaseConfig.apiKey, firebaseAppletConfig.apiKey);
      assert.equal(resolvedProdFrontend.databaseId, PROD_FIREBASE_DATABASE_ID);

      // Even if staging FIREBASE_* vars are present in env, non-staging backend resolver ignores them
      const resolvedProdBackend = resolveBackendFirebaseConfig({
        NODE_ENV: 'production',
        CHURNVEDA_ENV: 'production',
        FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        FIREBASE_DATABASE_ID: '(default)',
        FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
      } as NodeJS.ProcessEnv);
      assert.equal(resolvedProdBackend.isStaging, false);
      assert.equal(resolvedProdBackend.projectId, PROD_FIREBASE_PROJECT_ID);
      assert.equal(resolvedProdBackend.databaseId, PROD_FIREBASE_DATABASE_ID);
      assert.equal(resolvedProdBackend.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');

      // Production target MUST fail closed if VITE_CHURNVEDA_ENV=staging is accidentally enabled
      assert.throws(
        () =>
          validateViteFirebaseBuildEnv(firebaseAppletConfig, {
            ...makeStagingFrontendEnv(),
            CHURNVEDA_ENV: 'production',
          }),
        /Production build aborted/
      );
      assert.throws(
        () =>
          validateViteFirebaseBuildEnv(firebaseAppletConfig, {
            ...makeStagingFrontendEnv(),
            APP_URL: 'https://churnveda.com',
          }),
        /Production build aborted/
      );

      // Real Vite production build with staging VITE_FIREBASE_* & Admin SA vars present in process.env
      // MUST emit production firebase-applet-config.json credentials and zero staging credentials.
      const outDir = path.join(tmpDir, 'dist-prod');
      const buildRes = runViteBuildToTempDir(outDir, {
        CHURNVEDA_ENV: 'production',
        VITE_CHURNVEDA_ENV: '',
        VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
        VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
        VITE_FIREBASE_DATABASE_ID: '(default)',
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
        FIREBASE_SERVICE_ACCOUNT_JSON: STAGING_SA_KEY_SENTINEL,
      });
      assert.equal(buildRes.status, 0, `Prod vite build failed: ${buildRes.stderr}\n${buildRes.stdout}`);

      const bundleText = readBuiltJsBundleText(outDir);
      assert.ok(bundleText.includes(PROD_FIREBASE_PROJECT_ID), 'Expected production projectId in prod bundle');
      assert.ok(
        bundleText.includes(PROD_FIREBASE_DATABASE_ID),
        'Expected production firestoreDatabaseId in prod bundle'
      );
      assert.equal(
        bundleText.includes(STAGING_TEST_PROJECT_ID),
        false,
        'Staging projectId leaked into production bundle'
      );
      assert.equal(
        bundleText.includes(STAGING_TEST_API_KEY),
        false,
        'Staging apiKey leaked into production bundle'
      );
      assert.equal(
        bundleText.includes(STAGING_TEST_APP_ID),
        false,
        'Staging appId leaked into production bundle'
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('3. Staging builds & backend strictly use staging credentials and never fall back to production', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-staging-build-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);

      // Staging frontend rejects production projectId / authDomain / apiKey / appId
      assert.throws(
        () =>
          resolveFrontendFirebaseSettings(
            firebaseAppletConfig,
            makeStagingFrontendEnv({ VITE_FIREBASE_PROJECT_ID: PROD_FIREBASE_PROJECT_ID })
          ),
        /must not match production Firebase project/
      );
      assert.throws(
        () =>
          resolveFrontendFirebaseSettings(
            firebaseAppletConfig,
            makeStagingFrontendEnv({ VITE_FIREBASE_AUTH_DOMAIN: firebaseAppletConfig.authDomain })
          ),
        /must not match production Firebase authDomain/
      );
      assert.throws(
        () =>
          resolveFrontendFirebaseSettings(
            firebaseAppletConfig,
            makeStagingFrontendEnv({ VITE_FIREBASE_API_KEY: firebaseAppletConfig.apiKey })
          ),
        /must not match production/
      );

      // Real Vite staging build bakes staging config and excludes production projectId & DB ID
      const outDir = path.join(tmpDir, 'dist-staging');
      const buildRes = runViteBuildToTempDir(outDir, {
        CHURNVEDA_ENV: 'staging',
        VITE_CHURNVEDA_ENV: 'staging',
        VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
        VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
        VITE_FIREBASE_DATABASE_ID: '(default)',
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
        FIREBASE_SERVICE_ACCOUNT_JSON: STAGING_SA_KEY_SENTINEL,
      });
      assert.equal(buildRes.status, 0, `Staging vite build failed: ${buildRes.stderr}\n${buildRes.stdout}`);

      const bundleText = readBuiltJsBundleText(outDir);
      assert.ok(bundleText.includes(STAGING_TEST_PROJECT_ID), 'Expected staging projectId in staging bundle');
      assert.ok(bundleText.includes(STAGING_TEST_AUTH_DOMAIN), 'Expected staging authDomain in staging bundle');
      assert.ok(bundleText.includes(STAGING_TEST_API_KEY), 'Expected staging apiKey in staging bundle');
      assert.ok(bundleText.includes(STAGING_TEST_APP_ID), 'Expected staging appId in staging bundle');
      assert.equal(
        bundleText.includes(PROD_FIREBASE_PROJECT_ID),
        false,
        'Production projectId must NOT appear in staging bundle'
      );
      assert.equal(
        bundleText.includes(PROD_FIREBASE_DATABASE_ID),
        false,
        'Production Firestore database ID must NOT appear in staging bundle'
      );

      // Backend staging config selects staging projectId, databaseId, and authDomain
      const resolvedBackend = resolveBackendFirebaseConfig({
        CHURNVEDA_ENV: 'staging',
        FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        FIREBASE_DATABASE_ID: '(default)',
        FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
      } as NodeJS.ProcessEnv);
      assert.equal(resolvedBackend.isStaging, true);
      assert.equal(resolvedBackend.projectId, STAGING_TEST_PROJECT_ID);
      assert.equal(resolvedBackend.databaseId, '(default)');
      assert.equal(resolvedBackend.authDomain, STAGING_TEST_AUTH_DOMAIN);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('4. Staging cannot target production Firestore database ID on frontend or backend', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-dbid-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);

      assert.throws(
        () =>
          resolveFrontendFirebaseSettings(
            firebaseAppletConfig,
            makeStagingFrontendEnv({ VITE_FIREBASE_DATABASE_ID: PROD_FIREBASE_DATABASE_ID })
          ),
        /must not target production Firestore database/
      );

      assert.throws(
        () =>
          assertStagingFirebaseSafe({
            CHURNVEDA_ENV: 'staging',
            FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
            FIREBASE_DATABASE_ID: PROD_FIREBASE_DATABASE_ID,
            GOOGLE_APPLICATION_CREDENTIALS: saPath,
          } as NodeJS.ProcessEnv),
        /Production Firestore database ID is forbidden/
      );

      assert.throws(
        () =>
          assertStagingFirebaseSafe({
            CHURNVEDA_ENV: 'staging',
            FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
            FIREBASE_DATABASE_ID: '(default)',
            VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
            VITE_FIREBASE_DATABASE_ID: PROD_FIREBASE_DATABASE_ID,
            GOOGLE_APPLICATION_CREDENTIALS: saPath,
          } as NodeJS.ProcessEnv),
        /Production Firestore database ID is forbidden/
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('5. Staging uses (default) Firestore database and staging authDomain in frontend and backend', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-defaultdb-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);

      const frontendStaging = resolveFrontendFirebaseSettings(
        firebaseAppletConfig,
        makeStagingFrontendEnv({ VITE_FIREBASE_DATABASE_ID: '(default)' })
      );
      assert.equal(frontendStaging.isStaging, true);
      // undefined tells firebase/firestore getFirestore(app) to target the (default) database
      assert.equal(frontendStaging.databaseId, undefined);
      assert.equal(frontendStaging.firebaseConfig.authDomain, STAGING_TEST_AUTH_DOMAIN);

      const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
      const script = `
        import assert from 'node:assert/strict';
        import { adminDb, firebaseBackend, getFirebaseAdminApp } from './server/firebaseBackend.ts';
        const checklist = firebaseBackend.getConnectionChecklist(null);
        assert.equal(checklist.projectId, '${STAGING_TEST_PROJECT_ID}');
        assert.equal(checklist.databaseId, '(default)');
        assert.equal(checklist.authDomain, '${STAGING_TEST_AUTH_DOMAIN}');
        assert.equal(getFirebaseAdminApp().options.projectId, '${STAGING_TEST_PROJECT_ID}');
        assert.equal(adminDb.databaseId, '(default)');
        console.log('BACKEND_STAGING_DEFAULT_DB_OK');
      `;
      const res = spawnSync(tsxBin, ['-e', script], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          CHURNVEDA_ENV: 'staging',
          FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
          FIREBASE_DATABASE_ID: '(default)',
          FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
          GOOGLE_APPLICATION_CREDENTIALS: saPath,
        },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, `Backend staging check failed: ${res.stderr}\n${res.stdout}`);
      assert.ok(res.stdout.includes('BACKEND_STAGING_DEFAULT_DB_OK'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('6. Missing staging credentials cause clear startup and build failures', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-missing-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);

      // Missing VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_DATABASE_ID in staging Vite build fails closed
      const missingFrontendRes = runViteBuildToTempDir(path.join(tmpDir, 'dist-fail-1'), {
        CHURNVEDA_ENV: 'staging',
        VITE_CHURNVEDA_ENV: 'staging',
        VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: '',
        VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
        VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
        VITE_FIREBASE_DATABASE_ID: '',
      });
      assert.notEqual(missingFrontendRes.status, 0, 'Staging Vite build with missing Firebase vars must fail');
      assert.match(
        `${missingFrontendRes.stderr}\n${missingFrontendRes.stdout}`,
        /Staging Firebase Guard|VITE_FIREBASE_PROJECT_ID/
      );

      // CHURNVEDA_ENV=staging without VITE_CHURNVEDA_ENV=staging fails closed
      const missingViteModeRes = runViteBuildToTempDir(path.join(tmpDir, 'dist-fail-2'), {
        CHURNVEDA_ENV: 'staging',
        VITE_CHURNVEDA_ENV: '',
      });
      assert.notEqual(missingViteModeRes.status, 0, 'Staging Vite build without VITE_CHURNVEDA_ENV=staging must fail');
      assert.match(
        `${missingViteModeRes.stderr}\n${missingViteModeRes.stdout}`,
        /Staging build aborted|VITE_CHURNVEDA_ENV=staging/
      );

      // Backend module startup fails closed if FIREBASE_PROJECT_ID, FIREBASE_DATABASE_ID, or SA is missing
      const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
      const failureCases: Array<{ label: string; envOverrides: NodeJS.ProcessEnv; pattern: RegExp }> = [
        {
          label: 'missing FIREBASE_PROJECT_ID',
          envOverrides: {
            FIREBASE_PROJECT_ID: '',
            FIREBASE_DATABASE_ID: '(default)',
            GOOGLE_APPLICATION_CREDENTIALS: saPath,
          },
          pattern: /FIREBASE_PROJECT_ID/,
        },
        {
          label: 'missing FIREBASE_DATABASE_ID',
          envOverrides: {
            FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
            FIREBASE_DATABASE_ID: '',
            FIRESTORE_DATABASE_ID: '',
            GOOGLE_APPLICATION_CREDENTIALS: saPath,
          },
          pattern: /FIREBASE_DATABASE_ID/,
        },
        {
          label: 'missing GOOGLE_APPLICATION_CREDENTIALS',
          envOverrides: {
            FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
            FIREBASE_DATABASE_ID: '(default)',
            GOOGLE_APPLICATION_CREDENTIALS: '',
            STAGING_ALLOW_ADC: '',
          },
          pattern: /GOOGLE_APPLICATION_CREDENTIALS/,
        },
      ];

      for (const tc of failureCases) {
        const res = spawnSync(tsxBin, ['-e', "import './server/firebaseBackend.ts';"], {
          cwd: process.cwd(),
          env: {
            ...process.env,
            CHURNVEDA_ENV: 'staging',
            ...tc.envOverrides,
          },
          encoding: 'utf8',
        });
        assert.notEqual(res.status, 0, `Expected failure for ${tc.label}`);
        assert.match(`${res.stderr}\n${res.stdout}`, tc.pattern);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('7. Firebase Admin SDK credentials and server-only secrets never enter frontend bundles', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-fb-admin-leak-'));
    try {
      const saPath = createTempServiceAccount(tmpDir);
      const outProd = path.join(tmpDir, 'dist-prod');
      const outStaging = path.join(tmpDir, 'dist-staging');

      const prodRes = runViteBuildToTempDir(outProd, {
        CHURNVEDA_ENV: 'production',
        VITE_CHURNVEDA_ENV: '',
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
        FIREBASE_SERVICE_ACCOUNT_JSON: STAGING_SA_KEY_SENTINEL,
      });
      assert.equal(prodRes.status, 0, prodRes.stderr);

      const stagingRes = runViteBuildToTempDir(outStaging, {
        CHURNVEDA_ENV: 'staging',
        VITE_CHURNVEDA_ENV: 'staging',
        VITE_FIREBASE_API_KEY: STAGING_TEST_API_KEY,
        VITE_FIREBASE_AUTH_DOMAIN: STAGING_TEST_AUTH_DOMAIN,
        VITE_FIREBASE_PROJECT_ID: STAGING_TEST_PROJECT_ID,
        VITE_FIREBASE_STORAGE_BUCKET: STAGING_TEST_STORAGE_BUCKET,
        VITE_FIREBASE_MESSAGING_SENDER_ID: STAGING_TEST_SENDER_ID,
        VITE_FIREBASE_APP_ID: STAGING_TEST_APP_ID,
        VITE_FIREBASE_DATABASE_ID: '(default)',
        GOOGLE_APPLICATION_CREDENTIALS: saPath,
        FIREBASE_SERVICE_ACCOUNT_JSON: STAGING_SA_KEY_SENTINEL,
      });
      assert.equal(stagingRes.status, 0, stagingRes.stderr);

      for (const dir of [outProd, outStaging]) {
        const bundleText = readBuiltJsBundleText(dir);
        for (const forbidden of [
          'GOOGLE_APPLICATION_CREDENTIALS',
          'FIREBASE_SERVICE_ACCOUNT_JSON',
          STAGING_SA_KEY_SENTINEL,
          STAGING_SA_EMAIL_SENTINEL,
          'firebase-admin',
          saPath,
        ]) {
          assert.equal(
            bundleText.includes(forbidden),
            false,
            `Forbidden server credential marker "${forbidden}" found in frontend bundle (${dir})`
          );
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('8. Production Google Authentication and Firebase backend checklist remain functional', () => {
    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    const script = `
      import assert from 'node:assert/strict';
      import { auth, db, googleProvider, signInWithPopup, fbSignOut } from './src/lib/firebaseClient.ts';
      import { firebaseBackend, adminDb } from './server/firebaseBackend.ts';

      assert.equal(auth.app.options.projectId, '${PROD_FIREBASE_PROJECT_ID}');
      assert.equal(auth.app.options.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');
      assert.equal(googleProvider.providerId, 'google.com');
      assert.equal(typeof signInWithPopup, 'function');
      assert.equal(typeof fbSignOut, 'function');
      assert.ok(db, 'Expected Firestore client instance');

      const checklist = firebaseBackend.getConnectionChecklist(null);
      assert.equal(checklist.projectId, '${PROD_FIREBASE_PROJECT_ID}');
      assert.equal(checklist.databaseId, '${PROD_FIREBASE_DATABASE_ID}');
      assert.equal(checklist.authDomain, 'gen-lang-client-0513246541.firebaseapp.com');
      assert.equal(adminDb.databaseId, '${PROD_FIREBASE_DATABASE_ID}');
      console.log('PROD_GOOGLE_AUTH_AND_BACKEND_OK');
    `;
    const res = spawnSync(tsxBin, ['-e', script], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        CHURNVEDA_ENV: 'production',
        VITE_CHURNVEDA_ENV: '',
      },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `Production Google Auth check failed: ${res.stderr}\n${res.stdout}`);
    assert.ok(res.stdout.includes('PROD_GOOGLE_AUTH_AND_BACKEND_OK'));
  });
});
