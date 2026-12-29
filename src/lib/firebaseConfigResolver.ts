export interface BaseFirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
}

export interface ResolvedFrontendFirebaseSettings {
  isStaging: boolean;
  firebaseConfig: {
    projectId: string;
    appId: string;
    apiKey: string;
    authDomain: string;
    storageBucket?: string;
    messagingSenderId?: string;
    measurementId?: string;
  };
  databaseId: string | undefined;
}

const PRODUCTION_APP_HOSTS = new Set([
  'churnveda-s-2.onrender.com',
  'churnveda.com',
  'www.churnveda.com',
  'app.churnveda.com',
  'api.churnveda.com',
]);

function isPlaceholder(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (!lower) return true;
  return (
    lower.includes('replace_with') ||
    lower.includes('replace_me') ||
    lower.includes('changeme') ||
    lower === 'placeholder'
  );
}

function readTrimmed(env: Record<string, unknown>, key: string): string {
  const raw = env?.[key];
  return typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim();
}

export function resolveFrontendFirebaseSettings(
  baseConfig: BaseFirebaseAppletConfig,
  env: Record<string, unknown>
): ResolvedFrontendFirebaseSettings {
  const viteChurnvedaEnv = readTrimmed(env, 'VITE_CHURNVEDA_ENV').toLowerCase();
  const isStaging = viteChurnvedaEnv === 'staging';

  // Production / standard builds MUST strictly use firebase-applet-config.json
  // and must never consume VITE_FIREBASE_* staging credentials.
  if (!isStaging) {
    const rawDbId = String(baseConfig.firestoreDatabaseId || '').trim();
    return {
      isStaging: false,
      firebaseConfig: {
        projectId: baseConfig.projectId,
        appId: baseConfig.appId,
        apiKey: baseConfig.apiKey,
        authDomain: baseConfig.authDomain,
        ...(baseConfig.storageBucket ? { storageBucket: baseConfig.storageBucket } : {}),
        ...(baseConfig.messagingSenderId ? { messagingSenderId: baseConfig.messagingSenderId } : {}),
        ...(baseConfig.measurementId ? { measurementId: baseConfig.measurementId } : {}),
      },
      databaseId: rawDbId && rawDbId !== '(default)' ? rawDbId : undefined,
    };
  }

  // Staging builds MUST explicitly provide all staging VITE_FIREBASE_* variables
  // and never fall back to production firebase-applet-config.json settings.
  const requiredKeys = [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_AUTH_DOMAIN',
    'VITE_FIREBASE_PROJECT_ID',
    'VITE_FIREBASE_STORAGE_BUCKET',
    'VITE_FIREBASE_MESSAGING_SENDER_ID',
    'VITE_FIREBASE_APP_ID',
    'VITE_FIREBASE_DATABASE_ID',
  ] as const;

  const missing: string[] = [];
  for (const key of requiredKeys) {
    const val = readTrimmed(env, key);
    if (!val || isPlaceholder(val)) {
      missing.push(key);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `[Staging Firebase Guard] Missing or placeholder staging frontend variables: ${missing.join(', ')}. Staging builds require explicit staging VITE_FIREBASE_* configuration.`
    );
  }

  const projectId = readTrimmed(env, 'VITE_FIREBASE_PROJECT_ID');
  const authDomain = readTrimmed(env, 'VITE_FIREBASE_AUTH_DOMAIN');
  const apiKey = readTrimmed(env, 'VITE_FIREBASE_API_KEY');
  const appId = readTrimmed(env, 'VITE_FIREBASE_APP_ID');
  const storageBucket = readTrimmed(env, 'VITE_FIREBASE_STORAGE_BUCKET');
  const messagingSenderId = readTrimmed(env, 'VITE_FIREBASE_MESSAGING_SENDER_ID');
  const rawDbId = readTrimmed(env, 'VITE_FIREBASE_DATABASE_ID');

  if (projectId === baseConfig.projectId) {
    throw new Error(
      `[Staging Firebase Guard] VITE_FIREBASE_PROJECT_ID ("${projectId}") must not match production Firebase project "${baseConfig.projectId}".`
    );
  }
  if (authDomain === baseConfig.authDomain) {
    throw new Error(
      `[Staging Firebase Guard] VITE_FIREBASE_AUTH_DOMAIN ("${authDomain}") must not match production Firebase authDomain.`
    );
  }
  if (apiKey === baseConfig.apiKey || appId === baseConfig.appId) {
    throw new Error(
      '[Staging Firebase Guard] Staging VITE_FIREBASE_API_KEY / VITE_FIREBASE_APP_ID must not match production firebase-applet-config.json.'
    );
  }
  if (baseConfig.firestoreDatabaseId && rawDbId === baseConfig.firestoreDatabaseId) {
    throw new Error(
      `[Staging Firebase Guard] VITE_FIREBASE_DATABASE_ID ("${rawDbId}") must not target production Firestore database "${baseConfig.firestoreDatabaseId}". Set VITE_FIREBASE_DATABASE_ID=(default).`
    );
  }

  return {
    isStaging: true,
    firebaseConfig: {
      projectId,
      appId,
      apiKey,
      authDomain,
      storageBucket,
      messagingSenderId,
    },
    databaseId: rawDbId === '(default)' ? undefined : rawDbId,
  };
}

export function validateViteFirebaseBuildEnv(
  baseConfig: BaseFirebaseAppletConfig,
  env: Record<string, unknown>
): ResolvedFrontendFirebaseSettings {
  const churnvedaEnv = readTrimmed(env, 'CHURNVEDA_ENV').toLowerCase();
  const appEnv = readTrimmed(env, 'APP_ENV').toLowerCase();
  const buildTarget = readTrimmed(env, 'CHURNVEDA_BUILD_TARGET').toLowerCase();
  const renderService = readTrimmed(env, 'RENDER_SERVICE_NAME').toLowerCase();
  const viteStaging = readTrimmed(env, 'VITE_CHURNVEDA_ENV').toLowerCase() === 'staging';
  const serverStaging =
    churnvedaEnv === 'staging' ||
    appEnv === 'staging' ||
    renderService.includes('staging');

  let siteTargetsProdHost = false;
  for (const urlKey of ['APP_URL', 'VITE_SITE_URL']) {
    const rawUrl = readTrimmed(env, urlKey);
    if (!rawUrl) continue;
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (PRODUCTION_APP_HOSTS.has(host)) {
        siteTargetsProdHost = true;
      }
    } catch {
      // ignore unparseable optional URL
    }
  }

  const isExplicitProductionTarget =
    churnvedaEnv === 'production' ||
    appEnv === 'production' ||
    buildTarget === 'production' ||
    (renderService.length > 0 && !renderService.includes('staging')) ||
    siteTargetsProdHost;

  if (isExplicitProductionTarget && (viteStaging || serverStaging)) {
    throw new Error(
      '[Firebase Build Guard] Production build aborted: staging mode (VITE_CHURNVEDA_ENV=staging / CHURNVEDA_ENV=staging) is accidentally enabled on a production target.'
    );
  }

  if (serverStaging && !viteStaging) {
    throw new Error(
      '[Firebase Build Guard] Staging build aborted: CHURNVEDA_ENV=staging requires explicit VITE_CHURNVEDA_ENV=staging.'
    );
  }

  return resolveFrontendFirebaseSettings(baseConfig, env);
}
