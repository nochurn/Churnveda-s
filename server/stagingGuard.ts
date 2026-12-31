import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

export const PROD_FIREBASE_PROJECT_ID = 'gen-lang-client-0513246541';
export const PROD_FIREBASE_DATABASE_ID = 'ai-studio-churnshieldai-80c47efb-51f2-4a76-899e-e67e91452755';

export const KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS = new Set<string>([
  // New Standard Starter & Growth Plan IDs ($99/$999, $199/$1,999)
  'plan_UFmakKENI4vfZp', // Starter Monthly Standard (₹9,409/mo)
  'plan_UFmakKENl4vfZp', // Starter Monthly Standard (I/l guard)
  'plan_UFmcBE1fYtVKYv', // Starter Annual Standard (₹94,945/yr)
  'plan_UFmVSukXiwejl6', // Growth Monthly Standard (₹18,913/mo)
  'plan_UFmVSukXiwejI6', // Growth Monthly Standard (l/I guard)
  'plan_UFmXRxnQQ8URos', // Growth Annual Standard (₹1,89,985/yr)
  // Legacy Starter & Growth Plan IDs ($29/$290, $79/$790)
  'plan_U1vm4YhuBfkHU6', // Legacy Starter Monthly Standard
  'plan_U1vpfqbMX7PrvO', // Legacy Starter Annual Standard
  'plan_U1vtzGKxsZRAT2', // Legacy Growth Monthly Standard
  'plan_U1vvXZFmhM3XK2', // Legacy Growth Annual Standard
  // Enterprise Plan IDs ($349/$3,490)
  'plan_U1vwty43aSFOmP', // Enterprise Monthly
  'plan_U1w0VddfSIKKQG', // Enterprise Annual
]);

const PRODUCTION_APP_HOSTS = new Set<string>([
  'churnveda-s-2.onrender.com',
  'churnveda.com',
  'www.churnveda.com',
  'app.churnveda.com',
  'api.churnveda.com',
]);

const RAZORPAY_PLAN_ENV_KEYS = [
  'RAZORPAY_STARTER_MONTHLY_PLAN_ID',
  'RAZORPAY_PLAN_STARTER_MONTHLY',
  'RAZORPAY_STARTER_ANNUAL_PLAN_ID',
  'RAZORPAY_PLAN_STARTER_YEARLY',
  'RAZORPAY_PLAN_STARTER_ANNUAL',
  'RAZORPAY_GROWTH_MONTHLY_PLAN_ID',
  'RAZORPAY_PLAN_GROWTH_MONTHLY',
  'RAZORPAY_GROWTH_ANNUAL_PLAN_ID',
  'RAZORPAY_PLAN_GROWTH_YEARLY',
  'RAZORPAY_PLAN_GROWTH_ANNUAL',
  'RAZORPAY_ENTERPRISE_MONTHLY_PLAN_ID',
  'RAZORPAY_PLAN_ENTERPRISE_MONTHLY',
  'RAZORPAY_PLAN_PRO_MONTHLY',
  'RAZORPAY_ENTERPRISE_ANNUAL_PLAN_ID',
  'RAZORPAY_PLAN_ENTERPRISE_YEARLY',
  'RAZORPAY_PLAN_PRO_ANNUAL',
  'RAZORPAY_FOUNDING_STARTER_MONTHLY_PLAN_ID',
  'RAZORPAY_PLAN_FOUNDING_STARTER_MONTHLY',
  'RAZORPAY_FOUNDING_STARTER_ANNUAL_PLAN_ID',
  'RAZORPAY_PLAN_FOUNDING_STARTER_ANNUAL',
  'RAZORPAY_FOUNDING_GROWTH_MONTHLY_PLAN_ID',
  'RAZORPAY_PLAN_FOUNDING_GROWTH_MONTHLY',
  'RAZORPAY_FOUNDING_GROWTH_ANNUAL_PLAN_ID',
  'RAZORPAY_PLAN_FOUNDING_GROWTH_ANNUAL',
];

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeEmailAddress(raw: string): string {
  const s = String(raw || '').trim();
  const bracketMatch = s.match(/<([^>]+)>/);
  return (bracketMatch ? bracketMatch[1] : s).trim().toLowerCase();
}

function isPlaceholderSecret(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (!lower) return true;
  if (lower.includes('replace_with') || lower.includes('replace_me') || lower.includes('changeme')) return true;
  if (lower === 'secret' || lower === 'test' || lower === 'default' || lower === 'placeholder') return true;
  return /^(x+|0+|1+|a+|test_secret.*)$/i.test(lower);
}

function readDotEnvDbFingerprints(cwd = process.cwd()): Set<string> {
  const fingerprints = new Set<string>();
  for (const filename of ['.env', '.env.local']) {
    const filePath = path.resolve(cwd, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = dotenv.parse(fs.readFileSync(filePath, 'utf8'));
      for (const k of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL']) {
        const val = (parsed[k] || '').trim();
        if (val) fingerprints.add(sha256(val));
      }
    } catch {
      // ignore unreadable .env
    }
  }
  return fingerprints;
}

export function isStagingRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  const churnvedaEnv = (env.CHURNVEDA_ENV || '').trim().toLowerCase();
  const appEnv = (env.APP_ENV || '').trim().toLowerCase();
  const renderServiceName = (env.RENDER_SERVICE_NAME || '').trim().toLowerCase();
  return (
    churnvedaEnv === 'staging' ||
    appEnv === 'staging' ||
    renderServiceName.includes('staging')
  );
}

export function isSqliteAutoMigrationDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    isStagingRuntime(env) ||
    (env.DISABLE_SQLITE_AUTO_MIGRATION || '').trim().toLowerCase() === 'true'
  );
}

export function resolveEffectiveDatabaseUrl(env: NodeJS.ProcessEnv = process.env, preferUnpooled = false): string {
  if (isStagingRuntime(env)) {
    if (preferUnpooled) {
      return (
        env.STAGING_DATABASE_URL_UNPOOLED ||
        env.STAGING_DATABASE_URL ||
        env.DATABASE_URL_UNPOOLED ||
        env.DATABASE_URL ||
        env.POSTGRES_URL ||
        ''
      ).trim();
    }
    return (
      env.STAGING_DATABASE_URL ||
      env.DATABASE_URL ||
      env.POSTGRES_URL ||
      ''
    ).trim();
  }
  if (preferUnpooled) {
    return (env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || env.POSTGRES_URL || '').trim();
  }
  return (env.DATABASE_URL || env.POSTGRES_URL || '').trim();
}

export function assertStagingDatabaseSafe(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  options?: { checkDotEnv?: boolean; cwd?: string }
): { host: string; database: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    throw new Error(
      '[Staging Isolation] Missing staging PostgreSQL connection string (STAGING_DATABASE_URL / DATABASE_URL). SQLite fallback is forbidden in staging.'
    );
  }
  if (!trimmed.startsWith('postgresql://') && !trimmed.startsWith('postgres://')) {
    throw new Error(
      '[Staging Isolation] Invalid database URL scheme in staging. Expected postgresql:// or postgres://.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('[Staging Isolation] Failed to parse staging PostgreSQL connection URL.');
  }

  const host = (parsed.hostname || '').trim().toLowerCase();
  const dbName = parsed.pathname.replace(/^\/+/, '').trim().toLowerCase();
  if (!host || !dbName) {
    throw new Error('[Staging Isolation] Staging PostgreSQL URL must include both hostname and database name.');
  }

  const allowLocal = (env.STAGING_ALLOW_LOCAL_DB || '').trim().toLowerCase() === 'true';
  if (!allowLocal && (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.railway.internal'))) {
    throw new Error(
      `[Staging Isolation] Local/internal PostgreSQL host "${host}" is blocked in staging unless STAGING_ALLOW_LOCAL_DB=true.`
    );
  }

  const prodDbUrl = (env.PROD_DATABASE_URL || env.PROD_DB_URL || '').trim();
  if (prodDbUrl) {
    if (sha256(prodDbUrl) === sha256(trimmed)) {
      throw new Error('[Staging Isolation] Staging database URL matches PROD_DATABASE_URL. Refusing to connect.');
    }
    try {
      const prodParsed = new URL(prodDbUrl);
      const prodHost = (prodParsed.hostname || '').trim().toLowerCase();
      const prodName = prodParsed.pathname.replace(/^\/+/, '').trim().toLowerCase();
      if (prodHost === host && prodName === dbName) {
        throw new Error(
          `[Staging Isolation] Staging database target (${host}/${dbName}) matches production PostgreSQL host and database.`
        );
      }
    } catch {
      // ignore unparseable optional PROD_DATABASE_URL
    }
  }

  const disallowedHosts = [
    env.PROD_DB_HOST || '',
    ...(env.DISALLOWED_PROD_DB_HOSTS || '').split(',')
  ]
    .map(h => h.trim().toLowerCase())
    .filter(Boolean);

  if (disallowedHosts.includes(host)) {
    throw new Error(`[Staging Isolation] PostgreSQL host "${host}" is explicitly listed as a production database host.`);
  }

  const looksExplicitlyStagingOrTest = /(staging|stage|sandbox|test|dev)/i.test(`${host}/${dbName}`);
  const looksLikeProdName =
    /(^|[-_.])(prod|production|live)([-_.]|$)/i.test(host) ||
    /(^|[-_.])(prod|production|live)([-_.]|$)/i.test(dbName);

  if (looksLikeProdName && !looksExplicitlyStagingOrTest) {
    throw new Error(
      `[Staging Isolation] Refusing PostgreSQL target (${host}/${dbName}) because hostname/database name matches production naming.`
    );
  }

  if (options?.checkDotEnv !== false && (env.STAGING_ALLOW_DOTENV_DB || '').trim().toLowerCase() !== 'true') {
    const explicitStagingUrl = (env.STAGING_DATABASE_URL || env.STAGING_DATABASE_URL_UNPOOLED || '').trim();
    if (!explicitStagingUrl || sha256(explicitStagingUrl) !== sha256(trimmed)) {
      const dotEnvFingerprints = readDotEnvDbFingerprints(options?.cwd);
      if (dotEnvFingerprints.has(sha256(trimmed))) {
        throw new Error(
          '[Staging Isolation] Refusing DATABASE_URL inherited from local .env/.env.local in staging. Set STAGING_DATABASE_URL or an explicit staging DATABASE_URL.'
        );
      }
    }
  }

  return { host, database: dbName };
}

export function assertStagingRazorpaySafe(env: NodeJS.ProcessEnv = process.env): void {
  const keyId = (env.RAZORPAY_KEY_ID || '').trim();
  const viteKeyId = (env.VITE_RAZORPAY_KEY_ID || '').trim();

  if (keyId.startsWith('rzp_live_') || viteKeyId.startsWith('rzp_live_')) {
    throw new Error('[Staging Isolation] Live Razorpay key (rzp_live_*) is forbidden in staging. Use rzp_test_* credentials only.');
  }

  if (keyId && !keyId.startsWith('rzp_test_')) {
    throw new Error('[Staging Isolation] RAZORPAY_KEY_ID in staging must be a Razorpay test key starting with rzp_test_.');
  }
  if (viteKeyId && !viteKeyId.startsWith('rzp_test_')) {
    throw new Error('[Staging Isolation] VITE_RAZORPAY_KEY_ID in staging must be a Razorpay test key starting with rzp_test_.');
  }
  if (keyId && viteKeyId && keyId !== viteKeyId) {
    throw new Error('[Staging Isolation] RAZORPAY_KEY_ID and VITE_RAZORPAY_KEY_ID must match in staging.');
  }

  for (const planEnvKey of RAZORPAY_PLAN_ENV_KEYS) {
    const val = (env[planEnvKey] || '').trim();
    if (val && KNOWN_PRODUCTION_RAZORPAY_PLAN_IDS.has(val)) {
      throw new Error(
        `[Staging Isolation] ${planEnvKey} is set to production Razorpay plan ID "${val}". Use staging test-mode Razorpay plan IDs only.`
      );
    }
  }
}

export function assertStagingCashfreeSafe(env: NodeJS.ProcessEnv = process.env): void {
  const appId = (env.CASHFREE_APP_ID || '').trim();
  const secretKey = (env.CASHFREE_SECRET_KEY || '').trim();
  if (!appId && !secretKey) return;

  if (/^cfsk_ma_prod_/i.test(secretKey)) {
    throw new Error(
      '[Staging Isolation] Live Cashfree secret key (cfsk_ma_prod_*) is forbidden in staging. Use sandbox credentials (TEST* / cfsk_ma_test_*) only.'
    );
  }
  if (secretKey && !/^cfsk_ma_test_/i.test(secretKey)) {
    throw new Error(
      '[Staging Isolation] CASHFREE_SECRET_KEY in staging must start with cfsk_ma_test_. Unknown key prefixes fail closed.'
    );
  }
  if (appId && !/^TEST/i.test(appId)) {
    throw new Error(
      '[Staging Isolation] CASHFREE_APP_ID in staging must start with TEST. Production or unrecognized app IDs are forbidden.'
    );
  }
}

export function assertStagingFirebaseSafe(env: NodeJS.ProcessEnv = process.env): void {
  const emulatorHost = (env.FIRESTORE_EMULATOR_HOST || '').trim();
  const projectId = (env.FIREBASE_PROJECT_ID || '').trim();
  const databaseId = (env.FIREBASE_DATABASE_ID || env.FIRESTORE_DATABASE_ID || '').trim();
  const authDomain = (env.FIREBASE_AUTH_DOMAIN || '').trim();
  const viteProjectId = (env.VITE_FIREBASE_PROJECT_ID || '').trim();
  const viteDatabaseId = (env.VITE_FIREBASE_DATABASE_ID || '').trim();
  const viteAuthDomain = (env.VITE_FIREBASE_AUTH_DOMAIN || '').trim();
  const allowSharedProject = (env.STAGING_ALLOW_SHARED_FIREBASE_PROJECT || '').trim().toLowerCase() === 'true';

  if (emulatorHost) {
    if (projectId === PROD_FIREBASE_PROJECT_ID && !allowSharedProject) {
      throw new Error(
        `[Staging Isolation] FIREBASE_PROJECT_ID cannot match production project "${PROD_FIREBASE_PROJECT_ID}" even in emulator mode.`
      );
    }
    if (databaseId === PROD_FIREBASE_DATABASE_ID) {
      throw new Error('[Staging Isolation] Production Firestore database ID is forbidden in staging.');
    }
    return;
  }

  if (!projectId || isPlaceholderSecret(projectId)) {
    throw new Error(
      '[Staging Isolation] FIREBASE_PROJECT_ID must be explicitly configured for staging so staging cannot default to the production Firebase project.'
    );
  }

  if (!databaseId || isPlaceholderSecret(databaseId)) {
    throw new Error(
      '[Staging Isolation] FIREBASE_DATABASE_ID must be explicitly configured in staging (e.g. FIREBASE_DATABASE_ID=(default)). Refusing to infer or inherit production database ID.'
    );
  }

  if (databaseId === PROD_FIREBASE_DATABASE_ID || viteDatabaseId === PROD_FIREBASE_DATABASE_ID) {
    throw new Error(
      '[Staging Isolation] Production Firestore database ID is forbidden in staging. Configure FIREBASE_DATABASE_ID=(default) and VITE_FIREBASE_DATABASE_ID=(default).'
    );
  }

  if (projectId === PROD_FIREBASE_PROJECT_ID) {
    if (!allowSharedProject || databaseId === PROD_FIREBASE_DATABASE_ID) {
      throw new Error(
        `[Staging Isolation] FIREBASE_PROJECT_ID matches production project "${PROD_FIREBASE_PROJECT_ID}". Use a separate staging Firebase project (or set STAGING_ALLOW_SHARED_FIREBASE_PROJECT=true with an isolated FIREBASE_DATABASE_ID).`
      );
    }
  }

  if (viteProjectId) {
    if (viteProjectId === PROD_FIREBASE_PROJECT_ID && !allowSharedProject) {
      throw new Error(
        `[Staging Isolation] VITE_FIREBASE_PROJECT_ID matches production project "${PROD_FIREBASE_PROJECT_ID}".`
      );
    }
    if (!viteDatabaseId) {
      throw new Error(
        '[Staging Isolation] VITE_FIREBASE_DATABASE_ID must be explicitly set (e.g. (default)) whenever VITE_FIREBASE_PROJECT_ID is configured in staging.'
      );
    }
  }

  const prodAuthDomain = `${PROD_FIREBASE_PROJECT_ID}.firebaseapp.com`;
  if (!allowSharedProject && (authDomain === prodAuthDomain || viteAuthDomain === prodAuthDomain)) {
    throw new Error(
      `[Staging Isolation] Staging Firebase authDomain must not use production authDomain "${prodAuthDomain}".`
    );
  }

  const allowAdc = (env.STAGING_ALLOW_ADC || '').trim().toLowerCase() === 'true';
  const credsPath = (env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (!credsPath && !allowAdc) {
    throw new Error(
      '[Staging Isolation] GOOGLE_APPLICATION_CREDENTIALS is required in staging for an isolated Firebase service account.'
    );
  }

  if (credsPath) {
    const resolved = path.resolve(credsPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`[Staging Isolation] GOOGLE_APPLICATION_CREDENTIALS file does not exist at "${resolved}".`);
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      const saProjectId = String(parsed?.project_id || '').trim();
      if (saProjectId && saProjectId === PROD_FIREBASE_PROJECT_ID && !allowSharedProject) {
        throw new Error(
          `[Staging Isolation] Service account JSON "${resolved}" belongs to production Firebase project "${PROD_FIREBASE_PROJECT_ID}".`
        );
      }
      if (saProjectId && projectId && saProjectId !== projectId) {
        throw new Error(
          `[Staging Isolation] Service account JSON project_id ("${saProjectId}") does not match FIREBASE_PROJECT_ID ("${projectId}").`
        );
      }
    } catch (err: any) {
      if (err?.message?.startsWith('[Staging Isolation]')) throw err;
      throw new Error(`[Staging Isolation] GOOGLE_APPLICATION_CREDENTIALS file "${resolved}" is not valid JSON.`);
    }
  }
}

export function assertStagingSecretsSafe(env: NodeJS.ProcessEnv = process.env): void {
  const requiredSecrets: Array<{ key: string; minLen: number }> = [
    { key: 'SESSION_SECRET', minLen: 32 },
    { key: 'INTEGRATION_ENCRYPTION_KEY', minLen: 32 },
    { key: 'STORAGE_SIGNING_SECRET', minLen: 32 },
    { key: 'CRON_SECRET', minLen: 24 },
  ];

  const seenFingerprints = new Map<string, string>();
  const disallowedProdHashes = new Set(
    (env.PROD_SECRET_SHA256S || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );

  for (const spec of requiredSecrets) {
    const val = (env[spec.key] || '').trim();
    if (!val) {
      throw new Error(`[Staging Isolation] Missing required staging secret "${spec.key}".`);
    }
    if (isPlaceholderSecret(val)) {
      throw new Error(`[Staging Isolation] Secret "${spec.key}" contains an insecure placeholder value.`);
    }
    if (val.length < spec.minLen) {
      throw new Error(
        `[Staging Isolation] Secret "${spec.key}" must be at least ${spec.minLen} characters in staging.`
      );
    }
    const digest = sha256(val);
    if (disallowedProdHashes.has(digest)) {
      throw new Error(`[Staging Isolation] Secret "${spec.key}" matches a known production secret hash.`);
    }
    const existingKey = seenFingerprints.get(digest);
    if (existingKey) {
      throw new Error(
        `[Staging Isolation] Secret "${spec.key}" must be distinct from "${existingKey}" in staging.`
      );
    }
    seenFingerprints.set(digest, spec.key);
  }

  const optionalJwtSecret = (env.JWT_SECRET || '').trim();
  if (optionalJwtSecret) {
    if (isPlaceholderSecret(optionalJwtSecret) || optionalJwtSecret.length < 32) {
      throw new Error('[Staging Isolation] JWT_SECRET in staging must be non-placeholder and at least 32 characters.');
    }
    const jwtDigest = sha256(optionalJwtSecret);
    if (disallowedProdHashes.has(jwtDigest)) {
      throw new Error('[Staging Isolation] JWT_SECRET matches a known production secret hash.');
    }
    const existingKey = seenFingerprints.get(jwtDigest);
    if (existingKey) {
      throw new Error(`[Staging Isolation] JWT_SECRET must be distinct from "${existingKey}" in staging.`);
    }
  }
}

export function assertStagingMessagingSafe(env: NodeJS.ProcessEnv = process.env): void {
  const resendKey = (env.RESEND_API_KEY || '').trim();
  const resendFrom = normalizeEmailAddress(env.RESEND_FROM_EMAIL || 'onboarding@resend.dev');
  const allowCustomFrom = (env.STAGING_ALLOW_CUSTOM_FROM_DOMAIN || '').trim().toLowerCase() === 'true';

  if (resendKey) {
    if (isPlaceholderSecret(resendKey)) {
      throw new Error('[Staging Isolation] RESEND_API_KEY contains a placeholder value.');
    }
    if (!allowCustomFrom && !resendFrom.endsWith('@resend.dev') && !resendFrom.endsWith('.test') && !resendFrom.endsWith('.example')) {
      throw new Error(
        `[Staging Isolation] RESEND_FROM_EMAIL ("${resendFrom}") must use a Resend sandbox sender (@resend.dev) in staging unless STAGING_ALLOW_CUSTOM_FROM_DOMAIN=true.`
      );
    }
  }

  const waPhoneId = (env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const waAccountId = (env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
  const prodPhoneId = (env.PROD_WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const prodAccountId = (env.PROD_WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();

  if (waPhoneId && prodPhoneId && waPhoneId === prodPhoneId) {
    throw new Error('[Staging Isolation] WHATSAPP_PHONE_NUMBER_ID matches PROD_WHATSAPP_PHONE_NUMBER_ID.');
  }
  if (waAccountId && prodAccountId && waAccountId === prodAccountId) {
    throw new Error('[Staging Isolation] WHATSAPP_BUSINESS_ACCOUNT_ID matches PROD_WHATSAPP_BUSINESS_ACCOUNT_ID.');
  }
}

export function checkStagingEmailRecipientAllowed(
  recipientEmail?: string | null,
  env: NodeJS.ProcessEnv = process.env
): { allowed: boolean; reason?: string } {
  if (!isStagingRuntime(env)) {
    return { allowed: true };
  }
  const clean = normalizeEmailAddress(recipientEmail || '');
  if (!clean || !clean.includes('@')) {
    return { allowed: false, reason: 'Invalid email recipient in staging.' };
  }
  if (
    clean.endsWith('@resend.dev') ||
    clean.endsWith('.test') ||
    clean.endsWith('.example')
  ) {
    return { allowed: true };
  }

  const allowlist = [
    ...(env.STAGING_EMAIL_ALLOWLIST || '').split(','),
    env.STAGING_RESEND_TEST_TO || ''
  ]
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);

  for (const entry of allowlist) {
    if (entry.startsWith('@') && clean.endsWith(entry)) {
      return { allowed: true };
    }
    if (clean === entry) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: `Staging outbound email blocked for "${clean}". Only @resend.dev sandbox addresses or STAGING_EMAIL_ALLOWLIST recipients are permitted in staging.`
  };
}

export function checkStagingWhatsappRecipientAllowed(
  recipientPhone?: string | null,
  env: NodeJS.ProcessEnv = process.env
): { allowed: boolean; reason?: string } {
  if (!isStagingRuntime(env)) {
    return { allowed: true };
  }
  const normalized = String(recipientPhone || '').replace(/[^\d]/g, '');
  if (!normalized) {
    return { allowed: false, reason: 'Invalid WhatsApp phone number in staging.' };
  }

  const allowlist = [
    ...(env.STAGING_WHATSAPP_ALLOWLIST || '').split(','),
    env.STAGING_WHATSAPP_TEST_TO || ''
  ]
    .map(item => item.replace(/[^\d]/g, ''))
    .filter(Boolean);

  if (allowlist.includes(normalized)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: 'Staging outbound WhatsApp blocked. Recipient must be explicitly listed in STAGING_WHATSAPP_ALLOWLIST or STAGING_WHATSAPP_TEST_TO.'
  };
}

export function assertStagingSingleInstanceSafe(env: NodeJS.ProcessEnv = process.env): void {
  if ((env.CLUSTER_MODE || '').trim().toLowerCase() === 'true') {
    throw new Error(
      '[Staging Isolation] CLUSTER_MODE=true is forbidden in staging because outbound queue state is in-memory; run 1 web instance.'
    );
  }

  const concurrencyVars = [
    'WEB_CONCURRENCY',
    'INSTANCE_COUNT',
    'RENDER_INSTANCE_COUNT',
    'PM2_INSTANCES',
    'NODE_CLUSTER_WORKERS',
  ];

  for (const key of concurrencyVars) {
    const raw = (env[key] || '').trim();
    if (!raw) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 1) {
      throw new Error(
        `[Staging Isolation] ${key}=${raw} is forbidden in staging because outbound queue state is in-memory; set ${key}=1.`
      );
    }
  }
}

export function assertStagingAppUrlSafe(rawUrl: string): void {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('[Staging Isolation] Missing STAGING_APP_URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`[Staging Isolation] Invalid STAGING_APP_URL "${trimmed}".`);
  }
  const host = parsed.hostname.toLowerCase();
  if (PRODUCTION_APP_HOSTS.has(host)) {
    throw new Error(`[Staging Isolation] Refusing to target production URL "${trimmed}" from staging verification script.`);
  }
}

export interface StagingIsolationReport {
  stagingActive: boolean;
  sqliteAutoMigrationDisabled: boolean;
  databaseTarget: { host: string; database: string } | null;
}

export function validateStagingIsolationOrThrow(
  env: NodeJS.ProcessEnv = process.env,
  options?: { checkDotEnv?: boolean; cwd?: string }
): StagingIsolationReport {
  if (!isStagingRuntime(env)) {
    return {
      stagingActive: false,
      sqliteAutoMigrationDisabled: isSqliteAutoMigrationDisabled(env),
      databaseTarget: null,
    };
  }

  const dbUrl = resolveEffectiveDatabaseUrl(env, false);
  const databaseTarget = assertStagingDatabaseSafe(dbUrl, env, options);
  assertStagingRazorpaySafe(env);
  assertStagingCashfreeSafe(env);
  assertStagingFirebaseSafe(env);
  assertStagingSecretsSafe(env);
  assertStagingMessagingSafe(env);
  assertStagingSingleInstanceSafe(env);

  return {
    stagingActive: true,
    sqliteAutoMigrationDisabled: isSqliteAutoMigrationDisabled(env),
    databaseTarget,
  };
}
