import 'dotenv/config';
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import http from 'http';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import zlib from 'zlib';
import { GoogleGenAI, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { SAMPLE_CUSTOMERS, getCategory } from './src/data/sampleCustomers.ts';
import { Customer, RiskCategory, DailyAlert, IntegrationStatus, ImportHistoryRecord } from './src/types.ts';
import {
  CENTRAL_PRICING,
  EDITION_PRICING,
  EDITION_MARKETING,
  normalizePlanTier,
  normalizePlanEdition,
  getEditionLabel,
  getEditionMarketing,
  getPlanLimits,
  PlanEdition,
  AutopayStatus,
  getPlanPricing,
  getExpectedPlanAmount,
  validatePaymentMatch,
  AuthoritativeBillingPlanRecord,
  PLAN_LIMITS
} from './src/config/pricing.ts';
import { CHURN_RISK_THRESHOLDS, isAtRiskScore } from './src/config/riskThresholds.ts';
import { buildAuthoritativeBillingPlans } from './server/billingPlans.ts';
import {
  getCashfreeConfig,
  getCashfreePublicStatus,
  sanitizeCashfreePhone,
  isValidCashfreeOrderId,
  buildCashfreeOrderId,
  createCashfreeOrder,
  fetchCashfreeOrder,
  fetchCashfreeOrderPayments,
  verifyCashfreeWebhookSignature,
  resolveCashfreePlanId,
  isCashfreeCurrencyNotEnabledError,
  markCashfreeCurrencyUnsupported,
  parseCashfreeOrderCurrency,
  verifyCashfreeOrderWorkspaceHash,
  isValidCashfreeSubscriptionId,
  buildCashfreeSubscriptionId,
  verifyCashfreeSubscriptionWorkspaceHash,
  fetchCashfreePlan,
  createCashfreeSubscription,
  fetchCashfreeSubscription,
  cancelCashfreeSubscription,
  fetchCashfreeSubscriptionPayments,
  createCashfreeRefund,
  resolveTierCycleByCashfreePlanId,
  CASHFREE_PLAN_AUDIT_METADATA,
  type CashfreeCurrency,
  type CashfreePlanKey
} from './server/cashfree.ts';
import {
  getValidatedAuthConfig,
  getAdminClient,
  getPublicClient,
  setAuthCookies,
  clearAuthCookies,
  validateRedirectDestination,
  extractAuthToken,
  resolveCanonicalSiteUrl,
  DEFAULT_PRODUCTION_SITE_URL
} from './server/supabaseServer.ts';
import {
  ensureStorageBuckets,
  createSignedDownloadUrl,
  deleteWorkspaceStorageFile,
  deleteWorkspaceStorageFiles,
  listWorkspaceStorageFiles,
  readWorkspaceStorageFile,
  uploadToWorkspaceStorage,
  verifySignedStorageDownloadToken,
  getStorageStatusSnapshot,
  STORAGE_BUCKET_CONFIG,
  StorageBucketId
} from './server/storageService.ts';
import {
  initDatabase,
  db,
  DbSubscriptionPayment,
  DbEarlyAccessProfile,
  DbCustomerFeedbackItem,
  DbRetentionMessage,
  EarlyAccessOnboardingStage,
  FeedbackSource,
  FeedbackEvidenceStrength,
  FeedbackProductArea,
  FeedbackPriority,
  FeedbackStatus,
  FeedbackReleaseStatus,
  FeedbackOutcomeStatus,
  getDatabaseStatusInfo
} from './server/db.ts';
import {
  isStagingRuntime,
  validateStagingIsolationOrThrow,
  checkStagingEmailRecipientAllowed,
  checkStagingWhatsappRecipientAllowed
} from './server/stagingGuard.ts';
import {
  enqueueApprovedMessage,
  enqueueApprovedMessageDurable,
  processOutboundQueue,
  getOutboundQueueStatus,
  getOutboundQueueStatusAsync,
  getQueueItem,
  getQueueItemAsync,
  listQueueItems,
  listQueueItemsAsync,
  startOutboundQueueRunner,
  markEmailUnsubscribed,
  markPhoneOptedOut,
  isEmailUnsubscribed,
  isPhoneOptedOut,
  checkPersistentIdempotencyOrDailyDuplicate,
  recordPersistentOutboundSend,
  removeWorkspaceQueueItems,
  withEnqueueKeyLock
} from './server/outboundQueue.ts';
import {
  executeDailyRetentionScan,
  hasCompletedAutomatedDailyScanToday,
  getSchedulerStatus,
  updateSchedulerSettings,
  getBriefHistory,
  startSchedulerRunner,
  hydrateSchedulerFromDb,
  removeWorkspaceSchedulerData
} from './server/scheduler.ts';
import {
  getVerifiedUsdToInrRate,
  convertUsdToInr
} from './server/exchangeRateService.ts';
import { verifyCaptchaToken } from './server/captchaService.ts';
import { getAuth as getFirebaseAdminAuth } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json';
import {
  firebaseBackend,
  getFirebaseAdminApp,
  adminDb as firebaseAdminFirestore,
  checkAdcAdminIamAccess,
  type FirebaseRequestContext
} from './server/firebaseBackend.ts';
import {
  buildWorkspaceIntegrationsList,
  getEffectiveWhatsAppConfig,
  getEffectiveResendConfig,
  exchangeStripeConnectCode,
  fetchStripeAccountDetails,
  deauthorizeStripeConnectAccount,
  syncStripeWorkspaceCustomers,
  verifyIntercomCredentials,
  syncIntercomWorkspaceSignals,
  verifyMixpanelCredentials,
  syncMixpanelWorkspaceSignals,
  fetchWhatsAppMessageTemplates,
  buildWhatsAppOutboundPayload,
  verifyFreshdeskCredentials,
  syncFreshdeskWorkspaceSignals,
  verifyZendeskCredentials,
  syncZendeskWorkspaceSignals,
  saveEncryptedWorkspaceConnection,
  INTEGRATION_CATALOG
} from './server/integrationsService.ts';
import {
  normalizeTelemetryBatch,
  applyUnifiedSignalsToCustomer,
  type RawTelemetrySignalInput
} from './server/telemetryEngine.ts';
import {
  decryptIntegrationCredentials,
  maskCredentialHint
} from './server/integrationCrypto.ts';
import {
  computeAnalyticsAwareRiskScore,
  evaluateCustomerSignalCoverage,
  SCORING_MODEL_VERSION
} from './server/analyticsScoring.ts';
import {
  WEEKLY_TOP_LIMIT,
  assessUrgency,
  buildCustomerDraftMessages,
  buildEvidenceSummary,
  buildWeeklyAttentionBrief,
  resolveAnalysisOrigin,
  selectSpecificNextAction
} from './src/utils/weeklyAttentionEngine.ts';
import {
  isUsableTelemetryNumber,
  mergeCustomerPreservingMeasuredTelemetry
} from './src/utils/telemetryProvenance.ts';
import {
  buildCanonicalMessageId,
  getMessageStatusPrecedence,
  normalizeMessageStatus
} from './src/utils/messageIdentity.ts';
import type { RetentionMessage, WeeklyAttentionBrief } from './src/types.ts';
import {
  listPostHogProjects,
  verifyPostHogCredentials,
  syncPostHogAnalytics,
  verifyMixpanelAnalyticsCredentials,
  syncMixpanelAnalytics,
  verifyAmplitudeCredentials,
  syncAmplitudeAnalytics,
  parseAndValidateGa4ServiceAccount,
  listGa4Properties,
  verifyGa4Credentials,
  syncGa4SiteInsights,
  verifyClarityCredentials,
  syncClaritySiteInsights,
  buildCustomerUsageIntelligence,
  type Ga4AuthConfig
} from './server/analyticsService.ts';

// Shared Firebase Admin SDK instance (uses ADC on GCP/AI Studio or GOOGLE_APPLICATION_CREDENTIALS)
const firebaseAdminApp = getFirebaseAdminApp();
const firebaseAdminAuth = getFirebaseAdminAuth(firebaseAdminApp);

const app = express();

function resolveServerPort(): number {
  const args = process.argv;
  const portFlagIdx = args.findIndex(arg => arg === '--port' || arg === '-p');
  if (portFlagIdx !== -1 && args[portFlagIdx + 1]) {
    const parsed = parseInt(args[portFlagIdx + 1], 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  if (process.env.APP_PORT) {
    const parsed = parseInt(process.env.APP_PORT, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  // Port 8080 is reserved by internal Nginx reverse-proxy in AI Studio container;
  // Express must bind to port 3000 so Nginx can proxy to it.
  if (process.env.PORT && process.env.PORT !== '8080') {
    const parsed = parseInt(process.env.PORT, 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return 3000;
}
const PORT = resolveServerPort();

// Trust first reverse-proxy hop (Cloud Run / Railway / Nginx) for accurate req.ip and req.secure
app.set('trust proxy', 1);

// Remove server fingerprinting header (Area 14, 18)
app.disable('x-powered-by');

app.use(cookieParser());

// ----------------------------------------------------
// 0. HTTP GZIP COMPRESSION FOR FAST MOBILE LOADING
// ----------------------------------------------------
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (
    req.path.endsWith('.zip') ||
    req.path.includes('/download/') ||
    req.path.startsWith('/src/') ||
    req.path.startsWith('/@') ||
    req.path.startsWith('/node_modules/')
  ) {
    return next();
  }
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip')) return next();

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks: Buffer[] = [];
  let decided = false;
  let shouldCompress = false;

  const toBuffer = (chunk: unknown, encoding?: unknown): Buffer => {
    if (Buffer.isBuffer(chunk)) return chunk;
    if (chunk instanceof Uint8Array) return Buffer.from(chunk);
    const enc = (typeof encoding === 'string' ? encoding : 'utf8') as BufferEncoding;
    return Buffer.from(String(chunk), enc);
  };

  const evaluateCompressibility = () => {
    if (decided) return;
    decided = true;
    if (res.headersSent || res.getHeader('Content-Encoding') || res.statusCode === 204 || res.statusCode === 304) {
      shouldCompress = false;
      return;
    }
    const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
    shouldCompress =
      ct.includes('text/') ||
      ct.includes('javascript') ||
      ct.includes('json') ||
      ct.includes('xml') ||
      ct.includes('svg');
  };

  (res as any).write = function (chunk: any, encoding?: any, cb?: any) {
    evaluateCompressibility();
    if (!shouldCompress) {
      return origWrite(chunk, encoding, cb);
    }
    if (chunk) {
      chunks.push(toBuffer(chunk, encoding));
    }
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };

  (res as any).end = function (chunk?: any, encoding?: any, cb?: any) {
    evaluateCompressibility();
    if (!shouldCompress) {
      return origEnd(chunk, encoding, cb);
    }
    if (chunk && typeof chunk !== 'function') {
      chunks.push(toBuffer(chunk, encoding));
    }
    const callback = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : typeof cb === 'function' ? cb : undefined;
    const raw = Buffer.concat(chunks);
    if (raw.length < 1024) {
      return origEnd(raw, callback);
    }
    zlib.gzip(raw, (err, compressed) => {
      if (res.writableEnded || res.destroyed) return;
      if (err || res.headersSent) {
        return origEnd(raw, callback);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      return origEnd(compressed, callback);
    });
    return res;
  };

  next();
});

// ----------------------------------------------------
// 1. HTTPS EVERYWHERE ENFORCEMENT (Area 15)
// ----------------------------------------------------
app.use((req, res, next) => {
  const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
  const proto = req.headers['x-forwarded-proto'];
  if (isProd && proto && proto === 'http' && !req.path.startsWith('/api/') && req.path !== '/health') {
    return res.redirect(301, `https://${req.headers.host}${req.url}`);
  }
  next();
});

// ----------------------------------------------------
// 2. STRICT CORS LOCKDOWN (Area 13) & CSRF DEFENSE (Area 16)
// ----------------------------------------------------
const isAllowedOrigin = (orig?: string, reqHost?: string): boolean => {
  if (!orig) return true;
  let origHost = '';
  let normalizedOrig = orig.trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(normalizedOrig);
    origHost = parsed.host;
    normalizedOrig = `${parsed.protocol}//${parsed.host}`;
  } catch {
    return false;
  }

  const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
  const siteUrls = [
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VITE_SITE_URL,
    process.env.APP_URL
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map(v => v.trim().replace(/\/+$/, ''));

  const allowedOriginsEnv = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (reqHost && origHost === reqHost) return true;
  if (normalizedOrig === DEFAULT_PRODUCTION_SITE_URL) return true;
  if (siteUrls.includes(normalizedOrig)) return true;
  if (allowedOriginsEnv.includes(normalizedOrig)) return true;
  if (!isProd && (normalizedOrig.startsWith('http://localhost:') || normalizedOrig.startsWith('http://127.0.0.1:'))) {
    return true;
  }
  if (!isProd) {
    if (
      origHost.endsWith('.run.app') ||
      origHost.endsWith('.web.app') ||
      origHost.endsWith('.firebaseapp.com') ||
      origHost.endsWith('.netlify.app') ||
      origHost.endsWith('.railway.app') ||
      origHost.endsWith('.onslate.in')
    ) {
      return true;
    }
  }
  return false;
};

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const reqHost = req.get('host');

  if (origin && isAllowedOrigin(origin, reqHost)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-session-token, x-workspace-id, x-hub-signature-256'
  );
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') {
    if (origin && !isAllowedOrigin(origin, reqHost)) {
      return res.status(403).end();
    }
    return res.status(204).end();
  }

  // Anti-CSRF check for cookie-authenticated state-changing operations (Area 16)
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const hasAuthHeader = req.headers.authorization || req.headers['x-session-token'];
    const hasCookie =
      req.cookies &&
      (req.cookies['cs-access-token'] ||
        req.cookies['sb-access-token'] ||
        req.cookies['churnveda_session'] ||
        req.cookies['nochurn_session']);
    const isPublicWebhook =
      req.path.startsWith('/api/whatsapp/webhook') ||
      req.path === '/api/billing/cashfree/webhook';

    if (!hasAuthHeader && hasCookie && !isPublicWebhook) {
      const originHeader = req.headers.origin;
      const refererHeader = req.headers.referer;
      if (originHeader && !isAllowedOrigin(originHeader, reqHost)) {
        console.warn(`[CSRF Protection] Rejected state-changing request from unauthorized origin: ${originHeader}`);
        return res.status(403).json({ success: false, error: 'Cross-Site Request Forgery (CSRF) attempt blocked.', code: 'CSRF_BLOCKED' });
      }
      if (!originHeader && refererHeader && !isAllowedOrigin(refererHeader, reqHost)) {
        console.warn(`[CSRF Protection] Rejected state-changing request from unauthorized referer: ${refererHeader}`);
        return res.status(403).json({ success: false, error: 'Cross-Site Request Forgery (CSRF) attempt blocked.', code: 'CSRF_BLOCKED' });
      }
      if (!originHeader && !refererHeader) {
        return res.status(403).json({ success: false, error: 'Cross-Site Request Forgery (CSRF) Origin or Referer header required for cookie auth.', code: 'CSRF_BLOCKED' });
      }
    }
  }

  next();
});

// ----------------------------------------------------
// 3. SECURITY HEADERS & DEFENSE-IN-DEPTH (Area 12, 14, 15)
// ----------------------------------------------------
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  // CSP allowing Firebase, Google Identity, Google Analytics, Cloudflare Turnstile, Cashfree Checkout modal iframes, and Vite preview
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com https://apis.google.com https://*.firebaseapp.com https://www.googletagmanager.com https://sdk.cashfree.com https://*.cashfree.com; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://api.resend.com https://graph.facebook.com https://challenges.cloudflare.com https://www.google.com https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://payments.cashfree.com https://payments-test.cashfree.com https://*.cashfree.com wss: ws:; frame-src 'self' https://challenges.cloudflare.com https://*.firebaseapp.com https://accounts.google.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://payments.cashfree.com https://payments-test.cashfree.com https://*.cashfree.com; child-src 'self' https://challenges.cloudflare.com https://*.firebaseapp.com https://accounts.google.com https://sdk.cashfree.com https://api.cashfree.com https://sandbox.cashfree.com https://payments.cashfree.com https://payments-test.cashfree.com https://*.cashfree.com; img-src 'self' data: blob: https: https://www.google-analytics.com; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; object-src 'none'; base-uri 'self';"
  );

  // Set HSTS only when served over HTTPS
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }

  next();
});

let resolveBootReady!: () => void;
const bootReadyPromise = new Promise<void>(resolve => {
  resolveBootReady = resolve;
});
let isBootComplete = false;
let dbBootError: string | null = null;
let cachedDistIndexHtml: string | null = null;

function isStaticOrPublicBypassPath(reqPath: string): boolean {
  if (
    reqPath === '/' ||
    reqPath === '/index.html' ||
    reqPath === '/health' ||
    reqPath === '/healthz' ||
    reqPath === '/ready' ||
    reqPath === '/api/health' ||
    reqPath === '/api/ready' ||
    reqPath === '/api/auth/config' ||
    reqPath === '/favicon.svg' ||
    reqPath === '/og-image.jpg' ||
    reqPath === '/robots.txt' ||
    reqPath === '/sitemap.xml' ||
    reqPath.startsWith('/assets/') ||
    reqPath.startsWith('/@') ||
    reqPath.startsWith('/src/') ||
    reqPath.startsWith('/node_modules/')
  ) {
    return true;
  }
  if (!reqPath.startsWith('/api/')) {
    return true;
  }
  return false;
}

app.use(async (req, res, next) => {
  if (isBootComplete || isStaticOrPublicBypassPath(req.path)) {
    return next();
  }
  try {
    const timedOut = await Promise.race([
      bootReadyPromise.then(() => false),
      new Promise<boolean>(resolve => setTimeout(() => resolve(true), 12000))
    ]);
    if (timedOut) {
      res.setHeader('Retry-After', '5');
      return res.status(503).json({
        success: false,
        code: 'SERVER_INITIALIZING',
        error: 'Churnveda is finishing startup. Please retry in a few seconds.',
        retryAfterSeconds: 5
      });
    }
  } catch {
    // Non-fatal
  }
  next();
});


// ----------------------------------------------------
// 4. RATE LIMITING STORE & MIDDLEWARES (Area 4)
// ----------------------------------------------------
interface RateLimitBucket {
  count: number;
  resetAt: number;
}
const rateLimitStores = new Map<string, Map<string, RateLimitBucket>>();

function createRateLimiter(options: {
  windowMs: number;
  max: number;
  name: string;
  message?: string;
}) {
  const store = new Map<string, RateLimitBucket>();
  rateLimitStores.set(options.name, store);

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const rawIp = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const clientIp = rawIp.split(',')[0].trim();
    const key = `${clientIp}`;
    const now = Date.now();

    const record = store.get(key);
    if (!record || now > record.resetAt) {
      store.set(key, { count: 1, resetAt: now + options.windowMs });
      return next();
    }

    if (record.count >= options.max) {
      const retryAfterSeconds = Math.ceil((record.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        error: options.message || `Too many requests. Please retry in ${retryAfterSeconds} seconds.`,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfter: retryAfterSeconds
      });
    }

    record.count++;
    next();
  };
}

const authRateLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: 'Too many authentication attempts from this IP. Please wait a few minutes before trying again.'
});

const csvImportLimiter = createRateLimiter({
  name: 'csv_import',
  windowMs: 60 * 1000,
  max: 30,
  message: 'Customer import limit reached for this minute. Please wait before uploading more files.'
});

const aiRateLimiter = createRateLimiter({
  name: 'ai',
  windowMs: 60 * 1000,
  max: 30,
  message: 'AI retention processing limit reached for this minute. Please wait a moment before sending more requests.'
});

const messagingLimiter = createRateLimiter({
  name: 'messaging',
  windowMs: 60 * 1000,
  max: 20,
  message: 'Outbound retention messaging rate limit reached. Please wait before sending more messages.'
});

const trialOrderLimiter = createRateLimiter({
  name: 'trial_order',
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: 'Verification checkout rate limit reached. Please wait a few minutes before trying again.'
});

const publicFormLimiter = createRateLimiter({
  name: 'public_form',
  windowMs: 5 * 60 * 1000,
  max: 15,
  message: 'Too many submissions. Please wait a few minutes before trying again.'
});

const cronScanLimiter = createRateLimiter({
  name: 'cron_scan',
  windowMs: 60 * 1000,
  max: 15,
  message: 'Retention scan rate limit reached. Please wait before triggering another scan.'
});

// ----------------------------------------------------
// PUBLIC SEO ASSETS: ROBOTS.TXT, SITEMAP.XML & OG INJECTION
// ----------------------------------------------------
function resolvePublicBaseUrl(req: express.Request): string {
  const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
  if (isProd) {
    return resolveCanonicalSiteUrl();
  }
  const configured = (process.env.APP_URL || process.env.VITE_SITE_URL || '').trim().replace(/\/+$/, '');
  if (configured && configured.startsWith('http') && !/localhost|127\.0\.0\.1|\[::1\]/i.test(configured)) {
    return resolveCanonicalSiteUrl();
  }
  const host = req.get('x-forwarded-host') || req.get('host');
  if (host && !/localhost|127\.0\.0\.1|\[::1\]/i.test(host)) {
    const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const isTls =
      req.secure ||
      protoHeader === 'https' ||
      host.endsWith('.run.app') ||
      host.endsWith('.web.app') ||
      host.endsWith('.onrender.com');
    const proto = isTls ? 'https' : 'http';
    return `${proto}://${host}`;
  }
  return resolveCanonicalSiteUrl();
}

function injectSeoAndAnalytics(html: string, req: express.Request): string {
  const baseUrl = resolvePublicBaseUrl(req);
  const cleanPath = req.path === '/' ? '/' : req.path.replace(/\/+$/, '');
  const canonicalUrl = `${baseUrl}${cleanPath}`;
  const ogImageUrl = `${baseUrl}/og-image.jpg`;

  let output = html
    .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${canonicalUrl}" />`)
    .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${ogImageUrl}" />\n    <meta property="og:url" content="${canonicalUrl}" />`)
    .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${ogImageUrl}" />`);

  const extraHeadTags: string[] = [];
  const gscVerification = (process.env.GOOGLE_SITE_VERIFICATION || '').trim();
  if (gscVerification) {
    extraHeadTags.push(`<meta name="google-site-verification" content="${gscVerification.replace(/"/g, '')}" />`);
  }

  const gaId = (process.env.GA_MEASUREMENT_ID || process.env.VITE_GA_MEASUREMENT_ID || '').trim();
  if (gaId && /^G-[A-Z0-9]+$/i.test(gaId)) {
    // Only pass the Measurement ID; gtag.js is strictly consent-gated client-side in analytics.ts
    extraHeadTags.push(
      `<script>window.__CHURNVEDA_GA_ID__=${JSON.stringify(gaId)};</script>`
    );
  }

  if (extraHeadTags.length > 0) {
    output = output.replace('</head>', `    ${extraHeadTags.join('\n    ')}\n  </head>`);
  }
  return output;
}

app.get('/robots.txt', (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  res.type('text/plain');
  res.send(`User-agent: *
Allow: /
Allow: /pricing
Allow: /privacy
Allow: /terms
Allow: /security
Allow: /contact
Allow: /help
Disallow: /api/
Disallow: /dashboard
Disallow: /customers
Disallow: /messages
Disallow: /settings
Disallow: /admin

Sitemap: ${baseUrl}/sitemap.xml
`);
});

app.get('/sitemap.xml', (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  const now = new Date().toISOString().split('T')[0];

  res.type('application/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${baseUrl}/</loc>
    <lastmod>${now}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${baseUrl}/pricing</loc>
    <lastmod>${now}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${baseUrl}/security</loc>
    <lastmod>${now}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${baseUrl}/contact</loc>
    <lastmod>${now}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${baseUrl}/help</loc>
    <lastmod>${now}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.6</priority>
  </url>
  <url>
    <loc>${baseUrl}/privacy</loc>
    <lastmod>${now}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
  <url>
    <loc>${baseUrl}/terms</loc>
    <lastmod>${now}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
</urlset>`);
});

app.use(express.json({
  limit: '80mb',
  verify: (req: any, _res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true, limit: '80mb' }));

// Real Contact / Support Inquiry Endpoint
interface ContactSubmission {
  id: string;
  name: string;
  email: string;
  company: string;
  message: string;
  createdAt: string;
  emailDispatched: boolean;
}
const contactSubmissions: ContactSubmission[] = [];

app.post('/api/contact', publicFormLimiter, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 160);
    const company = String(req.body?.company || '').trim().slice(0, 120);
    const message = String(req.body?.message || '').trim().slice(0, 3000);
    const consent = Boolean(req.body?.consent);

    if (!name || name.length < 2) {
      return res.status(400).json({ success: false, error: 'Please enter your name.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid work email address.' });
    }
    if (!message || message.length < 5) {
      return res.status(400).json({ success: false, error: 'Please enter a message describing how we can help.' });
    }
    if (!consent) {
      return res.status(400).json({ success: false, error: 'Please check the consent box before submitting.' });
    }

    const ticketId = `CV-${Date.now().toString(36).toUpperCase()}`;
    const supportRecipient = (process.env.CONTACT_NOTIFICATION_EMAIL || 'sharatbuchanalli4@gmail.com').trim();
    const resendKey = (process.env.RESEND_API_KEY || '').trim();
    const resendFrom = (process.env.RESEND_FROM_EMAIL || 'Churnveda <onboarding@resend.dev>').trim();

    let emailDispatched = false;
    const contactMailGate = checkStagingEmailRecipientAllowed(supportRecipient);
    if (resendKey && contactMailGate.allowed) {
      try {
        const emailResp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: resendFrom,
            to: [supportRecipient],
            reply_to: email,
            subject: `[Churnveda Support ${ticketId}] New inquiry from ${name}${company ? ` (${company})` : ''}`,
            text: `Ticket: ${ticketId}\nName: ${name}\nEmail: ${email}\nCompany: ${company || 'N/A'}\n\nMessage:\n${message}`
          })
        });
        emailDispatched = emailResp.ok;
      } catch (mailErr: any) {
        console.warn('[Contact Form] Resend dispatch skipped:', mailErr?.message || 'error');
      }
    }

    contactSubmissions.unshift({
      id: ticketId,
      name,
      email,
      company,
      message,
      createdAt: new Date().toISOString(),
      emailDispatched
    });
    if (contactSubmissions.length > 200) contactSubmissions.pop();

    console.log(`[Contact Form] Recorded ticket ${ticketId} (emailDispatched=${emailDispatched})`);
    return res.json({
      success: true,
      ticketId,
      emailDispatched,
      message: `Support ticket ${ticketId} received. Our team responds within 2 business days.`
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to submit inquiry. Please try again.' });
  }
});

// Validate auth environment on startup
const serverAuthConfig = getValidatedAuthConfig();


// ----------------------------------------------------
// DATABASE & USER STATE (TENANT ISOLATED)
// ----------------------------------------------------
export interface DbBillingPlan {
  id: string;
  name: string;
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  billing_interval?: 'monthly' | 'annual';
  amount_usd: number;
  amount_cents: number;
  amount_inr?: number;
  amount_paise?: number;
  currency: 'USD';
  currency_inr?: 'INR';
  formatted: string;
  formattedInr?: string;
  checkout_label: string;
  checkout_label_inr?: string;
  razorpay_plan_id: string;
  cashfree_plan_id?: string;
  cashfree_plan_id_env?: 'sandbox' | 'production';
  is_active: boolean;
  is_founding_offer?: boolean;
  discountDescription: string;
  created_at: string;
  updated_at: string;
}

export interface DbSubscription {
  id: string;
  workspace_id?: string;
  user_id: string;
  email: string;
  tier: 'starter' | 'growth' | 'pro';
  plan_edition?: PlanEdition;
  billing_cycle: 'monthly' | 'annual';
  billing_interval?: 'monthly' | 'annual';
  billing_plan_id: string;
  razorpay_plan_id: string;
  razorpay_subscription_id?: string;
  razorpay_mandate_id?: string;
  razorpay_token_id?: string;
  payment_provider?: string;
  provider_subscription_id?: string;
  provider_plan_id?: string;
  provider_order_id?: string;
  provider_payment_id?: string;
  cashfree_subscription_id?: string;
  cf_subscription_id?: string;
  cashfree_plan_id?: string;
  cashfree_order_id?: string;
  cashfree_payment_id?: string;
  currency?: string;
  amount?: number;
  amount_usd?: number;
  amount_inr?: number;
  payment_id?: string;
  current_period_end?: string;
  refunded_amount?: number;
  last_webhook_event_at?: string;
  status: 'pending' | 'trialing' | 'active' | 'halted' | 'cancelled' | 'completed' | 'expired' | 'trial_expired' | 'past_due';
  subscription_status?: string;
  autopay_status?: AutopayStatus;
  payment_method_type?: string;
  billing_frequency?: 'monthly' | 'annual';
  next_billing_at?: string;
  mandate_authorized_at?: string;
  mandate_failure_reason?: string;
  verification_amount_cents?: number;
  verification_currency?: string;
  consent_accepted_at?: string;
  trial_started_at?: string;
  trial_ends_at?: string;
  payment_verification_status?: 'pending' | 'verified' | 'failed';
  razorpay_verification_order_id?: string;
  razorpay_verification_payment_id?: string;
  created_at: string;
  updated_at: string;
}

export interface DbTrialVerification {
  id: string;
  workspace_id: string;
  user_id: string;
  email: string;
  tier: 'starter' | 'growth' | 'pro';
  plan_edition?: PlanEdition;
  billing_cycle: 'monthly' | 'annual';
  billing_plan_id: string;
  razorpay_plan_id: string;
  razorpay_order_id: string;
  razorpay_subscription_id?: string;
  razorpay_mandate_id?: string;
  razorpay_token_id?: string;
  payment_method_type?: string;
  amount_cents: number; // exactly 100 cents ($1.00 USD)
  currency: 'USD' | 'INR';
  status: 'pending' | 'verified' | 'failed';
  autopay_status?: AutopayStatus;
  mandate_failure_reason?: string;
  consent_accepted_at?: string;
  payment_id?: string;
  verified_at?: string;
  created_at: string;
  updated_at: string;
  amount_paise?: number; // legacy alias = amount_cents
}

export interface DbUser {
  id: string;
  full_name: string;
  company_name: string;
  email: string;
  password_hash: string;
  phone?: string;
  email_verified: boolean;
  selected_plan: string;
  plan_edition?: PlanEdition;
  autopay_status?: AutopayStatus;
  plan_price?: number;
  billing_status: 'trialing' | 'pending' | 'pending_payment' | 'active' | 'halted' | 'past_due' | 'cancelled' | 'trial_expired' | 'expired';
  trial_start_date?: string;
  trial_end_date?: string;
  payment_status?: 'pending' | 'paid' | 'not_added' | 'failed' | 'active';
  card_last4?: string;
  card_brand?: string;
  card_exp?: string;
  cardholder_name?: string;
  payment_methods?: {
    id: string;
    brand: string;
    last4: string;
    expMonth: number;
    expYear: number;
    isDefault: boolean;
    cardholderName?: string;
    createdAt: string;
  }[];
  subscription_start_date?: string;
  current_period_end?: string;
  payment_provider?: string;
  provider_subscription_id?: string;
  provider_plan_id?: string;
  cashfree_subscription_id?: string;
  cashfree_plan_id?: string;
  razorpay_customer_id?: string;
  razorpay_subscription_id?: string;
  razorpay_plan_id?: string;
  billing_plan_id?: string;
  workspace_id: string;
  referral_code?: string;
  earned_reward_days?: number;
  created_at: string;
  updated_at: string;
  role: 'Admin' | 'Analyst' | 'Viewer';
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, combined: string): boolean {
  if (!password || typeof password !== 'string' || !combined || !combined.includes(':')) return false;
  const [salt, key] = combined.split(':');
  if (!salt || !key) return false;
  try {
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(key, 'hex'));
  } catch (e) {
    return false;
  }
}

export function validatePasswordComplexity(password: string) {
  const hasMinLength = password.length >= 8;
  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSpecialChar = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]/.test(password);
  return {
    isValid: hasMinLength && hasUppercase && hasLowercase && hasNumber && hasSpecialChar,
    hasMinLength,
    hasUppercase,
    hasLowercase,
    hasNumber,
    hasSpecialChar
  };
}

const PLATFORM_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'nageshsharat@gmail.com').trim().toLowerCase();
const PLATFORM_ADMIN_UID = (process.env.ADMIN_UID || 'usr-admin-001').trim();
const PLATFORM_ADMIN_NAME = process.env.ADMIN_NAME?.trim() || 'Nagesh Sharat';

export function isPlatformAdminUser(user?: DbUser | { id?: string; email?: string } | null): boolean {
  if (!user) return false;
  const email = String(user.email || '').trim().toLowerCase();
  const uid = String(user.id || '').trim();
  return (
    uid === 'usr-admin-001' ||
    (Boolean(PLATFORM_ADMIN_UID) && uid === PLATFORM_ADMIN_UID) ||
    email === PLATFORM_ADMIN_EMAIL ||
    email === 'nageshsharat@gmail.com'
  );
}

// Bootstrap Admin User (uses explicit ADMIN_BOOTSTRAP_PASSWORD or unguessable random secret; signs in via Google Firebase Auth)
const defaultSalt = crypto.randomBytes(16).toString('hex');
const bootstrapPass = process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() || crypto.randomBytes(32).toString('hex');
const defaultHash = crypto.scryptSync(bootstrapPass, defaultSalt, 64).toString('hex');
const defaultPasswordCombined = `${defaultSalt}:${defaultHash}`;

const usersDatabase: DbUser[] = [
  {
    id: 'usr-admin-001',
    full_name: PLATFORM_ADMIN_NAME,
    company_name: 'AcquiredSaaS Inc',
    email: PLATFORM_ADMIN_EMAIL,
    password_hash: defaultPasswordCombined,
    phone: '+1 (415) 890-2144',
    email_verified: true,
    selected_plan: 'growth',
    billing_status: 'active',
    workspace_id: 'ws-default',
    created_at: '2026-01-15T09:00:00.000Z',
    updated_at: new Date().toISOString(),
    role: 'Admin'
  }
];

// Sessions in memory: token -> session info
const sessionsDatabase = new Map<string, { userId: string; email: string; workspaceId: string; expiresAt: number }>();

// Single-use password reset tokens (valid for 24 hours)
const resetTokensDatabase = new Map<string, { email: string; expiresAt: number }>();

// Customer records tagged with workspaceId
let customersDatabase: Customer[] = JSON.parse(JSON.stringify(SAMPLE_CUSTOMERS)).map((c: any) => ({
  ...c,
  workspaceId: c.workspaceId || 'ws-default',
  customerId: c.customerId || c.id
}));

// Ingest/Import History
let importHistoryDatabase: ImportHistoryRecord[] = [
  {
    importId: 'imp-seed-001',
    workspaceId: 'ws-default',
    source: 'CSV',
    fileName: 'churnveda_saas_metrics.csv',
    startedAt: new Date(Date.now() - 3600000 * 24).toISOString(),
    completedAt: new Date(Date.now() - 3600000 * 24 + 12000).toISOString(),
    totalRows: 50,
    validRows: 50,
    failedRows: 0,
    status: 'completed',
    errorSummary: 'Successfully imported 50 enterprise and growth customer records'
  }
];

// Workspaces & Memberships Database (Multi-Tenant Isolation)
export interface DbWorkspace {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
  updated_at: string;
}

export interface DbWorkspaceMember {
  id: string;
  workspace_id: string;
  user_id: string;
  role: 'owner' | 'admin' | 'member';
  created_at: string;
}

export interface DbPendingSignup {
  user_id: string;
  email: string;
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  trial_verified: boolean;
  created_at: string;
  updated_at: string;
}

const workspacesDatabase: DbWorkspace[] = [
  {
    id: 'ws-default',
    name: 'AcquiredSaaS Inc',
    owner_id: 'usr-admin-001',
    created_at: '2026-01-15T09:00:00.000Z',
    updated_at: new Date().toISOString()
  }
];

const workspaceMembersDatabase: DbWorkspaceMember[] = [
  {
    id: 'wsm-default',
    workspace_id: 'ws-default',
    user_id: 'usr-admin-001',
    role: 'owner',
    created_at: '2026-01-15T09:00:00.000Z'
  }
];

const pendingSignupsDatabase = new Map<string, DbPendingSignup>();

/**
 * Boots the database layer, runs migrations, seeds initial data safely,
 * and hydrates runtime caches so data persists across restarts, deployments,
 * and scale-to-zero.
 */
async function syncDatabaseOnBoot() {
  const dbStatus = await initDatabase();
  console.log(`[NoChurn Database] Storage initialized using ${dbStatus.target}`);

  // 1 & 2 & 4. Ensure default workspace, owner membership, admin user, and authoritative billing plans in parallel
  await Promise.all([
    (async () => {
      try {
        const ws = await db.workspaces.getById('ws-default');
        if (!ws) {
          await db.workspaces.upsert({
            id: 'ws-default',
            name: 'AcquiredSaaS Inc',
            owner_id: 'usr-admin-001',
            created_at: '2026-01-15T09:00:00.000Z',
            updated_at: new Date().toISOString()
          });
        }
        await db.workspaceMembers.addMember('ws-default', 'usr-admin-001', 'owner');
      } catch (e: any) {
        console.warn('[Churnveda DB Boot Warning] Workspace seed:', e.message);
      }

      try {
        const u = await db.users.getById('usr-admin-001');
        if (!u) {
          await db.users.upsert(usersDatabase[0] as any);
        } else if (typeof u.password_hash === 'string' && u.password_hash.startsWith('a1b2c3d4e5f67890:')) {
          await db.users.upsert({ ...u, password_hash: defaultPasswordCombined, updated_at: new Date().toISOString() } as any);
        }
      } catch (e: any) {
        console.warn('[Churnveda DB Boot Warning] User seed:', e.message);
      }
    })(),
    Promise.all(
      billingPlansDatabase.map(plan =>
        db.billingPlans.upsert(plan as any).catch((e: any) => {
          console.warn('[Churnveda DB Boot Warning] Billing plan seed:', e.message);
        })
      )
    )
  ]);

  // 3, 5 & 6. Revoke any legacy demo admin session token and hydrate customers concurrently
  await Promise.all([
    db.sessions.delete('sess_admin_default').catch(() => {}),

    (async () => {
      try {
        const custCount = await db.customers.count('ws-default');
        if (custCount === 0) {
          console.log('[Churnveda DB] Migrating initial sample demo customer records to persistent database...');
          const chunkSize = 10;
          for (let i = 0; i < SAMPLE_CUSTOMERS.length; i += chunkSize) {
            const chunk = SAMPLE_CUSTOMERS.slice(i, i + chunkSize);
            await Promise.all(chunk.map(sample => db.customers.upsert('ws-default', sample as any)));
          }
          console.log(`[Churnveda DB] Successfully migrated ${SAMPLE_CUSTOMERS.length} demo customers.`);
        } else {
          console.log(`[Churnveda DB] Found ${custCount} persisted customers in database.`);
        }

        // Hydrate memory cache with ALL persisted workspace customers
        const persisted = await db.customers.listAll();
        if (persisted && persisted.length > 0) {
          customersDatabase = persisted;
        }
      } catch (e: any) {
        console.warn('[Churnveda DB Boot Warning] Customer sync:', e.message);
      }
    })(),

    (async () => {
      try {
        const [dbUsers, dbWorkspaces, dbMembers, dbSubs, dbImports, dbTrialVerifications, dbSubPayments] = await Promise.all([
          db.users.listAll(),
          db.workspaces.listAll(),
          db.workspaceMembers.listAll(),
          db.subscriptions.listAll(),
          db.csvImports.listAll(),
          db.trialVerifications.listAll(),
          db.subscriptionPayments.listAll()
        ]);

        if (dbUsers && dbUsers.length > 0) {
          for (const du of dbUsers) {
            const hydratedUser = {
              ...du,
              trial_end_date: (du as any).trial_end_date || (du as any).trial_ends_at
            };
            const idx = usersDatabase.findIndex(u => u.id === du.id);
            if (idx >= 0) {
              usersDatabase[idx] = { ...usersDatabase[idx], ...hydratedUser } as any;
            } else {
              usersDatabase.push(hydratedUser as any);
            }
          }
        }

        if (dbWorkspaces && dbWorkspaces.length > 0) {
          for (const dw of dbWorkspaces) {
            const idx = workspacesDatabase.findIndex(w => w.id === dw.id);
            if (idx >= 0) {
              workspacesDatabase[idx] = { ...workspacesDatabase[idx], ...dw };
            } else {
              workspacesDatabase.push(dw);
            }
          }
        }

        if (dbMembers && dbMembers.length > 0) {
          for (const dm of dbMembers) {
            const idx = workspaceMembersDatabase.findIndex(
              m => m.workspace_id === dm.workspace_id && m.user_id === dm.user_id
            );
            if (idx >= 0) {
              workspaceMembersDatabase[idx] = { ...workspaceMembersDatabase[idx], ...dm };
            } else {
              workspaceMembersDatabase.push(dm);
            }
          }
        }

        if (dbSubs && dbSubs.length > 0) {
          for (const ds of dbSubs) {
            const idx = subscriptionsDatabase.findIndex(s => s.workspace_id === ds.workspace_id);
            if (idx >= 0) {
              subscriptionsDatabase[idx] = { ...subscriptionsDatabase[idx], ...ds };
            } else {
              subscriptionsDatabase.push(ds);
            }
          }
        }

        if (dbTrialVerifications && dbTrialVerifications.length > 0) {
          for (const tv of dbTrialVerifications) {
            const normalizedTv: DbTrialVerification = {
              ...(tv as any),
              amount_paise: Number((tv as any).amount_paise || 100),
              amount_cents: Number((tv as any).amount_cents || (tv as any).amount_paise || 100)
            };
            const idx = trialVerificationsDatabase.findIndex(v => v.razorpay_order_id === normalizedTv.razorpay_order_id);
            if (idx >= 0) {
              trialVerificationsDatabase[idx] = { ...trialVerificationsDatabase[idx], ...normalizedTv };
            } else {
              trialVerificationsDatabase.push(normalizedTv);
            }
          }
        }

        if (dbSubPayments && dbSubPayments.length > 0) {
          for (const sp of dbSubPayments) {
            const idx = subscriptionPaymentsDatabase.findIndex(p => p.razorpay_payment_id === sp.razorpay_payment_id);
            if (idx >= 0) {
              subscriptionPaymentsDatabase[idx] = { ...subscriptionPaymentsDatabase[idx], ...sp };
            } else {
              subscriptionPaymentsDatabase.push(sp);
            }
          }
        }

        if (dbImports && dbImports.length > 0) {
          importHistoryDatabase = dbImports;
        }
      } catch (e: any) {
        console.warn('[Churnveda DB Boot Warning] Entity hydration:', e.message);
      }
    })(),
    hydrateSchedulerFromDb()
  ]);
}

/**
 * Authenticates the incoming request using server-verified credentials:
 * 1. Persistent session store / cookie session
 * 2. Cryptographically verified Supabase auth via getSupabaseUser
 * 
 * Never trusts unverified client JWT payloads (Area 2, 3, 17)
 */
async function resolveAuthUser(req: express.Request): Promise<DbUser | null> {
  const token = extractAuthToken(req) ||
    (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null) ||
    (req.headers['x-session-token'] as string);

  if (!token) return null;

  // 1. Check in-memory/session token
  const sess = sessionsDatabase.get(token);
  if (sess) {
    if (sess.expiresAt < Date.now()) {
      sessionsDatabase.delete(token);
      await db.sessions.delete(token).catch(() => {});
      return null;
    }
    const inMemUser = usersDatabase.find(u => u.id === sess.userId);
    if (inMemUser) return inMemUser;
  }

  // 2. Check persistent DB session if not found in memory
  try {
    const dbSess = await db.sessions.get(token);
    if (dbSess && dbSess.expires_at <= Date.now()) {
      sessionsDatabase.delete(token);
      await db.sessions.delete(token).catch(() => {});
      return null;
    }
    if (dbSess && dbSess.expires_at > Date.now()) {
      const dbUser = await db.users.getById(dbSess.user_id);
      if (dbUser) {
        sessionsDatabase.set(token, {
          userId: dbUser.id,
          email: dbUser.email,
          workspaceId: dbUser.workspace_id,
          expiresAt: dbSess.expires_at
        });
        if (!usersDatabase.some(u => u.id === dbUser.id)) {
          usersDatabase.push(dbUser as unknown as DbUser);
        }
        return dbUser as unknown as DbUser;
      }
    }
  } catch (e) {
    // ignore
  }

  // 3. Cryptographically verify Firebase ID token using firebase-admin
  if (token.startsWith('ey') && token.includes('.')) {
    try {
      // Verify token cryptographically against Google's public certs, checking revocation and expiration
      let decodedToken: any = null;
      try {
        decodedToken = await firebaseAdminAuth.verifyIdToken(token, true);
      } catch (revocationCheckErr: any) {
        const errCode = revocationCheckErr?.code || '';
        if (
          errCode === 'auth/id-token-expired' ||
          errCode === 'auth/id-token-revoked' ||
          errCode === 'auth/argument-error'
        ) {
          throw revocationCheckErr;
        }
        // Fall back to cryptographic verification without revocation check if IAM credentials are not configured for admin user lookup
        decodedToken = await firebaseAdminAuth.verifyIdToken(token, false);
      }
      if (decodedToken && decodedToken.uid) {
        const userId = decodedToken.uid;
        const email = (decodedToken.email || '').toLowerCase();
        (req as any).firebaseIdToken = token;
        (req as any).firebaseUid = userId;
        (req as any).firebaseEmail = email;
        (req as any).firebaseEmailVerified = Boolean(decodedToken.email_verified);
        let user = usersDatabase.find(u => u.id === userId || (email && u.email.toLowerCase() === email));
        if (!user) {
          user = (await db.users.getById(userId)) as unknown as DbUser;
          if (!user && email) {
            user = (await db.users.getByEmail(email)) as unknown as DbUser;
          }
          if (user && !usersDatabase.some(u => u.id === user!.id)) {
            usersDatabase.push(user);
          }
        }

        const workspaceId = user?.workspace_id || `ws_${userId.replace(/-/g, '').slice(0, 12)}`;

        if (!user && email) {
          const fullName = (decodedToken.name as string) || email.split('@')[0];
          const companyName = 'My Workspace';
          user = {
            id: userId,
            full_name: fullName,
            company_name: companyName,
            email: email,
            password_hash: '',
            email_verified: Boolean(decodedToken.email_verified),
            selected_plan: 'growth',
            billing_status: 'trialing',
            workspace_id: workspaceId,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            role: 'Admin'
          };
          usersDatabase.push(user);
          await db.users.upsert(user as any);

          if (!workspacesDatabase.some(w => w.id === workspaceId)) {
            const wsRecord = {
              id: workspaceId,
              name: companyName,
              owner_id: userId,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            };
            workspacesDatabase.push(wsRecord);
            await db.workspaces.upsert(wsRecord);
            await db.workspaceMembers.addMember(workspaceId, userId, 'owner');
          }
        } else if (user) {
          if (!workspacesDatabase.some(w => w.id === workspaceId)) {
            const wsRecord = {
              id: workspaceId,
              name: user.company_name || 'My Workspace',
              owner_id: user.id,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            };
            workspacesDatabase.push(wsRecord);
            await db.workspaces.upsert(wsRecord);
            await db.workspaceMembers.addMember(workspaceId, user.id, 'owner');
          }
        }
        return user || null;
      }
    } catch (e: any) {
      const code = e?.code || '';
      (req as any).authErrorCode = code || 'invalid-token';
      if (code !== 'auth/id-token-expired') {
        console.warn('[Auth] Firebase ID token verification failed:', code || e?.message || 'invalid token');
      }
    }
  }

  return null;
}

function getFirebaseCtx(req: express.Request): FirebaseRequestContext | null {
  const user = (req as any).user as DbUser | undefined;
  const workspaceId = (req as any).workspaceId as string | undefined;
  if (!user || !workspaceId) return null;
  return {
    uid: (req as any).firebaseUid || user.id,
    email: (req as any).firebaseEmail || user.email,
    emailVerified: Boolean((req as any).firebaseEmailVerified ?? user.email_verified),
    workspaceId,
    idToken: (req as any).firebaseIdToken || null,
    companyName: user.company_name,
    fullName: user.full_name,
    plan: user.selected_plan,
    billingCycle: 'monthly',
    billingStatus: user.billing_status
  };
}

function normalizeExplicitCustomerPlan(raw: unknown): Customer['plan'] {
  const lower = String(raw ?? '').trim().toLowerCase();
  if (!lower || ['null', 'undefined', 'n/a', 'na', 'none', 'unknown', 'unassigned', 'tbd', '-', '--'].includes(lower)) {
    return 'Unassigned';
  }
  if (/\b(starter|basic|tier\s*1)\b/.test(lower)) return 'Starter';
  if (/\benterprise\b/.test(lower)) return 'Enterprise';
  if (/\b(pro|professional|premium|tier\s*3)\b/.test(lower)) return 'Pro';
  if (/\b(growth|standard|tier\s*2)\b/.test(lower)) return 'Growth';
  return 'Unassigned';
}

const lastFirebaseCustomerHydration = new Map<string, number>();

async function hydrateWorkspaceCustomersFromFirebase(ctx: FirebaseRequestContext | null): Promise<void> {
  if (!ctx || !firebaseBackend.isReady(ctx)) return;
  const now = Date.now();
  const last = lastFirebaseCustomerHydration.get(ctx.workspaceId) || 0;
  if (now - last < 15000) return;
  lastFirebaseCustomerHydration.set(ctx.workspaceId, now);

  try {
    const remoteCustomers = await firebaseBackend.customers.list(ctx);
    if (remoteCustomers.length === 0) return;

    for (const rc of remoteCustomers) {
      const idx = customersDatabase.findIndex(
        c => (c.workspaceId || 'ws-default') === ctx.workspaceId && (c.id === rc.id || c.customerId === rc.id)
      );
      if (idx >= 0) {
        const localCust = customersDatabase[idx];
        const mergedPlan =
          localCust.plan === 'Unassigned' && (!rc.updated_at || (localCust.lastAnalyzedAt && localCust.lastAnalyzedAt >= rc.updated_at))
            ? 'Unassigned'
            : rc.plan;
        customersDatabase[idx] = { ...localCust, ...rc, plan: mergedPlan };
      } else {
        customersDatabase.push(rc);
      }
    }
  } catch (err: any) {
    console.warn('[Firebase Hydration Warning] Customers:', err?.message || 'skipped');
  }
}

/**
 * Synchronous backward-compatible user getter
 */
function getAuthUser(req: express.Request): DbUser | null {
  if ((req as any).user) return (req as any).user;
  const token = extractAuthToken(req) ||
    (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null) ||
    (req.headers['x-session-token'] as string);

  if (!token) return null;
  const sess = sessionsDatabase.get(token);
  if (sess && sess.expiresAt > Date.now()) {
    return usersDatabase.find(u => u.id === sess.userId) || null;
  }
  return null;
}

class ForbiddenWorkspaceError extends Error {
  public readonly status = 403;
  public readonly code = 'FORBIDDEN';
  constructor(message = 'Access denied: You do not have permission to access this workspace.') {
    super(message);
    this.name = 'ForbiddenWorkspaceError';
  }
}

/**
 * Strictly verifies workspace authorization to prevent IDOR and cross-tenant leakage (Area 1, 17)
 */
async function resolveAuthorizedWorkspace(req: express.Request, user: DbUser): Promise<string> {
  const userWorkspaceId = user.workspace_id;
  const requested = ((req.headers['x-workspace-id'] as string) || (req.query.workspaceId as string) || '').trim();

  if (!requested || requested === userWorkspaceId) {
    return userWorkspaceId;
  }

  // Cross-tenant check: User must be a verified member of the requested workspace
  const isMember = await db.workspaceMembers.isMember(requested, user.id);
  if (isMember) {
    return requested;
  }

  // Check if user is the direct owner
  const ws = await db.workspaces.getById(requested);
  if (ws && ws.owner_id === user.id) {
    return requested;
  }

  console.warn(`[IDOR Protection] User ${user.id} denied access to foreign workspace "${requested}".`);
  throw new ForbiddenWorkspaceError();
}

/**
 * Mandatory Server-Verified Authentication Middleware (Area 2, 3, 17)
 */
async function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  try {
    const user = await resolveAuthUser(req);
    if (!user) {
      const authErrorCode = (req as any).authErrorCode;
      if (authErrorCode === 'auth/id-token-expired') {
        res.setHeader('X-Auth-Error', 'id-token-expired');
      }
      return res.status(401).json({
        success: false,
        error:
          authErrorCode === 'auth/id-token-expired'
            ? 'Session token expired. Refreshing authentication...'
            : 'Authentication required. Please sign in to access this resource.',
        code: authErrorCode === 'auth/id-token-expired' ? 'ID_TOKEN_EXPIRED' : 'UNAUTHORIZED'
      });
    }

    const targetWorkspace = await resolveAuthorizedWorkspace(req, user);
    (req as any).user = user;
    (req as any).workspaceId = targetWorkspace;
    next();
  } catch (err: any) {
    if (err instanceof ForbiddenWorkspaceError || err?.status === 403) {
      return res.status(403).json({
        success: false,
        error: err?.message || 'Access denied: You do not have permission to access this workspace.',
        code: 'FORBIDDEN'
      });
    }
    return res.status(401).json({
      success: false,
      error: 'Session invalid or expired. Please sign in again.',
      code: 'UNAUTHORIZED'
    });
  }
}

/**
 * Mandatory Server-Verified Admin Role Middleware (Area 5, 7)
 */
async function isUserWorkspaceAdmin(user: DbUser, workspaceId: string): Promise<boolean> {
  const isSysAdmin = user.role === 'Admin';
  const isWsAdmin = await db.workspaceMembers.hasRole(workspaceId, user.id, ['owner', 'admin']);
  const isWsOwner = (await db.workspaces.getById(workspaceId))?.owner_id === user.id;
  return Boolean(isSysAdmin || isWsAdmin || isWsOwner || isPlatformAdminUser(user));
}

async function requireWorkspaceAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  await requireAuth(req, res, async () => {
    const user = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;

    if (!(await isUserWorkspaceAdmin(user, workspaceId))) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: Administrator privileges required.',
        code: 'FORBIDDEN'
      });
    }

    next();
  });
}

async function getWorkspaceIntegrations(workspaceId: string): Promise<IntegrationStatus[]> {
  return buildWorkspaceIntegrationsList(workspaceId);
}

async function upsertSyncedWorkspaceCustomers(
  workspaceId: string,
  syncedCustomers: Customer[],
  fbCtx: FirebaseRequestContext | null,
  options?: { strictPersistence?: boolean }
): Promise<number> {
  if (!Array.isArray(syncedCustomers) || syncedCustomers.length === 0) return 0;
  const persistedCustomers: Customer[] = [];
  for (const sc of syncedCustomers) {
    const cust: Customer = {
      ...sc,
      workspaceId,
      isDemo: false
    };
    const existingIdx = customersDatabase.findIndex(
      (c) => (c.workspaceId || 'ws-default') === workspaceId && (c.id === cust.id || c.customerId === cust.customerId || c.email.toLowerCase() === cust.email.toLowerCase())
    );
    const previousSnapshot = existingIdx >= 0 ? customersDatabase[existingIdx] : null;
    let nextCustomer: Customer;
    if (existingIdx >= 0 && previousSnapshot) {
      const merged = mergeCustomerPreservingMeasuredTelemetry(previousSnapshot, cust);
      const scored = computeAnalyticsAwareRiskScore(merged);
      const urgency = assessUrgency({ ...merged, riskScore: scored.riskScore, riskCategory: scored.riskCategory });
      const evidence = buildEvidenceSummary({ ...merged, riskScore: scored.riskScore, riskCategory: scored.riskCategory }, urgency);
      const nextActionInfo = selectSpecificNextAction({ ...merged, riskScore: scored.riskScore, riskCategory: scored.riskCategory }, urgency);
      nextCustomer = {
        ...merged,
        id: previousSnapshot.id,
        riskScore: scored.riskScore,
        riskCategory: scored.riskCategory,
        riskConfidence: scored.riskConfidence,
        scoringSource: scored.scoringSource,
        analysisOrigin: scored.analysisOrigin,
        churnProbability: scored.churnProbability,
        topFactors: scored.topFactors,
        urgencyLevel: urgency.level,
        urgencyLabel: urgency.label,
        actionWindow: urgency.actionWindow,
        urgencyReason: urgency.primaryReason,
        evidencePoints: evidence.evidencePoints,
        missingSignals: evidence.missingSignals,
        behavioralBaselineContext: evidence.behavioralBaselineContext,
        recommendedAction: nextActionInfo.concreteNextAction,
        isAiAnalyzed: false
      };
      customersDatabase[existingIdx] = nextCustomer;
    } else {
      nextCustomer = cust;
      customersDatabase.unshift(nextCustomer);
    }
    persistedCustomers.push(nextCustomer);
    if (options?.strictPersistence) {
      try {
        await db.customers.upsert(workspaceId, nextCustomer);
      } catch (err) {
        if (existingIdx >= 0 && previousSnapshot) {
          customersDatabase[existingIdx] = previousSnapshot;
        } else {
          const addedIdx = customersDatabase.indexOf(nextCustomer);
          if (addedIdx >= 0) customersDatabase.splice(addedIdx, 1);
        }
        throw err;
      }
    } else {
      await db.customers.upsert(workspaceId, nextCustomer).catch(() => {});
    }
  }
  if (fbCtx && persistedCustomers.length > 0) {
    await firebaseBackend.customers.batchUpsert(fbCtx, persistedCustomers).catch(() => {});
  }
  return syncedCustomers.length;
}

let dailyAlerts: Array<DailyAlert & { workspaceId?: string }> = [
  {
    id: 'alert-today',
    workspaceId: 'ws-default',
    timestamp: new Date().toISOString(),
    title: 'Daily 9:00 AM Digest: 5 customers moved to high-risk today',
    customersCount: 5,
    mrrAtRisk: 9200,
    customers: [
      { id: 'cust-001', name: 'Acme Corp', score: 92, mrr: 2400, action: 'Executive Sponsor Outreach + Emergency Bug Fix' },
      { id: 'cust-002', name: 'TechStart Inc', score: 78, mrr: 890, action: 'Offer 20% Annual Contract Discount + Custom CSV Consultation' },
      { id: 'cust-004', name: 'HyperScale', score: 86, mrr: 1800, action: 'Urgent Founder 1-on-1 Call + Resolve Billing' },
      { id: 'cust-005', name: 'DevFlow Systems', score: 87, mrr: 730, action: 'Re-engage Tech Lead with Architecture Audit' },
      { id: 'cust-006', name: 'DataPulse Analytics', score: 88, mrr: 1950, action: 'Schedule Executive Escalation Call' }
    ],
    sentViaEmail: true,
    sentViaSlack: true
  },
  {
    id: 'alert-yesterday',
    workspaceId: 'ws-default',
    timestamp: new Date(Date.now() - 86400000).toISOString(),
    title: 'Daily 9:00 AM Digest: 3 customers reached critical threshold',
    customersCount: 3,
    mrrAtRisk: 4750,
    customers: [
      { id: 'cust-001', name: 'Acme Corp', score: 89, mrr: 2400, action: 'Send check-in email & review ticket' },
      { id: 'cust-007', name: 'CloudMatrix', score: 89, mrr: 810, action: 'Offer 15% concession' },
      { id: 'cust-008', name: 'ApexMetrics', score: 90, mrr: 1540, action: 'Schedule executive call' }
    ],
    sentViaEmail: true,
    sentViaSlack: true
  }
];

// Lazy Gemini Client
let aiClient: GoogleGenAI | null = null;
function getGenAI(): GoogleGenAI | null {
  if (!aiClient && process.env.GEMINI_API_KEY) {
    try {
      aiClient = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });
    } catch (err) {
      console.warn('Failed to initialize GoogleGenAI with key:', err);
    }
  }
  return aiClient;
}

// ----------------------------------------------------
// RESILIENT GEMINI ENGINE & MODEL FALLBACK
// Seamlessly absorbs 503 UNAVAILABLE, 429 rate limit,
// and high-demand spikes with retries & secondary models
// ----------------------------------------------------
const RESILIENT_GEMINI_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest'];

async function generateContentWithResilience(
  ai: GoogleGenAI | null,
  params: {
    model?: string;
    contents: any;
    config?: any;
  }
): Promise<{ text: string; modelUsed: string } | null> {
  if (!ai) return null;

  const requestedModel = params.model || 'gemini-3.1-flash-lite';
  const modelsToTry = [
    requestedModel,
    ...RESILIENT_GEMINI_MODELS.filter(m => m !== requestedModel)
  ];

  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const currentModel = modelsToTry[mIdx];
    // Retry up to 2 times for transient capacity spikes
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('TIMEOUT_503')), 6500)
        );
        const response = await Promise.race([
          ai.models.generateContent({
            ...params,
            model: currentModel
          }),
          timeoutPromise
        ]);
        const text = response.text?.trim() || '';
        if (text) {
          return { text, modelUsed: currentModel };
        }
      } catch {
        // Transparently absorb 503 / 429 capacity blips with brief jitter and advance
        await new Promise(r => setTimeout(r, 120 * (attempt + 1)));
      }
    }
  }

  return null;
}

// Helper: In-memory PDF text extractor using flate streams & standard PDF text operators
function extractTextFromPdf(pdfBuffer: Buffer): string {
  let extractedText = '';
  try {
    const rawStr = pdfBuffer.toString('latin1');
    
    // 1. Scan plain text Tj / TJ operators
    const tjMatches = rawStr.match(/\(([^)]+)\)\s*(?:Tj|'|")/g) || [];
    for (const m of tjMatches) {
      const matchText = m.replace(/\s*(?:Tj|'|")$/, '').slice(1, -1);
      if (matchText.trim().length > 1) {
        extractedText += ' ' + matchText;
      }
    }

    // 2. Scan FlateDecode streams for compressed text
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamRegex.exec(rawStr)) !== null) {
      try {
        const streamData = match[1];
        const decompressed = zlib.inflateSync(Buffer.from(streamData, 'binary'));
        const decStr = decompressed.toString('latin1');
        
        const innerTj = decStr.match(/\(([^)]+)\)\s*(?:Tj|'|")/g) || [];
        for (const m of innerTj) {
          const matchText = m.replace(/\s*(?:Tj|'|")$/, '').slice(1, -1);
          if (matchText.trim().length > 1) {
            extractedText += ' ' + matchText;
          }
        }

        const arrayMatches = decStr.match(/\[(.*?)\]\s*TJ/g) || [];
        for (const am of arrayMatches) {
          const innerStrings = am.match(/\(([^)]+)\)/g) || [];
          for (const s of innerStrings) {
            extractedText += ' ' + s.slice(1, -1);
          }
        }
      } catch {
        // Stream may not be flate compressed or partial, continue
      }
    }
  } catch {
    // Ignore extraction errors
  }
  return extractedText.trim();
}

// Helper: Fallback algorithmic churn scoring when Gemini API key is unset or rate limited
function calculateFallbackChurn(customer: Customer) {
  const result = computeAnalyticsAwareRiskScore(customer);
  return {
    riskScore: result.riskScore,
    previousRiskScore: result.previousRiskScore,
    riskScoreDelta: result.riskScoreDelta,
    riskCategory: result.riskCategory,
    riskConfidence: result.riskConfidence,
    scoringSource: result.scoringSource,
    analysisOrigin: result.analysisOrigin,
    riskDataSource: result.riskDataSource,
    urgencyLevel: result.urgencyLevel,
    urgencyLabel: result.urgencyLabel,
    actionWindow: result.actionWindow,
    urgencyReason: result.urgencyReason,
    topFactors: result.topFactors.slice(0, 3),
    churnProbability: result.churnProbability,
    recommendedAction: result.recommendedAction
  };
}

function enrichCustomerWithAttentionMetadata(customer: Customer): Customer {
  const urgency = assessUrgency(customer);
  const originInfo = resolveAnalysisOrigin(customer);
  const evidence = buildEvidenceSummary(customer, urgency);
  return {
    ...customer,
    urgencyLevel: urgency.level,
    urgencyLabel: urgency.label,
    actionWindow: urgency.actionWindow,
    urgencyReason: urgency.primaryReason,
    analysisOrigin: originInfo.origin,
    evidencePoints: evidence.evidencePoints,
    missingSignals: evidence.missingSignals,
    behavioralBaselineContext: evidence.behavioralBaselineContext
  };
}

function mapDbRetentionMessageToClient(row: DbRetentionMessage): RetentionMessage {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    customerId: row.customer_id,
    customerName: row.customer_name || 'Customer',
    companyName: row.company_name || undefined,
    customerEmail: row.customer_email || '',
    customerPhone: row.customer_phone || undefined,
    channel: row.channel,
    subject: row.subject ?? undefined,
    content: row.content,
    generatedSubject: row.generated_subject ?? undefined,
    generatedContent: row.generated_content ?? undefined,
    contentSource: row.content_source,
    isUserEdited: row.is_user_edited,
    editedAt: row.edited_at || undefined,
    editedBy: row.edited_by_email || undefined,
    purpose: row.purpose || undefined,
    lifecycleKey: row.lifecycle_key || undefined,
    reason: row.reason || '',
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedAt: row.approved_at || undefined,
    approvedBy: row.approved_by_email || undefined,
    revokedAt: row.revoked_at || undefined,
    revokedBy: row.revoked_by_email || undefined,
    rejectedAt: row.rejected_at || undefined,
    rejectedBy: row.rejected_by_email || undefined,
    copiedAt: row.copied_at || undefined,
    queuedAt: row.queued_at || undefined,
    sentAt: row.sent_at || undefined,
    sentVia: (row.sent_via as RetentionMessage['sentVia']) || undefined,
    providerMessageId: row.provider_message_id || undefined,
    deliveryStatus: (row.delivery_status as RetentionMessage['deliveryStatus']) || undefined,
    failedAt: row.failed_at || undefined,
    failureReason: row.failure_reason || undefined,
    lastAttemptAt: row.last_attempt_at || undefined,
    reconciledAt: row.reconciled_at || undefined,
    reconciledBy: row.reconciled_by_email || undefined,
    reconciliationNote: row.reconciliation_note || undefined,
    mrrProtected: row.mrr_protected ?? undefined
  };
}

async function collectWorkspaceExistingMessages(
  workspaceId: string,
  previousBrief?: WeeklyAttentionBrief | null
): Promise<RetentionMessage[]> {
  // Key by canonical message ID so multiple legitimate messages for the same (customerId, channel)
  // (e.g. a weekly brief draft vs a quick_email / follow_up message) NEVER overwrite each other.
  const byId = new Map<string, RetentionMessage>();

  const mergeStatusAndMetadata = (
    customerId: string,
    channel: 'whatsapp' | 'email',
    incoming: {
      id?: string;
      status: RetentionMessage['status'];
      subject?: string;
      content?: string;
      reason?: string;
      purpose?: string;
      lifecycleKey?: string;
      customerName?: string;
      customerEmail?: string;
      customerPhone?: string;
      isUserEdited?: boolean;
      contentSource?: 'generated' | 'user_edited';
      createdAt?: string;
      updatedAt?: string;
      approvedAt?: string;
      approvedBy?: string;
      sentVia?: RetentionMessage['sentVia'];
      deliveryStatus?: RetentionMessage['deliveryStatus'];
      providerMessageId?: string;
      sentAt?: string;
      queuedAt?: string;
      failedAt?: string;
      failureReason?: string;
      lastAttemptAt?: string;
      reconciledAt?: string;
      reconciledBy?: string;
      reconciliationNote?: string;
    },
    allowStatusOverride: boolean = false
  ) => {
    if (!customerId) return;
    const canonicalId =
      incoming.id ||
      buildCanonicalMessageId(workspaceId, customerId, channel, incoming.lifecycleKey);
    const existing = byId.get(canonicalId);
    if (!existing) {
      byId.set(canonicalId, {
        id: canonicalId,
        workspaceId,
        customerId,
        customerName: incoming.customerName || customerId,
        customerEmail: incoming.customerEmail || '',
        customerPhone: incoming.customerPhone,
        channel,
        subject: incoming.subject,
        content: incoming.content || '',
        contentSource: incoming.isUserEdited || incoming.contentSource === 'user_edited' ? 'user_edited' : 'generated',
        isUserEdited: Boolean(incoming.isUserEdited || incoming.contentSource === 'user_edited'),
        purpose: incoming.purpose,
        lifecycleKey: incoming.lifecycleKey,
        reason: incoming.reason || '',
        status: incoming.status,
        createdAt: incoming.createdAt || new Date().toISOString(),
        updatedAt: incoming.updatedAt,
        approvedAt: incoming.approvedAt,
        approvedBy: incoming.approvedBy,
        sentVia: incoming.sentVia,
        deliveryStatus: incoming.deliveryStatus,
        providerMessageId: incoming.providerMessageId,
        sentAt: incoming.sentAt,
        queuedAt: incoming.queuedAt,
        failedAt: incoming.failedAt,
        failureReason: incoming.failureReason,
        lastAttemptAt: incoming.lastAttemptAt,
        reconciledAt: incoming.reconciledAt,
        reconciledBy: incoming.reconciledBy,
        reconciliationNote: incoming.reconciliationNote
      });
      return;
    }

    // Preserve edited content/subject verbatim; never overwrite non-empty existing content with empty stub.
    const nextIsEdited = Boolean(existing.isUserEdited || incoming.isUserEdited || existing.contentSource === 'user_edited' || incoming.contentSource === 'user_edited');
    const keepExistingContent = Boolean(existing.content && (existing.isUserEdited || !incoming.content));
    const nextContent = keepExistingContent ? existing.content : (incoming.content || existing.content);
    const nextSubject = (existing.subject !== undefined && existing.subject !== '' && (existing.isUserEdited || !incoming.subject))
      ? existing.subject
      : (incoming.subject || existing.subject);

    // Choose higher-precedence status unless caller explicitly overrides (authoritative queue/approval log).
    const nextStatus = allowStatusOverride || getMessageStatusPrecedence(incoming.status) > getMessageStatusPrecedence(existing.status)
      ? incoming.status
      : existing.status;

    byId.set(canonicalId, {
      ...existing,
      id: canonicalId,
      subject: nextSubject,
      content: nextContent,
      contentSource: nextIsEdited ? 'user_edited' : 'generated',
      isUserEdited: nextIsEdited,
      reason: existing.reason || incoming.reason || '',
      purpose: existing.purpose || incoming.purpose,
      lifecycleKey: existing.lifecycleKey || incoming.lifecycleKey,
      status: nextStatus,
      approvedAt: incoming.approvedAt || existing.approvedAt,
      approvedBy: incoming.approvedBy || existing.approvedBy,
      sentVia: incoming.sentVia || existing.sentVia,
      deliveryStatus: incoming.deliveryStatus || existing.deliveryStatus,
      providerMessageId: incoming.providerMessageId || existing.providerMessageId,
      sentAt: incoming.sentAt || existing.sentAt,
      queuedAt: incoming.queuedAt || existing.queuedAt,
      failedAt: incoming.failedAt || existing.failedAt,
      failureReason: incoming.failureReason ?? existing.failureReason,
      lastAttemptAt: incoming.lastAttemptAt || existing.lastAttemptAt,
      reconciledAt: incoming.reconciledAt || existing.reconciledAt,
      reconciledBy: incoming.reconciledBy || existing.reconciledBy,
      reconciliationNote: incoming.reconciliationNote || existing.reconciliationNote
    });
  };

  // 1. Durable retention_messages rows (preserves canonical ID, edited subject/body, provenance, lifecycleKey, and status)
  try {
    const persistedMessages = await db.retentionMessages.listByWorkspace(workspaceId);
    for (const row of persistedMessages) {
      mergeStatusAndMetadata(row.customer_id, row.channel, mapDbRetentionMessageToClient(row), true);
    }
  } catch {
    // non-fatal
  }

  // 2. Durable outbound queue rows (authoritative for sent/delivery_unknown/sending/queued/failed transitions)
  try {
    const queueItems = await listQueueItemsAsync(workspaceId);
    for (const q of queueItems) {
      const normalizedStatus = normalizeMessageStatus(q.status);
      if (
        normalizedStatus === 'sent' ||
        normalizedStatus === 'delivery_unknown' ||
        normalizedStatus === 'sending' ||
        normalizedStatus === 'queued' ||
        normalizedStatus === 'failed'
      ) {
        mergeStatusAndMetadata(q.customerId, q.channel, {
          id: q.messageId,
          status: normalizedStatus,
          subject: q.subject,
          content: q.content,
          customerName: q.customerName,
          customerEmail: q.recipientEmail,
          customerPhone: q.recipientPhone,
          providerMessageId: q.providerMessageId,
          deliveryStatus: normalizedStatus === 'delivery_unknown' ? 'unknown' : normalizedStatus === 'failed' ? 'failed' : undefined,
          sentAt: q.sentAt,
          queuedAt: q.queuedAt,
          failedAt: q.failedAt,
          failureReason: q.error
        }, true);
      }
    }
  } catch {
    // non-fatal
  }

  // 3. Server-side message approval registry (authoritative for sent/sending/approved)
  try {
    const approvals = await db.messageApprovals.listByWorkspace(workspaceId);
    for (const a of approvals) {
      if (a.status === 'sent' || a.status === 'sending' || a.status === 'approved') {
        const existing = byId.get(a.message_id);
        const override =
          a.status === 'sent' ||
          (a.status === 'sending' && existing?.status !== 'delivery_unknown') ||
          !existing ||
          (existing.status !== 'queued' && existing.status !== 'sent' && existing.status !== 'sending' && existing.status !== 'delivery_unknown');
        mergeStatusAndMetadata(a.customer_id, a.channel, {
          id: a.message_id,
          status: a.status,
          subject: a.subject || undefined,
          approvedAt: a.approved_at,
          approvedBy: a.approved_by_email,
          sentAt: a.sent_at || undefined,
          providerMessageId: a.provider_message_id || undefined
        }, override);
      }
    }
  } catch {
    // non-fatal
  }

  // 4. Fallback: preserve prior brief states & edited drafts (including 'delivery_unknown', 'rejected', and 'copied')
  if (previousBrief && Array.isArray(previousBrief.top5)) {
    for (const item of previousBrief.top5) {
      const custId = item.customer?.id || (item as any).customerId;
      if (!custId) continue;
      if (item.whatsappDraftStatus && item.whatsappDraftStatus !== 'ready') {
        mergeStatusAndMetadata(custId, 'whatsapp', {
          id: item.whatsappMessageId,
          status: normalizeMessageStatus(item.whatsappDraftStatus),
          content: item.whatsappDraft,
          contentSource: item.whatsappContentSource,
          isUserEdited: item.whatsappContentSource === 'user_edited'
        });
      } else if (item.whatsappContentSource === 'user_edited' && item.whatsappDraft) {
        mergeStatusAndMetadata(custId, 'whatsapp', {
          id: item.whatsappMessageId,
          status: normalizeMessageStatus(item.whatsappDraftStatus || 'ready'),
          content: item.whatsappDraft,
          contentSource: 'user_edited',
          isUserEdited: true
        });
      }
      if (item.emailDraftStatus && item.emailDraftStatus !== 'ready') {
        mergeStatusAndMetadata(custId, 'email', {
          id: item.emailMessageId,
          status: normalizeMessageStatus(item.emailDraftStatus),
          subject: item.emailSubject,
          content: item.emailDraft,
          contentSource: item.emailContentSource,
          isUserEdited: item.emailContentSource === 'user_edited'
        });
      } else if (item.emailContentSource === 'user_edited' && item.emailDraft) {
        mergeStatusAndMetadata(custId, 'email', {
          id: item.emailMessageId,
          status: normalizeMessageStatus(item.emailDraftStatus || 'ready'),
          subject: item.emailSubject,
          content: item.emailDraft,
          contentSource: 'user_edited',
          isUserEdited: true
        });
      }
    }
  }

  return Array.from(byId.values());
}

const workspaceBriefRefreshLocks = new Map<string, Promise<unknown>>();

async function computeAndPersistWorkspaceWeeklyBrief(
  workspaceId: string,
  options?: {
    resetGeneratedAt?: boolean;
    tone?: 'Empathetic' | 'Professional' | 'Direct';
    senderName?: string;
    strictPersistence?: boolean;
  }
): Promise<WeeklyAttentionBrief> {
  const previousLock = workspaceBriefRefreshLocks.get(workspaceId) || Promise.resolve();
  const run = previousLock
    .catch(() => {})
    .then(async () => {
      const previousBrief = (await db.weeklyBriefs.getLatest(workspaceId).catch(() => null)) as WeeklyAttentionBrief | null;
      let workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === workspaceId);

      if (workspaceCustomers.length === 0) {
        try {
          const dbCustomers = await db.customers.listByWorkspace(workspaceId);
          if (dbCustomers.length > 0) {
            for (const c of dbCustomers) {
              if (!customersDatabase.some(existing => (existing.workspaceId || 'ws-default') === workspaceId && existing.id === c.id)) {
                customersDatabase.push(c);
              }
            }
            workspaceCustomers = dbCustomers;
          }
        } catch (err) {
          if (options?.strictPersistence) throw err;
        }
      }

      const existingMessages = await collectWorkspaceExistingMessages(workspaceId, previousBrief);
      const brief = buildWeeklyAttentionBrief({
        customers: workspaceCustomers,
        workspaceId,
        tone: options?.tone || 'Empathetic',
        existingMessages,
        senderName: options?.senderName || 'Customer Success Team',
        existingBriefId: db.weeklyBriefs.buildId(workspaceId),
        generatedAt: options?.resetGeneratedAt ? new Date().toISOString() : previousBrief?.generatedAt,
        maxResults: WEEKLY_TOP_LIMIT
      });

      // Persist canonical message drafts (upsertGenerated never overwrites user edits or active/rejected/sent statuses)
      for (const item of brief.top5) {
        const cust = item.customer;
        const waId = item.whatsappMessageId || buildCanonicalMessageId(workspaceId, cust.id, 'whatsapp');
        const emId = item.emailMessageId || buildCanonicalMessageId(workspaceId, cust.id, 'email');
        try {
          await db.retentionMessages.upsertGenerated({
            id: waId,
            workspaceId,
            customerId: cust.id,
            customerName: cust.name || cust.company_name || 'Customer',
            companyName: cust.company_name || null,
            customerEmail: cust.email || '',
            customerPhone: (cust as any).phone || (cust as any).customerPhone || null,
            channel: 'whatsapp',
            content: item.whatsappDraft,
            purpose: item.recommendedAction,
            reason: item.whyAtRisk,
            mrrProtected: item.revenueAtRisk,
            createdAt: brief.generatedAt
          });
          await db.retentionMessages.upsertGenerated({
            id: emId,
            workspaceId,
            customerId: cust.id,
            customerName: cust.name || cust.company_name || 'Customer',
            companyName: cust.company_name || null,
            customerEmail: cust.email || '',
            customerPhone: (cust as any).phone || (cust as any).customerPhone || null,
            channel: 'email',
            subject: item.emailSubject,
            content: item.emailDraft,
            purpose: item.recommendedAction,
            reason: item.whyAtRisk,
            mrrProtected: item.revenueAtRisk,
            createdAt: brief.generatedAt
          });
        } catch (msgErr) {
          if (options?.strictPersistence) throw msgErr;
          console.warn('[Retention Message Persist Warning]', (msgErr as any)?.message || msgErr);
        }
      }

      if (options?.strictPersistence) {
        await db.weeklyBriefs.upsert(workspaceId, brief);
      } else {
        await db.weeklyBriefs.upsert(workspaceId, brief).catch((err) => {
          console.warn('[Weekly Brief Persistence Warning]', err?.message || err);
        });
      }

      return brief;
    });

  workspaceBriefRefreshLocks.set(workspaceId, run);
  try {
    return await run;
  } finally {
    if (workspaceBriefRefreshLocks.get(workspaceId) === run) {
      workspaceBriefRefreshLocks.delete(workspaceId);
    }
  }
}

async function persistCustomerAndRefreshWeeklyBrief(
  workspaceId: string,
  customer: Customer,
  previousSnapshot: Customer,
  fbCtx: FirebaseRequestContext | null
): Promise<WeeklyAttentionBrief> {
  try {
    await db.customers.upsert(workspaceId, customer);
  } catch (err) {
    Object.keys(customer).forEach((k) => delete (customer as any)[k]);
    Object.assign(customer, previousSnapshot);
    throw err;
  }

  if (fbCtx) {
    await firebaseBackend.customers.upsert(fbCtx, customer).catch(() => {});
  }

  return await computeAndPersistWorkspaceWeeklyBrief(workspaceId, { strictPersistence: true });
}

// Helper: Strict CSV date parser preventing silent V8 calendar rollover (e.g., 2026-02-30) and flagging ambiguous DD/MM vs MM/DD formats
export interface CsvDateParseResult {
  valid: boolean;
  normalized?: string; // YYYY-MM-DD
  reason?: string;
  isAmbiguous?: boolean;
}

export function parseCsvDateStrict(raw: string): CsvDateParseResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'Empty date value' };
  }

  const verifyCalendarYmd = (year: number, month: number, day: number): CsvDateParseResult => {
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      return { valid: false, reason: `Year ${year} is out of valid range (1970-2100)` };
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return { valid: false, reason: `Invalid month ${month} (expected 01-12)` };
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { valid: false, reason: `Invalid day ${day} (expected 01-31)` };
    }
    const utcMs = Date.UTC(year, month - 1, day);
    const dt = new Date(utcMs);
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return { valid: false, reason: `Non-existent calendar date "${trimmed}"` };
    }
    const normalized = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { valid: true, normalized };
  };

  // 1. Strict ISO date: YYYY-MM-DD (optionally followed by time T... or space HH:mm)
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const base = verifyCalendarYmd(y, m, d);
    if (!base.valid) return base;
    if (trimmed.includes('T') || trimmed.includes(':')) {
      const ts = Date.parse(trimmed);
      if (Number.isNaN(ts)) {
        return { valid: false, reason: `Malformed timestamp "${trimmed}"` };
      }
    }
    return base;
  }

  // 2. Slash / dash numeric date: DD/MM/YYYY or MM/DD/YYYY
  const numericMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(trimmed);
  if (numericMatch) {
    const a = Number(numericMatch[1]);
    const b = Number(numericMatch[2]);
    const y = Number(numericMatch[3]);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b) {
      return {
        valid: false,
        isAmbiguous: true,
        reason: `Ambiguous date format "${trimmed}" (could be DD/MM/YYYY or MM/DD/YYYY; use ISO YYYY-MM-DD)`
      };
    }
    if (a > 12 && b >= 1 && b <= 12) {
      return verifyCalendarYmd(y, b, a); // DD/MM/YYYY unambiguous
    }
    if (b > 12 && a >= 1 && a <= 12) {
      return verifyCalendarYmd(y, a, b); // MM/DD/YYYY unambiguous
    }
    if (a === b && a >= 1 && a <= 12) {
      return verifyCalendarYmd(y, a, b); // e.g. 05/05/2026 unambiguous
    }
    return { valid: false, reason: `Invalid date "${trimmed}"` };
  }

  // 3. Two-digit year slash/dash (always reject as ambiguous)
  if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2}$/.test(trimmed)) {
    return {
      valid: false,
      isAmbiguous: true,
      reason: `Ambiguous short-year date format "${trimmed}" (use ISO YYYY-MM-DD)`
    };
  }

  // 4. Reject pure numbers / junk strings before attempting Date.parse
  if (/^\d+$/.test(trimmed) || !/[a-zA-Z]/.test(trimmed)) {
    return { valid: false, reason: `Malformed date "${trimmed}" (use ISO YYYY-MM-DD)` };
  }

  // 5. Named-month formats like "Jun 15, 2026" or "15 June 2026"
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    return { valid: false, reason: `Malformed date "${trimmed}" (use ISO YYYY-MM-DD)` };
  }
  const dt = new Date(parsedMs);
  return verifyCalendarYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

// ----------------------------------------------------
// API ROUTES
// ----------------------------------------------------

// 1. Health check (fast liveness probe — never touches remote DB)
app.get(['/health', '/healthz'], (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'churnveda',
    bootComplete: isBootComplete,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/health', (_req, res) => {
  const dbInfo = getDatabaseStatusInfo();
  res.status(200).json({
    status: 'ok',
    bootComplete: isBootComplete,
    dbReady: dbInfo.initialized && !dbBootError,
    timestamp: new Date().toISOString()
  });
});

// Readiness probe reports whether database initialization finished cleanly (zero secrets)
app.get(['/ready', '/api/ready'], (_req, res) => {
  const dbInfo = getDatabaseStatusInfo();
  const ready = isBootComplete && dbInfo.initialized && !dbBootError;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'initializing',
    bootComplete: isBootComplete,
    db: {
      initialized: dbInfo.initialized,
      engine: dbInfo.engine,
      schemaVersion: dbInfo.schemaVersion,
      available: Boolean(dbInfo.initialized && !dbBootError)
    },
    timestamp: new Date().toISOString()
  });
});

// Internal DB diagnostic route disabled in customer-facing API
app.all('/api/admin/db-test', (_req, res) => {
  res.status(404).json({ success: false, error: 'Endpoint not found' });
});

// 2. Customers List with filtering, sorting, pagination (TENANT ISOLATED - Area 1, 2, 17)
app.get('/api/customers', requireAuth, async (req, res) => {
  await hydrateWorkspaceCustomersFromFirebase(getFirebaseCtx(req));
  const {
    search,
    riskLevel,
    mrrRange,
    plan,
    factor,
    sortBy = 'riskScore',
    sortOrder = 'desc',
    page = '1',
    limit = '50'
  } = req.query as Record<string, string>;

  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;

  // Filter customers strictly by authenticated tenant workspace
  let filtered = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);

  // Search filter
  if (search && search.trim() !== '') {
    const q = search.toLowerCase().trim();
    filtered = filtered.filter(c =>
      c.name.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      c.companyDomain.toLowerCase().includes(q)
    );
  }

  // Risk Level filter
  if (riskLevel && riskLevel !== 'all') {
    filtered = filtered.filter(c => c.riskCategory.toLowerCase() === riskLevel.toLowerCase());
  }

  // MRR Range filter
  if (mrrRange && mrrRange !== 'all') {
    if (mrrRange === '<500') filtered = filtered.filter(c => c.mrr < 500);
    else if (mrrRange === '500-1500') filtered = filtered.filter(c => c.mrr >= 500 && c.mrr <= 1500);
    else if (mrrRange === '>1500') filtered = filtered.filter(c => c.mrr > 1500);
  }

  // Plan filter
  if (plan && plan !== 'all') {
    filtered = filtered.filter(c => (c.plan || 'Unassigned').toLowerCase() === plan.toLowerCase());
  }

  // Factor filter
  if (factor && factor !== 'all') {
    filtered = filtered.filter(c => {
      if (factor === 'payment') return c.paymentStatus !== 'Current';
      if (factor === 'usage') {
        const loginDays = isUsableTelemetryNumber(c, 'lastLoginDays', c.lastLoginDays) ? c.lastLoginDays : null;
        const usageTrend = isUsableTelemetryNumber(c, 'usageTrendPercentage', c.usageTrendPercentage) ? c.usageTrendPercentage : null;
        return (loginDays !== null && loginDays > 14) || (usageTrend !== null && usageTrend < -30);
      }
      if (factor === 'support') {
        const tickets = isUsableTelemetryNumber(c, 'openTicketsCount', c.openTicketsCount) ? c.openTicketsCount : null;
        return tickets !== null && tickets > 0;
      }
      if (factor === 'email') {
        const openRate = isUsableTelemetryNumber(c, 'emailOpenRate', c.emailOpenRate) ? c.emailOpenRate : null;
        return openRate !== null && openRate < 15;
      }
      return true;
    });
  }

  // Sorting
  filtered.sort((a, b) => {
    let comparison = 0;
    if (sortBy === 'riskScore') comparison = a.riskScore - b.riskScore;
    else if (sortBy === 'mrr') comparison = a.mrr - b.mrr;
    else if (sortBy === 'lastLogin') {
      const aLogin = isUsableTelemetryNumber(a, 'lastLoginDays', a.lastLoginDays) ? a.lastLoginDays : -1;
      const bLogin = isUsableTelemetryNumber(b, 'lastLoginDays', b.lastLoginDays) ? b.lastLoginDays : -1;
      comparison = aLogin - bLogin;
    } else if (sortBy === 'name') comparison = a.name.localeCompare(b.name);
    return sortOrder === 'asc' ? comparison : -comparison;
  });

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.max(1, parseInt(limit, 10) || 50);
  const total = filtered.length;
  const startIndex = (pageNum - 1) * limitNum;
  const paginated = filtered.slice(startIndex, startIndex + limitNum).map(enrichCustomerWithAttentionMetadata);

  res.json({
    customers: paginated,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum)
  });
});

// 3. Customer by ID (TENANT ISOLATED - Area 1, 2, 17)
app.get('/api/customers/:id', requireAuth, (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const customer = customersDatabase.find(
    c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.id === req.params.id || c.customerId === req.params.id)
  );
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  res.json(enrichCustomerWithAttentionMetadata(customer));
});

// 4. Mark Customer Saved / Update status (TENANT ISOLATED - Area 1, 2, 17)
app.patch('/api/customers/:id', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const index = customersDatabase.findIndex(
    c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.id === req.params.id || c.customerId === req.params.id)
  );
  if (index === -1) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  const previousSnapshot: Customer = JSON.parse(JSON.stringify(customersDatabase[index]));
  const { status, savedNotes, recommendedAction, retentionRecommendation } = req.body;
  if (status) {
    customersDatabase[index].status = status;
    if (status === 'saved') {
      customersDatabase[index].savedDate = new Date().toISOString();
      // Drop risk score after saving
      customersDatabase[index].riskScore = Math.max(12, Math.round(customersDatabase[index].riskScore * 0.35));
      customersDatabase[index].risk_score = customersDatabase[index].riskScore;
      customersDatabase[index].riskCategory = getCategory(customersDatabase[index].riskScore);
      customersDatabase[index].risk_level = customersDatabase[index].riskCategory;
      customersDatabase[index].churnProbability = {
        day30: Math.round(customersDatabase[index].riskScore * 0.4),
        day60: Math.round(customersDatabase[index].riskScore * 0.5),
        day90: Math.round(customersDatabase[index].riskScore * 0.6)
      };
    }
  }
  if (savedNotes !== undefined) customersDatabase[index].savedNotes = savedNotes;
  if (recommendedAction) customersDatabase[index].recommendedAction = recommendedAction;
  if (retentionRecommendation) customersDatabase[index].retentionRecommendation = retentionRecommendation;

  const updatedCustomer = customersDatabase[index];
  const fbCtx = getFirebaseCtx(req);
  try {
    await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, updatedCustomer, previousSnapshot, fbCtx);
  } catch (err: any) {
    console.error('[Churnveda DB Error] Failed to persist customer update or weekly brief:', err?.message || err);
    return res.status(500).json({
      success: false,
      code: 'BRIEF_PERSISTENCE_FAILED',
      error: sanitizeErrorMessage(err?.message || 'Failed to persist customer update and weekly brief.')
    });
  }

  res.json(enrichCustomerWithAttentionMetadata(updatedCustomer));
});

// 4B. Single Delete Customer Endpoint with Undo support (Area 1, 2, 5, 17)
app.delete('/api/customers/:id', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  const customerId = req.params.id;

  const idx = customersDatabase.findIndex(
    c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.id === customerId || c.customerId === customerId)
  );

  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'Customer not found' });
  }

  const deletedCustomer = customersDatabase[idx];
  customersDatabase.splice(idx, 1);

  try {
    await Promise.all([
      db.customers.delete(targetWorkspace, customerId),
      fbCtx ? firebaseBackend.customers.delete(fbCtx, customerId).catch(() => {}) : Promise.resolve(),
      db.auditLogs.record({
        workspaceId: targetWorkspace,
        actorId: authUser.id,
        actorEmail: authUser.email,
        action: 'customer.deleted',
        targetType: 'customer',
        targetId: customerId,
        metadata: { customerName: deletedCustomer.name }
      }),
      fbCtx
        ? firebaseBackend.auditLogs.record(fbCtx, {
            action: 'customer.deleted',
            targetType: 'customer',
            targetId: customerId
          }).catch(() => {})
        : Promise.resolve()
    ]);
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});
  } catch (err: any) {
    console.error('[Churnveda DB Error] Failed to delete customer from persistent DB:', err.message);
  }

  res.json({
    success: true,
    message: `${deletedCustomer.company_name || deletedCustomer.name || 'Customer'} deleted successfully.`,
    deletedCustomer
  });
});

// 4C. Bulk Delete Customers Endpoint (Area 1, 2, 5, 17)
app.post('/api/customers/bulk-delete', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;
  const { ids } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ success: false, error: 'No customer IDs provided for bulk deletion' });
  }

  const idSet = new Set(ids);
  const deletedCustomers: Customer[] = [];

  customersDatabase = customersDatabase.filter(c => {
    if ((c.workspaceId || 'ws-default') === targetWorkspace && (idSet.has(c.id) || (c.customerId && idSet.has(c.customerId)))) {
      deletedCustomers.push(c);
      return false;
    }
    return true;
  });

  const fbCtx = getFirebaseCtx(req);
  try {
    await Promise.all([
      db.customers.bulkDelete(targetWorkspace, ids),
      fbCtx ? firebaseBackend.customers.bulkDelete(fbCtx, ids).catch(() => {}) : Promise.resolve(),
      db.auditLogs.record({
        workspaceId: targetWorkspace,
        actorId: authUser.id,
        actorEmail: authUser.email,
        action: 'customer.bulk_deleted',
        targetType: 'customers',
        metadata: { deletedCount: deletedCustomers.length, ids }
      }),
      fbCtx
        ? firebaseBackend.auditLogs.record(fbCtx, {
            action: 'customer.bulk_deleted',
            targetType: 'customers'
          }).catch(() => {})
        : Promise.resolve()
    ]);
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});
  } catch (err: any) {
    console.error('[Churnveda DB Error] Failed to bulk delete customers from persistent DB:', err.message);
  }

  res.json({
    success: true,
    deletedCount: deletedCustomers.length,
    message: `${deletedCustomers.length} customer(s) deleted successfully.`,
    deletedCustomers
  });
});

// 4D. Restore Deleted Customers (Undo Support - Area 1, 2, 17)
app.post('/api/customers/restore', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  const { customers } = req.body;

  if (!Array.isArray(customers) || customers.length === 0) {
    return res.status(400).json({ success: false, error: 'No customer records provided for restoration' });
  }

  const restored: Customer[] = [];

  for (const c of customers) {
    const custRecord: Customer = {
      ...c,
      workspaceId: targetWorkspace,
      customerId: c.customerId || c.customer_id || c.id
    };

    const existingIdx = customersDatabase.findIndex(
      cur => (cur.workspaceId || 'ws-default') === targetWorkspace && (cur.id === custRecord.id || cur.customerId === custRecord.customerId)
    );

    if (existingIdx >= 0) {
      customersDatabase[existingIdx] = custRecord;
    } else {
      customersDatabase.unshift(custRecord);
    }

    try {
      await db.customers.upsert(targetWorkspace, custRecord);
      restored.push(custRecord);
    } catch (err: any) {
      console.error('[Churnveda DB Error] Failed to restore customer:', err.message);
    }
  }

  if (fbCtx && restored.length > 0) {
    await firebaseBackend.customers.batchUpsert(fbCtx, restored).catch(() => {});
  }
  await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});

  res.json({
    success: true,
    restoredCount: restored.length,
    message: `Restored ${restored.length} customer(s) successfully.`,
    restored
  });
});

// 4E. Clear Demo Data Only (Area 1, 2, 17)
app.post('/api/customers/clear-demo', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);

  const demoRecords: Customer[] = [];
  customersDatabase = customersDatabase.filter(c => {
    if ((c.workspaceId || 'ws-default') === targetWorkspace && (c.is_demo_data === true || c.isDemo === true)) {
      demoRecords.push(c);
      return false;
    }
    return true;
  });

  try {
    await Promise.all([
      db.customers.clearDemo(targetWorkspace),
      fbCtx && demoRecords.length > 0
        ? firebaseBackend.customers.bulkDelete(fbCtx, demoRecords.map(d => d.id)).catch(() => {})
        : Promise.resolve()
    ]);
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});
  } catch (err: any) {
    console.error('[Churnveda DB Error] Failed to clear demo records from DB:', err.message);
  }

  res.json({
    success: true,
    removedCount: demoRecords.length,
    message: `Demo data cleared (${demoRecords.length} demo customer(s) removed). Your imported data remains safe.`
  });
});

// 4F. Load / Restore Demo Data (Area 1, 2, 17)
app.post('/api/customers/load-demo', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);

  // Remove existing demo data first to prevent duplicate entries
  customersDatabase = customersDatabase.filter(c => {
    if ((c.workspaceId || 'ws-default') === targetWorkspace && (c.is_demo_data === true || c.isDemo === true)) {
      return false;
    }
    return true;
  });

  const demoRecords: Customer[] = JSON.parse(JSON.stringify(SAMPLE_CUSTOMERS)).map((c: any) => ({
    ...c,
    workspaceId: targetWorkspace,
    is_demo_data: true,
    isDemo: true
  }));

  customersDatabase.push(...demoRecords);

  try {
    for (const record of demoRecords) {
      await db.customers.upsert(targetWorkspace, record);
    }
    if (fbCtx) {
      await firebaseBackend.customers.batchUpsert(fbCtx, demoRecords).catch(() => {});
    }
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});
  } catch (err: any) {
    console.warn('[Churnveda DB] Demo records added to in-memory store:', err?.message);
  }

  res.json({
    success: true,
    count: demoRecords.length,
    message: `Loaded ${demoRecords.length} demo customer accounts successfully.`
  });
});

// 5. Gemini AI Churn Prediction Endpoint (Area 1, 2, 4, 17)
app.post('/api/churn/predict', requireAuth, aiRateLimiter, async (req, res) => {
  const { customerId } = req.body;
  const targetWorkspace = (req as any).workspaceId as string;

  const access = getWorkspaceAccessStatus(targetWorkspace);
  if (!access.isAllowedAccess) {
    return res.status(403).json({
      success: false,
      error: access.message || 'Your subscription or trial is inactive. Please choose a plan to run AI churn analysis.',
      code: access.status === 'trial_expired' ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_INACTIVE',
      trialExpired: access.status === 'trial_expired'
    });
  }

  const customer = customersDatabase.find(
    c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.id === customerId || c.customerId === customerId)
  );

  if (!customer) {
    return res.status(404).json({ error: 'Customer not found in your workspace' });
  }

  const previousCustomerSnapshot: Customer = JSON.parse(JSON.stringify(customer));
  const ai = getGenAI();
  const fbCtx = getFirebaseCtx(req);
  const coverage = evaluateCustomerSignalCoverage(customer);

  if (coverage.confidence === 'Insufficient Data') {
    const fallback = calculateFallbackChurn(customer);
    customer.previousRiskScore = fallback.previousRiskScore;
    customer.riskScore = fallback.riskScore;
    customer.risk_score = fallback.riskScore;
    customer.riskScoreDelta = fallback.riskScoreDelta;
    customer.riskCategory = 'Insufficient Data';
    customer.risk_level = 'Insufficient Data';
    customer.riskConfidence = 'Insufficient Data';
    customer.riskDataSource = fallback.riskDataSource;
    customer.scoringSource = 'insufficient-data';
    customer.analysisOrigin = 'insufficient_data';
    customer.urgencyLevel = fallback.urgencyLevel;
    customer.urgencyLabel = fallback.urgencyLabel;
    customer.actionWindow = fallback.actionWindow;
    customer.urgencyReason = fallback.urgencyReason;
    customer.topFactors = fallback.topFactors;
    customer.churnProbability = { day30: 0, day60: 0, day90: 0 };
    customer.recommendedAction = fallback.recommendedAction;
    customer.lastAnalyzedAt = new Date().toISOString();
    customer.isAiAnalyzed = false;

    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist churn prediction and refresh weekly brief.')
      });
    }

    return res.json({
      success: true,
      analysis: fallback,
      source: 'insufficient-data',
      message: 'Insufficient customer telemetry to run reliable churn prediction.'
    });
  }

  if (!ai) {
    // Graceful fallback to deterministic rule engine
    const fallback = calculateFallbackChurn(customer);
    customer.previousRiskScore = fallback.previousRiskScore;
    customer.riskScore = fallback.riskScore;
    customer.risk_score = fallback.riskScore;
    customer.riskScoreDelta = fallback.riskScoreDelta;
    customer.riskCategory = fallback.riskCategory;
    customer.risk_level = fallback.riskCategory;
    customer.riskConfidence = fallback.riskConfidence;
    customer.riskDataSource = fallback.riskDataSource;
    customer.scoringSource = fallback.scoringSource;
    customer.analysisOrigin = 'deterministic_rules';
    customer.urgencyLevel = fallback.urgencyLevel;
    customer.urgencyLabel = fallback.urgencyLabel;
    customer.actionWindow = fallback.actionWindow;
    customer.urgencyReason = fallback.urgencyReason;
    customer.topFactors = fallback.topFactors;
    customer.churnProbability = fallback.churnProbability;
    if (fallback.recommendedAction) customer.recommendedAction = fallback.recommendedAction;
    customer.lastAnalyzedAt = new Date().toISOString();
    customer.isAiAnalyzed = false;

    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist churn prediction and refresh weekly brief.')
      });
    }

    return res.json({
      success: true,
      analysis: fallback,
      source: 'algorithmic-engine',
      message: 'Analyzed via deterministic retention scoring engine'
    });
  }

  try {
    const analyticsContext = customer.analyticsSummary
      ? `\n- Connected Product Analytics (${customer.analyticsSummary.providerId}): ${customer.analyticsSummary.totalEventsCurrent} events current vs ${customer.analyticsSummary.totalEventsPrevious} previous (${customer.analyticsSummary.usageChangePercent ?? 0}% change), WAU ${customer.analyticsSummary.wauCurrent} (prev ${customer.analyticsSummary.wauPrevious}), Declining features: ${JSON.stringify(customer.analyticsSummary.decliningFeatures)}, Missed workflows: ${JSON.stringify(customer.analyticsSummary.missedWorkflows)}`
      : '';

    const loginText = coverage.hasLoginSignal || coverage.hasAnalyticsSignal
      ? `${customer.lastLoginDays} days ago`
      : 'Unavailable / Not tracked';
    const trendText = typeof customer.usageTrendPercentage === 'number'
      ? `${customer.usageTrendPercentage}%`
      : 'Unavailable / Not tracked';
    const openRateText = coverage.hasRelationshipSignal && typeof customer.emailOpenRate === 'number'
      ? `${customer.emailOpenRate}%`
      : 'Unavailable / Not tracked';

    const prompt = `You are the lead churn prediction model.
Analyze this SaaS customer's verified telemetry data (do NOT assume missing values are unhealthy or healthy, and do NOT inflate churn probability solely for an upcoming renewal date):
- Customer Name: ${customer.name} (${customer.companyDomain})
- Plan: ${customer.plan} ($${customer.mrr} MRR, $${customer.ltv} LTV)
- Customer Since: ${customer.customerSince}
- Last Active Login: ${loginText}
- Usage Trend (30 days): ${trendText}
- Email Open Rate: ${openRateText}
- Open Support Tickets: ${customer.openTicketsCount} tickets (Details: ${JSON.stringify((customer.supportTickets || []).map(t => ({ subject: t.subject, priority: t.priority, status: t.status })))})
- Payment Status: ${customer.paymentStatus} (History: ${JSON.stringify((customer.paymentHistory || []).map(p => ({ date: p.date, status: p.status, amount: p.amount })))}) ${analyticsContext}

User instruction prompt:
"Analyze this customer's verified signals (payment history, usage patterns, feature adoption, support tickets, and email engagement). Score churn risk 0-100 based solely on verified signals. Explain top 3 evidence-based reasons. Predict churn probability in 30/60/90 days."

Return a strictly valid JSON object matching this schema:
{
  "risk_score": number (0-100),
  "risk_category": string ("Low" | "Medium" | "High" | "Critical"),
  "top_factors": [
    {
      "factor": string (concise headline),
      "points": number (points contributing to risk, e.g. 10 to 45),
      "description": string (specific contextual reason why this triggers churn),
      "category": string ("payment" | "usage" | "support" | "engagement")
    }
  ],
  "churn_probability": {
    "day30": number (0-100),
    "day60": number (0-100),
    "day90": number (0-100)
  },
  "recommended_action": string (short actionable sentence)
}`;

    const genResult = await generateContentWithResilience(ai, {
      model: 'gemini-3.1-flash-lite',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
      }
    });

    if (!genResult || !genResult.text) {
      throw new Error('AI analysis temporarily unavailable');
    }

    const text = genResult.text;
    const parsed = JSON.parse(text);

    // Map risk category using canonical thresholds and clamp AI output bounds
    const prevScore = typeof customer.riskScore === 'number' ? Math.round(customer.riskScore) : 20;
    const rawScore = Number(parsed.risk_score);
    const boundedScore = Number.isFinite(rawScore) ? Math.min(100, Math.max(0, Math.round(rawScore))) : prevScore;
    const category: RiskCategory = getCategory(boundedScore);

    const factors = (parsed.top_factors || []).map((f: any) => ({
      factor: f.factor || 'Risk factor',
      points: Number(f.points) || 15,
      description: f.description || '',
      category: f.category || 'usage'
    }));

    const clampProb = (val: unknown, fallback: number): number => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : Math.min(100, Math.max(0, Math.round(fallback)));
    };
    const rawDay30 = clampProb(parsed.churn_probability?.day30, boundedScore * 0.9);
    const rawDay60 = Math.max(rawDay30, clampProb(parsed.churn_probability?.day60, boundedScore * 0.95));
    const rawDay90 = Math.max(rawDay60, clampProb(parsed.churn_probability?.day90, boundedScore));
    const churnProb = {
      day30: rawDay30,
      day60: rawDay60,
      day90: rawDay90
    };

    customer.previousRiskScore = prevScore;
    customer.riskScore = boundedScore;
    customer.risk_score = boundedScore;
    customer.riskScoreDelta = boundedScore - prevScore;
    customer.riskCategory = category;
    customer.risk_level = category;
    customer.riskConfidence = coverage.confidence;
    customer.riskDataSource = coverage.sources.join(' + ');
    customer.scoringSource = (genResult.modelUsed as any) || 'gemini-3.1-flash-lite';
    customer.analysisOrigin = 'gemini_ai';
    customer.topFactors = factors.slice(0, 3);
    customer.churnProbability = churnProb;
    if (parsed.recommended_action) customer.recommendedAction = parsed.recommended_action;
    customer.lastAnalyzedAt = new Date().toISOString();
    customer.isAiAnalyzed = true;

    const aiUrgency = assessUrgency(customer);
    customer.urgencyLevel = aiUrgency.level;
    customer.urgencyLabel = aiUrgency.label;
    customer.actionWindow = aiUrgency.actionWindow;
    customer.urgencyReason = aiUrgency.primaryReason;

    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist churn prediction and refresh weekly brief.')
      });
    }

    return res.json({
      success: true,
      analysis: {
        riskScore: customer.riskScore,
        previousRiskScore: customer.previousRiskScore,
        riskScoreDelta: customer.riskScoreDelta,
        riskCategory: customer.riskCategory,
        riskConfidence: customer.riskConfidence,
        scoringSource: customer.scoringSource,
        analysisOrigin: customer.analysisOrigin,
        urgencyLevel: customer.urgencyLevel,
        urgencyLabel: customer.urgencyLabel,
        actionWindow: customer.actionWindow,
        urgencyReason: customer.urgencyReason,
        topFactors: customer.topFactors,
        churnProbability: customer.churnProbability,
        recommendedAction: customer.recommendedAction
      },
      source: genResult.modelUsed
    });
  } catch (err: any) {
    console.info('[Churn Prediction] Applied deterministic rule engine:', err?.message || 'fallback');
    const fallback = calculateFallbackChurn(customer);
    customer.previousRiskScore = fallback.previousRiskScore;
    customer.riskScore = fallback.riskScore;
    customer.risk_score = fallback.riskScore;
    customer.riskScoreDelta = fallback.riskScoreDelta;
    customer.riskCategory = fallback.riskCategory;
    customer.risk_level = fallback.riskCategory;
    customer.riskConfidence = fallback.riskConfidence;
    customer.riskDataSource = fallback.riskDataSource;
    customer.scoringSource = fallback.scoringSource;
    customer.analysisOrigin = fallback.analysisOrigin;
    customer.urgencyLevel = fallback.urgencyLevel;
    customer.urgencyLabel = fallback.urgencyLabel;
    customer.actionWindow = fallback.actionWindow;
    customer.urgencyReason = fallback.urgencyReason;
    customer.topFactors = fallback.topFactors;
    customer.churnProbability = fallback.churnProbability;
    if (fallback.recommendedAction) customer.recommendedAction = fallback.recommendedAction;
    customer.lastAnalyzedAt = new Date().toISOString();
    customer.isAiAnalyzed = false;

    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist churn prediction and refresh weekly brief.')
      });
    }

    return res.json({
      success: true,
      analysis: fallback,
      source: 'algorithmic-fallback',
      warning: 'AI API quota or transient error. Deterministic rule score applied.'
    });
  }
});

// 6. Gemini AI Retention Recommendations Endpoint (Area 1, 2, 4, 17)
app.post('/api/churn/recommend', requireAuth, aiRateLimiter, async (req, res) => {
  const { customerId } = req.body;
  const targetWorkspace = (req as any).workspaceId as string;
  const access = getWorkspaceAccessStatus(targetWorkspace);
  if (!access.isAllowedAccess) {
    return res.status(403).json({
      success: false,
      error: access.message || 'Your subscription or trial is inactive. Please choose a plan to generate retention playbooks.',
      code: access.status === 'trial_expired' ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_INACTIVE',
      trialExpired: access.status === 'trial_expired'
    });
  }

  const fbCtx = getFirebaseCtx(req);
  const customer = customersDatabase.find(
    c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.id === customerId || c.customerId === customerId)
  );

  if (!customer) {
    return res.status(404).json({ error: 'Customer not found in your workspace' });
  }

  const previousCustomerSnapshot: Customer = JSON.parse(JSON.stringify(customer));
  const ai = getGenAI();
  const factorsStr = customer.topFactors.map(f => `${f.factor} (+${f.points} pts): ${f.description}`).join('; ');
  const decliningList = customer.analyticsSummary?.decliningFeatures || [];
  const missedList = customer.analyticsSummary?.missedWorkflows || [];
  const featureDropLine =
    missedList.length > 0
      ? ` We also noticed your team paused using ${missedList.slice(0, 2).join(' and ')} recently.`
      : decliningList.length > 0
      ? ` We noticed usage of ${decliningList.slice(0, 2).join(' and ')} dipped compared to earlier weeks.`
      : '';

  if (!ai) {
    // Algorithmic high-quality retention playbook
    let action = missedList.length > 0
      ? `Re-engage workflow (${missedList[0]}) + Founder Check-in`
      : decliningList.length > 0
      ? `Share feature walkthrough for ${decliningList[0]} + Check-in`
      : 'Send Founder Personal Check-In + Offer 20% Billing Concession';
    let recoveryRate = 35;
    let effort = 25;
    let discount = '20% off next 6 months';

    if (customer.riskScore >= 86) {
      action = 'Urgent Executive Call + Direct Engineering Intervention';
      recoveryRate = 28;
      effort = 45;
      discount = '2 Months Complimentary Credit + Dedicated Slack channel';
    } else if (customer.riskScore < 40) {
      action = 'Proactive Expansion & Customer Showcase Offer';
      recoveryRate = 85;
      effort = 15;
      discount = undefined;
    }

    const loginClause =
      typeof customer.lastLoginDays === 'number' && Number.isFinite(customer.lastLoginDays)
        ? ` and noticed your team hasn't been as active over the last few weeks (${customer.lastLoginDays} days without login)`
        : '';
    const script = `Subject: Quick personal check-in regarding ${customer.name}'s account\n\nHi ${customer.name.split(' ')[0] || 'there'},\n\nI was reviewing our account metrics${loginClause}.${featureDropLine}\n\nYour success is our top priority. I want to make sure any blockers—technical, billing, or feature-related—are resolved immediately.\n\nCould we grab 10 minutes this Thursday or Friday for an executive check-in? I'm also happy to apply a ${discount || 'custom concession'} to support your team's budget.\n\nBest regards,\nCustomer Success Team\nChurnveda`;

    const rec = {
      action,
      emailScript: script,
      recoveryProbability: recoveryRate,
      effortMinutes: effort,
      offerDiscount: discount,
      suggestedChannel: customer.riskScore > 85 ? 'Executive Call' : 'Email'
    };

    customer.retentionRecommendation = rec as any;
    customer.recommendedAction = rec.action;
    customer.lastAnalyzedAt = new Date().toISOString();
    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist retention recommendation and refresh weekly brief.')
      });
    }
    return res.json({
      success: true,
      recommendation: rec,
      source: 'algorithmic-playbook'
    });
  }

  try {
    const prompt = `You are the chief customer retention strategist for Churnveda.
Context:
Customer: "${customer.name}"
Plan: ${customer.plan} ($${customer.mrr}/month MRR)
Primary Contact: ${customer.email}
Risk Score: ${customer.riskScore}/100 (${customer.riskCategory})
Key Risk Factors: ${factorsStr}
Last Login: ${typeof customer.lastLoginDays === 'number' && Number.isFinite(customer.lastLoginDays) ? `${customer.lastLoginDays} days ago` : 'unavailable'}
Open Support Tickets: ${typeof customer.openTicketsCount === 'number' && Number.isFinite(customer.openTicketsCount) ? customer.openTicketsCount : 'unavailable'}
Payment Status: ${customer.paymentStatus}
Declining Features: ${decliningList.join(', ') || 'None'}
Missed Workflows: ${missedList.join(', ') || 'None'}

User prompt:
"This customer has ${customer.riskScore} risk score with [${factorsStr}]. Recommend specific retention action and write personalized email script referencing any dropped workflows or feature slowdowns if present. Estimate recovery probability and effort level."

Requirements:
- action: A decisive retention action (e.g., "Send check-in email", "Offer 20% discount", "Schedule executive call", "Emergency Bug Resolution")
- emailScript: A warm, authentic, copy-paste ready email script formatted with Subject line, personalized addressing, acknowledging their exact situation with empathy, a low-friction call to action, and professional signoff.
- recoveryProbability: Integer percentage between 15% and 50% based on action realistic SaaS benchmarks.
- effortMinutes: Estimated team time in minutes (between 15 and 60).
- offerDiscount: Specific discount or incentive structure if applicable.
- suggestedChannel: "Email" | "Executive Call" | "Dedicated Slack"

Return strictly valid JSON:
{
  "action": string,
  "emailScript": string,
  "recoveryProbability": number,
  "effortMinutes": number,
  "offerDiscount": string,
  "suggestedChannel": string
}`;

    const genResult = await generateContentWithResilience(ai, {
      model: 'gemini-3.1-flash-lite',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
      }
    });

    if (!genResult || !genResult.text) {
      throw new Error('AI recommendation temporarily unavailable');
    }

    const parsed = JSON.parse(genResult.text);
    const recommendation = {
      action: parsed.action || 'Executive Sponsor Outreach',
      emailScript: parsed.emailScript || '',
      recoveryProbability: Math.min(50, Math.max(15, parsed.recoveryProbability || 35)),
      effortMinutes: Math.min(60, Math.max(15, parsed.effortMinutes || 30)),
      offerDiscount: parsed.offerDiscount || '20% off for 3 months',
      suggestedChannel: parsed.suggestedChannel || 'Email'
    };

    customer.retentionRecommendation = recommendation as any;
    customer.recommendedAction = recommendation.action;
    customer.lastAnalyzedAt = new Date().toISOString();
    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist retention recommendation and refresh weekly brief.')
      });
    }
    return res.json({
      success: true,
      recommendation,
      source: genResult.modelUsed
    });
  } catch (err: any) {
    console.info('[Retention Strategy] Applied standard high-impact playbook:', err?.message || 'fallback');
    const fallbackRec = {
      action: 'Personal Founder Check-in & Account Review',
      emailScript: `Subject: Checking in on ${customer.name}'s workspace\n\nHi there,\n\nNoticed things have been quiet on your account recently and wanted to personally see how we can assist.\n\nBest regards,\nCustomer Success Team`,
      recoveryProbability: 32,
      effortMinutes: 20,
      offerDiscount: '15% discount on renewal',
      suggestedChannel: 'Email'
    };
    customer.retentionRecommendation = fallbackRec as any;
    customer.recommendedAction = fallbackRec.action;
    customer.lastAnalyzedAt = new Date().toISOString();
    try {
      await persistCustomerAndRefreshWeeklyBrief(targetWorkspace, customer, previousCustomerSnapshot, fbCtx);
    } catch (persistErr: any) {
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        error: sanitizeErrorMessage(persistErr?.message || 'Failed to persist retention recommendation and refresh weekly brief.')
      });
    }
    return res.json({ success: true, recommendation: fallbackRec, source: 'fallback' });
  }
});

// 7. Batch AI Analysis Endpoint (Area 1, 2, 4, 17)
app.post('/api/churn/batch-predict', requireAuth, aiRateLimiter, async (req, res) => {
  const { customerIds } = req.body;
  const targetWorkspace = (req as any).workspaceId as string;
  const access = getWorkspaceAccessStatus(targetWorkspace);
  if (!access.isAllowedAccess) {
    return res.status(403).json({
      success: false,
      error: access.message || 'Your subscription or trial is inactive. Please choose a plan to run batch churn analysis.',
      code: access.status === 'trial_expired' ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_INACTIVE',
      trialExpired: access.status === 'trial_expired'
    });
  }

  const scanUsage = reserveDailyScanSlot(targetWorkspace);
  if (!scanUsage.allowed) {
    return sendScanLimitReachedResponse(res, scanUsage);
  }

  try {
    const ai = getGenAI();
    const planLimits = getWorkspacePlanLimits(targetWorkspace);
    const rawMax = Number.isFinite(planLimits.customersAnalyzedPerScan) ? planLimits.customersAnalyzedPerScan : 250;
    const safeBatchCap = ai ? Math.min(rawMax, 50) : Math.min(rawMax, 250);

    const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
    const targets = customerIds && Array.isArray(customerIds)
      ? workspaceCustomers.filter(c => customerIds.includes(c.id) || (c.customerId && customerIds.includes(c.customerId))).slice(0, safeBatchCap)
      : [...workspaceCustomers].sort((a, b) => (b.riskScore - a.riskScore) || ((b.mrr || 0) - (a.mrr || 0))).slice(0, safeBatchCap);

    let updatedCount = 0;

    for (const cust of targets) {
      const custCoverage = evaluateCustomerSignalCoverage(cust);
      if (custCoverage.confidence === 'Insufficient Data') {
        const insufficient = calculateFallbackChurn(cust);
        cust.previousRiskScore = insufficient.previousRiskScore;
        cust.riskScore = 0;
        cust.riskScoreDelta = insufficient.riskScoreDelta;
        cust.riskCategory = 'Insufficient Data';
        cust.riskConfidence = 'Insufficient Data';
        cust.riskDataSource = insufficient.riskDataSource;
        cust.scoringSource = 'insufficient-data';
        cust.analysisOrigin = 'insufficient_data';
        cust.urgencyLevel = insufficient.urgencyLevel;
        cust.urgencyLabel = insufficient.urgencyLabel;
        cust.actionWindow = insufficient.actionWindow;
        cust.urgencyReason = insufficient.urgencyReason;
        cust.topFactors = insufficient.topFactors;
        cust.churnProbability = { day30: 0, day60: 0, day90: 0 };
        cust.recommendedAction = insufficient.recommendedAction;
        cust.lastAnalyzedAt = new Date().toISOString();
        cust.isAiAnalyzed = false;
        updatedCount++;
        continue;
      }

      if (ai) {
        try {
          const loginDesc = (custCoverage.hasLoginSignal || custCoverage.hasAnalyticsSignal) && typeof cust.lastLoginDays === 'number' && Number.isFinite(cust.lastLoginDays) ? `${cust.lastLoginDays}d ago` : 'untracked';
          const ticketsDesc = typeof cust.openTicketsCount === 'number' && Number.isFinite(cust.openTicketsCount) ? cust.openTicketsCount : 'untracked';
          const prompt = `Score churn risk 0-100 using ONLY verified signals (never let renewal date inflate risk) for ${cust.name}: MRR $${cust.mrr}, last login ${loginDesc}, payment ${cust.paymentStatus}, tickets ${ticketsDesc}. Return JSON: {"risk_score": number, "top_factor": string}`;
          const genResult = await generateContentWithResilience(ai, {
            model: 'gemini-3.1-flash-lite',
            contents: prompt,
            config: { responseMimeType: 'application/json' }
          });
          if (genResult && genResult.text) {
            const parsed = JSON.parse(genResult.text);
            const numericScore = Number(parsed?.risk_score);
            if (Number.isFinite(numericScore)) {
              cust.riskScore = Math.max(0, Math.min(100, Math.round(numericScore)));
              cust.riskCategory = getCategory(cust.riskScore);
              cust.riskConfidence = custCoverage.confidence;
              cust.scoringSource = (genResult.modelUsed as any) || 'gemini-3.1-flash-lite';
              cust.analysisOrigin = 'gemini_ai';
              const u = assessUrgency(cust);
              cust.urgencyLevel = u.level;
              cust.urgencyLabel = u.label;
              cust.actionWindow = u.actionWindow;
              cust.urgencyReason = u.primaryReason;
              cust.lastAnalyzedAt = new Date().toISOString();
              cust.isAiAnalyzed = true;
              updatedCount++;
              continue;
            }
          }
        } catch (e) {
          // fall to algorithmic
        }
      }

      const fallback = calculateFallbackChurn(cust);
      cust.previousRiskScore = fallback.previousRiskScore;
      cust.riskScore = fallback.riskScore;
      cust.riskScoreDelta = fallback.riskScoreDelta;
      cust.riskCategory = fallback.riskCategory;
      cust.riskConfidence = fallback.riskConfidence;
      cust.riskDataSource = fallback.riskDataSource;
      cust.scoringSource = fallback.scoringSource;
      cust.analysisOrigin = fallback.analysisOrigin;
      cust.urgencyLevel = fallback.urgencyLevel;
      cust.urgencyLabel = fallback.urgencyLabel;
      cust.actionWindow = fallback.actionWindow;
      cust.urgencyReason = fallback.urgencyReason;
      cust.topFactors = fallback.topFactors;
      cust.churnProbability = fallback.churnProbability;
      if (fallback.recommendedAction) cust.recommendedAction = fallback.recommendedAction;
      cust.lastAnalyzedAt = new Date().toISOString();
      cust.isAiAnalyzed = false;
      updatedCount++;
    }

    if (targets.length > 0 && updatedCount === 0) {
      releaseDailyScanSlot(targetWorkspace, scanUsage.date);
      return res.status(502).json({
        success: false,
        error: 'Batch analysis failed to update any customer records. Daily scan quota was not charged.'
      });
    }

    const fbCtx = getFirebaseCtx(req);
    await Promise.all([
      ...targets.map(t => db.customers.upsert(targetWorkspace, t).catch(() => {})),
      fbCtx ? firebaseBackend.customers.batchUpsert(fbCtx, targets).catch(() => {}) : Promise.resolve()
    ]);
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});

    res.json({
      success: true,
      analyzedCount: updatedCount,
      quota: {
        limit: scanUsage.limit,
        used: scanUsage.current,
        remaining: scanUsage.remaining,
        resetsAt: scanUsage.resetsAt
      },
      message: `Batch analysis completed for ${updatedCount} customers.`
    });
  } catch (err: any) {
    releaseDailyScanSlot(targetWorkspace, scanUsage.date);
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Batch analysis failed')
    });
  }
});

// 8. Integrations Hub Endpoints (Authenticated + Tenant Scoped + Encrypted DB Backed)
async function syncSingleConnectedIntegration(
  workspaceId: string,
  integrationId: string,
  fbCtx: FirebaseRequestContext | null
): Promise<{ syncedCount: number; message: string; customersMutated?: boolean }> {
  const conn = await db.integrationConnections.get(workspaceId, integrationId);
  const nowIso = new Date().toISOString();

  if (integrationId === 'stripe') {
    throw new Error('Stripe is marked Coming Soon and is not available yet.');
  }

  if (integrationId === 'intercom') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Intercom is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers } = await syncIntercomWorkspaceSignals(
        workspaceId,
        String(creds?.accessToken || ''),
        wsCustomers
      );
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${syncedCount} Intercom thread(s)` }
      });
      return { syncedCount, message: `Synced ${syncedCount} Intercom conversations.`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Intercom sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'freshdesk') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Freshdesk is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers } = await syncFreshdeskWorkspaceSignals(
        workspaceId,
        String(creds?.domain || ''),
        String(creds?.apiKey || ''),
        wsCustomers
      );
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${syncedCount} Freshdesk ticket(s)` }
      });
      return { syncedCount, message: `Synced ${syncedCount} Freshdesk support tickets.`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Freshdesk sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'zendesk') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Zendesk is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers } = await syncZendeskWorkspaceSignals(
        workspaceId,
        String(creds?.subdomain || ''),
        String(creds?.email || ''),
        String(creds?.apiToken || ''),
        wsCustomers
      );
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${syncedCount} Zendesk ticket(s)` }
      });
      return { syncedCount, message: `Synced ${syncedCount} Zendesk support tickets.`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Zendesk sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'posthog') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('PostHog is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    if (!creds?.apiKey || !creds?.host || !creds?.projectId) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: 'PostHog credentials missing or incomplete. Please reconnect.'
      });
      throw new Error('Stored PostHog credentials are incomplete. Please reconnect.');
    }
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers, nextCursor } = await syncPostHogAnalytics({
        workspaceId,
        host: String(creds.host),
        apiKey: String(creds.apiKey),
        projectId: String(creds.projectId),
        periodDays: Number(conn.metadata_json?.periodDays || 30),
        afterCursor: conn.metadata_json?.lastCursor ? String(conn.metadata_json.lastCursor) : null,
        existingCustomers: wsCustomers
      });
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: {
          ...(conn.metadata_json || {}),
          lastCursor: nextCursor || conn.metadata_json?.lastCursor || null,
          statusText: `Synced ${syncedCount} PostHog event(s)`
        }
      });
      return { syncedCount, message: `Synced ${syncedCount} PostHog events (${updatedCustomers.length} customers updated).`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'PostHog sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'mixpanel') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Mixpanel is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers } = await syncMixpanelAnalytics({
        workspaceId,
        projectId: String(creds?.projectId || ''),
        region: creds?.region === 'eu' ? 'eu' : 'us',
        serviceAccountUser: String(creds?.serviceAccountUser || ''),
        serviceAccountSecret: String(creds?.serviceAccountSecret || ''),
        periodDays: Number(conn.metadata_json?.periodDays || 30),
        existingCustomers: wsCustomers
      });
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${syncedCount} Mixpanel record(s)` }
      });
      return { syncedCount, message: `Synced ${syncedCount} Mixpanel product engagement records.`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Mixpanel sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'amplitude') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Amplitude is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    if (!creds?.apiKey || !creds?.secretKey) {
      throw new Error('Stored Amplitude credentials are invalid. Please reconnect.');
    }
    try {
      const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
      const { syncedCount, updatedCustomers } = await syncAmplitudeAnalytics({
        workspaceId,
        apiKey: String(creds.apiKey),
        secretKey: String(creds.secretKey),
        region: creds?.region === 'eu' ? 'eu' : 'us',
        periodDays: Number(conn.metadata_json?.periodDays || 30),
        existingCustomers: wsCustomers
      });
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx, { strictPersistence: true });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: syncedCount,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${syncedCount} Amplitude event(s)` }
      });
      return { syncedCount, message: `Synced ${syncedCount} Amplitude analytics records.`, customersMutated: updatedCustomers.length > 0 };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Amplitude sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'ga4') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Google Analytics 4 is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    if (!creds?.propertyId || (!creds?.serviceAccount && !creds?.accessToken)) {
      throw new Error('Stored GA4 credentials are invalid or incomplete. Please reconnect.');
    }
    const authConfig: Ga4AuthConfig = creds.serviceAccount
      ? { mode: 'service_account', serviceAccount: creds.serviceAccount }
      : { mode: 'oauth_token', accessToken: String(creds.accessToken) };
    try {
      const insight = await syncGa4SiteInsights({
        workspaceId,
        propertyId: String(creds.propertyId),
        periodDays: Number(conn.metadata_json?.periodDays || 30),
        authConfig
      });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: insight.summary.sessions,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${insight.summary.sessions} GA4 session(s)` }
      });
      return { syncedCount: insight.summary.sessions, message: `Synced ${insight.summary.sessions} GA4 sessions.` };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'GA4 sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'clarity') {
    if (!conn || conn.status !== 'connected' || !conn.encrypted_credentials) {
      throw new Error('Microsoft Clarity is not connected yet.');
    }
    const creds = decryptIntegrationCredentials(conn.encrypted_credentials);
    if (!creds?.projectApiToken) {
      throw new Error('Stored Microsoft Clarity token is missing. Please reconnect.');
    }
    try {
      const insight = await syncClaritySiteInsights({
        workspaceId,
        projectApiToken: String(creds.projectApiToken),
        periodDays: 3
      });
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        synced_records_count: insight.summary.sessions,
        last_error: null,
        metadata_json: { ...(conn.metadata_json || {}), statusText: `Synced ${insight.summary.sessions} Clarity session(s)` }
      });
      return { syncedCount: insight.summary.sessions, message: `Synced ${insight.summary.sessions} Clarity UX sessions.` };
    } catch (err: any) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'error',
        last_error: sanitizeErrorMessage(err?.message || 'Clarity sync failed')
      });
      throw err;
    }
  }

  if (integrationId === 'whatsapp') {
    const waCfg = await getEffectiveWhatsAppConfig(workspaceId);
    if (!waCfg.configured) throw new Error('WhatsApp Cloud API is not connected yet.');
    const metaRes = await fetch(
      `https://graph.facebook.com/v18.0/${waCfg.phoneNumberId}?fields=verified_name,display_phone_number`,
      { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${waCfg.accessToken}` } }
    );
    const metaData = await metaRes.json().catch(() => ({} as any));
    if (!metaRes.ok) {
      throw new Error(metaData?.error?.message || 'WhatsApp verification failed.');
    }
    if (conn) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        last_error: null
      });
    }
    return { syncedCount: 1, message: `Verified WhatsApp Cloud API (${metaData.display_phone_number || 'Active'}).` };
  }

  if (integrationId === 'resend') {
    const resendCfg = await getEffectiveResendConfig(workspaceId);
    if (!resendCfg.configured) throw new Error('Resend API key is not connected yet.');
    const rRes = await fetch('https://api.resend.com/domains', {
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${resendCfg.apiKey}` }
    });
    if (!rRes.ok && rRes.status === 401) {
      throw new Error('Resend API key authentication failed.');
    }
    if (conn) {
      await db.integrationConnections.upsert({
        ...conn,
        status: 'connected',
        last_sync_at: nowIso,
        last_error: null
      });
    }
    return { syncedCount: 1, message: 'Verified Resend outbound email connection.' };
  }

  throw new Error(`Sync is not supported for integration "${integrationId}".`);
}

app.get('/api/integrations', requireAuth, async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const workspaceId = (req as any).workspaceId as string;
  const list = await buildWorkspaceIntegrationsList(workspaceId);
  return res.json(list);
});

app.post('/api/integrations/sync', requireAuth, async (req, res) => {
  const { integrationId } = req.body || {};
  const workspaceId = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);

  if (integrationId) {
    try {
      const syncOut = await syncSingleConnectedIntegration(workspaceId, String(integrationId), fbCtx);
      if (syncOut.customersMutated) {
        try {
          await computeAndPersistWorkspaceWeeklyBrief(workspaceId, { strictPersistence: true });
        } catch (briefErr: any) {
          const updated = await buildWorkspaceIntegrationsList(workspaceId);
          return res.status(500).json({
            success: false,
            code: 'BRIEF_PERSISTENCE_FAILED',
            error: sanitizeErrorMessage(briefErr?.message || 'Integration synced, but failed to persist updated weekly brief.'),
            integrations: updated
          });
        }
      }
      const updated = await buildWorkspaceIntegrationsList(workspaceId);
      const match = updated.find((i) => i.id === integrationId);
      if (fbCtx && match) {
        await firebaseBackend.integrations.upsert(fbCtx, match).catch(() => {});
      }
      return res.json({ success: true, message: syncOut.message, syncedCount: syncOut.syncedCount, integrations: updated });
    } catch (err: any) {
      const updated = await buildWorkspaceIntegrationsList(workspaceId);
      return res.status(400).json({
        success: false,
        error: sanitizeErrorMessage(err?.message || 'Integration sync failed.'),
        integrations: updated
      });
    }
  }

  // Sync all currently connected integrations
  const currentList = await buildWorkspaceIntegrationsList(workspaceId);
  const connectedIds = currentList
    .filter((i) => i.isConnected && i.connectionType !== 'workspace_google' && i.connectionType !== 'coming_soon')
    .map((i) => i.id);

  let totalSynced = 0;
  let anyCustomerMutated = false;
  const errors: string[] = [];
  for (const id of connectedIds) {
    try {
      const out = await syncSingleConnectedIntegration(workspaceId, id, fbCtx);
      totalSynced += out.syncedCount;
      if (out.customersMutated) {
        anyCustomerMutated = true;
      }
    } catch (err: any) {
      errors.push(`${id}: ${sanitizeErrorMessage(err?.message || 'failed')}`);
    }
  }

  if (anyCustomerMutated) {
    try {
      await computeAndPersistWorkspaceWeeklyBrief(workspaceId, { strictPersistence: true });
    } catch (briefErr: any) {
      const updated = await buildWorkspaceIntegrationsList(workspaceId);
      return res.status(500).json({
        success: false,
        code: 'BRIEF_PERSISTENCE_FAILED',
        syncedCount: totalSynced,
        errors: [...errors, `weekly_brief: ${sanitizeErrorMessage(briefErr?.message || 'persistence failed')}`],
        error: sanitizeErrorMessage(briefErr?.message || 'Integrations synced, but failed to persist updated weekly brief.'),
        integrations: updated
      });
    }
  }

  const updated = await buildWorkspaceIntegrationsList(workspaceId);
  return res.json({
    success: errors.length === 0,
    syncedCount: totalSynced,
    errors,
    integrations: updated
  });
});

app.post('/api/integrations/toggle', requireAuth, async (req, res) => {
  const { integrationId, isConnected } = req.body || {};
  const authUser = (req as any).user as DbUser;
  const workspaceId = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);

  if (Boolean(isConnected)) {
    return res.status(400).json({
      success: false,
      code: 'REAL_AUTHORIZATION_REQUIRED',
      error: 'Direct toggle connection is disabled. Please authorize this integration using the official OAuth flow or verified API credentials.'
    });
  }

  const id = String(integrationId || '').trim();
  const existing = await db.integrationConnections.get(workspaceId, id);
  if (id === 'stripe' && existing?.encrypted_credentials) {
    const creds = decryptIntegrationCredentials(existing.encrypted_credentials);
    if (creds?.stripeUserId) {
      await deauthorizeStripeConnectAccount(String(creds.stripeUserId));
    }
  }
  await db.integrationConnections.delete(workspaceId, id);
  await db.analytics.deleteProviderData(workspaceId, id).catch(() => {});

  const integrations = await buildWorkspaceIntegrationsList(workspaceId);
  const target = integrations.find((i) => i.id === id);
  if (fbCtx && target) {
    await firebaseBackend.integrations.upsert(fbCtx, target).catch(() => {});
  }

  await db.auditLogs.record({
    workspaceId,
    actorId: authUser.id,
    actorEmail: authUser.email,
    action: 'integration.disconnected',
    targetType: 'integration',
    targetId: id,
    metadata: { isConnected: false }
  }).catch(() => {});

  return res.json({ success: true, integrations });
});

// 8B. Stripe is intentionally marked Coming Soon (Cashfree is the active billing provider)
app.post('/api/integrations/stripe/connect', requireAuth, async (_req, res) => {
  return res.status(501).json({
    success: false,
    code: 'COMING_SOON',
    error: 'Stripe integration is Coming Soon and is not available yet.'
  });
});

app.post('/api/integrations/stripe/disconnect', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const authUser = (req as any).user as DbUser;
  const fbCtx = getFirebaseCtx(req);

  const existing = await db.integrationConnections.get(workspaceId, 'stripe');
  if (existing?.encrypted_credentials) {
    const creds = decryptIntegrationCredentials(existing.encrypted_credentials);
    if (creds?.stripeUserId) {
      await deauthorizeStripeConnectAccount(String(creds.stripeUserId));
    }
  }
  await db.integrationConnections.delete(workspaceId, 'stripe');

  const integrations = await buildWorkspaceIntegrationsList(workspaceId);
  const stripeItem = integrations.find((i) => i.id === 'stripe');
  if (fbCtx && stripeItem) {
    await firebaseBackend.integrations.upsert(fbCtx, stripeItem).catch(() => {});
  }

  await db.auditLogs.record({
    workspaceId,
    actorId: authUser.id,
    actorEmail: authUser.email,
    action: 'integration.stripe_disconnected',
    targetType: 'integration',
    targetId: 'stripe'
  }).catch(() => {});

  return res.json({ success: true, integrations });
});

// 8E. Workspace WhatsApp Cloud API, Resend, Intercom & Mixpanel Connection Endpoints
app.post('/api/integrations/whatsapp/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const { accessToken, phoneNumberId, businessAccountId } = req.body || {};

    if (!accessToken || !phoneNumberId || !businessAccountId) {
      return res.status(400).json({
        success: false,
        error: 'Access Token, Phone Number ID, and WhatsApp Business Account ID are required.'
      });
    }

    const metaRes = await fetch(
      `https://graph.facebook.com/v18.0/${encodeURIComponent(String(phoneNumberId).trim())}?fields=verified_name,display_phone_number,quality_rating`,
      {
        signal: AbortSignal.timeout(12000),
        headers: { Authorization: `Bearer ${String(accessToken).trim()}` }
      }
    );
    const metaData = await metaRes.json().catch(() => ({} as any));
    if (!metaRes.ok || !metaData?.id) {
      return res.status(400).json({
        success: false,
        error: sanitizeErrorMessage(metaData?.error?.message || `Meta Graph API returned HTTP ${metaRes.status}`)
      });
    }

    const label = metaData.display_phone_number
      ? `${metaData.verified_name || 'WhatsApp'} (${metaData.display_phone_number})`
      : `Phone ID ${maskCredentialHint(String(phoneNumberId), 4, 4)}`;

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'whatsapp',
      accountLabel: label,
      credentials: {
        accessToken: String(accessToken).trim(),
        phoneNumberId: String(phoneNumberId).trim(),
        businessAccountId: String(businessAccountId).trim()
      },
      syncedRecordsCount: 1,
      metadata: { webhookStatus: process.env.WHATSAPP_APP_SECRET ? 'Webhook Active' : 'Pending Webhook Secret' },
      statusText: `Connected (${metaData.quality_rating || 'Verified'})`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.whatsapp_connected',
      targetType: 'integration',
      targetId: 'whatsapp'
    }).catch(() => {});

    return res.json({ success: true, message: `Verified and connected ${label}.`, integrations });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify WhatsApp Cloud API credentials.')
    });
  }
});

app.post('/api/integrations/resend/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const { apiKey, fromEmail } = req.body || {};

    if (!apiKey || !String(apiKey).trim().startsWith('re_')) {
      return res.status(400).json({ success: false, error: 'Please provide a valid Resend API key (starts with re_).' });
    }
    const cleanKey = String(apiKey).trim();
    const cleanFrom = String(fromEmail || 'Churnveda <onboarding@resend.dev>').trim();

    const rRes = await fetch('https://api.resend.com/domains', {
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${cleanKey}` }
    });
    const rData = await rRes.json().catch(() => ({} as any));
    if (!rRes.ok && rRes.status === 401) {
      return res.status(400).json({
        success: false,
        error: sanitizeErrorMessage(rData?.message || 'Resend rejected the API key.')
      });
    }

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'resend',
      accountLabel: cleanFrom,
      credentials: { apiKey: cleanKey, fromEmail: cleanFrom },
      syncedRecordsCount: Array.isArray(rData?.data) ? rData.data.length : 1,
      statusText: 'Connected (Email Delivery Active)'
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.resend_connected',
      targetType: 'integration',
      targetId: 'resend'
    }).catch(() => {});

    return res.json({ success: true, message: 'Verified and connected Resend email delivery.', integrations });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify Resend API key.')
    });
  }
});

app.post('/api/integrations/intercom/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { accessToken } = req.body || {};

    if (!accessToken) {
      return res.status(400).json({ success: false, error: 'Intercom Access Token is required.' });
    }
    const verified = await verifyIntercomCredentials(String(accessToken));
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers } = await syncIntercomWorkspaceSignals(
      workspaceId,
      String(accessToken),
      wsCustomers
    );
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'intercom',
      accountLabel: verified.accountLabel,
      credentials: { accessToken: String(accessToken).trim() },
      syncedRecordsCount: syncedCount,
      statusText: `Connected (${syncedCount} threads synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.intercom_connected',
      targetType: 'integration',
      targetId: 'intercom'
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected Intercom (${verified.accountLabel}) and synced ${syncedCount} conversations.`,
      integrations
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify Intercom access token.')
    });
  }
});

// 8E-2. WhatsApp Approved Message Templates Retrieval (read-only; never exposes access token)
app.get('/api/integrations/whatsapp/templates', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const waCfg = await getEffectiveWhatsAppConfig(workspaceId);
    if (!waCfg.configured || !waCfg.accessToken || !waCfg.businessAccountId) {
      return res.status(400).json({
        success: false,
        code: 'WHATSAPP_NOT_CONFIGURED',
        error: 'WhatsApp Cloud API access token and Business Account ID must be configured to retrieve message templates.'
      });
    }
    const { templates } = await fetchWhatsAppMessageTemplates({
      accessToken: waCfg.accessToken,
      businessAccountId: waCfg.businessAccountId
    });
    return res.json({
      success: true,
      count: templates.length,
      approvedCount: templates.filter((t) => t.status === 'APPROVED').length,
      templates
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to retrieve WhatsApp message templates.')
    });
  }
});

// 8E-3. Gmail Integration Status (strictly separate from Resend transactional email)
app.get('/api/integrations/gmail/status', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const resendCfg = await getEffectiveResendConfig(workspaceId);
  const serverOAuthConfigured = Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN
  );
  return res.json({
    success: true,
    provider: 'gmail',
    authMode: 'client_popup_oauth_memory_only',
    serverOAuthConfigured,
    scopes: [
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/gmail.readonly'
    ],
    separateFromResend: true,
    resendConfigured: resendCfg.configured,
    note: 'Gmail sends through the authenticated Google Workspace mailbox via client-side popup OAuth (tokens kept in browser memory only) and is separate from Resend transactional email.'
  });
});

// 8E-4. Freshdesk Support Connector
app.post('/api/integrations/freshdesk/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { domain, apiKey } = req.body || {};

    if (!domain || !apiKey) {
      return res.status(400).json({ success: false, error: 'Freshdesk domain and API key are required.' });
    }
    const verified = await verifyFreshdeskCredentials(String(domain), String(apiKey));
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers } = await syncFreshdeskWorkspaceSignals(
      workspaceId,
      verified.host,
      String(apiKey),
      wsCustomers
    );
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'freshdesk',
      accountLabel: verified.accountLabel,
      credentials: { domain: verified.host, apiKey: String(apiKey).trim() },
      syncedRecordsCount: syncedCount,
      statusText: `Connected (${syncedCount} tickets synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.freshdesk_connected',
      targetType: 'integration',
      targetId: 'freshdesk'
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected Freshdesk (${verified.accountLabel}) and synced ${syncedCount} tickets.`,
      integrations
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify Freshdesk credentials.')
    });
  }
});

// 8E-5. Zendesk Support Connector
app.post('/api/integrations/zendesk/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { subdomain, email, apiToken } = req.body || {};

    if (!subdomain || !email || !apiToken) {
      return res.status(400).json({ success: false, error: 'Zendesk subdomain, agent email, and API token are required.' });
    }
    const verified = await verifyZendeskCredentials(String(subdomain), String(email), String(apiToken));
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers } = await syncZendeskWorkspaceSignals(
      workspaceId,
      verified.host,
      String(email),
      String(apiToken),
      wsCustomers
    );
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'zendesk',
      accountLabel: verified.accountLabel,
      credentials: { subdomain: verified.host, email: String(email).trim(), apiToken: String(apiToken).trim() },
      syncedRecordsCount: syncedCount,
      statusText: `Connected (${syncedCount} tickets synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.zendesk_connected',
      targetType: 'integration',
      targetId: 'zendesk'
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected Zendesk (${verified.accountLabel}) and synced ${syncedCount} tickets.`,
      integrations
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify Zendesk credentials.')
    });
  }
});

// 8E-6. Unified Customer Telemetry Engine Endpoints (workspace-isolated, SHA-256 deduplicated)
app.get('/api/telemetry/signals', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const customerId = typeof req.query.customerId === 'string' ? req.query.customerId.trim() : undefined;
    const sourceIntegration = typeof req.query.sourceIntegration === 'string' ? req.query.sourceIntegration.trim() : undefined;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 100)));
    const signals = await db.telemetrySignals.listByWorkspace(workspaceId, { customerId, sourceIntegration, limit });
    return res.json({ success: true, count: signals.length, signals });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load unified telemetry signals.')
    });
  }
});

app.get('/api/telemetry/summary', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const signals = await db.telemetrySignals.listByWorkspace(workspaceId, { limit: 1000 });
    const bySource: Record<string, number> = {};
    const byFreshness: Record<string, number> = { current: 0, stale: 0, unknown: 0 };
    const coveredCustomers = new Set<string>();
    for (const s of signals) {
      bySource[s.sourceIntegration] = (bySource[s.sourceIntegration] || 0) + 1;
      byFreshness[s.freshness] = (byFreshness[s.freshness] || 0) + 1;
      if (s.customerId) coveredCustomers.add(s.customerId);
    }
    return res.json({
      success: true,
      totalSignals: signals.length,
      coveredCustomerCount: coveredCustomers.size,
      bySource,
      byFreshness,
      scoringModelVersion: SCORING_MODEL_VERSION
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to summarize telemetry signals.')
    });
  }
});

app.post('/api/telemetry/ingest', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const fbCtx = getFirebaseCtx(req);
    const rawItems = Array.isArray(req.body?.signals) ? (req.body.signals as RawTelemetrySignalInput[]) : null;
    if (!rawItems) {
      return res.status(400).json({ success: false, error: 'Request body must include a signals array.' });
    }
    if (rawItems.length > 500) {
      return res.status(400).json({ success: false, error: 'Maximum 500 signals per ingest batch.' });
    }

    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const batch = normalizeTelemetryBatch({
      workspaceId,
      inputs: rawItems,
      workspaceCustomers: wsCustomers
    });

    const candidateHashes = batch.accepted.map((s) => s.signalHash);
    const existingHashes = await db.telemetrySignals.listExistingHashes(workspaceId, candidateHashes);
    const freshSignals = batch.accepted.filter((s) => !existingHashes.has(s.signalHash));
    const dbDuplicateCount = batch.accepted.length - freshSignals.length;

    const insertedCount = await db.telemetrySignals.insertBatch(freshSignals);

    const touchedIds = new Set(freshSignals.map((s) => s.customerId));
    const updatedCustomers: Customer[] = [];
    for (const c of wsCustomers) {
      if (!touchedIds.has(c.id)) continue;
      const customerSignals = await db.telemetrySignals.listByWorkspace(workspaceId, { customerId: c.id, limit: 200 });
      const merged = applyUnifiedSignalsToCustomer(c, customerSignals);
      const scored = computeAnalyticsAwareRiskScore(merged);
      updatedCustomers.push({
        ...merged,
        riskScore: scored.riskScore ?? 0,
        risk_score: scored.riskScore ?? 0,
        riskCategory: scored.riskCategory,
        riskConfidence: scored.riskConfidence,
        topFactors: scored.topFactors,
        riskDimensions: scored.riskDimensions,
        trendDirection: scored.trendDirection,
        scoringModelVersion: scored.scoringModelVersion
      });
    }

    if (updatedCustomers.length > 0) {
      await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);
    }

    return res.json({
      success: true,
      insertedCount,
      deduplicatedCount: batch.deduplicatedCount + dbDuplicateCount,
      rejectedAggregateCount: batch.rejectedAggregateCount,
      unmatchedIdentityCount: batch.unmatchedIdentityCount,
      invalidCount: batch.invalidCount,
      updatedCustomerCount: updatedCustomers.length,
      reasons: batch.reasons.slice(0, 20)
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to ingest telemetry signals.')
    });
  }
});

app.post('/api/integrations/mixpanel/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { projectId, region, serviceAccountUser, serviceAccountSecret, periodDays } = req.body || {};

    if (!projectId || !serviceAccountUser || !serviceAccountSecret) {
      return res.status(400).json({
        success: false,
        error: 'Mixpanel Project ID, Service Account Username, and Service Account Secret are required.'
      });
    }

    const chosenRegion = region === 'eu' ? 'eu' : 'us';
    const verified = await verifyMixpanelAnalyticsCredentials({
      projectId: String(projectId),
      region: chosenRegion,
      serviceAccountUser: String(serviceAccountUser),
      serviceAccountSecret: String(serviceAccountSecret)
    });
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers } = await syncMixpanelAnalytics({
      workspaceId,
      projectId: String(projectId),
      region: chosenRegion,
      serviceAccountUser: String(serviceAccountUser),
      serviceAccountSecret: String(serviceAccountSecret),
      periodDays: Number(periodDays || 30),
      existingCustomers: wsCustomers
    });
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'mixpanel',
      accountLabel: verified.accountLabel,
      credentials: {
        projectId: String(projectId).trim(),
        region: chosenRegion,
        serviceAccountUser: String(serviceAccountUser).trim(),
        serviceAccountSecret: String(serviceAccountSecret).trim()
      },
      syncedRecordsCount: syncedCount,
      metadata: { region: chosenRegion, periodDays: Number(periodDays || 30) },
      statusText: `Connected (${syncedCount} events/profiles synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const mpItem = integrations.find((i) => i.id === 'mixpanel');
    if (fbCtx && mpItem) {
      await firebaseBackend.integrations.upsert(fbCtx, mpItem).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.mixpanel_connected',
      targetType: 'integration',
      targetId: 'mixpanel',
      metadata: { syncedCount, region: chosenRegion }
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected Mixpanel (${verified.accountLabel}) and synced ${syncedCount} records.`,
      integrations
    });
  } catch (err: any) {
    return res.status(400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify Mixpanel service account credentials.')
    });
  }
});

// 8F. Analytics Hub Connectors: PostHog, Amplitude, GA4, Microsoft Clarity & Usage Intelligence
app.post('/api/integrations/posthog/projects', requireAuth, async (req, res) => {
  try {
    const { host, apiKey } = req.body || {};
    if (!apiKey) {
      return res.status(400).json({ success: false, error: 'PostHog Personal API Key is required.' });
    }
    const { host: normalizedHost, projects } = await listPostHogProjects(String(host || 'us'), String(apiKey));
    return res.json({ success: true, host: normalizedHost, projects });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Unable to list PostHog projects.')
    });
  }
});

app.post('/api/integrations/posthog/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { host, apiKey, projectId, periodDays } = req.body || {};

    if (!apiKey) {
      return res.status(400).json({ success: false, error: 'PostHog Personal API Key is required.' });
    }

    const verified = await verifyPostHogCredentials(
      String(host || 'us'),
      String(apiKey),
      projectId ? String(projectId) : undefined
    );
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers, nextCursor } = await syncPostHogAnalytics({
      workspaceId,
      host: verified.host,
      apiKey: String(apiKey),
      projectId: verified.projectId,
      periodDays: Number(periodDays || 30),
      existingCustomers: wsCustomers
    });
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'posthog',
      accountLabel: verified.accountLabel,
      credentials: {
        host: verified.host,
        apiKey: String(apiKey).trim(),
        projectId: verified.projectId
      },
      syncedRecordsCount: syncedCount,
      metadata: {
        host: verified.host,
        projectId: verified.projectId,
        periodDays: Number(periodDays || 30),
        lastCursor: nextCursor
      },
      statusText: `Connected (${syncedCount} events synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const phItem = integrations.find((i) => i.id === 'posthog');
    if (fbCtx && phItem) {
      await firebaseBackend.integrations.upsert(fbCtx, phItem).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.posthog_connected',
      targetType: 'integration',
      targetId: 'posthog',
      metadata: { projectId: verified.projectId, syncedCount }
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected PostHog (${verified.accountLabel}) and synced ${syncedCount} product events.`,
      integrations
    });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to connect PostHog.')
    });
  }
});

app.post('/api/integrations/amplitude/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { apiKey, secretKey, region, periodDays } = req.body || {};

    if (!apiKey || !secretKey) {
      return res.status(400).json({ success: false, error: 'Amplitude API Key and Secret Key are required.' });
    }

    const chosenRegion = region === 'eu' ? 'eu' : 'us';
    const verified = await verifyAmplitudeCredentials({
      apiKey: String(apiKey),
      secretKey: String(secretKey),
      region: chosenRegion
    });
    const wsCustomers = customersDatabase.filter((c) => (c.workspaceId || 'ws-default') === workspaceId);
    const { syncedCount, updatedCustomers } = await syncAmplitudeAnalytics({
      workspaceId,
      apiKey: String(apiKey),
      secretKey: String(secretKey),
      region: chosenRegion,
      periodDays: Number(periodDays || 30),
      existingCustomers: wsCustomers
    });
    await upsertSyncedWorkspaceCustomers(workspaceId, updatedCustomers, fbCtx);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'amplitude',
      accountLabel: verified.accountLabel,
      credentials: {
        apiKey: String(apiKey).trim(),
        secretKey: String(secretKey).trim(),
        region: chosenRegion
      },
      syncedRecordsCount: syncedCount,
      metadata: { region: chosenRegion, periodDays: Number(periodDays || 30) },
      statusText: `Connected (${syncedCount} events synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const ampItem = integrations.find((i) => i.id === 'amplitude');
    if (fbCtx && ampItem) {
      await firebaseBackend.integrations.upsert(fbCtx, ampItem).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.amplitude_connected',
      targetType: 'integration',
      targetId: 'amplitude',
      metadata: { region: chosenRegion, syncedCount }
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount,
      message: `Connected ${verified.accountLabel} and synced ${syncedCount} events.`,
      integrations
    });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to connect Amplitude.')
    });
  }
});

app.post('/api/integrations/ga4/properties', requireAuth, async (req, res) => {
  try {
    const { serviceAccountJson, accessToken } = req.body || {};
    let authConfig: Ga4AuthConfig;
    if (serviceAccountJson) {
      authConfig = { mode: 'service_account', serviceAccount: parseAndValidateGa4ServiceAccount(String(serviceAccountJson)) };
    } else if (accessToken) {
      authConfig = { mode: 'oauth_token', accessToken: String(accessToken) };
    } else {
      return res.status(400).json({ success: false, error: 'Provide either Service Account JSON or a Google OAuth token.' });
    }
    const properties = await listGa4Properties(authConfig);
    return res.json({ success: true, properties });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to list GA4 properties.')
    });
  }
});

app.post('/api/integrations/ga4/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { serviceAccountJson, accessToken, propertyId, periodDays } = req.body || {};

    let authConfig: Ga4AuthConfig;
    let storedCreds: Record<string, unknown>;
    if (serviceAccountJson) {
      const sa = parseAndValidateGa4ServiceAccount(String(serviceAccountJson));
      authConfig = { mode: 'service_account', serviceAccount: sa };
      storedCreds = { serviceAccount: sa };
    } else if (accessToken) {
      authConfig = { mode: 'oauth_token', accessToken: String(accessToken) };
      storedCreds = { accessToken: String(accessToken).trim() };
    } else {
      return res.status(400).json({ success: false, error: 'GA4 Service Account JSON or Google OAuth access token is required.' });
    }

    const verified = await verifyGa4Credentials(authConfig, propertyId ? String(propertyId) : undefined);
    const insight = await syncGa4SiteInsights({
      workspaceId,
      propertyId: verified.propertyId,
      periodDays: Number(periodDays || 30),
      authConfig
    });

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'ga4',
      accountLabel: verified.accountLabel,
      credentials: {
        ...storedCreds,
        propertyId: verified.propertyId
      },
      syncedRecordsCount: insight.summary.sessions,
      metadata: { propertyId: verified.propertyId, periodDays: Number(periodDays || 30) },
      statusText: `Connected (${insight.summary.sessions} sessions synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const gaItem = integrations.find((i) => i.id === 'ga4');
    if (fbCtx && gaItem) {
      await firebaseBackend.integrations.upsert(fbCtx, gaItem).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.ga4_connected',
      targetType: 'integration',
      targetId: 'ga4',
      metadata: { propertyId: verified.propertyId, sessions: insight.summary.sessions }
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount: insight.summary.sessions,
      message: `Connected ${verified.accountLabel} and synced ${insight.summary.sessions} web sessions.`,
      integrations
    });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to connect Google Analytics 4.')
    });
  }
});

app.post('/api/integrations/clarity/connect', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as DbUser;
    const fbCtx = getFirebaseCtx(req);
    const { projectApiToken, numOfDays } = req.body || {};

    if (!projectApiToken) {
      return res.status(400).json({ success: false, error: 'Microsoft Clarity Project API Token is required.' });
    }

    const verified = await verifyClarityCredentials(String(projectApiToken));
    const insight = await syncClaritySiteInsights({
      workspaceId,
      projectApiToken: String(projectApiToken),
      periodDays: Number(numOfDays || 3)
    });

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'clarity',
      accountLabel: verified.accountLabel,
      credentials: { projectApiToken: String(projectApiToken).trim() },
      syncedRecordsCount: insight.summary.sessions,
      metadata: { numOfDays: insight.periodDays },
      statusText: `Connected (${insight.summary.sessions} UX sessions synced)`
    });

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const clarityItem = integrations.find((i) => i.id === 'clarity');
    if (fbCtx && clarityItem) {
      await firebaseBackend.integrations.upsert(fbCtx, clarityItem).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'integration.clarity_connected',
      targetType: 'integration',
      targetId: 'clarity',
      metadata: { sessions: insight.summary.sessions }
    }).catch(() => {});

    return res.json({
      success: true,
      syncedCount: insight.summary.sessions,
      message: `Connected Microsoft Clarity and synced ${insight.summary.sessions} UX sessions (${insight.periodDays}d window).`,
      integrations
    });
  } catch (err: any) {
    return res.status(err?.status && err.status >= 400 && err.status < 500 ? err.status : 400).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to connect Microsoft Clarity.')
    });
  }
});

// ----------------------------------------------------------------------------
// Early Customer Feedback & Collaboration System (First 5–10 SaaS Teams)
// Strictly workspace-scoped, zero fabricated feedback, traceable end-to-end loop.
// ----------------------------------------------------------------------------
const VALID_EA_STAGES = new Set<EarlyAccessOnboardingStage>([
  'invited', 'onboarding', 'data_connected', 'first_insight', 'active_collaboration', 'graduated'
]);
const VALID_EA_CADENCES = new Set<'weekly' | 'biweekly' | 'async'>(['weekly', 'biweekly', 'async']);
const VALID_FB_SOURCES = new Set<FeedbackSource>([
  'in_app', 'linkedin_comment', 'prospect_call', 'onboarding_call', 'email', 'support'
]);
const VALID_FB_EVIDENCE = new Set<FeedbackEvidenceStrength>(['strong', 'moderate', 'weak', 'single_mention']);
const VALID_FB_AREAS = new Set<FeedbackProductArea>([
  'onboarding', 'data_import', 'integrations', 'risk_scoring', 'ai_employee',
  'messages', 'reports', 'billing', 'settings', 'mobile', 'other'
]);
const VALID_FB_PRIORITIES = new Set<FeedbackPriority>(['P0', 'P1', 'P2']);
const VALID_FB_STATUSES = new Set<FeedbackStatus>([
  'captured', 'validated', 'prioritized', 'planned', 'in_progress',
  'testing', 'released', 'follow_up_sent', 'resolved', 'declined'
]);
const VALID_FB_RELEASE_STATUSES = new Set<FeedbackReleaseStatus>(['unreleased', 'beta', 'released']);
const VALID_FB_OUTCOMES = new Set<FeedbackOutcomeStatus>(['pending', 'yes', 'partial', 'no']);

const cleanBoundedText = (val: unknown, maxLen: number = 2000): string =>
  typeof val === 'string' ? val.trim().slice(0, maxLen) : '';

app.get('/api/early-access/profile', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user;
    const existing = await db.earlyAccessProfiles.getByWorkspace(workspaceId);
    if (existing) {
      return res.json({ success: true, profile: existing });
    }
    const nowIso = new Date().toISOString();
    return res.json({
      success: true,
      profile: {
        id: `ea_${workspaceId}`,
        workspace_id: workspaceId,
        cohort_label: 'Early Access (First 5–10 Teams)',
        team_name: authUser?.company_name || '',
        primary_contact_name: authUser?.full_name || '',
        primary_contact_email: authUser?.email || '',
        onboarding_stage: 'onboarding' as EarlyAccessOnboardingStage,
        retention_workflow_notes: '',
        primary_churn_pain: '',
        data_sources_used: '',
        success_definition: '',
        check_in_cadence: 'weekly' as const,
        next_check_in_at: null,
        created_at: nowIso,
        updated_at: nowIso
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to load early-access profile.') });
  }
});

app.put('/api/early-access/profile', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user;
    const existing = await db.earlyAccessProfiles.getByWorkspace(workspaceId);
    const nowIso = new Date().toISOString();
    const rawStage = String(req.body?.onboarding_stage || existing?.onboarding_stage || 'onboarding');
    const stage: EarlyAccessOnboardingStage = VALID_EA_STAGES.has(rawStage as EarlyAccessOnboardingStage)
      ? (rawStage as EarlyAccessOnboardingStage)
      : 'onboarding';
    const rawCadence = String(req.body?.check_in_cadence || existing?.check_in_cadence || 'weekly');
    const cadence = VALID_EA_CADENCES.has(rawCadence as 'weekly' | 'biweekly' | 'async')
      ? (rawCadence as 'weekly' | 'biweekly' | 'async')
      : 'weekly';

    let nextCheckInAt: string | null = existing?.next_check_in_at ?? null;
    if (req.body?.next_check_in_at === '' || req.body?.next_check_in_at === null) {
      nextCheckInAt = null;
    } else if (typeof req.body?.next_check_in_at === 'string' && req.body.next_check_in_at.trim()) {
      const parsed = Date.parse(req.body.next_check_in_at.trim());
      if (Number.isFinite(parsed)) nextCheckInAt = new Date(parsed).toISOString();
    }

    const record: DbEarlyAccessProfile = {
      id: existing?.id || `ea_${crypto.randomBytes(8).toString('hex')}`,
      workspace_id: workspaceId,
      cohort_label: cleanBoundedText(req.body?.cohort_label ?? existing?.cohort_label, 120) || 'Early Access (First 5–10 Teams)',
      team_name: cleanBoundedText(req.body?.team_name ?? existing?.team_name ?? authUser?.company_name, 160),
      primary_contact_name: cleanBoundedText(req.body?.primary_contact_name ?? existing?.primary_contact_name ?? authUser?.full_name, 160),
      primary_contact_email: cleanBoundedText(req.body?.primary_contact_email ?? existing?.primary_contact_email ?? authUser?.email, 200),
      onboarding_stage: stage,
      retention_workflow_notes: cleanBoundedText(req.body?.retention_workflow_notes ?? existing?.retention_workflow_notes, 4000),
      primary_churn_pain: cleanBoundedText(req.body?.primary_churn_pain ?? existing?.primary_churn_pain, 2000),
      data_sources_used: cleanBoundedText(req.body?.data_sources_used ?? existing?.data_sources_used, 1000),
      success_definition: cleanBoundedText(req.body?.success_definition ?? existing?.success_definition, 2000),
      check_in_cadence: cadence,
      next_check_in_at: nextCheckInAt,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso
    };
    const saved = await db.earlyAccessProfiles.upsert(record);
    return res.json({ success: true, profile: saved });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to save early-access profile.') });
  }
});

app.get('/api/feedback/export', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const items = await db.customerFeedback.listByWorkspace(workspaceId);
    const headers = [
      'id', 'created_at', 'source', 'validated_customer_request', 'exact_statement',
      'underlying_problem', 'current_limitation', 'expected_outcome', 'proposed_improvement',
      'evidence_strength', 'product_area', 'priority', 'status', 'decision_rationale',
      'implementation_notes', 'release_status', 'released_at', 'customer_notified_at',
      'follow_up_feedback', 'problem_solved'
    ];
    const rows = items.map(item => [
      item.id, item.created_at, item.source, item.is_validated_customer_request ? 'true' : 'false',
      item.exact_statement, item.underlying_problem, item.current_limitation, item.expected_outcome,
      item.proposed_improvement, item.evidence_strength, item.product_area, item.priority,
      item.status, item.decision_rationale, item.implementation_notes, item.release_status,
      item.released_at || '', item.customer_notified_at || '', item.follow_up_feedback,
      item.problem_solved
    ].map(sanitizeCsvValue).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="churnveda_feedback_register_${Date.now()}.csv"`);
    return res.send(csv);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to export feedback register.') });
  }
});

app.get('/api/feedback', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    let items = await db.customerFeedback.listByWorkspace(workspaceId);
    const statusFilter = req.query.status ? String(req.query.status) : '';
    const priorityFilter = req.query.priority ? String(req.query.priority) : '';
    const areaFilter = req.query.product_area ? String(req.query.product_area) : '';
    const sourceFilter = req.query.source ? String(req.query.source) : '';
    const validatedFilter = req.query.validated !== undefined ? String(req.query.validated) : '';
    if (statusFilter && statusFilter !== 'all') items = items.filter(i => i.status === statusFilter);
    if (priorityFilter && priorityFilter !== 'all') items = items.filter(i => i.priority === priorityFilter);
    if (areaFilter && areaFilter !== 'all') items = items.filter(i => i.product_area === areaFilter);
    if (sourceFilter && sourceFilter !== 'all') items = items.filter(i => i.source === sourceFilter);
    if (validatedFilter === 'true') items = items.filter(i => i.is_validated_customer_request);
    if (validatedFilter === 'false') items = items.filter(i => !i.is_validated_customer_request);

    return res.json({ success: true, items, total: items.length });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to load feedback items.') });
  }
});

app.post('/api/feedback', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user;
    const exactStatement = cleanBoundedText(req.body?.exact_statement, 3000);
    if (!exactStatement) {
      return res.status(400).json({ success: false, error: 'Exact customer statement or assumption note is required.' });
    }
    const rawSource = String(req.body?.source || 'in_app');
    const source: FeedbackSource = VALID_FB_SOURCES.has(rawSource as FeedbackSource) ? (rawSource as FeedbackSource) : 'in_app';
    const rawEvidence = String(req.body?.evidence_strength || 'single_mention');
    const evidence: FeedbackEvidenceStrength = VALID_FB_EVIDENCE.has(rawEvidence as FeedbackEvidenceStrength)
      ? (rawEvidence as FeedbackEvidenceStrength) : 'single_mention';
    const rawArea = String(req.body?.product_area || 'other');
    const productArea: FeedbackProductArea = VALID_FB_AREAS.has(rawArea as FeedbackProductArea)
      ? (rawArea as FeedbackProductArea) : 'other';
    const rawPriority = String(req.body?.priority || 'P1');
    const priority: FeedbackPriority = VALID_FB_PRIORITIES.has(rawPriority as FeedbackPriority)
      ? (rawPriority as FeedbackPriority) : 'P1';
    const rawStatus = String(req.body?.status || 'captured');
    const status: FeedbackStatus = VALID_FB_STATUSES.has(rawStatus as FeedbackStatus)
      ? (rawStatus as FeedbackStatus) : 'captured';
    const rawRelease = String(req.body?.release_status || 'unreleased');
    const releaseStatus: FeedbackReleaseStatus = VALID_FB_RELEASE_STATUSES.has(rawRelease as FeedbackReleaseStatus)
      ? (rawRelease as FeedbackReleaseStatus) : 'unreleased';

    const nowIso = new Date().toISOString();
    const item: DbCustomerFeedbackItem = {
      id: `fb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      workspace_id: workspaceId,
      submitted_by_user_id: String(authUser?.id || 'unknown'),
      submitted_by_name: cleanBoundedText(req.body?.submitted_by_name || authUser?.full_name, 160),
      submitted_by_email: cleanBoundedText(req.body?.submitted_by_email || authUser?.email, 200),
      source,
      exact_statement: exactStatement,
      underlying_problem: cleanBoundedText(req.body?.underlying_problem, 2000),
      current_limitation: cleanBoundedText(req.body?.current_limitation, 2000),
      expected_outcome: cleanBoundedText(req.body?.expected_outcome, 2000),
      proposed_improvement: cleanBoundedText(req.body?.proposed_improvement, 2000),
      evidence_strength: evidence,
      is_validated_customer_request: req.body?.is_validated_customer_request !== false,
      product_area: productArea,
      priority,
      status,
      decision_rationale: cleanBoundedText(req.body?.decision_rationale, 2000),
      implementation_notes: cleanBoundedText(req.body?.implementation_notes, 2000),
      release_status: releaseStatus,
      released_at: null,
      customer_notified_at: null,
      follow_up_feedback: '',
      problem_solved: 'pending',
      created_at: nowIso,
      updated_at: nowIso
    };
    const created = await db.customerFeedback.create(item);
    return res.status(201).json({ success: true, item: created });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to save feedback item.') });
  }
});

app.patch('/api/feedback/:id', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const id = String(req.params.id || '').trim();
    const existing = await db.customerFeedback.getById(workspaceId, id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Feedback item not found in this workspace.' });
    }
    const nowIso = new Date().toISOString();
    const nextStatusRaw = req.body?.status !== undefined ? String(req.body.status) : existing.status;
    const nextStatus: FeedbackStatus = VALID_FB_STATUSES.has(nextStatusRaw as FeedbackStatus)
      ? (nextStatusRaw as FeedbackStatus) : existing.status;
    const nextReleaseRaw = req.body?.release_status !== undefined ? String(req.body.release_status) : existing.release_status;
    const nextRelease: FeedbackReleaseStatus = VALID_FB_RELEASE_STATUSES.has(nextReleaseRaw as FeedbackReleaseStatus)
      ? (nextReleaseRaw as FeedbackReleaseStatus) : existing.release_status;
    const nextOutcomeRaw = req.body?.problem_solved !== undefined ? String(req.body.problem_solved) : existing.problem_solved;
    const nextOutcome: FeedbackOutcomeStatus = VALID_FB_OUTCOMES.has(nextOutcomeRaw as FeedbackOutcomeStatus)
      ? (nextOutcomeRaw as FeedbackOutcomeStatus) : existing.problem_solved;
    const nextPriorityRaw = req.body?.priority !== undefined ? String(req.body.priority) : existing.priority;
    const nextPriority: FeedbackPriority = VALID_FB_PRIORITIES.has(nextPriorityRaw as FeedbackPriority)
      ? (nextPriorityRaw as FeedbackPriority) : existing.priority;
    const nextEvidenceRaw = req.body?.evidence_strength !== undefined ? String(req.body.evidence_strength) : existing.evidence_strength;
    const nextEvidence: FeedbackEvidenceStrength = VALID_FB_EVIDENCE.has(nextEvidenceRaw as FeedbackEvidenceStrength)
      ? (nextEvidenceRaw as FeedbackEvidenceStrength) : existing.evidence_strength;
    const nextAreaRaw = req.body?.product_area !== undefined ? String(req.body.product_area) : existing.product_area;
    const nextArea: FeedbackProductArea = VALID_FB_AREAS.has(nextAreaRaw as FeedbackProductArea)
      ? (nextAreaRaw as FeedbackProductArea) : existing.product_area;
    const nextSourceRaw = req.body?.source !== undefined ? String(req.body.source) : existing.source;
    const nextSource: FeedbackSource = VALID_FB_SOURCES.has(nextSourceRaw as FeedbackSource)
      ? (nextSourceRaw as FeedbackSource) : existing.source;

    const releasedAt =
      req.body?.release_status === 'released' && !existing.released_at
        ? nowIso
        : existing.released_at;
    const customerNotifiedAt =
      req.body?.mark_customer_notified === true
        ? nowIso
        : existing.customer_notified_at;

    const updated = await db.customerFeedback.update({
      ...existing,
      source: nextSource,
      exact_statement: req.body?.exact_statement !== undefined
        ? (cleanBoundedText(req.body.exact_statement, 3000) || existing.exact_statement)
        : existing.exact_statement,
      underlying_problem: req.body?.underlying_problem !== undefined ? cleanBoundedText(req.body.underlying_problem, 2000) : existing.underlying_problem,
      current_limitation: req.body?.current_limitation !== undefined ? cleanBoundedText(req.body.current_limitation, 2000) : existing.current_limitation,
      expected_outcome: req.body?.expected_outcome !== undefined ? cleanBoundedText(req.body.expected_outcome, 2000) : existing.expected_outcome,
      proposed_improvement: req.body?.proposed_improvement !== undefined ? cleanBoundedText(req.body.proposed_improvement, 2000) : existing.proposed_improvement,
      evidence_strength: nextEvidence,
      is_validated_customer_request: typeof req.body?.is_validated_customer_request === 'boolean'
        ? req.body.is_validated_customer_request
        : existing.is_validated_customer_request,
      product_area: nextArea,
      priority: nextPriority,
      status: nextStatus,
      decision_rationale: req.body?.decision_rationale !== undefined ? cleanBoundedText(req.body.decision_rationale, 2000) : existing.decision_rationale,
      implementation_notes: req.body?.implementation_notes !== undefined ? cleanBoundedText(req.body.implementation_notes, 2000) : existing.implementation_notes,
      release_status: nextRelease,
      released_at: releasedAt,
      customer_notified_at: customerNotifiedAt,
      follow_up_feedback: req.body?.follow_up_feedback !== undefined ? cleanBoundedText(req.body.follow_up_feedback, 2000) : existing.follow_up_feedback,
      problem_solved: nextOutcome,
      updated_at: nowIso
    });
    return res.json({ success: true, item: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to update feedback item.') });
  }
});

app.delete('/api/feedback/:id', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const id = String(req.params.id || '').trim();
    const deleted = await db.customerFeedback.delete(workspaceId, id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Feedback item not found in this workspace.' });
    }
    return res.json({ success: true, deleted: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Failed to delete feedback item.') });
  }
});

app.get('/api/analytics/usage-intelligence', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const periodDays = Number(req.query.periodDays || 30);
    const providerFilter = req.query.provider ? String(req.query.provider) : undefined;
    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const payload = await buildCustomerUsageIntelligence({
      workspaceId,
      customers: customersDatabase,
      integrations,
      periodDays,
      providerFilter
    });
    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load customer usage intelligence.')
    });
  }
});

app.post('/api/analytics/usage-intelligence/sync', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const fbCtx = getFirebaseCtx(req);
    const periodDays = Number(req.body?.periodDays || 30);
    const requestedProvider = req.body?.providerId ? String(req.body.providerId) : null;

    const integrations = await buildWorkspaceIntegrationsList(workspaceId);
    const analyticsIds = new Set(['posthog', 'mixpanel', 'amplitude', 'ga4', 'clarity']);
    const targets = integrations
      .filter((i) => analyticsIds.has(i.id) && i.isConnected && (!requestedProvider || i.id === requestedProvider))
      .map((i) => i.id);

    const errors: string[] = [];
    let totalSynced = 0;
    let anyCustomerMutated = false;
    for (const id of targets) {
      try {
        const conn = await db.integrationConnections.get(workspaceId, id);
        if (conn) {
          await db.integrationConnections.upsert({
            ...conn,
            metadata_json: { ...(conn.metadata_json || {}), periodDays }
          });
        }
        const out = await syncSingleConnectedIntegration(workspaceId, id, fbCtx);
        totalSynced += out.syncedCount;
        if (out.customersMutated) {
          anyCustomerMutated = true;
        }
      } catch (err: any) {
        errors.push(`${id}: ${sanitizeErrorMessage(err?.message || 'sync failed')}`);
      }
    }

    if (anyCustomerMutated) {
      try {
        await computeAndPersistWorkspaceWeeklyBrief(workspaceId, { strictPersistence: true });
      } catch (briefErr: any) {
        return res.status(500).json({
          success: false,
          code: 'BRIEF_PERSISTENCE_FAILED',
          error: sanitizeErrorMessage(briefErr?.message || 'Usage analytics synced, but failed to persist updated weekly brief.')
        });
      }
    }

    const updatedIntegrations = await buildWorkspaceIntegrationsList(workspaceId);
    const payload = await buildCustomerUsageIntelligence({
      workspaceId,
      customers: customersDatabase,
      integrations: updatedIntegrations,
      periodDays
    });

    return res.json({
      ...payload,
      syncedCount: totalSynced,
      syncErrors: errors
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to refresh usage intelligence.')
    });
  }
});

app.post('/api/integrations/:providerId/disconnect', requireAuth, async (req, res) => {
  const providerId = String(req.params.providerId || '').trim();
  const workspaceId = (req as any).workspaceId as string;
  const authUser = (req as any).user as DbUser;
  const fbCtx = getFirebaseCtx(req);

  const validProvider = INTEGRATION_CATALOG.find((c) => c.id === providerId);
  if (!validProvider) {
    return res.status(404).json({ success: false, error: 'Unknown integration provider.' });
  }

  const existing = await db.integrationConnections.get(workspaceId, providerId);
  if (providerId === 'stripe' && existing?.encrypted_credentials) {
    const creds = decryptIntegrationCredentials(existing.encrypted_credentials);
    if (creds?.stripeUserId) {
      await deauthorizeStripeConnectAccount(String(creds.stripeUserId));
    }
  }
  await db.integrationConnections.delete(workspaceId, providerId);
  await db.analytics.deleteProviderData(workspaceId, providerId).catch(() => {});

  const integrations = await buildWorkspaceIntegrationsList(workspaceId);
  const item = integrations.find((i) => i.id === providerId);
  if (fbCtx && item) {
    await firebaseBackend.integrations.upsert(fbCtx, item).catch(() => {});
  }

  await db.auditLogs.record({
    workspaceId,
    actorId: authUser.id,
    actorEmail: authUser.email,
    action: 'integration.disconnected',
    targetType: 'integration',
    targetId: providerId
  }).catch(() => {});

  return res.json({ success: true, integrations });
});

// ----------------------------------------------------
// 9. DATA IMPORT & TELEMETRY INGESTION (CSV, MANUAL, HISTORY)
// ----------------------------------------------------
const REQUIRED_CSV_COLUMNS = [
  'customer_id',
  'customer_name',
  'email',
  'plan',
  'mrr',
  'signup_date'
];

const OPTIONAL_CSV_COLUMNS = [
  'last_login',
  'health_score',
  'support_tickets_30d',
  'nps_score'
];

// 9A. Download CSV Template Endpoint
const CSV_TEMPLATE_HEADERS = [
  'email',
  'mrr',
  'signup_date',
  'company_name',
  'plan',
  'risk_score',
  'risk_level',
  'last_activity_date',
  'usage_score_percent',
  'open_support_tickets',
  'payment_status',
  'renewal_date',
  'risk_reason',
  'recommended_action',
  'account_owner'
];

const handleDownloadCsvTemplate = (_req: express.Request, res: express.Response) => {
  const sampleRows = [
    'contact@acmeworks.io,2400,2025-01-15,Acme Works Inc,Enterprise,88,High,2026-03-20,45,2,Current,2026-05-15,Severe login drop and unresolved ticket,Schedule VIP executive sync,Customer Success',
    'ops@quickstart.co,850,2025-04-10,QuickStart Systems,Growth,55,Medium,2026-03-24,70,1,Current,2026-06-01,Feature adoption slowdown,Offer annual contract concession,Account Team',
    'founder@streamline.dev,299,2025-08-01,StreamLine App,Starter,22,Low,2026-03-26,90,0,Current,2026-08-01,Healthy baseline engagement,Proactive tips sequence,Customer Success'
  ];
  const csvContent = [CSV_TEMPLATE_HEADERS.join(','), ...sampleRows].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="churnveda_customer_import_template.csv"');
  res.send(csvContent);
};

app.get('/api/imports/template', handleDownloadCsvTemplate);
app.get('/api/template/csv', handleDownloadCsvTemplate);

// 9B. Import History Endpoint (Area 1, 2, 17)
app.get('/api/imports/history', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  let history = importHistoryDatabase.filter(h => h.workspaceId === targetWorkspace);
  if (history.length === 0 && fbCtx) {
    const remoteHistory = await firebaseBackend.importHistory.list(fbCtx).catch(() => []);
    if (remoteHistory.length > 0) {
      importHistoryDatabase.push(...remoteHistory);
      history = remoteHistory;
    }
  }
  res.json({ success: true, history });
});

app.delete('/api/imports/history', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  importHistoryDatabase = importHistoryDatabase.filter(h => h.workspaceId !== targetWorkspace);
  try {
    await Promise.all([
      db.csvImports.clearByWorkspace(targetWorkspace),
      fbCtx ? firebaseBackend.importHistory.clearWorkspace(fbCtx).catch(() => {}) : Promise.resolve()
    ]);
  } catch (err: any) {
    console.warn('[Churnveda DB Error] Failed to clear import history:', err.message);
  }
  res.json({ success: true, message: 'Import history cleared successfully.' });
});

// 9C. Manual Customer Entry Endpoint (Area 1, 2, 3, 4, 17)
app.post('/api/customers/manual', requireAuth, csvImportLimiter, async (req, res) => {
  const {
    customerName,
    name,
    customerId,
    id,
    email,
    plan,
    mrr,
    lastLoginDate,
    paymentStatus,
    failedPaymentsCount,
    ticketsLast30Days,
    satisfactionScore,
    emailOpenRate,
    usageTrendPercentage,
    renewalDate,
    renewalDaysLeft: explicitRenewalDaysLeft
  } = req.body;

  const actualName = (customerName || name || '').trim();
  const actualId = (customerId || id || '').trim();

  if (!actualName) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!actualId) {
    return res.status(400).json({ error: 'Customer ID is required' });
  }

  const numMrr = Number(mrr);
  if (isNaN(numMrr) || numMrr < 0) {
    return res.status(400).json({ error: 'MRR must be a valid non-negative number' });
  }

  if (email && email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }

  const targetWorkspace = (req as any).workspaceId as string;

  // Server-side trial access control (Requirements 3, 4, 6)
  const access = getWorkspaceAccessStatus(targetWorkspace);
  if (!access.isAllowedAccess && access.status === 'trial_expired') {
    return res.status(403).json({
      success: false,
      error: 'Your 14-day free trial has ended. Please choose a plan to continue adding customers.',
      code: 'TRIAL_EXPIRED',
      trialExpired: true
    });
  }

  // Server-side plan limit authorization check (Requirement 11)
  const currentCount = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace).length;
  const isExisting = customersDatabase.some(c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.customerId === actualId || c.id === actualId));
  if (!isExisting) {
    const planTier = getWorkspacePlanTier(targetWorkspace);
    const planEdition = getWorkspacePlanEdition(targetWorkspace);
    const maxAllowed = getPlanCustomerLimit(planTier, planEdition);
    if (currentCount >= maxAllowed) {
      return res.status(403).json({
        success: false,
        error: `Customer limit reached for ${planTier} (${getEditionLabel(planEdition)}). The maximum allowed is ${maxAllowed.toLocaleString()} customers. Please upgrade your plan in Billing.`
      });
    }
  }

  // Parse only explicitly supplied telemetry (NEVER fabricate missing defaults like -12% usage, 3d login, or CSAT 8)
  const hasExplicitPayment = paymentStatus !== undefined && paymentStatus !== null && String(paymentStatus).trim() !== '';
  const normPayment = String(paymentStatus || '').trim().toLowerCase();
  const parsedFailedCount = failedPaymentsCount !== undefined && failedPaymentsCount !== null && failedPaymentsCount !== ''
    ? Math.max(0, Number(failedPaymentsCount) || 0)
    : undefined;
  const hasPaymentTrouble =
    normPayment === 'failed' ||
    normPayment === 'disputed' ||
    normPayment === 'retried' ||
    (parsedFailedCount !== undefined && parsedFailedCount > 0);
  const resolvedPaymentStatus: Customer['paymentStatus'] =
    normPayment === 'disputed'
      ? 'Disputed'
      : normPayment === 'failed' || (parsedFailedCount !== undefined && parsedFailedCount > 0)
      ? 'Failed'
      : normPayment === 'retried'
      ? 'Retried'
      : 'Current';

  const hasExplicitTickets = ticketsLast30Days !== undefined && ticketsLast30Days !== null && ticketsLast30Days !== '';
  const tickets = hasExplicitTickets ? Math.max(0, Number(ticketsLast30Days) || 0) : 0;

  const hasExplicitSat = satisfactionScore !== undefined && satisfactionScore !== null && satisfactionScore !== '' && !isNaN(Number(satisfactionScore));
  const satScore = hasExplicitSat ? Number(satisfactionScore) : undefined;

  const hasExplicitOpenRate = emailOpenRate !== undefined && emailOpenRate !== null && emailOpenRate !== '' && !isNaN(Number(emailOpenRate));
  const openRate = hasExplicitOpenRate ? Number(emailOpenRate) : undefined;

  const hasExplicitUsageTrend = usageTrendPercentage !== undefined && usageTrendPercentage !== null && usageTrendPercentage !== '' && !isNaN(Number(usageTrendPercentage));
  const parsedUsageTrend = hasExplicitUsageTrend ? Number(usageTrendPercentage) : undefined;

  let resolvedLastLoginDate: string | undefined = undefined;
  let parsedLastLoginDays: number | undefined = undefined;
  if (lastLoginDate && String(lastLoginDate).trim()) {
    const parsedMs = Date.parse(String(lastLoginDate).trim());
    if (Number.isFinite(parsedMs)) {
      resolvedLastLoginDate = new Date(parsedMs).toISOString().split('T')[0];
      parsedLastLoginDays = Math.max(0, Math.floor((Date.now() - parsedMs) / 86400000));
    }
  }

  let resolvedRenewalDays: number | undefined = undefined;
  let resolvedRenewalDate: string | undefined = undefined;
  if (typeof explicitRenewalDaysLeft === 'number' && Number.isFinite(explicitRenewalDaysLeft)) {
    resolvedRenewalDays = Math.max(0, Math.round(explicitRenewalDaysLeft));
  } else if (renewalDate && String(renewalDate).trim() && Number.isFinite(Date.parse(String(renewalDate).trim()))) {
    resolvedRenewalDate = new Date(Date.parse(String(renewalDate).trim())).toISOString().split('T')[0];
    resolvedRenewalDays = Math.max(0, Math.round((Date.parse(resolvedRenewalDate) - Date.now()) / 86400000));
  }

  const hasManualTelemetry = Boolean(
    hasPaymentTrouble ||
    (hasExplicitPayment && normPayment !== 'current' ? true : false) ||
    hasExplicitTickets ||
    hasExplicitSat ||
    hasExplicitOpenRate ||
    hasExplicitUsageTrend ||
    parsedLastLoginDays !== undefined
  );

  let score = 0;
  let category: RiskCategory = 'Insufficient Data';
  let riskConfidence: 'High' | 'Medium' | 'Low' | 'Insufficient Data' = 'Insufficient Data';
  let scoringSource: Customer['scoringSource'] = 'insufficient-data';
  const factors: Array<{ factor: string; points: number; description: string; category: any }> = [];

  if (!hasManualTelemetry) {
    factors.push({
      factor: 'Insufficient telemetry data',
      points: 0,
      description: 'Customer profile saved without login, usage, support, satisfaction, or payment-failure telemetry. Connect a data source or enter behavioral signals to score churn risk.',
      category: 'usage'
    });
  } else {
    scoringSource = 'rule-based-fallback';
    score = 25;
    const signalCategories =
      (hasPaymentTrouble || numMrr > 0 ? 1 : 0) +
      (parsedLastLoginDays !== undefined || parsedUsageTrend !== undefined ? 1 : 0) +
      (hasExplicitTickets ? 1 : 0) +
      (hasExplicitSat || hasExplicitOpenRate ? 1 : 0);
    riskConfidence = signalCategories >= 3 ? 'High' : signalCategories === 2 ? 'Medium' : 'Low';

    if (resolvedPaymentStatus === 'Failed' || resolvedPaymentStatus === 'Disputed') {
      score += 35;
      factors.push({
        factor: 'Payment failure alert',
        points: 35,
        description: `${parsedFailedCount || 1} payment attempt(s) rejected or disputed.`,
        category: 'payment'
      });
    } else if (resolvedPaymentStatus === 'Retried') {
      score += 15;
      factors.push({
        factor: 'Payment retry flagged',
        points: 15,
        description: 'Recurring invoice retry noted in billing data.',
        category: 'payment'
      });
    }

    if (hasExplicitTickets) {
      if (tickets >= 3) {
        score += 25;
        factors.push({
          factor: 'High support ticket velocity',
          points: 25,
          description: `${tickets} open tickets filed in the last 30 days.`,
          category: 'support'
        });
      } else if (tickets >= 1) {
        score += 10;
        factors.push({
          factor: `${tickets} open support ticket${tickets > 1 ? 's' : ''}`,
          points: 10,
          description: `${tickets} open support ticket(s) recorded.`,
          category: 'support'
        });
      }
    }

    if (satScore !== undefined && satScore <= 5) {
      score += 20;
      factors.push({
        factor: 'Low CSAT rating',
        points: 20,
        description: `Reported satisfaction score of ${satScore}/10 indicates dissatisfaction.`,
        category: 'support'
      });
    } else if (satScore !== undefined && satScore >= 8) {
      score -= 8;
    }

    if (openRate !== undefined && openRate < 15) {
      score += 15;
      factors.push({
        factor: 'Low email engagement',
        points: 15,
        description: `Email open rate dropped to ${openRate}%.`,
        category: 'email'
      });
    }

    if (parsedLastLoginDays !== undefined) {
      if (parsedLastLoginDays >= 21) {
        score += 22;
        factors.push({
          factor: `No product activity in ${parsedLastLoginDays} days`,
          points: 22,
          description: `Last recorded login was ${parsedLastLoginDays} days ago.`,
          category: 'usage'
        });
      } else if (parsedLastLoginDays >= 14) {
        score += 12;
        factors.push({
          factor: `Account quiet for ${parsedLastLoginDays} days`,
          points: 12,
          description: `Last recorded login was ${parsedLastLoginDays} days ago.`,
          category: 'usage'
        });
      }
    }

    if (parsedUsageTrend !== undefined && parsedUsageTrend <= -25) {
      const pts = parsedUsageTrend <= -50 ? 22 : 12;
      score += pts;
      factors.push({
        factor: `Usage declined ${Math.abs(parsedUsageTrend)}%`,
        points: pts,
        description: `Tracked product usage dropped ${Math.abs(parsedUsageTrend)}%.`,
        category: 'usage'
      });
    }

    score = Math.min(99, Math.max(8, score));
    category = getCategory(score);
  }

  const cleanDomain = email && email.includes('@') ? email.split('@')[1] : `${actualName.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;

  const existingIdx = customersDatabase.findIndex(c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.customerId === actualId || c.id === actualId));
  const rawManualPlan = plan === undefined || plan === null ? '' : String(plan).trim();
  const resolvedManualPlan: Customer['plan'] =
    rawManualPlan === '' && existingIdx >= 0
      ? customersDatabase[existingIdx].plan || 'Unassigned'
      : normalizeExplicitCustomerPlan(rawManualPlan);

  const newCustomer: Customer = {
    id: actualId,
    customerId: actualId,
    workspaceId: targetWorkspace,
    name: actualName,
    email: email ? email.trim() : `contact@${cleanDomain}`,
    companyDomain: cleanDomain,
    plan: resolvedManualPlan,
    mrr: numMrr,
    ltv: numMrr * 12,
    customerSince: new Date().toISOString().split('T')[0],
    last_login_date: resolvedLastLoginDate,
    last_login_days_ago: parsedLastLoginDays,
    lastLoginDays: parsedLastLoginDays ?? (undefined as any),
    open_support_tickets: hasExplicitTickets ? tickets : undefined,
    tickets30Days: hasExplicitTickets ? tickets : undefined,
    openTicketsCount: tickets,
    payment_status: hasExplicitPayment || hasPaymentTrouble ? resolvedPaymentStatus : undefined,
    paymentStatus: resolvedPaymentStatus,
    failedPaymentsCount: parsedFailedCount,
    satisfactionScore: satScore,
    npsScore: satScore,
    usageTrendPercentage: parsedUsageTrend as any,
    emailOpenRate: openRate as any,
    renewal_date: resolvedRenewalDate,
    renewalDaysLeft: resolvedRenewalDays,
    riskScore: score,
    risk_score: score,
    riskCategory: category,
    risk_level: category,
    riskConfidence,
    topFactors: factors.length > 0 ? factors : [{ factor: 'Baseline signals within normal range', points: 0, description: 'Connected parameters are within normal thresholds.', category: 'usage' }],
    churnProbability: hasManualTelemetry
      ? {
          day30: Math.min(95, Math.round(score * 0.72)),
          day60: Math.min(97, Math.round(score * 0.86)),
          day90: Math.round(score)
        }
      : { day30: 0, day60: 0, day90: 0 },
    recommendedAction: !hasManualTelemetry
      ? 'Connect billing or product analytics to establish a usage baseline'
      : isAtRiskScore(score)
      ? 'Schedule urgent customer success review'
      : 'Maintain standard proactive check-in',
    lastAnalyzedAt: new Date().toISOString(),
    isAiAnalyzed: false,
    scoringSource,
    analysisOrigin: hasManualTelemetry ? 'deterministic_rules' : 'insufficient_data',
    supportTickets: [],
    paymentHistory: hasExplicitPayment || hasPaymentTrouble
      ? [{ id: `INV-${Date.now()}`, date: new Date().toISOString().split('T')[0], amount: numMrr, status: resolvedPaymentStatus === 'Failed' || resolvedPaymentStatus === 'Disputed' ? 'Failed' : 'Succeeded', invoiceId: 'in_manual' }]
      : [],
    loginHistory: [],
    riskTrend: [{ month: 'Current', score }],
    status: 'active'
  };

  const enrichedCustomer = enrichCustomerWithAttentionMetadata(newCustomer);

  // Upsert in customersDatabase by workspaceId + customerId
  if (existingIdx >= 0) {
    customersDatabase[existingIdx] = { ...customersDatabase[existingIdx], ...enrichedCustomer };
  } else {
    customersDatabase.unshift(enrichedCustomer);
  }

  const fbCtx = getFirebaseCtx(req);
  try {
    await Promise.all([
      db.customers.upsert(targetWorkspace, enrichedCustomer),
      fbCtx ? firebaseBackend.customers.upsert(fbCtx, enrichedCustomer).catch(() => {}) : Promise.resolve()
    ]);
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});
  } catch (err: any) {
    console.error('[Churnveda DB Error] Failed to persist new customer:', err.message);
  }

  res.json({
    success: true,
    customer: enrichedCustomer,
    message: hasManualTelemetry
      ? 'Customer added and evaluated via deterministic rules.'
      : 'Customer profile saved with Insufficient Data status until behavioral telemetry is connected.'
  });
});

// 9D. Comprehensive CSV & PDF Import with validation, preview, and error reporting (Area 1, 2, 4, 6, 10, 17)
app.post('/api/customers/import', requireAuth, csvImportLimiter, async (req, res) => {
  const {
    customers,
    rawCsv,
    rawPdfBase64,
    fileType,
    fileName = 'import.csv',
    deduplicationMode = 'overwrite', // 'overwrite' | 'skip'
    validateOnly = false,
    importValidOnly = true,
    columnMapping
  } = req.body;

  // File payload security check: Reject payloads exceeding 10MB
  if (rawCsv && typeof rawCsv === 'string' && rawCsv.length > 10 * 1024 * 1024) {
    return res.status(413).json({
      success: false,
      error: 'CSV payload exceeds maximum allowed size (10 MB). Please split into smaller files.'
    });
  }

  // Safe file name sanitization to prevent directory traversal
  const sanitizedFileName = path.basename(String(fileName)).replace(/[^a-zA-Z0-9_\-\.]/g, '_');

  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;

  // Server-side trial access control (Requirements 3, 4, 6)
  const access = getWorkspaceAccessStatus(targetWorkspace);
  if (!validateOnly && !access.isAllowedAccess && access.status === 'trial_expired') {
    return res.status(403).json({
      success: false,
      error: 'Your 14-day free trial has ended. Please choose a plan to continue importing customer data.',
      code: 'TRIAL_EXPIRED',
      trialExpired: true
    });
  }

  let records: Record<string, string>[] = [];
  let documentSummary: string | undefined = undefined;
  const isPdf = fileType === 'pdf' || Boolean(rawPdfBase64) || (fileName && fileName.toLowerCase().endsWith('.pdf'));

  // Server-side Monthly Import Quota Check (Limits: Starter 10 CSV/5 PDF, Growth 50 CSV/25 PDF, Enterprise Unlimited)
  if (!validateOnly) {
    const importUsage = checkAndRecordImportUsage(targetWorkspace, isPdf ? 'pdf' : 'csv');
    if (!importUsage.allowed) {
      return res.status(403).json({
        success: false,
        error: importUsage.error,
        code: 'IMPORT_LIMIT_REACHED'
      });
    }
  }

  // A. Process PDF Document Ingestion
  if (isPdf && rawPdfBase64) {
    let cleanBase64 = String(rawPdfBase64).trim();
    if (cleanBase64.includes(',')) {
      cleanBase64 = cleanBase64.split(',')[1];
    }

    const ai = getGenAI();
    let pdfExtractedCustomers: any[] = [];

    // Attempt Gemini 3.8 Flash Multimodal Document Understanding
    if (ai && cleanBase64) {
      try {
        const prompt = `You are a strict SaaS customer data extraction parser for Churnveda.
Extract ONLY customer account data that is explicitly and unambiguously visible in the uploaded PDF document.

STRICT ANTI-FABRICATION RULES:
- Extract ONLY values visibly written in the document.
- Return null for ANY field that is missing, blank, unreadable, ambiguous, approximated, or not explicitly supported by the PDF text.
- NEVER synthesize, guess, estimate, infer, or default any email, customer name, customer ID, plan, MRR, signup date, last login date, health score, support-ticket count, or NPS score.
- Do NOT invent contact emails from company names or domains.
- Do NOT convert vague labels (e.g. "TBD", "N/A", "around 1k", "healthy") into numbers; return null instead.

Fields to extract per customer record (use null when not explicitly present):
- customer_id (string or null — only if an explicit ID is shown)
- customer_name (string or null — only if explicitly shown)
- email (string or null — only an exact email address visibly shown in the PDF)
- plan (string or null — only if explicitly shown)
- mrr (number >= 0 or null — only an explicit unambiguous numeric MRR value)
- signup_date (ISO date YYYY-MM-DD or null — only if an unambiguous date is explicitly shown)
- last_login (ISO date YYYY-MM-DD or null — only if an unambiguous date is explicitly shown)
- health_score (integer 0-100 or null — only if explicitly shown)
- support_tickets_30d (integer >= 0 or null — only if explicitly shown)
- nps_score (integer 0-10 or null — only if explicitly shown)

Also provide a brief factual 1-2 sentence "document_summary" stating what was found and whether fields were missing or unreadable.

Return a strictly valid JSON object matching this schema:
{
  "document_summary": "Factual summary of what was explicitly visible in the PDF",
  "customers": [
    {
      "customer_id": null,
      "customer_name": null,
      "email": null,
      "plan": null,
      "mrr": null,
      "signup_date": null,
      "last_login": null,
      "health_score": null,
      "support_tickets_30d": null,
      "nps_score": null
    }
  ]
}`;

        const geminiRes = await generateContentWithResilience(ai, {
          model: 'gemini-3.1-flash-lite',
          contents: [
            {
              inlineData: {
                mimeType: 'application/pdf',
                data: cleanBase64
              }
            },
            { text: prompt }
          ],
          config: {
            responseMimeType: 'application/json'
          }
        });

        if (geminiRes && geminiRes.text) {
          try {
            const parsedJson = JSON.parse(geminiRes.text);
            if (parsedJson.document_summary) {
              documentSummary = parsedJson.document_summary;
            }
            if (Array.isArray(parsedJson.customers) && parsedJson.customers.length > 0) {
              pdfExtractedCustomers = parsedJson.customers;
            }
          } catch {
            // Handled without raising uncaught warnings
          }
        }
      } catch {
        // Silently caught - fallback engine handles seamlessly
      }
    }

    // Heuristic fallback if Gemini was unavailable or returned empty
    if (pdfExtractedCustomers.length === 0 && cleanBase64) {
      try {
        const buffer = Buffer.from(cleanBase64, 'base64');
        const extractedStreamText = extractTextFromPdf(buffer);
        const rawString = buffer.toString('latin1') + ' ' + extractedStreamText;
        const emailMatches = rawString.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
        const uniqueEmails = Array.from(new Set(emailMatches));

        if (uniqueEmails.length > 0) {
          documentSummary = `Extracted ${uniqueEmails.length} email address(es) from PDF text streams. Missing fields were left blank for review.`;
          pdfExtractedCustomers = uniqueEmails.map((email, idx) => ({
            customer_id: `pdf-${idx + 101}`,
            customer_name: null,
            email,
            plan: null,
            mrr: null,
            signup_date: null,
            last_login: null,
            health_score: null,
            support_tickets_30d: null,
            nps_score: null
          }));
        } else {
          documentSummary = `No valid customer emails or structured records were found in "${fileName}".`;
        }
      } catch (pdfErr) {
        console.info('[PDF Parser] PDF stream extraction failed.');
      }
    }

    if (pdfExtractedCustomers.length > 0) {
      const cleanField = (val: unknown): string => {
        if (val === undefined || val === null) return '';
        const str = String(val).trim();
        const low = str.toLowerCase();
        if (!str || low === 'null' || low === 'undefined' || low === 'n/a' || low === 'na' || low === 'tbd' || low === 'unknown' || low === '?') {
          return '';
        }
        return str;
      };
      const cleanStrictNumber = (val: unknown, opts: { min: number; max?: number; integer?: boolean }): string => {
        const raw = cleanField(val).replace(/[\$,€₹,\s]/g, '');
        if (!raw || !/^-?\d+(\.\d+)?$/.test(raw)) return '';
        const n = Number(raw);
        if (!Number.isFinite(n) || n < opts.min) return '';
        if (opts.max !== undefined && n > opts.max) return '';
        if (opts.integer && !Number.isInteger(n)) return '';
        return String(n);
      };
      const cleanIsoDate = (val: unknown): string => {
        const raw = cleanField(val);
        if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || isNaN(Date.parse(raw))) return '';
        return raw;
      };
      records = pdfExtractedCustomers
        .filter(c => {
          const email = cleanField(c?.email);
          return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
        })
        .map((c, idx) => {
          const std: Record<string, string> = {};
          std['customer_id'] = cleanField(c.customer_id || c.customerId || c.id) || `pdf-${idx + 101}`;
          std['customer_name'] = cleanField(c.customer_name || c.customerName || c.name);
          std['email'] = cleanField(c.email);
          std['plan'] = cleanField(c.plan);
          std['mrr'] = cleanStrictNumber(c.mrr, { min: 0 });
          std['signup_date'] = cleanIsoDate(c.signup_date || c.signupDate || c.start_date || c.customerSince);
          std['last_login'] = cleanIsoDate(c.last_login || c.lastLogin || c.lastLoginDate);
          std['health_score'] = cleanStrictNumber(c.health_score, { min: 0, max: 100, integer: true });
          std['support_tickets_30d'] = cleanStrictNumber(c.support_tickets_30d, { min: 0, integer: true });
          std['nps_score'] = cleanStrictNumber(c.nps_score, { min: 0, max: 10, integer: true });
          return std;
        });
      if (records.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No customer records with valid email addresses were found in the uploaded PDF.'
        });
      }
    } else {
      return res.status(400).json({
        success: false,
        error: 'Unable to extract customer telemetry records from the uploaded PDF. Please verify the document is not password-protected.'
      });
    }
  } else if (typeof rawCsv === 'string' && rawCsv.trim()) {
    // B. Parse if raw CSV is passed
    // 1. Strip UTF-8 BOM and normalize line breaks
    const cleanCsv = rawCsv.replace(/^[\uFEFF\uFFFE]/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = cleanCsv.split('\n').filter(line => line.trim().length > 0);
    if (lines.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'CSV file is empty or missing data rows.',
        totalRows: 0,
        validRowsCount: 0,
        failedRowsCount: 0
      });
    }

    // 2. Smart delimiter detection from first few lines (, ; \t |)
    const sampleLine = lines[0];
    const commaCount = (sampleLine.match(/,/g) || []).length;
    const semiCount = (sampleLine.match(/;/g) || []).length;
    const tabCount = (sampleLine.match(/\t/g) || []).length;
    const pipeCount = (sampleLine.match(/\|/g) || []).length;
    let delimiter = ',';
    if (semiCount > commaCount && semiCount > tabCount && semiCount > pipeCount) delimiter = ';';
    else if (tabCount > commaCount && tabCount > semiCount && tabCount > pipeCount) delimiter = '\t';
    else if (pipeCount > commaCount && pipeCount > semiCount && pipeCount > tabCount) delimiter = '|';

    // Helper: parse a CSV line with quotes and escaped characters
    const parseLine = (line: string, delim: string): string[] => {
      const vals: string[] = [];
      let inQuote = false;
      let curVal = '';
      for (let chIdx = 0; chIdx < line.length; chIdx++) {
        const char = line[chIdx];
        if (char === '"' || char === "'") {
          if (inQuote && line[chIdx + 1] === char) {
            curVal += char;
            chIdx++;
          } else {
            inQuote = !inQuote;
          }
        } else if (char === delim && !inQuote) {
          vals.push(curVal.trim().replace(/^["']|["']$/g, ''));
          curVal = '';
        } else {
          curVal += char;
        }
      }
      vals.push(curVal.trim().replace(/^["']|["']$/g, ''));
      return vals;
    };

    // Header extraction (preserve exact index + normalized lowercase name)
    const rawHeadersOriginal = parseLine(lines[0], delimiter).map(h => h.trim().replace(/^["']|["']$/g, ''));
    const rawHeaders = rawHeadersOriginal.map(h => h.toLowerCase());
    
    // Comprehensive header alias mapping
    const headerMap: Record<string, string> = {};
    rawHeaders.forEach(h => {
      const cleanH = h.replace(/[^a-z0-9]/g, '');
      if (['customerid', 'id', 'custid', 'accountid', 'clientid', 'uid', 'uuid', 'userid', 'companyid', 'accountnumber', 'accid', 'cid', 'externalid', 'code'].includes(cleanH)) {
        headerMap['customer_id'] = h;
      } else if (['customername', 'name', 'company', 'companyname', 'account', 'accountname', 'organization', 'org', 'orgname', 'client', 'clientname', 'customer', 'business', 'businessname', 'accounttitle', 'entity', 'title'].includes(cleanH)) {
        headerMap['company_name'] = h;
        headerMap['customer_name'] = h;
      } else if (['email', 'workemail', 'contactemail', 'primaryemail', 'useremail', 'billingemail', 'mail', 'emailaddress', 'contact', 'loginemail', 'address', 'customeremail'].includes(cleanH)) {
        headerMap['email'] = h;
      } else if (['plan', 'subscription', 'tier', 'pricingtier', 'package', 'planlevel', 'product', 'serviceplan', 'level', 'type', 'subscriptiontier', 'planname'].includes(cleanH)) {
        headerMap['plan'] = h;
      } else if (['mrr', 'monthlyrevenue', 'monthlyrecurringrevenue', 'revenue', 'arr', 'amount', 'monthlyamount', 'billingamount', 'spend', 'price', 'subscriptionfee', 'recurring', 'value', 'total', 'cost', 'rate', 'fee', 'mrrusd', 'mrrinr', 'planamount'].includes(cleanH)) {
        headerMap['mrr'] = h;
      } else if (['signupdate', 'startdate', 'customersince', 'createdat', 'creationdate', 'joined', 'joinedat', 'date', 'registrationdate', 'added', 'created', 'start', 'since', 'onboardingdate', 'timestamp', 'createdutc'].includes(cleanH)) {
        headerMap['signup_date'] = h;
      } else if (['lastlogin', 'lastlogindate', 'lastactive', 'lastactivedate', 'lastactivity', 'lastactivitydate', 'lastseen', 'lastsession', 'recentlogin'].includes(cleanH)) {
        headerMap['last_activity_date'] = h;
        headerMap['last_login'] = h;
      } else if (['lastlogindays', 'lastlogindaysago', 'dayssincelastlogin', 'inactivedays', 'daysinactive', 'logindays'].includes(cleanH)) {
        headerMap['last_login_days_ago'] = h;
        headerMap['last_login_days'] = h;
      } else if (['healthscore', 'health'].includes(cleanH)) {
        headerMap['health_score'] = h;
      } else if (['riskscore', 'churnscore', 'score'].includes(cleanH)) {
        headerMap['risk_score'] = h;
      } else if (['risklevel', 'risk_level', 'riskcategory', 'risk'].includes(cleanH)) {
        headerMap['risk_level'] = h;
      } else if (['activeusers7d', 'activeusers', 'activeseats', 'users'].includes(cleanH)) {
        headerMap['active_users_7d'] = h;
      } else if (['usagescorepercent', 'usagescore', 'usage', 'usagetrend'].includes(cleanH)) {
        headerMap['usage_score_percent'] = h;
      } else if (['supporttickets30d', 'ticketslast30days', 'tickets', 'openticketscount', 'opensupporttickets', 'supporttickets', 'issues'].includes(cleanH)) {
        headerMap['open_support_tickets'] = h;
      } else if (['npsscore', 'nps'].includes(cleanH)) {
        headerMap['nps_score'] = h;
      } else if (['paymentstatus', 'billingstatus', 'payment', 'invoicestatus'].includes(cleanH)) {
        headerMap['payment_status'] = h;
      } else if (['renewaldate', 'renewal', 'renewsat', 'nextrenewal', 'currentperiodend'].includes(cleanH)) {
        headerMap['renewal_date'] = h;
      } else if (['riskreason', 'reason', 'churnreason'].includes(cleanH)) {
        headerMap['risk_reason'] = h;
      } else if (['recommendedaction', 'action', 'playbook'].includes(cleanH)) {
        headerMap['recommended_action'] = h;
      } else if (['accountowner', 'owner', 'csm', 'assignedto'].includes(cleanH)) {
        headerMap['account_owner'] = h;
      } else if (['phone', 'phonenumber', 'mobile', 'cell', 'telephone', 'contactnumber', 'tel', 'whatsapp'].includes(cleanH)) {
        headerMap['phone'] = h;
      } else if (['lastpurchasedate', 'lastpurchase', 'purchasedate', 'lastorderdate', 'lastorder', 'lastpaymentdate', 'lastpayment'].includes(cleanH)) {
        headerMap['last_purchase_date'] = h;
      } else if (['totalspent', 'totalspend', 'spent', 'totalsales', 'ltv', 'customerlifetimevalue', 'lifetimevalue'].includes(cleanH)) {
        headerMap['total_spent'] = h;
      } else if (['totalorders', 'orders', 'ordercount', 'orderscount', 'numberoforders', 'purchases'].includes(cleanH)) {
        headerMap['total_orders'] = h;
      } else if (['city', 'location', 'town', 'companycity'].includes(cleanH)) {
        headerMap['city'] = h;
      } else if (['country', 'nation', 'region', 'statecountry'].includes(cleanH)) {
        headerMap['country'] = h;
      }
    });

    // Apply explicit user columnMapping overrides (e.g., { email: "Work Email", mrr: "Monthly Amount" })
    if (columnMapping && typeof columnMapping === 'object') {
      Object.entries(columnMapping).forEach(([canonicalField, csvHeaderName]) => {
        if (!csvHeaderName || typeof csvHeaderName !== 'string') return;
        const normalizedCsvHeader = csvHeaderName.trim().toLowerCase();
        if (rawHeaders.includes(normalizedCsvHeader)) {
          headerMap[canonicalField] = normalizedCsvHeader;
          if (canonicalField === 'company_name' || canonicalField === 'customer_name') {
            headerMap['company_name'] = normalizedCsvHeader;
            headerMap['customer_name'] = normalizedCsvHeader;
          }
          if (canonicalField === 'last_login' || canonicalField === 'last_activity_date') {
            headerMap['last_login'] = normalizedCsvHeader;
            headerMap['last_activity_date'] = normalizedCsvHeader;
          }
          if (canonicalField === 'last_login_days' || canonicalField === 'last_login_days_ago') {
            headerMap['last_login_days'] = normalizedCsvHeader;
            headerMap['last_login_days_ago'] = normalizedCsvHeader;
          }
        }
      });
    }

    // HEADER VALIDATION:
    // - Partial overwrite mode only requires a reliable identifier header (email or customer_id).
    // - Default / skip new-customer imports require email, mrr, and signup_date.
    const missingHeaders: string[] = [];
    if (deduplicationMode === 'overwrite') {
      if (!headerMap['email'] && !headerMap['customer_id']) {
        missingHeaders.push('email or customer_id');
      }
    } else {
      if (!headerMap['email']) missingHeaders.push('email');
      if (!headerMap['mrr']) missingHeaders.push('mrr');
      if (!headerMap['signup_date']) missingHeaders.push('signup_date');
    }

    if (missingHeaders.length > 0) {
      return res.status(400).json({
        success: false,
        error: `Your CSV file is missing the following required column(s): ${missingHeaders.join(', ')}. Please map the columns or download our template before importing.`,
        missingHeaders,
        detectedHeaders: rawHeadersOriginal
      });
    }

    const startRowIdx = 1;

    for (let i = startRowIdx; i < lines.length; i++) {
      const values = parseLine(lines[i], delimiter);
      if (values.every(v => !v || v.trim() === '')) continue; // skip blank line

      const rowObj: Record<string, string> = {};
      rawHeaders.forEach((h, idx) => {
        rowObj[h] = values[idx] !== undefined ? values[idx] : '';
      });

      // Standardize to normalized keys
      const standardizedRow: Record<string, string> = {};
      Object.keys(headerMap).forEach(stdKey => {
        const origKey = headerMap[stdKey];
        standardizedRow[stdKey] = (rowObj[origKey] || '').trim();
      });

      records.push(standardizedRow);
    }

    if (records.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'CSV file contains headers but no customer data rows.',
        totalRows: 0,
        validRowsCount: 0,
        failedRowsCount: 0
      });
    }
  } else if (Array.isArray(customers) && customers.length > 0) {
    // Process array of customer objects (preserve key presence so omitted fields are not treated as explicit blanks)
    const copyIfPresent = (src: any, std: Record<string, string>, stdKey: string, ...aliases: string[]) => {
      for (const alias of aliases) {
        if (Object.prototype.hasOwnProperty.call(src, alias)) {
          const val = src[alias];
          std[stdKey] = (val !== undefined && val !== null && String(val) !== 'null') ? String(val).trim() : '';
          return;
        }
      }
    };
    records = customers.map(c => {
      const std: Record<string, string> = {};
      copyIfPresent(c, std, 'customer_id', 'customer_id', 'customerId', 'id');
      copyIfPresent(c, std, 'customer_name', 'customer_name', 'customerName', 'name');
      copyIfPresent(c, std, 'email', 'email');
      copyIfPresent(c, std, 'plan', 'plan');
      copyIfPresent(c, std, 'mrr', 'mrr');
      copyIfPresent(c, std, 'signup_date', 'signup_date', 'signupDate', 'start_date', 'customerSince');
      copyIfPresent(c, std, 'last_login', 'last_login', 'lastLogin', 'lastLoginDate');
      copyIfPresent(c, std, 'health_score', 'health_score');
      copyIfPresent(c, std, 'risk_score', 'risk_score');
      copyIfPresent(c, std, 'support_tickets_30d', 'support_tickets_30d', 'open_support_tickets', 'openTicketsCount');
      copyIfPresent(c, std, 'nps_score', 'nps_score', 'npsScore');
      copyIfPresent(c, std, 'payment_status', 'payment_status', 'paymentStatus');
      copyIfPresent(c, std, 'renewal_date', 'renewal_date', 'renewalDate');
      copyIfPresent(c, std, 'usage_score_percent', 'usage_score_percent', 'usageScorePercent');
      return std;
    });
  } else {
    return res.status(400).json({ success: false, error: 'No customer data, CSV, or PDF provided for import.' });
  }

  // Server-side plan limit authorization check (count only net-new customers in overwrite mode)
  if (!validateOnly) {
    const existingWsCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
    const currentCount = existingWsCustomers.length;
    const planTier = getWorkspacePlanTier(targetWorkspace);
    const planEdition = getWorkspacePlanEdition(targetWorkspace);
    const maxAllowed = getPlanCustomerLimit(planTier, planEdition);

    let netNewEstimate = records.length;
    if (deduplicationMode === 'overwrite' || deduplicationMode === 'skip') {
      const existingIds = new Set(existingWsCustomers.flatMap(c => [c.customerId, c.id].filter(Boolean)));
      const existingEmails = new Set(existingWsCustomers.map(c => String(c.email || '').toLowerCase()).filter(Boolean));
      const seenNewKeys = new Set<string>();
      netNewEstimate = 0;
      for (const r of records) {
        const rid = (r['customer_id'] || '').trim();
        const remail = (r['email'] || '').trim().toLowerCase();
        const matchesExisting = (rid && existingIds.has(rid)) || (remail && existingEmails.has(remail));
        if (matchesExisting) continue;
        if (deduplicationMode === 'skip') continue;
        const key = rid || remail;
        if (key && seenNewKeys.has(key)) continue;
        if (key) seenNewKeys.add(key);
        netNewEstimate++;
      }
    }

    if (currentCount + netNewEstimate > maxAllowed) {
      return res.status(403).json({
        success: false,
        error: `Importing ${netNewEstimate} new customer(s) would exceed your plan limit of ${maxAllowed.toLocaleString()} customers (currently ${currentCount} active) for ${planTier} (${getEditionLabel(planEdition)}). Please upgrade your subscription in Billing.`
      });
    }
  }

  const validCustomers: Customer[] = [];
  const validIndexById = new Map<string, number>();
  const validIndexByEmail = new Map<string, number>();
  const invalidRows: Array<{ row: number; field: string; reason: string; data: Record<string, string> }> = [];
  const warnings: Array<{ row: number; rowNumber: number; field: string; value: string; reason: string }> = [];
  let skippedDuplicatesCount = 0;
  let overwrittenCount = 0;
  let newlyAddedCount = 0;

  records.forEach((row, idx) => {
    const rowNum = idx + 1;
    const hasCol = (...keys: string[]) => keys.some(k => Object.prototype.hasOwnProperty.call(row, k));

    const rawCustId = (row['customer_id'] || '').trim();
    const rawCustName = (row['customer_name'] || row['company_name'] || '').trim();
    const rawEmail = (row['email'] || '').trim();
    const planRaw = (row['plan'] || '').trim().toLowerCase();
    const mrrRaw = row['mrr'];
    const signupDateRaw = (row['signup_date'] || '').trim();
    const lastLoginRaw = (row['last_login'] || row['last_activity_date'] || row['last_login_date'] || '').trim();
    const lastLoginDaysRaw = (row['last_login_days_ago'] || row['last_login_days'] || '').trim();
    const healthScoreRaw = (row['health_score'] || '').trim();
    const explicitRiskScoreRaw = (row['risk_score'] || '').trim();
    const supportTicketsRaw = (row['open_support_tickets'] || row['support_tickets_30d'] || row['open_tickets_count'] || row['support_tickets'] || '').trim();
    const npsScoreRaw = (row['nps_score'] || '').trim();
    const paymentStatusRaw = (row['payment_status'] || '').trim();
    const renewalDateRaw = (row['renewal_date'] || '').trim();
    const usageScoreRaw = (row['usage_score_percent'] || '').trim();
    const activeUsersRaw = (row['active_users_7d'] || '').trim();
    const riskReasonRaw = (row['risk_reason'] || '').trim();
    const recActionRaw = (row['recommended_action'] || '').trim();
    const ownerRaw = (row['account_owner'] || '').trim();

    // 1. Resolve deterministic customer_id candidate & look up existing record (including intra-CSV duplicates)
    const tentativeCustId = rawCustId || (rawEmail ? `cust_${rawEmail.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 28)}` : '') || `cust_imp_${rowNum}`;
    const emailLower = rawEmail.toLowerCase();

    const intraIdx = (rawCustId && validIndexById.has(rawCustId))
      ? validIndexById.get(rawCustId)!
      : (emailLower && validIndexByEmail.has(emailLower))
      ? validIndexByEmail.get(emailLower)!
      : -1;

    const existingIndex = customersDatabase.findIndex(
      c => (c.workspaceId || 'ws-default') === targetWorkspace &&
        ((rawCustId && (c.customerId === rawCustId || c.id === rawCustId)) ||
         (tentativeCustId && (c.customerId === tentativeCustId || c.id === tentativeCustId)) ||
         (emailLower && c.email.toLowerCase() === emailLower))
    );

    const matchedExistingRecord: Customer | null =
      intraIdx >= 0
        ? validCustomers[intraIdx]
        : existingIndex >= 0
        ? customersDatabase[existingIndex]
        : null;

    if (matchedExistingRecord && deduplicationMode === 'skip') {
      skippedDuplicatesCount++;
      return; // Skip duplicate customer
    }

    const existingCustomer: Customer | null =
      matchedExistingRecord && deduplicationMode === 'overwrite'
        ? matchedExistingRecord
        : null;

    // 2. Validate email:
    // - New customers REQUIRE a valid email address.
    // - Partial overwrite of an existing customer preserves existing email when omitted/blank, and validates when supplied.
    let email = existingCustomer?.email || '';
    if (rawEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
        invalidRows.push({
          row: rowNum,
          field: 'email',
          reason: `Invalid email format "${rawEmail}"`,
          data: row
        });
        return;
      }
      email = rawEmail;
    } else if (!existingCustomer) {
      invalidRows.push({
        row: rowNum,
        field: 'email',
        reason: 'Missing required email address',
        data: row
      });
      return;
    }

    // 3. Validate MRR:
    // - New customers REQUIRE a valid non-negative numeric MRR.
    // - Partial overwrite preserves existing MRR when omitted or blank.
    const hasMrrCol = hasCol('mrr');
    const cleanedMrr = String(mrrRaw ?? '').replace(/[\$,€₹,\s]/g, '');
    let numMrr = existingCustomer?.mrr ?? 0;
    if (cleanedMrr !== '') {
      const parsedMrr = Number(cleanedMrr);
      if (isNaN(parsedMrr) || !Number.isFinite(parsedMrr) || parsedMrr < 0) {
        invalidRows.push({
          row: rowNum,
          field: 'mrr',
          reason: `Invalid MRR amount "${mrrRaw}"`,
          data: row
        });
        return;
      }
      numMrr = parsedMrr;
    } else if (!existingCustomer) {
      invalidRows.push({
        row: rowNum,
        field: 'mrr',
        reason: hasMrrCol ? 'Missing required MRR value' : 'Missing required mrr column for new customer',
        data: row
      });
      return;
    }

    // 4. Validate signup_date:
    // - New customers REQUIRE a valid, unambiguous signup_date.
    // - Partial overwrite preserves existing signup_date when omitted, blank, or malformed (emitting a row-level warning on malformed input).
    let signupDate = existingCustomer?.customerSince || '';
    if (signupDateRaw) {
      const parsedSignup = parseCsvDateStrict(signupDateRaw);
      if (!parsedSignup.valid) {
        if (existingCustomer) {
          warnings.push({
            row: rowNum,
            rowNumber: rowNum,
            field: 'signup_date',
            value: signupDateRaw,
            reason: `${parsedSignup.reason}; preserved existing signup_date (${existingCustomer.customerSince || 'unset'}).`
          });
        } else {
          invalidRows.push({
            row: rowNum,
            field: 'signup_date',
            reason: parsedSignup.reason || `Invalid signup_date format "${signupDateRaw}"`,
            data: row
          });
          return;
        }
      } else {
        signupDate = parsedSignup.normalized!;
      }
    } else if (!existingCustomer) {
      invalidRows.push({
        row: rowNum,
        field: 'signup_date',
        reason: 'Missing required signup_date for new customer',
        data: row
      });
      return;
    }

    /**
     * PARTIAL CSV OVERWRITE CLEARING POLICY (deduplicationMode = 'overwrite'):
     * - Omitted CSV column (!hasCol): PRESERVE the existing customer field value.
     * - Explicitly supplied blank cell (hasCol && value === ''):
     *   - Optional telemetry/metadata fields -> CLEARED (undefined, or 'Current' for payment_status).
     *   - Identity/billing core fields (customer_name, email, mrr, signup_date, plan) -> PRESERVED to prevent accidental blanking.
     * - Malformed/ambiguous date values -> emit row-level warning and PRESERVE existing valid date.
     * - New customers with missing telemetry remain 'Insufficient Data' (riskScore = 0).
     */
    const custId = existingCustomer ? (rawCustId || existingCustomer.customerId || existingCustomer.id) : tentativeCustId;
    const fallbackName = email ? email.split('@')[0].replace(/[._-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) : `Account #${rowNum}`;
    const custName = rawCustName || (existingCustomer?.name || fallbackName);
    const mergedCompanyName = rawCustName || (existingCustomer?.company_name || custName);

    // 5. Map plan ONLY when explicitly provided (never infer or default missing/invalid plan to Growth)
    const mappedPlan: Customer['plan'] =
      planRaw === '' && existingCustomer
        ? existingCustomer.plan || 'Unassigned'
        : normalizeExplicitCustomerPlan(planRaw);

    // 6. Merge optional last_login / last_login_days (with strict date validation + warning preservation)
    const hasLoginCol = hasCol('last_login', 'last_activity_date', 'last_login_date', 'last_login_days_ago', 'last_login_days');
    let daysSinceLogin: number | undefined = undefined;
    let resolvedLastLoginDate: string | undefined = undefined;
    let lastLoginInvalidWarning = false;
    if (!hasLoginCol && existingCustomer) {
      daysSinceLogin = existingCustomer.last_login_days_ago;
      resolvedLastLoginDate = existingCustomer.last_login_date || existingCustomer.last_activity_date;
      if (daysSinceLogin === undefined && resolvedLastLoginDate && !isNaN(Date.parse(resolvedLastLoginDate))) {
        daysSinceLogin = Math.max(0, Math.floor((Date.now() - Date.parse(resolvedLastLoginDate)) / 86400000));
      }
    } else if (lastLoginDaysRaw && !isNaN(Number(lastLoginDaysRaw))) {
      daysSinceLogin = Math.max(0, Math.round(Number(lastLoginDaysRaw)));
      resolvedLastLoginDate = new Date(Date.now() - daysSinceLogin * 86400000).toISOString().split('T')[0];
    } else if (lastLoginRaw) {
      const parsedLogin = parseCsvDateStrict(lastLoginRaw);
      if (parsedLogin.valid && parsedLogin.normalized) {
        const parsedMs = Date.parse(parsedLogin.normalized);
        daysSinceLogin = Math.max(0, Math.floor((Date.now() - parsedMs) / 86400000));
        resolvedLastLoginDate = parsedLogin.normalized;
      } else {
        lastLoginInvalidWarning = true;
        warnings.push({
          row: rowNum,
          rowNumber: rowNum,
          field: 'last_login_date',
          value: lastLoginRaw,
          reason: existingCustomer
            ? `${parsedLogin.reason}; preserved existing value.`
            : `${parsedLogin.reason}; ignored invalid date on new row.`
        });
        if (existingCustomer) {
          daysSinceLogin = existingCustomer.last_login_days_ago;
          resolvedLastLoginDate = existingCustomer.last_login_date || existingCustomer.last_activity_date;
        }
      }
    }

    // 7. Merge optional health_score & explicit risk_score
    const hasHealthCol = hasCol('health_score');
    const hasRiskCol = hasCol('risk_score');
    let parsedHealthScore: number | null = null;
    if (hasHealthCol && healthScoreRaw !== '' && healthScoreRaw !== 'null' && healthScoreRaw !== 'undefined') {
      const hVal = Number(healthScoreRaw);
      if (!isNaN(hVal) && hVal >= 0 && hVal <= 100) {
        parsedHealthScore = Math.round(hVal);
      }
    }
    let parsedExplicitRisk: number | null = null;
    if (hasRiskCol && explicitRiskScoreRaw !== '' && explicitRiskScoreRaw !== 'null' && explicitRiskScoreRaw !== 'undefined') {
      const rVal = Number(explicitRiskScoreRaw);
      if (!isNaN(rVal) && rVal >= 0 && rVal <= 100) {
        parsedExplicitRisk = Math.round(rVal);
      }
    }

    // 8. Merge optional support_tickets (>= 0)
    const hasTicketsCol = hasCol('open_support_tickets', 'support_tickets_30d', 'open_tickets_count', 'support_tickets');
    let parsedTickets: number | undefined = undefined;
    if (!hasTicketsCol && existingCustomer) {
      const prevTickets = existingCustomer.open_support_tickets ?? existingCustomer.support_tickets;
      if (prevTickets !== undefined && !isNaN(Number(prevTickets))) {
        parsedTickets = Math.round(Number(prevTickets));
      }
    } else if (supportTicketsRaw !== '' && supportTicketsRaw !== 'null' && supportTicketsRaw !== 'undefined') {
      const tVal = Number(supportTicketsRaw);
      if (!isNaN(tVal) && tVal >= 0) {
        parsedTickets = Math.round(tVal);
      }
    }

    // 9. Merge optional nps_score (0-10)
    const hasNpsCol = hasCol('nps_score');
    let parsedNps: number | null = null;
    if (!hasNpsCol && existingCustomer) {
      if (existingCustomer.npsScore !== undefined && existingCustomer.npsScore !== null && !isNaN(Number(existingCustomer.npsScore))) {
        parsedNps = Math.round(Number(existingCustomer.npsScore));
      }
    } else if (npsScoreRaw !== '' && npsScoreRaw !== 'null' && npsScoreRaw !== 'undefined') {
      const nVal = Number(npsScoreRaw);
      if (!isNaN(nVal) && nVal >= 0 && nVal <= 10) {
        parsedNps = Math.round(nVal);
      }
    }

    // 10. Merge optional payment_status, renewal_date, usage_score_percent, active_users_7d
    const hasPaymentCol = hasCol('payment_status');
    let mappedPaymentStatus: 'Current' | 'Retried' | 'Failed' | 'Disputed' = 'Current';
    let mergedPaymentStatusRaw: string | undefined = undefined;
    if (!hasPaymentCol && existingCustomer) {
      const prevP = existingCustomer.paymentStatus;
      if (prevP === 'Failed' || prevP === 'Retried' || prevP === 'Disputed' || prevP === 'Current') {
        mappedPaymentStatus = prevP;
      }
      mergedPaymentStatusRaw = existingCustomer.payment_status;
    } else if (paymentStatusRaw !== '') {
      mergedPaymentStatusRaw = paymentStatusRaw;
      const pLow = paymentStatusRaw.toLowerCase();
      if (pLow.includes('fail') || pLow.includes('past_due') || pLow.includes('overdue') || pLow.includes('unpaid')) {
        mappedPaymentStatus = 'Failed';
      } else if (pLow.includes('retr')) {
        mappedPaymentStatus = 'Retried';
      } else if (pLow.includes('disput') || pLow.includes('chargeback')) {
        mappedPaymentStatus = 'Disputed';
      }
    }

    const hasRenewalCol = hasCol('renewal_date');
    let mergedRenewalDate: string | undefined = undefined;
    let renewalDaysLeft: number | undefined = undefined;
    let renewalInvalidWarning = false;
    if (!hasRenewalCol && existingCustomer) {
      mergedRenewalDate = existingCustomer.renewal_date;
      if (mergedRenewalDate && !isNaN(Date.parse(mergedRenewalDate))) {
        renewalDaysLeft = Math.max(0, Math.round((Date.parse(mergedRenewalDate) - Date.now()) / 86400000));
      } else if (existingCustomer.renewalDaysLeft !== undefined) {
        renewalDaysLeft = existingCustomer.renewalDaysLeft;
      }
    } else if (renewalDateRaw) {
      const parsedRenewal = parseCsvDateStrict(renewalDateRaw);
      if (parsedRenewal.valid && parsedRenewal.normalized) {
        mergedRenewalDate = parsedRenewal.normalized;
        renewalDaysLeft = Math.max(0, Math.round((Date.parse(parsedRenewal.normalized) - Date.now()) / 86400000));
      } else {
        renewalInvalidWarning = true;
        warnings.push({
          row: rowNum,
          rowNumber: rowNum,
          field: 'renewal_date',
          value: renewalDateRaw,
          reason: existingCustomer?.renewal_date
            ? `${parsedRenewal.reason}; preserved existing renewal_date (${existingCustomer.renewal_date}).`
            : `${parsedRenewal.reason}; ignored invalid date without blocking import.`
        });
        if (existingCustomer) {
          mergedRenewalDate = existingCustomer.renewal_date;
          if (mergedRenewalDate && !isNaN(Date.parse(mergedRenewalDate))) {
            renewalDaysLeft = Math.max(0, Math.round((Date.parse(mergedRenewalDate) - Date.now()) / 86400000));
          } else {
            renewalDaysLeft = existingCustomer.renewalDaysLeft;
          }
        }
      }
    }

    const hasUsageCol = hasCol('usage_score_percent');
    let mergedUsageScore: number | undefined = undefined;
    if (!hasUsageCol && existingCustomer) {
      mergedUsageScore = existingCustomer.usage_score_percent;
    } else if (usageScoreRaw !== '' && !isNaN(Number(usageScoreRaw))) {
      mergedUsageScore = Number(usageScoreRaw);
    }

    const hasActiveUsersCol = hasCol('active_users_7d');
    let mergedActiveUsers: number | undefined = undefined;
    if (!hasActiveUsersCol && existingCustomer) {
      mergedActiveUsers = existingCustomer.active_users_7d;
    } else if (activeUsersRaw !== '' && !isNaN(Number(activeUsersRaw))) {
      mergedActiveUsers = Number(activeUsersRaw);
    }

    let usageTrend: number | undefined = undefined;
    if (mergedUsageScore !== undefined) {
      usageTrend = mergedUsageScore < 50 ? -(50 - mergedUsageScore) : Math.min(40, mergedUsageScore - 50);
    } else if (existingCustomer && !hasUsageCol) {
      usageTrend = existingCustomer.usageTrendPercentage ?? undefined;
    }

    // Merge optional contact/owner/narrative metadata (omitted -> preserve; blank -> clear; invalid date -> warn & preserve)
    const mergedPhone = hasCol('phone') ? ((row['phone'] || '').trim() || undefined) : existingCustomer?.phone;
    const rawLastPurchase = (row['last_purchase_date'] || '').trim();
    let mergedLastPurchase: string | undefined = existingCustomer?.last_purchase_date;
    if (hasCol('last_purchase_date')) {
      if (!rawLastPurchase) {
        mergedLastPurchase = undefined;
      } else {
        const parsedPurchase = parseCsvDateStrict(rawLastPurchase);
        if (parsedPurchase.valid && parsedPurchase.normalized) {
          mergedLastPurchase = parsedPurchase.normalized;
        } else {
          warnings.push({
            row: rowNum,
            rowNumber: rowNum,
            field: 'last_purchase_date',
            value: rawLastPurchase,
            reason: existingCustomer?.last_purchase_date
              ? `${parsedPurchase.reason}; preserved existing value.`
              : `${parsedPurchase.reason}; ignored invalid date.`
          });
        }
      }
    }
    const mergedTotalSpent = hasCol('total_spent')
      ? (!isNaN(Number(row['total_spent'])) && Number(row['total_spent']) > 0 ? Number(row['total_spent']) : undefined)
      : existingCustomer?.total_spent;
    const mergedTotalOrders = hasCol('total_orders')
      ? (!isNaN(Number(row['total_orders'])) && Number(row['total_orders']) > 0 ? Number(row['total_orders']) : undefined)
      : existingCustomer?.total_orders;
    const mergedOwner = hasCol('account_owner') ? (ownerRaw || undefined) : (existingCustomer?.account_owner || existingCustomer?.owner);
    const mergedCity = hasCol('city') ? ((row['city'] || '').trim() || undefined) : existingCustomer?.city;
    const mergedCountry = hasCol('country') ? ((row['country'] || '').trim() || undefined) : existingCustomer?.country;
    const mergedRiskReason = hasCol('risk_reason') ? (riskReasonRaw || undefined) : existingCustomer?.risk_reason;
    const mergedRecActionInput = hasCol('recommended_action') ? (recActionRaw || undefined) : existingCustomer?.recommended_action;

    // Detect if any telemetry column was explicitly cleared on overwrite (malformed dates do NOT count as explicit clears)
    const clearedAnyTelemetryCol = Boolean(
      existingCustomer && (
        (hasLoginCol && !lastLoginInvalidWarning && daysSinceLogin === undefined) ||
        (hasTicketsCol && parsedTickets === undefined) ||
        (hasNpsCol && parsedNps === null) ||
        (hasPaymentCol && paymentStatusRaw === '') ||
        (hasRenewalCol && !renewalInvalidWarning && mergedRenewalDate === undefined) ||
        (hasUsageCol && mergedUsageScore === undefined) ||
        (hasRiskCol && parsedExplicitRisk === null) ||
        (hasHealthCol && parsedHealthScore === null)
      )
    );

    // If risk_score/health_score were omitted on a partial overwrite of an already-scored customer
    // and no telemetry column was explicitly cleared, preserve the prior external/computed score floor
    // so an external-score-only account is never silently reset to 0.
    const preservedExternalRisk: number | null =
      !hasRiskCol &&
      !hasHealthCol &&
      !clearedAnyTelemetryCol &&
      existingCustomer &&
      existingCustomer.riskScore > 0 &&
      existingCustomer.scoringSource !== 'insufficient-data'
        ? existingCustomer.riskScore
        : null;

    // Transparent Rule-Based Churn Risk Scoring computed on the MERGED customer record
    // Note: bare renewal_date without activity, usage, support, NPS, or payment-trouble signals is NOT sufficient evidence to label a customer Healthy/Low Risk.
    const hasRuleTelemetry =
      daysSinceLogin !== undefined ||
      parsedTickets !== undefined ||
      parsedNps !== null ||
      mappedPaymentStatus !== 'Current' ||
      mergedUsageScore !== undefined;

    const hasTelemetrySignal =
      hasRuleTelemetry ||
      parsedExplicitRisk !== null ||
      parsedHealthScore !== null ||
      preservedExternalRisk !== null;

    let riskScore = 0;
    let riskCategory: RiskCategory = 'Insufficient Data';
    let riskConfidence: 'High' | 'Medium' | 'Low' | 'Insufficient Data' = 'Insufficient Data';
    let scoringSource: 'insufficient-data' | 'rule-based-fallback' = 'insufficient-data';
    const factors: Array<{ factor: string; points: number; description: string; category: any }> = [];
    let recommendedAction = mergedRecActionInput || 'Connect billing or product analytics to establish a usage baseline';

    if (!hasTelemetrySignal) {
      factors.push({
        factor: 'Insufficient telemetry data',
        points: 0,
        description: 'Core billing fields imported without login, usage, support, NPS, or payment-failure telemetry. Connect an analytics or support source before scoring churn risk.',
        category: 'usage'
      });
    } else {
      scoringSource = 'rule-based-fallback';
      const signalCount =
        (daysSinceLogin !== undefined || mergedUsageScore !== undefined ? 1 : 0) +
        (parsedTickets !== undefined ? 1 : 0) +
        (parsedNps !== null || parsedHealthScore !== null || parsedExplicitRisk !== null || preservedExternalRisk !== null ? 1 : 0) +
        (mappedPaymentStatus !== 'Current' || renewalDaysLeft !== undefined ? 1 : 0);
      riskConfidence = signalCount >= 3 ? 'High' : signalCount === 2 ? 'Medium' : 'Low';

      // Combine external risk_score / health_score with rule-based score via max() to avoid
      // double-counting overlapping signals already baked into the imported score.
      const externalBaseRisk: number | null =
        parsedExplicitRisk !== null
          ? parsedExplicitRisk
          : parsedHealthScore !== null
          ? Math.max(5, Math.min(95, 100 - parsedHealthScore))
          : preservedExternalRisk;
      riskScore = 30;

      if (mappedPaymentStatus === 'Failed' || mappedPaymentStatus === 'Disputed') {
        riskScore += 30;
        factors.push({
          factor: `Billing status: ${mappedPaymentStatus}`,
          points: 30,
          description: `Imported billing status is ${mappedPaymentStatus.toLowerCase()}.`,
          category: 'payment'
        });
      } else if (mappedPaymentStatus === 'Retried') {
        riskScore += 15;
        factors.push({
          factor: 'Payment retry flagged',
          points: 15,
          description: 'Recurring invoice retry noted in billing data.',
          category: 'payment'
        });
      }

      if (parsedTickets !== undefined && parsedTickets >= 3) {
        riskScore += 25;
        factors.push({
          factor: `${parsedTickets} open support tickets`,
          points: 25,
          description: 'Customer has multiple unresolved support issues.',
          category: 'support'
        });
      } else if (parsedTickets !== undefined && parsedTickets >= 1) {
        riskScore += 10;
        factors.push({
          factor: `${parsedTickets} open support inquiry`,
          points: 10,
          description: `${parsedTickets} support ticket(s) recorded.`,
          category: 'support'
        });
      }

      if (parsedNps !== null && parsedNps <= 5) {
        riskScore += 25;
        factors.push({
          factor: `Detractor NPS rating (${parsedNps}/10)`,
          points: 25,
          description: 'Customer expressed low satisfaction in recent NPS feedback.',
          category: 'engagement'
        });
      } else if (parsedNps !== null && parsedNps >= 8) {
        riskScore -= 15;
        factors.push({
          factor: `Promoter NPS rating (${parsedNps}/10)`,
          points: -15,
          description: 'Strong promoter sentiment recorded.',
          category: 'engagement'
        });
      }

      if (daysSinceLogin !== undefined) {
        if (daysSinceLogin > 21) {
          riskScore += 25;
          factors.push({
            factor: 'Severe login inactivity (>21 days)',
            points: 25,
            description: `Last recorded activity was ${daysSinceLogin} days ago.`,
            category: 'usage'
          });
        } else if (daysSinceLogin > 14) {
          riskScore += 15;
          factors.push({
            factor: 'Low login cadence (>14 days inactive)',
            points: 15,
            description: `Last recorded activity was ${daysSinceLogin} days ago.`,
            category: 'usage'
          });
        }
      }

      // Renewal proximity contributes to Urgency tier (Immediate / This Week / Soon) ONLY, never churn risk probability.

      if (externalBaseRisk !== null && externalBaseRisk > riskScore) {
        const label = hasRiskCol
          ? `External risk score (${externalBaseRisk}/100)`
          : hasHealthCol
          ? `Health-derived risk score (${externalBaseRisk}/100)`
          : `Preserved prior risk score (${externalBaseRisk}/100)`;
        factors.push({
          factor: label,
          points: Math.max(0, externalBaseRisk - riskScore),
          description: `Prior/imported score exceeds rule-based sum (${riskScore}/100); preserved without double-counting.`,
          category: 'usage'
        });
        riskScore = externalBaseRisk;
      }

      if (factors.length === 0) {
        if (mergedRiskReason) {
          factors.push({
            factor: mergedRiskReason,
            points: Math.max(5, Math.round(riskScore * 0.4)),
            description: mergedRiskReason,
            category: 'usage'
          });
        } else {
          factors.push({
            factor: 'Healthy baseline telemetry',
            points: 5,
            description: 'Observed customer parameters are within healthy thresholds.',
            category: 'usage'
          });
        }
      }

      riskScore = Math.max(5, Math.min(99, riskScore));
      riskCategory = getCategory(riskScore);

      if (!mergedRecActionInput) {
        recommendedAction = 'Monitor health signals and maintain proactive touchpoint';
        if (riskScore >= CHURN_RISK_THRESHOLDS.CRITICAL_MIN) {
          recommendedAction = 'Execute urgent founder/CS outreach & resolve blockers';
        } else if (riskScore >= CHURN_RISK_THRESHOLDS.HIGH_MIN) {
          recommendedAction = 'Schedule priority customer success review & check open issues';
        } else if (riskScore >= CHURN_RISK_THRESHOLDS.MEDIUM_MIN) {
          recommendedAction = 'Share tailored feature adoption guide & monitor activity';
        }
      }
    }

    const domain = email.split('@')[1] || '';
    const effectiveTickets = parsedTickets ?? 0;
    const effectiveLoginDays = daysSinceLogin ?? existingCustomer?.lastLoginDays;
    const effectiveScoringSource = existingCustomer && existingCustomer.isAiAnalyzed && !hasRuleTelemetry && !hasRiskCol && !hasHealthCol && !clearedAnyTelemetryCol
      ? existingCustomer.scoringSource
      : scoringSource;
    const effectiveIsAiAnalyzed = existingCustomer && !hasTelemetrySignal ? false : Boolean(existingCustomer?.isAiAnalyzed && !hasRuleTelemetry);

    const baseCustomer: Customer = {
      ...(existingCustomer || {}),
      id: custId,
      customerId: custId,
      workspaceId: targetWorkspace,
      name: custName,
      company_name: mergedCompanyName,
      email,
      phone: mergedPhone,
      last_purchase_date: mergedLastPurchase,
      total_spent: mergedTotalSpent,
      total_orders: mergedTotalOrders,
      last_login_date: resolvedLastLoginDate,
      last_login_days_ago: daysSinceLogin,
      last_activity_date: resolvedLastLoginDate,
      active_users_7d: mergedActiveUsers,
      usage_score_percent: mergedUsageScore,
      open_support_tickets: parsedTickets,
      support_tickets: parsedTickets,
      payment_status: mergedPaymentStatusRaw,
      renewal_date: mergedRenewalDate,
      renewalDaysLeft,
      risk_score: riskScore,
      risk_level: riskCategory,
      risk_reason: mergedRiskReason || factors[0]?.factor,
      recommended_action: recommendedAction,
      account_owner: mergedOwner,
      owner: mergedOwner,
      city: mergedCity,
      country: mergedCountry,
      companyCity: mergedCity,
      companyDomain: domain,
      plan: mappedPlan,
      mrr: numMrr,
      ltv: numMrr * 12,
      customerSince: signupDate,
      lastLoginDays: effectiveLoginDays as any,
      openTicketsCount: effectiveTickets,
      paymentStatus: mappedPaymentStatus,
      usageTrendPercentage: usageTrend as any,
      emailOpenRate: existingCustomer?.emailOpenRate as any,
      npsScore: parsedNps ?? undefined,
      riskScore,
      riskCategory,
      riskConfidence,
      topFactors: factors,
      churnProbability: hasTelemetrySignal
        ? {
            day30: Math.min(95, Math.round(riskScore * 0.72)),
            day60: Math.min(97, Math.round(riskScore * 0.86)),
            day90: Math.round(riskScore)
          }
        : { day30: 0, day60: 0, day90: 0 },
      recommendedAction,
      lastAnalyzedAt: new Date().toISOString(),
      isAiAnalyzed: effectiveIsAiAnalyzed,
      scoringSource: effectiveScoringSource,
      supportTickets: existingCustomer?.supportTickets || [],
      paymentHistory: existingCustomer?.paymentHistory || [],
      loginHistory: existingCustomer?.loginHistory || [],
      riskTrend: existingCustomer?.riskTrend
        ? [...existingCustomer.riskTrend.slice(-11), { month: 'Current', score: riskScore }]
        : [{ month: 'Current', score: riskScore }],
      status: existingCustomer?.status || 'active',
      isDemo: false,
      is_demo_data: false
    };
    const newCustomer = enrichCustomerWithAttentionMetadata(baseCustomer);

    if (intraIdx >= 0) {
      validCustomers[intraIdx] = newCustomer;
      overwrittenCount++;
    } else {
      const pos = validCustomers.length;
      validCustomers.push(newCustomer);
      validIndexById.set(newCustomer.id, pos);
      if (newCustomer.customerId) validIndexById.set(newCustomer.customerId, pos);
      if (newCustomer.email) validIndexByEmail.set(newCustomer.email.toLowerCase(), pos);
      if (existingIndex >= 0) {
        overwrittenCount++;
      } else {
        newlyAddedCount++;
      }
    }
  });

  // If validateOnly is true, return analysis without committing
  if (validateOnly) {
    return res.json({
      success: true,
      totalRows: records.length,
      validRowsCount: validCustomers.length,
      failedRowsCount: invalidRows.length,
      warningsCount: warnings.length,
      skippedDuplicatesCount,
      overwrittenCount,
      newlyAddedCount,
      errors: invalidRows,
      warnings,
      previewRows: validCustomers.slice(0, 10)
    });
  }

  // Persist to database (if not validateOnly)
  const fbCtx = getFirebaseCtx(req);
  for (const cust of validCustomers) {
    const existingIndex = customersDatabase.findIndex(
      c => (c.workspaceId || 'ws-default') === targetWorkspace && (c.customerId === cust.customerId || c.id === cust.id)
    );

    if (existingIndex >= 0) {
      customersDatabase[existingIndex] = { ...customersDatabase[existingIndex], ...cust };
    } else {
      customersDatabase.unshift(cust);
    }

    try {
      await db.customers.upsert(targetWorkspace, cust);
    } catch (err: any) {
      console.error('[Churnveda DB Error] Failed to persist imported customer:', err.message);
    }
  }

  if (fbCtx && validCustomers.length > 0) {
    await firebaseBackend.customers.batchUpsert(fbCtx, validCustomers).catch(() => {});
  }
  await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace).catch(() => {});

  // Calculate live workspace dashboard stats
  const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
  const totalMrr = workspaceCustomers.reduce((acc, c) => acc + c.mrr, 0);
  const avgChurnScore = workspaceCustomers.length > 0
    ? Math.round(workspaceCustomers.reduce((acc, c) => acc + c.riskScore, 0) / workspaceCustomers.length)
    : 0;
  const atRiskCustomers = workspaceCustomers.filter(c => isAtRiskScore(c.riskScore) && c.status !== 'saved');
  const atRiskMrr = atRiskCustomers.reduce((acc, c) => acc + c.mrr, 0);

  // Record into import history
  const historyEntry: ImportHistoryRecord = {
    importId: `imp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    workspaceId: targetWorkspace,
    source: isPdf ? 'PDF' : 'CSV',
    fileName,
    startedAt: new Date(Date.now() - 1500).toISOString(),
    completedAt: new Date().toISOString(),
    totalRows: records.length,
    validRows: validCustomers.length,
    failedRows: invalidRows.length,
    status: invalidRows.length === records.length ? 'failed' : 'completed',
    errorSummary: invalidRows.length > 0 ? `${invalidRows.length} rows had validation errors` : 'All records imported successfully',
    invalidRows: invalidRows.slice(0, 100).map(r => ({ row: r.row, field: r.field, reason: r.reason, errorReason: r.reason, data: r.data })),
    documentSummary,
    fileType: isPdf ? 'pdf' : 'csv'
  };

  // Archive raw uploaded CSV/PDF artifact to workspace cloud object storage (non-blocking for import success)
  let storedFileMeta: { path?: string; storageBackend?: string } = {};
  if (!validateOnly && (rawCsv || rawPdfBase64)) {
    try {
      let uploadBuf: Buffer | string | null = null;
      let uploadMime = 'text/csv';
      if (isPdf && rawPdfBase64) {
        const cleanB64 = String(rawPdfBase64).includes(',')
          ? String(rawPdfBase64).split(',')[1]
          : String(rawPdfBase64);
        uploadBuf = Buffer.from(cleanB64.trim(), 'base64');
        uploadMime = 'application/pdf';
      } else if (rawCsv && typeof rawCsv === 'string') {
        uploadBuf = rawCsv;
        uploadMime = 'text/csv';
      }
      if (uploadBuf && uploadBuf.length > 0) {
        const upRes = await uploadToWorkspaceStorage({
          workspaceId: targetWorkspace,
          bucketId: 'customer-imports',
          fileName: sanitizedFileName || (isPdf ? 'import.pdf' : 'import.csv'),
          data: uploadBuf,
          mimeType: uploadMime
        });
        if (upRes.success && upRes.path) {
          storedFileMeta = { path: upRes.path, storageBackend: upRes.storageBackend };
        }
      }
    } catch (storageErr: any) {
      console.warn('[Churnveda Storage Notice] Import file archive skipped:', storageErr?.message || storageErr);
    }
  }

  try {
    await Promise.all([
      db.csvImports.insert(historyEntry),
      fbCtx ? firebaseBackend.importHistory.record(fbCtx, historyEntry).catch(() => {}) : Promise.resolve()
    ]);
  } catch (e: any) {
    console.warn('[Churnveda DB Error] Failed to persist import history:', e.message);
  }
  importHistoryDatabase.unshift(historyEntry);

  res.json({
    success: true,
    totalRows: records.length,
    validRowsCount: validCustomers.length,
    failedRowsCount: invalidRows.length,
    warningsCount: warnings.length,
    importedCount: validCustomers.length,
    skippedCount: skippedDuplicatesCount,
    overwrittenCount,
    newlyAddedCount,
    errors: invalidRows,
    warnings,
    documentSummary,
    fileType: isPdf ? 'pdf' : 'csv',
    storagePath: storedFileMeta.path || null,
    storageBackend: storedFileMeta.storageBackend || null,
    dashboardSummary: {
      totalCustomers: workspaceCustomers.length,
      totalMrr,
      avgChurnScore,
      atRiskMrr,
      atRiskCount: atRiskCustomers.length
    },
    message: isPdf
      ? `Successfully extracted and imported ${validCustomers.length} customer records from "${fileName}" via Gemini AI.`
      : warnings.length > 0
      ? `Imported ${validCustomers.length} customer record(s) with ${warnings.length} row-level warning(s).`
      : `Successfully imported ${validCustomers.length} customer records into Churnveda active retention tracking.`
  });
});

// 9E. Import History Audit Trail
app.get('/api/customers/import/history', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  const limits = getWorkspacePlanLimits(targetWorkspace);
  const historyWindowDays = limits.customerHistoryDays ?? 90;
  let history = importHistoryDatabase.filter(h => (h.workspaceId || 'ws-default') === targetWorkspace);
  if (history.length === 0 && fbCtx) {
    const remoteHistory = await firebaseBackend.importHistory.list(fbCtx).catch(() => []);
    if (remoteHistory.length > 0) {
      importHistoryDatabase.push(...remoteHistory);
      history = remoteHistory;
    }
  }
  history = filterRecordsByHistoryWindow(history, (h: any) => h.completedAt || h.startedAt, historyWindowDays);
  res.json({ success: true, history, historyWindowDays: historyWindowDays === Infinity ? null : historyWindowDays });
});

// 10. Alerts & Slack Endpoints (Authenticated + Tenant Scoped)
app.get('/api/alerts', requireAuth, async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const workspaceId = (req as any).workspaceId as string;
  const limits = getWorkspacePlanLimits(workspaceId);
  const historyWindowDays = limits.customerHistoryDays ?? 90;
  try {
    const fbCtx = getFirebaseCtx(req);
    if (fbCtx) {
      const remoteAlerts = await firebaseBackend.alerts.list(fbCtx).catch(() => []);
      if (remoteAlerts.length > 0) {
        return res.json(filterRecordsByHistoryWindow(remoteAlerts, (a: any) => a.timestamp, historyWindowDays));
      }
    }
  } catch {
    // fallback to workspace alerts
  }
  const scoped = filterRecordsByHistoryWindow(
    dailyAlerts.filter((a: any) => (a.workspaceId || 'ws-default') === workspaceId),
    (a: any) => a.timestamp,
    historyWindowDays
  );
  res.json(scoped);
});

app.post('/api/alerts/trigger-daily', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const scanQuota = reserveDailyScanSlot(targetWorkspace);
  if (!scanQuota.allowed) {
    return sendScanLimitReachedResponse(res, scanQuota);
  }

  try {
    const fbCtx = getFirebaseCtx(req);
    const limits = getWorkspacePlanLimits(targetWorkspace);
    const topLimit = limits.topAtRiskCustomers || 5;
    const atRisk = customersDatabase
      .filter(
        c =>
          (c.workspaceId || 'ws-default') === targetWorkspace &&
          c.status !== 'saved' &&
          c.status !== 'churned' &&
          isAtRiskScore(c.riskScore)
      )
      .sort((a, b) => (b.riskScore - a.riskScore) || ((b.mrr || 0) - (a.mrr || 0)))
      .slice(0, topLimit);
    const totalMrrRisk = atRisk.reduce((acc, c) => acc + c.mrr, 0);

    const newAlert: DailyAlert & { workspaceId?: string } = {
      id: `alert-${Date.now()}`,
      workspaceId: targetWorkspace,
      timestamp: new Date().toISOString(),
      title: `Daily 9:00 AM Digest: ${atRisk.length} customers moved to high-risk today`,
      customersCount: atRisk.length,
      mrrAtRisk: totalMrrRisk,
      customers: atRisk.map(c => ({
        id: c.id,
        name: c.name,
        score: c.riskScore,
        mrr: c.mrr,
        action: c.recommendedAction
      })),
      sentViaEmail: true,
      sentViaSlack: true
    };

    dailyAlerts.unshift(newAlert);
    if (fbCtx) {
      await firebaseBackend.alerts.upsert(fbCtx, newAlert).catch(() => {});
    }
    await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace, { resetGeneratedAt: true }).catch(() => {});
    res.json({
      success: true,
      alert: newAlert,
      quota: {
        limit: scanQuota.limit,
        used: scanQuota.current,
        remaining: scanQuota.remaining,
        resetsAt: scanQuota.resetsAt
      }
    });
  } catch (err: any) {
    releaseDailyScanSlot(targetWorkspace, scanQuota.date);
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Daily alert scan failed')
    });
  }
});

// 10B. Weekly Top 5 Attention Brief Endpoints (Authenticated + Tenant Isolated + Persisted in DB)
app.get('/api/briefs/weekly', requireAuth, async (req, res) => {
  try {
    const targetWorkspace = (req as any).workspaceId as string;
    await hydrateWorkspaceCustomersFromFirebase(getFirebaseCtx(req));

    // Hydrate workspace customers from persistent DB if memory has none after cold restart
    const hasInMemory = customersDatabase.some(c => (c.workspaceId || 'ws-default') === targetWorkspace);
    if (!hasInMemory) {
      const persistedCustomers = await db.customers.listByWorkspace(targetWorkspace).catch(() => []);
      if (persistedCustomers.length > 0) {
        customersDatabase.push(...persistedCustomers);
      }
    }

    const hasLiveCustomers = customersDatabase.some(c => (c.workspaceId || 'ws-default') === targetWorkspace);
    const existingBrief = (await db.weeklyBriefs.getLatest(targetWorkspace).catch(() => null)) as WeeklyAttentionBrief | null;

    if (existingBrief && !hasLiveCustomers) {
      return res.json({ success: true, brief: existingBrief, source: 'persisted' });
    }

    const toneParam = typeof req.query.tone === 'string' && ['Empathetic', 'Professional', 'Direct'].includes(req.query.tone)
      ? (req.query.tone as 'Empathetic' | 'Professional' | 'Direct')
      : 'Empathetic';
    const brief = await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace, {
      tone: toneParam,
      resetGeneratedAt: false
    });
    return res.json({ success: true, brief, source: existingBrief ? 'refreshed' : 'generated' });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load weekly attention brief')
    });
  }
});

app.post('/api/briefs/weekly/generate', requireAuth, async (req, res) => {
  try {
    const targetWorkspace = (req as any).workspaceId as string;
    await hydrateWorkspaceCustomersFromFirebase(getFirebaseCtx(req));
    const rawTone = req.body?.tone;
    const tone: 'Empathetic' | 'Professional' | 'Direct' =
      rawTone === 'Professional' || rawTone === 'Direct' ? rawTone : 'Empathetic';
    const senderName = typeof req.body?.senderName === 'string' && req.body.senderName.trim()
      ? req.body.senderName.trim().slice(0, 80)
      : 'Customer Success Team';

    const brief = await computeAndPersistWorkspaceWeeklyBrief(targetWorkspace, {
      resetGeneratedAt: true,
      tone,
      senderName
    });
    return res.json({ success: true, brief });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to generate weekly attention brief')
    });
  }
});

app.post('/api/alerts/test-slack', requireAuth, async (req, res) => {
  const { channel = '#growth-retention', slackWebhook, email } = req.body || {};
  const targetWorkspace = (req as any).workspaceId as string;
  const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
  const unifiedBrief = buildWeeklyAttentionBrief({ customers: workspaceCustomers, workspaceId: targetWorkspace });
  const topAccountPriority = unifiedBrief.top5[0];
  const topAccount = topAccountPriority?.customer;
  const qualifyingCount = unifiedBrief.qualifyingCount;

  const summaryLine = topAccount
    ? `${qualifyingCount} qualifying account(s) flagged. Top priority: ${topAccount.name} (Risk ${topAccountPriority.riskScore}/100, Urgency: ${topAccountPriority.urgencyLabel}${topAccount.mrr ? `, $${topAccount.mrr}/mo MRR` : ''}).`
    : `No high-risk accounts flagged across ${workspaceCustomers.length} monitored account(s).`;

  const payload = {
    text: `Churnveda Daily Digest Preview: ${summaryLine}`,
    channel
  };

  if (typeof slackWebhook === 'string' && /^https:\/\/hooks\.slack\.com\/services\//i.test(slackWebhook.trim())) {
    try {
      const slackRes = await fetch(slackWebhook.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payload.text })
      });
      if (!slackRes.ok) {
        return res.status(400).json({
          success: false,
          delivered: false,
          error: `Slack webhook returned HTTP ${slackRes.status}. Please verify the Incoming Webhook URL.`
        });
      }
      return res.json({
        success: true,
        delivered: true,
        message: `Test alert sent to Slack webhook${email ? ` (email digest previewed for ${email})` : ''}.`,
        payload
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        delivered: false,
        error: `Could not reach Slack webhook: ${err?.message || 'Network error'}`
      });
    }
  }

  return res.json({
    success: true,
    delivered: false,
    simulated: true,
    message: `Alert preview generated for ${workspaceCustomers.length} workspace account(s). Add a valid https://hooks.slack.com/services/... Incoming Webhook URL to send live Slack notifications.`,
    payload
  });
});

// 11. ROI Metrics Endpoint (TENANT ISOLATED, Area 2, 3)
app.get('/api/roi', requireAuth, (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const subscriptionCost = resolveAgreedWorkspacePriceUsd(targetWorkspace, 'monthly');

  const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
  const savedCustomers = workspaceCustomers.filter(c => c.status === 'saved');
  const savedMrr = savedCustomers.reduce((sum, c) => sum + (c.mrr || 0), 0);
  const netGain = Math.max(0, savedMrr - subscriptionCost);
  const roiMultiplier = subscriptionCost > 0 ? Math.round((savedMrr / subscriptionCost) * 10) / 10 : 1;

  res.json({
    savedCustomersCount: savedCustomers.length,
    savedMrr,
    subscriptionCost,
    netGain,
    roiMultiplier,
    summaryText: `$${savedMrr.toLocaleString()} MRR retained this billing cycle, ${roiMultiplier}x plan ROI`
  });
});

// Helper to neutralize CSV formula injection (Area 9)
function sanitizeCsvValue(val: any): string {
  if (val === null || val === undefined) return '""';
  let str = String(val);
  // If the cell value starts with an active spreadsheet formula trigger, prepend single quote
  if (/^[=\+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// 12. Export Customers (CSV / JSON) (TENANT ISOLATED, Area 2, 5, 9)
app.get('/api/export', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;
  const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);

  const format = req.query.format === 'json' ? 'json' : 'csv';

  // Audit log the data export action (Area 5)
  await db.auditLogs.record({
    workspaceId: targetWorkspace,
    actorId: authUser.id,
    actorEmail: authUser.email,
    action: 'data.exported',
    targetType: 'customers',
    metadata: { format, recordCount: workspaceCustomers.length }
  });

  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="churnveda_customers.json"');
    return res.json(workspaceCustomers);
  }

  // CSV with formula injection sanitization (Area 9)
  const headers = ['ID', 'Name', 'Email', 'Plan', 'MRR', 'LTV', 'Risk Score', 'Risk Category', 'Days Since Login', 'Open Tickets', 'Payment Status', 'Usage Trend %', 'Recommended Action'];
  const rows = workspaceCustomers.map(c => [
    sanitizeCsvValue(c.id),
    sanitizeCsvValue(c.name),
    sanitizeCsvValue(c.email),
    sanitizeCsvValue(c.plan || 'Unassigned'),
    c.mrr,
    c.ltv,
    c.riskScore,
    sanitizeCsvValue(c.riskCategory),
    typeof c.lastLoginDays === 'number' && Number.isFinite(c.lastLoginDays) ? c.lastLoginDays : '',
    typeof c.openTicketsCount === 'number' && Number.isFinite(c.openTicketsCount) ? c.openTicketsCount : '',
    sanitizeCsvValue(c.paymentStatus),
    typeof c.usageTrendPercentage === 'number' && Number.isFinite(c.usageTrendPercentage) ? sanitizeCsvValue(`${c.usageTrendPercentage}%`) : '',
    sanitizeCsvValue(c.recommendedAction)
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="churnveda_customers.csv"');
  res.send(csv);
});

// 12.1 Secure Firebase Cloud Object Storage Endpoints (Authenticated + Workspace-Isolated)
app.get('/api/storage/status', requireAuth, (_req, res) => {
  res.json({ success: true, ...getStorageStatusSnapshot() });
});

app.get('/api/storage/files', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const bucketParam = req.query.bucket as string | undefined;
  const bucketFilter = bucketParam && bucketParam in STORAGE_BUCKET_CONFIG
    ? (bucketParam as StorageBucketId)
    : undefined;
  if (bucketParam && !bucketFilter) {
    return res.status(400).json({ success: false, error: 'Invalid storage bucket category.' });
  }
  const listing = await listWorkspaceStorageFiles(targetWorkspace, bucketFilter);
  return res.json({ success: true, ...listing });
});

app.post('/api/storage/upload', requireAuth, csvImportLimiter, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const bucket = (req.body?.bucket || 'user-uploads') as StorageBucketId;
  const fileName = String(req.body?.fileName || '').trim();
  const mimeType = String(req.body?.mimeType || 'application/octet-stream').trim();
  const contentBase64 = typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64 : undefined;
  const contentText = typeof req.body?.contentText === 'string' ? req.body.contentText : undefined;

  if (!(bucket in STORAGE_BUCKET_CONFIG)) {
    return res.status(400).json({ success: false, error: 'Invalid storage bucket category.' });
  }
  if (!fileName) {
    return res.status(400).json({ success: false, error: 'Field "fileName" is required.' });
  }
  if (contentBase64 === undefined && contentText === undefined) {
    return res.status(400).json({ success: false, error: 'Either "contentBase64" or "contentText" is required.' });
  }

  let data: Buffer | string;
  if (contentBase64 !== undefined) {
    const clean = contentBase64.includes(',') ? contentBase64.split(',')[1] : contentBase64;
    data = Buffer.from(clean.trim(), 'base64');
  } else {
    data = contentText!;
  }

  const uploaded = await uploadToWorkspaceStorage({
    workspaceId: targetWorkspace,
    bucketId: bucket,
    fileName,
    data,
    mimeType
  });

  if (!uploaded.success) {
    return res.status(400).json({ success: false, error: uploaded.error });
  }

  return res.status(201).json(uploaded);
});

app.get('/api/storage/signed-url', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const bucket = (req.query.bucket as string || 'customer-imports') as StorageBucketId;
  const filePath = (req.query.path || req.query.filePath) as string;
  const expiresIn = Math.min(3600, Math.max(60, parseInt(req.query.expiresIn as string || '900', 10) || 900));

  if (!filePath || typeof filePath !== 'string') {
    return res.status(400).json({ success: false, error: 'Query parameter "path" is required.' });
  }

  const result = await createSignedDownloadUrl({
    workspaceId: targetWorkspace,
    bucketId: bucket,
    storagePath: filePath,
    expiresInSeconds: expiresIn
  });

  if (!result.success) {
    return res.status(403).json({ success: false, error: result.error });
  }

  res.json({
    success: true,
    bucket,
    filePath,
    signedUrl: result.signedUrl,
    storageBackend: result.storageBackend,
    expiresInSeconds: expiresIn
  });
});

app.get('/api/storage/download', async (req, res) => {
  const bucket = String(req.query.bucket || 'customer-imports') as StorageBucketId;
  const filePath = String(req.query.path || '');
  const wsParam = String(req.query.ws || '');
  const expMs = Number(req.query.exp || 0);
  const sig = String(req.query.sig || '');

  if (!(bucket in STORAGE_BUCKET_CONFIG) || !filePath) {
    return res.status(400).json({ success: false, error: 'Invalid download parameters.' });
  }

  let authorizedWorkspace: string | null = null;
  if (sig && wsParam && expMs) {
    const validSig = verifySignedStorageDownloadToken({
      bucketId: bucket,
      workspaceId: wsParam,
      objectKey: filePath,
      expiresAtMs: expMs,
      signature: sig
    });
    if (!validSig) {
      return res.status(403).json({ success: false, error: 'Download link is invalid or expired.' });
    }
    authorizedWorkspace = wsParam;
  } else {
    const user = await resolveAuthUser(req).catch(() => null);
    if (!user) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    try {
      authorizedWorkspace = await resolveAuthorizedWorkspace(req, user);
    } catch (authErr: any) {
      return res.status(authErr?.status || 403).json({
        success: false,
        error: authErr?.message || 'Access denied: You do not have permission to access this workspace.'
      });
    }
  }

  const readRes = await readWorkspaceStorageFile({
    workspaceId: authorizedWorkspace,
    bucketId: bucket,
    storagePath: filePath
  });

  if (!readRes.success || !readRes.buffer) {
    return res.status(404).json({ success: false, error: readRes.error || 'File not found.' });
  }

  res.setHeader('Content-Type', readRes.contentType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${readRes.fileName || 'download'}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(readRes.buffer);
});

app.delete('/api/storage/file', requireAuth, async (req, res) => {
  const targetWorkspace = (req as any).workspaceId as string;
  const bucket = String(req.query.bucket || req.body?.bucket || 'customer-imports') as StorageBucketId;
  const filePath = String(req.query.path || req.body?.path || '');

  if (!filePath) {
    return res.status(400).json({ success: false, error: 'Parameter "path" is required.' });
  }

  const delRes = await deleteWorkspaceStorageFile({
    workspaceId: targetWorkspace,
    bucketId: bucket,
    storagePath: filePath
  });

  if (!delRes.success) {
    return res.status(404).json({ success: false, error: delRes.error });
  }
  return res.json({ success: true });
});

// 12.2 GDPR/DPDP Complete Account Data Portability Export
app.get('/api/auth/export-data', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;
  try {
    const dbExport = await db.accountPrivacy.exportUserData({
      userId: authUser.id,
      workspaceId: targetWorkspace,
      email: authUser.email
    });
    const workspaceCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === targetWorkspace);
    const mergedCustomers = dbExport.customers.length > 0 ? dbExport.customers : workspaceCustomers;

    await db.auditLogs.record({
      workspaceId: targetWorkspace,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'account.data_exported',
      targetType: 'account',
      targetId: authUser.id,
      metadata: { customerCount: mergedCustomers.length }
    });

    const payload = {
      schemaVersion: '1.0',
      platform: 'Churnveda',
      exportedAt: dbExport.exportedAt,
      account: dbExport.user || {
        id: authUser.id,
        email: authUser.email,
        full_name: authUser.full_name,
        company_name: authUser.company_name,
        workspace_id: targetWorkspace,
        selected_plan: authUser.selected_plan,
        billing_status: authUser.billing_status,
        created_at: authUser.created_at
      },
      workspace: dbExport.workspace,
      customers: mergedCustomers,
      csvImports: dbExport.csvImports,
      retentionActions: dbExport.retentionActions,
      subscriptions: dbExport.subscriptions,
      auditLogs: dbExport.auditLogs
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="churnveda_account_export.json"');
    return res.json(payload);
  } catch (err: any) {
    console.error('[Churnveda Export Error]:', err?.message || err);
    return res.status(500).json({ success: false, error: 'Failed to prepare account data export.' });
  }
});

// 13. Account Deletion (Live DB + Third-Party Cleanup + Confirmation Email + 30-day Cloud Backup SLA)
app.post('/api/auth/delete-account', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const targetWorkspace = (req as any).workspaceId as string;
  const gracePeriodEnd = new Date(Date.now() + 30 * 86400000).toISOString();
  const servicesCleaned: string[] = [];

  // 1. Clean up private workspace storage files & outbound queue
  try {
    await deleteWorkspaceStorageFiles(targetWorkspace);
    servicesCleaned.push('Workspace File Storage');
  } catch (err: any) {
    console.warn('[Churnveda Storage Warning] Failed cleaning storage during account deletion:', err?.message);
  }
  const removedQueue = removeWorkspaceQueueItems(targetWorkspace);
  if (removedQueue >= 0) servicesCleaned.push('Outbound Messaging Queue');
  if (targetWorkspace !== 'ws-default') {
    removeWorkspaceSchedulerData(targetWorkspace);
    servicesCleaned.push('Scheduler & Integrations Cache');
  }

  // Purge Firestore user/workspace docs (best-effort via Admin SDK or verified ID token)
  try {
    const fsPurge = await firebaseBackend.privacy.purgeUserAndWorkspace(getFirebaseCtx(req));
    if (fsPurge.purgedDocs > 0) servicesCleaned.push('Cloud Firestore Workspace Docs');
  } catch (fsErr: any) {
    console.warn('[Account Deletion] Firestore purge skipped:', fsErr?.message || 'error');
  }
  if (!authUser.id.startsWith('usr_')) {
    try {
      await firebaseAdminAuth.deleteUser(authUser.id);
      servicesCleaned.push('Firebase Auth Identity');
    } catch {
      // Non-fatal if Firebase Auth IAM permission or user record is absent
    }
  }

  // 3. Delete rows across PostgreSQL/SQLite tables & in-memory stores
  let deletedTables: Record<string, number> = {};
  try {
    const dbRes = await db.accountPrivacy.deleteUserData({
      userId: authUser.id,
      workspaceId: targetWorkspace,
      email: authUser.email
    });
    deletedTables = dbRes.deletedTables;
    servicesCleaned.push('Primary Database Tables');
  } catch (dbErr: any) {
    console.error('[Account Deletion] DB cleanup error:', dbErr?.message || dbErr);
  }

  // Purge in-memory caches for this user/workspace
  for (let i = usersDatabase.length - 1; i >= 0; i--) {
    if (usersDatabase[i].id === authUser.id || usersDatabase[i].email.toLowerCase() === authUser.email.toLowerCase()) {
      usersDatabase.splice(i, 1);
    }
  }
  for (const [tok, sess] of sessionsDatabase.entries()) {
    if (sess.userId === authUser.id || sess.email.toLowerCase() === authUser.email.toLowerCase()) {
      sessionsDatabase.delete(tok);
    }
  }
  if (targetWorkspace !== 'ws-default') {
    for (let i = customersDatabase.length - 1; i >= 0; i--) {
      if ((customersDatabase[i].workspaceId || 'ws-default') === targetWorkspace) {
        customersDatabase.splice(i, 1);
      }
    }
    for (let i = subscriptionsDatabase.length - 1; i >= 0; i--) {
      if (subscriptionsDatabase[i].workspace_id === targetWorkspace) {
        subscriptionsDatabase.splice(i, 1);
      }
    }
    for (let i = dailyAlerts.length - 1; i >= 0; i--) {
      if (dailyAlerts[i].workspaceId === targetWorkspace) {
        dailyAlerts.splice(i, 1);
      }
    }
  }

  // 4. Send deletion confirmation email via Resend if configured
  let confirmationEmailSent = false;
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const resendFrom = (process.env.RESEND_FROM_EMAIL || 'Churnveda <onboarding@resend.dev>').trim();
  const delMailGate = checkStagingEmailRecipientAllowed(authUser.email);
  if (resendKey && authUser.email && delMailGate.allowed) {
    try {
      const emailResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: resendFrom,
          to: [authUser.email],
          subject: 'Churnveda Account Deletion Confirmation',
          text: `Hello ${authUser.full_name || 'there'},\n\nThis email confirms that your Churnveda account (${authUser.email}) and live workspace records have been permanently deleted from our active application database.\n\nEncrypted database backups are automatically purged on a 30-day rolling schedule (complete by ${gracePeriodEnd.slice(0, 10)}).\n\nIf you did not request this deletion, please contact sharatbuchanalli4@gmail.com immediately.\n\n— Churnveda Privacy Team`
        })
      });
      confirmationEmailSent = emailResp.ok;
      if (confirmationEmailSent) servicesCleaned.push('Confirmation Email Sent');
    } catch (mailErr: any) {
      console.warn('[Account Deletion] Confirmation email skipped:', mailErr?.message || 'error');
    }
  }

  clearAuthCookies(res);

  res.json({
    success: true,
    message: confirmationEmailSent
      ? 'Your account and live workspace data have been deleted. A confirmation email has been sent, and automated backups purge within 30 days.'
      : 'Your account and live workspace data have been deleted. Encrypted cloud backups are purged within 30 days.',
    scheduledDeletionDate: gracePeriodEnd,
    deletedTables,
    servicesCleaned,
    confirmationEmailSent
  });
});

// 13.1 Opt-Out & Unsubscribe Management (Persisted in DB + Memory Suppression List)
app.get('/api/communications/unsubscribe', async (req, res) => {
  const email = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).type('text/html').send('<h1>Invalid unsubscribe link</h1><p>A valid email address is required.</p>');
  }
  markEmailUnsubscribed(email);
  await db.unsubscribes.add('email', email).catch(() => {});
  res.type('text/html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribed | Churnveda</title></head><body style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:60px auto;padding:24px;color:#111827;"><h1 style="font-size:20px;margin-bottom:8px;">You are unsubscribed</h1><p style="font-size:14px;color:#4b5563;line-height:1.6;"><strong>${email.replace(/[<>&"']/g, '')}</strong> has been permanently removed from Churnveda outbound emails. No further emails will be sent to this address.</p></body></html>`);
});

app.post('/api/communications/unsubscribe', async (req, res) => {
  const { email, channel = 'email' } = req.body || {};
  if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({ error: 'Valid email address is required.' });
  }
  const emailNorm = email.toLowerCase().trim();
  markEmailUnsubscribed(emailNorm);
  await db.unsubscribes.add('email', emailNorm).catch(() => {});
  res.json({
    success: true,
    message: `Recipient ${emailNorm} has been unsubscribed from outbound ${channel} notifications.`,
    channel,
    email: emailNorm,
    unsubscribedAt: new Date().toISOString()
  });
});

app.post('/api/communications/whatsapp-stop', async (req, res) => {
  const { phone } = req.body || {};
  if (!phone || typeof phone !== 'string') {
    return res.status(400).json({ error: 'Valid phone number is required.' });
  }
  const normalizedPhone = phone.replace(/[\s\(\)\-\.]/g, '').replace(/^\+/, '');
  if (!/^[1-9]\d{6,14}$/.test(normalizedPhone)) {
    return res.status(400).json({ error: 'Valid phone number is required.' });
  }
  markPhoneOptedOut(normalizedPhone);
  await db.unsubscribes.add('whatsapp', normalizedPhone).catch(() => {});
  res.json({
    success: true,
    message: `Phone number ${phone} has been opted out of WhatsApp retention messages.`,
    optedOutAt: new Date().toISOString()
  });
});

// ----------------------------------------------------
// 14. AUTHENTICATION & USER MANAGEMENT ENDPOINTS
// ----------------------------------------------------

// 14.0 Public Auth Configuration Endpoint (/api/auth/config)
app.get('/api/auth/config', (_req, res) => {
  const config = getValidatedAuthConfig();
  res.json({
    configured: true,
    siteUrl: config.siteUrl,
    oauthProviders: config.oauthProviders
  });
});

// 14.01 Idempotent Server-Side Profile & Workspace Setup (/api/auth/setup-workspace)
app.post('/api/auth/setup-workspace', async (req, res) => {
  const user = await resolveAuthUser(req);

  if (!user) {
    return res.status(401).json({ error: 'Unauthorized. Authenticated session required.' });
  }

  const userId = user.id;
  const userEmail = (user.email || '').toLowerCase();
  const { fullName, companyName, selectedPlan, billingCycle } = req.body;

  const cleanName = (
    fullName ||
    (user as any).user_metadata?.full_name ||
    (user as any).full_name ||
    userEmail.split('@')[0] ||
    'Member'
  ).trim();

  const cleanCompany = (
    companyName ||
    (user as any).user_metadata?.company_name ||
    (user as any).company_name ||
    'My Company'
  ).trim();

  const existingUserRec = usersDatabase.find(u => u.id === userId || (userEmail && u.email.toLowerCase() === userEmail));
  const normPlan = ['starter', 'growth', 'pro'].includes((selectedPlan || '').toLowerCase())
    ? selectedPlan.toLowerCase()
    : (existingUserRec?.selected_plan || 'growth');
  const normCycle = (billingCycle || '').toLowerCase() === 'annual' ? 'annual' : 'monthly';

  // 1. Idempotently resolve or create Workspace & persist to DB
  let existingMembership = workspaceMembersDatabase.find(wm => wm.user_id === userId && wm.role === 'owner');
  let workspaceId = existingMembership ? existingMembership.workspace_id : (user.workspace_id || null);

  if (!workspaceId) {
    workspaceId = `ws_${userId.replace(/-/g, '').slice(0, 12)}`;
  }

  const nowIso = new Date().toISOString();
  const existingWs = workspacesDatabase.find(w => w.id === workspaceId);
  if (!existingWs) {
    const wsRecord = {
      id: workspaceId,
      name: cleanCompany,
      owner_id: userId,
      created_at: nowIso,
      updated_at: nowIso
    };
    workspacesDatabase.push(wsRecord);
    try {
      await db.workspaces.upsert(wsRecord);
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed persisting workspace:', e.message);
    }
  } else if (companyName && companyName.trim() && existingWs.name !== cleanCompany) {
    existingWs.name = cleanCompany;
    existingWs.updated_at = nowIso;
    try {
      await db.workspaces.upsert(existingWs);
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed updating workspace:', e.message);
    }
  }

  if (!workspaceMembersDatabase.some(wm => wm.workspace_id === workspaceId && wm.user_id === userId)) {
    workspaceMembersDatabase.push({
      id: `wsm_${userId.replace(/-/g, '').slice(0, 12)}`,
      workspace_id: workspaceId,
      user_id: userId,
      role: 'owner',
      created_at: nowIso
    });
    try {
      await db.workspaceMembers.addMember(workspaceId, userId, 'owner');
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed persisting workspace member:', e.message);
    }
  }

  // 2. Synchronize with Supabase database if tables exist
  const admin = getAdminClient();
  if (admin) {
    try {
      await admin.from('profiles').upsert({
        id: userId,
        full_name: cleanName,
        company_name: cleanCompany,
        email: userEmail,
        selected_plan: normPlan,
        billing_cycle: normCycle,
        updated_at: nowIso
      });

      await admin.from('workspaces').upsert({
        id: workspaceId,
        name: cleanCompany,
        owner_id: userId,
        updated_at: nowIso
      });

      await admin.from('workspace_members').upsert({
        workspace_id: workspaceId,
        user_id: userId,
        role: 'owner'
      });
    } catch (e) {
      // Tables may not be migrated yet in Supabase SQL editor
    }
  }

  // 3. Ensure local usersDatabase and persistent DB are synchronized
  let dbUser = usersDatabase.find(u => u.id === userId || (userEmail && u.email.toLowerCase() === userEmail));
  if (!dbUser) {
    dbUser = {
      id: userId,
      full_name: cleanName,
      company_name: cleanCompany,
      email: userEmail,
      password_hash: '',
      email_verified: Boolean((user as any).email_confirmed_at || (user as any).email_verified),
      selected_plan: normPlan,
      billing_status: 'trialing',
      trial_start_date: nowIso,
      trial_end_date: new Date(Date.now() + 14 * 86400000).toISOString(),
      workspace_id: workspaceId,
      referral_code: generateReferralCode(cleanCompany),
      earned_reward_days: 0,
      created_at: nowIso,
      updated_at: nowIso,
      role: isPlatformAdminUser({ id: userId, email: userEmail } as any) ? 'Admin' : 'Analyst'
    };
    usersDatabase.push(dbUser);
  } else {
    if (cleanName) dbUser.full_name = cleanName;
    if (cleanCompany) dbUser.company_name = cleanCompany;
    dbUser.workspace_id = workspaceId;
    dbUser.selected_plan = normPlan;
    dbUser.updated_at = nowIso;
    if (!dbUser.billing_status || dbUser.billing_status === 'pending_payment') {
      dbUser.billing_status = 'trialing';
      dbUser.trial_start_date = nowIso;
      dbUser.trial_end_date = new Date(Date.now() + 14 * 86400000).toISOString();
    }
  }
  try {
    await db.users.upsert(dbUser as any);
  } catch (e: any) {
    console.warn('[Churnveda DB Warning] Failed persisting user profile:', e.message);
  }

  // Ensure Subscription Record with trialing status exists in memory and DB
  if (!subscriptionsDatabase.some(s => s.workspace_id === workspaceId)) {
    const newSub: DbSubscription = {
      id: `sub_${userId}`,
      workspace_id: workspaceId,
      user_id: userId,
      email: userEmail,
      tier: normPlan as any,
      billing_cycle: normCycle as any,
      billing_plan_id: `plan_tier_${normPlan}_${normCycle}`,
      razorpay_plan_id: '',
      status: 'trialing',
      trial_started_at: dbUser.trial_start_date || nowIso,
      trial_ends_at: dbUser.trial_end_date || new Date(Date.now() + 14 * 86400000).toISOString(),
      payment_verification_status: 'pending',
      created_at: nowIso,
      updated_at: nowIso
    };
    subscriptionsDatabase.push(newSub);
    try {
      await db.subscriptions.upsert(newSub as any);
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed persisting subscription:', e.message);
    }
  }

  // Sync workspace, profile, and initial subscription to Cloud Firestore when Firebase ID token is present
  const fbCtx: FirebaseRequestContext = {
    uid: userId,
    email: userEmail,
    emailVerified: Boolean((req as any).firebaseEmailVerified ?? dbUser.email_verified),
    workspaceId,
    idToken: (req as any).firebaseIdToken || null,
    companyName: cleanCompany,
    fullName: cleanName,
    plan: normPlan,
    billingCycle: normCycle,
    billingStatus: dbUser.billing_status
  };
  await firebaseBackend.subscriptions
    .upsert(fbCtx, {
      id: `sub_${userId}`,
      tier: normPlan,
      billingCycle: normCycle,
      status: dbUser.billing_status,
      paymentVerificationStatus: 'pending',
      trialEndsAt: dbUser.trial_end_date
    })
    .catch(() => {});

  // 4. Save pending signup record
  pendingSignupsDatabase.set(userId, {
    user_id: userId,
    email: userEmail,
    tier: normPlan as any,
    billing_cycle: normCycle as any,
    trial_verified: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  });

  // Set session cookie if access token provided
  const token = extractAuthToken(req);
  if (token && res) {
    setAuthCookies(res, token);
  }

  res.json({
    success: true,
    workspaceId,
    profile: {
      id: dbUser.id,
      name: dbUser.full_name,
      email: dbUser.email,
      company: dbUser.company_name,
      workspaceId,
      role: 'Admin',
      selectedPlan: normPlan,
      billingStatus: dbUser.billing_status,
      trialStartDate: dbUser.trial_start_date,
      trialEndDate: dbUser.trial_end_date,
      referralCode: dbUser.referral_code
    }
  });
});

// 14.02 Pending Billing Plan Record (/api/auth/pending-plan)
app.post('/api/auth/pending-plan', async (req, res) => {
  const user = await resolveAuthUser(req);

  if (!user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { tier, billing_cycle } = req.body;
  const normTier = ['starter', 'growth', 'pro'].includes((tier || '').toLowerCase())
    ? tier.toLowerCase()
    : 'growth';
  const normCycle = (billing_cycle || '').toLowerCase() === 'annual' ? 'annual' : 'monthly';

  const record: DbPendingSignup = {
    user_id: user.id,
    email: (user.email || '').toLowerCase(),
    tier: normTier as any,
    billing_cycle: normCycle as any,
    trial_verified: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
  pendingSignupsDatabase.set(user.id, record);

  const dbUser = usersDatabase.find(u => u.id === user.id || u.email.toLowerCase() === (user.email || '').toLowerCase());
  if (dbUser) {
    dbUser.selected_plan = normTier;
    dbUser.updated_at = new Date().toISOString();
    try {
      await db.users.upsert(dbUser as any);
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed updating pending plan in DB:', e.message);
    }
  }

  res.json({ success: true, pendingPlan: record });
});

// 14.03 Resolve Safe Redirect Destination (/api/auth/resolve-redirect)
app.get('/api/auth/resolve-redirect', async (req, res) => {
  const user = await resolveAuthUser(req);

  if (!user) {
    return res.json({ redirectTo: '/login' });
  }

  const requestedNext = req.query.next as string;
  const validatedNext = validateRedirectDestination(requestedNext);

  const dbUser = usersDatabase.find(u => u.id === user.id || u.email.toLowerCase() === (user.email || '').toLowerCase());
  const isTrialExpired = dbUser?.billing_status === 'trial_expired';
  const isTrialingOrActive = dbUser?.billing_status === 'trialing' || dbUser?.billing_status === 'active' || !dbUser;

  if (isTrialExpired) {
    return res.json({ redirectTo: '/pricing' });
  }

  if (isTrialingOrActive) {
    return res.json({
      redirectTo: validatedNext !== '/login' ? validatedNext : '/dashboard'
    });
  }

  return res.json({ redirectTo: '/pricing' });
});

// 14.04 Auth Callback Handler (/auth/callback)
app.get('/auth/callback', async (req, res) => {
  const code = req.query.code as string;
  const next = req.query.next as string;
  const target = validateRedirectDestination(next || '/dashboard');

  if (code) {
    const client = getAdminClient() || getPublicClient();
    if (client) {
      try {
        const { data, error } = await client.auth.exchangeCodeForSession(code);
        if (!error && data.session) {
          setAuthCookies(res, data.session.access_token, data.session.refresh_token);
          const userId = data.session.user.id;
          const email = (data.session.user.email || '').toLowerCase();
          let dbUser = usersDatabase.find(u => u.id === userId || u.email.toLowerCase() === email);
          if (!dbUser) {
            const fullName = data.session.user.user_metadata?.full_name || email.split('@')[0];
            const companyName = data.session.user.user_metadata?.company_name || 'My Company';
            const workspaceId = `ws_${userId.replace(/-/g, '').slice(0, 12)}`;
            dbUser = {
              id: userId,
              full_name: fullName,
              company_name: companyName,
              email: email,
              password_hash: '',
              email_verified: true,
              selected_plan: 'growth',
              billing_status: 'pending_payment',
              workspace_id: workspaceId,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              role: 'Admin'
            };
            usersDatabase.push(dbUser);
          }
        }
      } catch (e) {
        console.error('[Churnveda Auth] Error exchanging code for session:', e);
      }
    }
  }

  res.redirect(target);
});


// 14A. Signup Endpoint (/api/auth/signup) (Area 2, 4, 19)
app.post('/api/auth/signup', authRateLimiter, async (req, res) => {
  const {
    fullName,
    companyName,
    email,
    password,
    confirmPassword,
    phone,
    agreedToTerms,
    selectedPlan = 'growth',
    billingCycle = 'monthly',
    isFreeTrial = false
  } = req.body;

  // Anti-Bot & CAPTCHA validation (Area 19)
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress;
  const captchaCheck = await verifyCaptchaToken(
    req.body.captchaToken,
    clientIp,
    req.body.website_hp || req.body._hp,
    req.body.formRenderTimeMs
  );
  if (!captchaCheck.success) {
    return res.status(400).json({
      error: captchaCheck.error || 'Bot verification failed. Please try again.',
      code: 'BOT_VERIFICATION_FAILED'
    });
  }

  // Validate required fields with inline feedback
  const fieldErrors: Record<string, string> = {};

  if (!fullName || !fullName.trim()) {
    fieldErrors.fullName = 'Full name is required';
  }
  if (!companyName || !companyName.trim()) {
    fieldErrors.companyName = 'Company name is required';
  }

  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) {
    fieldErrors.email = 'Email address is required';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    fieldErrors.email = 'Please enter a valid email address';
  }

  if (!password) {
    fieldErrors.password = 'Password is required';
  } else {
    const complexity = validatePasswordComplexity(password);
    if (!complexity.isValid) {
      fieldErrors.password = 'Password must be at least 8 characters and include at least one uppercase letter, one lowercase letter, one number, and one special character';
    }
  }

  if (password !== confirmPassword) {
    fieldErrors.confirmPassword = 'Passwords do not match';
  }

  if (!agreedToTerms) {
    fieldErrors.agreedToTerms = 'You must agree to the Terms of Service and Privacy Policy';
  }

  if (Object.keys(fieldErrors).length > 0) {
    return res.status(400).json({ error: 'Validation failed', fieldErrors });
  }

  // Duplicate email check (memory + persistent database)
  let existingUser = usersDatabase.find(u => u.email.toLowerCase() === cleanEmail);
  if (!existingUser) {
    try {
      const dbUser = await db.users.getByEmail(cleanEmail);
      if (dbUser) {
        existingUser = dbUser as unknown as DbUser;
        usersDatabase.push(existingUser);
      }
    } catch {
      // ignore
    }
  }
  if (existingUser) {
    return res.status(409).json({
      error: 'An account already exists with this email. Please log in.',
      message: 'An account already exists with this email. Please log in.',
      redirectTo: '/login',
      email: cleanEmail
    });
  }

  const userId = `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const workspaceId = `ws_${userId}`;
  const normPlan = normalizePlanTier(selectedPlan);
  const requestedEdition: PlanEdition = normalizePlanEdition(
    req.body.planEdition ?? req.body.plan_edition ?? req.body.edition ?? req.body.offer,
    'standard'
  );
  const normEdition: PlanEdition = normPlan === 'pro' ? 'standard' : requestedEdition;

  if (normEdition === 'founding') {
    const eligibility = getFoundingEligibility(workspaceId);
    if (!eligibility.eligible) {
      return res.status(403).json({
        success: false,
        code: 'FOUNDING_ELIGIBILITY_UNAVAILABLE',
        error: 'Founding Member Edition pricing has been discontinued. Standard plans are available at regular pricing.'
      });
    }
  }

  const normCycle: 'monthly' | 'annual' = billingCycle === 'annual' ? 'annual' : 'monthly';
  const billingPlan = getAuthoritativeBillingPlan(normPlan, normCycle, normEdition);
  const expectedPlan = getExpectedPlanAmount(normPlan, normCycle, normEdition);
  const planPrice = expectedPlan.amountUsd;
  const trialStartDate = new Date().toISOString();
  const trialEndDate = new Date(Date.now() + 14 * 86400000).toISOString();
  const myRefCode = generateReferralCode(companyName.trim() || fullName.trim());

  // 1. Create user with 14-Day Free Trial (No upfront payment required)
  const newUser: DbUser = {
    id: userId,
    full_name: fullName.trim(),
    company_name: companyName.trim(),
    email: cleanEmail,
    password_hash: hashPassword(password),
    phone: phone ? phone.trim() : undefined,
    email_verified: true,
    selected_plan: normPlan,
    plan_edition: normEdition,
    plan_price: planPrice,
    billing_plan_id: billingPlan.id,
    billing_status: 'trialing',
    payment_status: 'not_added',
    workspace_id: workspaceId,
    trial_start_date: trialStartDate,
    trial_end_date: trialEndDate,
    referral_code: myRefCode,
    earned_reward_days: 0,
    created_at: trialStartDate,
    updated_at: trialStartDate,
    role: isPlatformAdminUser({ id: userId, email: cleanEmail } as any) ? 'Admin' : 'Analyst'
  };

  usersDatabase.push(newUser);
  try {
    await db.users.upsert(newUser as any);
  } catch (e: any) {
    console.error('[Churnveda DB Error] Failed to persist new user:', e.message);
  }

  // 2. Create Workspace and Owner Membership (persistent in DB)
  if (!workspacesDatabase.some(w => w.id === workspaceId)) {
    const wsRecord = {
      id: workspaceId,
      name: companyName.trim(),
      owner_id: userId,
      created_at: trialStartDate,
      updated_at: trialStartDate
    };
    workspacesDatabase.push(wsRecord);
    try {
      await db.workspaces.upsert(wsRecord);
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed persisting workspace on signup:', e.message);
    }
  }
  if (!workspaceMembersDatabase.some(wm => wm.workspace_id === workspaceId && wm.user_id === userId)) {
    workspaceMembersDatabase.push({
      id: `wsm_${userId}`,
      workspace_id: workspaceId,
      user_id: userId,
      role: 'owner',
      created_at: trialStartDate
    });
    try {
      await db.workspaceMembers.addMember(workspaceId, userId, 'owner');
    } catch (e: any) {
      console.warn('[Churnveda DB Warning] Failed persisting member on signup:', e.message);
    }
  }

  // 3. Create Subscription Record with 'trialing' status
  const newSub: DbSubscription = {
    id: `sub_${userId}`,
    workspace_id: workspaceId,
    user_id: userId,
    email: cleanEmail,
    tier: normPlan,
    plan_edition: normEdition,
    billing_cycle: normCycle,
    billing_plan_id: billingPlan.id,
    razorpay_plan_id: billingPlan.razorpay_plan_id || '',
    amount_usd: planPrice,
    status: 'trialing',
    autopay_status: 'not_established',
    billing_frequency: normCycle,
    trial_started_at: trialStartDate,
    trial_ends_at: trialEndDate,
    payment_verification_status: 'pending',
    created_at: trialStartDate,
    updated_at: trialStartDate
  };
  subscriptionsDatabase.push(newSub);
  try {
    await db.subscriptions.upsert(newSub as any);
  } catch (e: any) {}

  // 4. Referral tracking: If visitor arrived with a referral code, attribute safely (Requirements 8, 9, 13)
  const inputRefCode = String(req.body.referralCode || req.body.ref || '').trim();
  if (inputRefCode) {
    const referrerUser = usersDatabase.find(u =>
      u.referral_code === inputRefCode ||
      generateReferralCode(u.company_name || u.full_name) === inputRefCode
    );
    // Security check: Never allow self-referral or same email referral
    if (referrerUser && referrerUser.email.toLowerCase() !== cleanEmail && referrerUser.id !== userId) {
      const isDuplicate = referralsDatabase.some(r => r.referred_email?.toLowerCase() === cleanEmail);
      if (!isDuplicate) {
        const refRecord: DbReferral = {
          id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          referrer_user_id: referrerUser.id,
          referrer_workspace_id: referrerUser.workspace_id,
          referral_code: inputRefCode,
          referred_user_id: userId,
          referred_workspace_id: workspaceId,
          referred_email: cleanEmail,
          status: 'TRIALING',
          reward_days: 30,
          reward_applied: false,
          created_at: trialStartDate,
          updated_at: trialStartDate
        };
        referralsDatabase.push(refRecord);
        console.log(`[Referral Recorded]: Workspace ${workspaceId} registered using referral code ${inputRefCode}`);
      }
    }
  }

  // Generate session token (256-bit CSPRNG entropy)
  const token = `sess_${Date.now()}_${crypto.randomBytes(32).toString('hex')}`;
  const sessObj = {
    userId: newUser.id,
    email: newUser.email,
    workspaceId: newUser.workspace_id,
    expiresAt: Date.now() + 86400000
  };
  sessionsDatabase.set(token, sessObj);
  try {
    await db.sessions.set({
      token,
      user_id: newUser.id,
      email: newUser.email,
      workspace_id: newUser.workspace_id,
      expires_at: sessObj.expiresAt,
      created_at: trialStartDate
    });
  } catch (e: any) {
    console.error('[Churnveda DB Error] Failed to persist session:', e.message);
  }

  const userProfile = {
    id: newUser.id,
    name: newUser.full_name,
    email: newUser.email,
    company: newUser.company_name,
    phone: newUser.phone,
    role: newUser.role,
    plan: (normPlan.charAt(0).toUpperCase() + normPlan.slice(1)) as any,
    selectedPlan: normPlan,
    planEdition: newUser.plan_edition || 'standard',
    planEditionLabel: getEditionLabel(normalizePlanEdition(newUser.plan_edition, 'standard')),
    autopayStatus: newUser.autopay_status || 'not_established',
    planPrice: newUser.plan_price,
    billingStatus: 'trialing',
    trialStartDate: newUser.trial_start_date,
    trialEndDate: newUser.trial_end_date,
    paymentStatus: newUser.payment_status,
    workspaceId: newUser.workspace_id,
    isEmailVerified: true,
    twoFactorEnabled: false,
    backupCodes: [],
    failedLoginAttempts: 0,
    lastLoginAt: trialStartDate,
    createdAt: newUser.created_at,
    referralCode: myRefCode,
    earnedRewardDays: 0
  };

  setAuthCookies(res, token, undefined, 0);

  // Audit log new user registration (Area 5)
  await db.auditLogs.record({
    workspaceId,
    actorId: newUser.id,
    actorEmail: newUser.email,
    action: 'auth.signup',
    targetType: 'user',
    targetId: newUser.id,
    ipAddress: clientIp,
    userAgent: req.headers['user-agent'] as string,
    metadata: { plan: normPlan }
  });

  res.status(201).json({
    success: true,
    isTrial: true,
    token,
    user: userProfile,
    message: 'Welcome to Churnveda! Your 14-day free trial has started. Enjoy full access to AI Employee & retention features.',
    redirectTo: '/dashboard'
  });
});

// 14B. Login Endpoint (/api/auth/login) (Area 2, 4, 5, 19)
app.post('/api/auth/login', authRateLimiter, async (req, res) => {
  const { email, password, rememberMe = false } = req.body;
  const isRememberMe = rememberMe === true;

  // Anti-Bot & CAPTCHA validation (Area 19)
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress;
  const captchaCheck = await verifyCaptchaToken(
    req.body.captchaToken,
    clientIp,
    req.body.website_hp || req.body._hp,
    req.body.formRenderTimeMs
  );
  if (!captchaCheck.success) {
    return res.status(400).json({
      error: captchaCheck.error || 'Bot verification failed. Please try again.',
      code: 'BOT_VERIFICATION_FAILED'
    });
  }

  if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Please provide both email and password.' });
  }

  const cleanEmail = email.trim().toLowerCase();
  let user = usersDatabase.find(u => u.email.toLowerCase() === cleanEmail);
  if (!user) {
    try {
      const dbUser = await db.users.getByEmail(cleanEmail);
      if (dbUser) {
        user = dbUser as unknown as DbUser;
        usersDatabase.push(user);
      }
    } catch {
      // ignore DB lookup error
    }
  }

  if (!user) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  if (!user.password_hash) {
    return res.status(401).json({
      error: "This account uses Google Sign-In and does not have a password set yet. Click 'Continue with Google' or use 'Forgot password?' to set a password.",
      code: 'PASSWORD_NOT_SET'
    });
  }

  // Secure credential verification against stored hash
  if (!verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  // Rotate any pre-existing session presented with this login request to prevent session fixation
  const priorToken = extractAuthToken(req);
  if (priorToken && priorToken.startsWith('sess_')) {
    sessionsDatabase.delete(priorToken);
    try {
      await db.sessions.delete(priorToken);
    } catch {
      // ignore cleanup error
    }
  }

  // Session duration: 30 days only when explicitly opted in via rememberMe, 24 hours otherwise
  const durationMs = isRememberMe ? 30 * 86400000 : 86400000;
  const token = `sess_${Date.now()}_${crypto.randomBytes(32).toString('hex')}`;

  sessionsDatabase.set(token, {
    userId: user.id,
    email: user.email,
    workspaceId: user.workspace_id,
    expiresAt: Date.now() + durationMs
  });
  try {
    await db.sessions.set({
      token,
      user_id: user.id,
      email: user.email,
      workspace_id: user.workspace_id,
      expires_at: Date.now() + durationMs,
      created_at: new Date().toISOString()
    });
  } catch (e: any) {
    console.error('[Churnveda DB Error] Failed to persist login session:', e.message);
  }

  setAuthCookies(res, token, undefined, isRememberMe ? 30 : 0);

  // Audit log successful authentication (Area 5) — never persist raw bearer session tokens
  const sessionTokenFingerprint = `sha256:${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
  await db.auditLogs.record({
    workspaceId: user.workspace_id,
    actorId: user.id,
    actorEmail: user.email,
    action: 'auth.login_success',
    targetType: 'session',
    targetId: sessionTokenFingerprint,
    ipAddress: clientIp,
    userAgent: req.headers['user-agent'] as string,
    metadata: { rememberMe: isRememberMe, sessionDurationHours: isRememberMe ? 720 : 24 }
  });

  const userProfile = {
    id: user.id,
    name: user.full_name,
    email: user.email,
    company: user.company_name,
    role: isPlatformAdminUser(user) ? 'Admin' : (user.role && user.role !== 'Admin' ? user.role : 'Analyst'),
    isOwner: isPlatformAdminUser(user),
    isPlatformAdmin: isPlatformAdminUser(user),
    plan: (user.selected_plan.charAt(0).toUpperCase() + user.selected_plan.slice(1)) as any,
    selectedPlan: user.selected_plan,
    planEdition: normalizePlanEdition(user.plan_edition),
    planEditionLabel: getEditionLabel(normalizePlanEdition(user.plan_edition)),
    autopayStatus: user.autopay_status || 'not_established',
    billingStatus: user.billing_status,
    trialEndDate: user.trial_end_date,
    razorpayCustomerId: user.razorpay_customer_id,
    razorpaySubscriptionId: user.razorpay_subscription_id,
    subscriptionStartDate: user.subscription_start_date,
    currentPeriodEnd: user.current_period_end,
    workspaceId: user.workspace_id,
    isEmailVerified: user.email_verified,
    twoFactorEnabled: false,
    backupCodes: [],
    failedLoginAttempts: 0,
    lastLoginAt: new Date().toISOString(),
    createdAt: user.created_at,
    rememberMe: Boolean(rememberMe)
  };

  res.json({
    success: true,
    token,
    user: userProfile,
    redirectTo: '/dashboard'
  });
});


// 14C. Current Authenticated User (/api/auth/me)
app.get('/api/auth/me', async (req, res) => {
  const user = await resolveAuthUser(req);

  if (!user) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }

  const userId = user.id;
  const email = user.email;
  const fullName = user.full_name || email.split('@')[0];
  const companyName = user.company_name || 'My Company';
  const plan = user.selected_plan || 'growth';
  const workspaceId = user.workspace_id || `ws_${userId.replace(/-/g, '').slice(0, 12)}`;

  // Real access and trial status calculation
  const access = getWorkspaceAccessStatus(workspaceId);
  const billingStatus = access.status;
  let referralCode = user?.referral_code;
  if (!referralCode && user) {
    referralCode = generateReferralCode(companyName);
    user.referral_code = referralCode;
  }

  const pending = pendingSignupsDatabase.get(userId);
  const activeSub = subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  const planEdition = getWorkspacePlanEdition(workspaceId);
  const agreedPlanPrice = resolveAgreedWorkspacePriceUsd(workspaceId, activeSub?.billing_cycle || 'monthly');

  const userProfile = {
    id: userId,
    name: fullName,
    email: email,
    company: companyName,
    role: isPlatformAdminUser(user) ? 'Admin' : (user?.role && user.role !== 'Admin' ? user.role : 'Analyst'),
    isOwner: isPlatformAdminUser(user),
    isPlatformAdmin: isPlatformAdminUser(user),
    plan: (plan.charAt(0).toUpperCase() + plan.slice(1)) as any,
    selectedPlan: plan,
    planEdition,
    planEditionLabel: getEditionLabel(planEdition),
    planPrice: agreedPlanPrice,
    billingStatus: billingStatus,
    trialStartDate: user?.trial_start_date || (new Date(Date.now() - 2 * 86400000).toISOString()),
    trialEndDate: access.trialEndsAt || user?.trial_end_date,
    daysRemaining: access.daysRemaining,
    referralCode: referralCode || generateReferralCode(companyName),
    earnedRewardDays: user?.earned_reward_days || 0,
    paymentStatus: user?.payment_status || (access.status === 'active' ? 'paid' : 'pending'),
    autopayStatus: activeSub?.autopay_status || 'not_established',
    cardLast4: user?.card_last4,
    cardBrand: user?.card_brand,
    cardExp: user?.card_exp,
    cardholderName: user?.cardholder_name,
    paymentMethods: user?.payment_methods || [],
    razorpayCustomerId: user?.razorpay_customer_id,
    razorpaySubscriptionId: activeSub?.razorpay_subscription_id || user?.razorpay_subscription_id,
    razorpayPlanId: activeSub?.razorpay_plan_id || user?.razorpay_plan_id,
    billingPlanId: activeSub?.billing_plan_id || user?.billing_plan_id,
    subscriptionStartDate: user?.subscription_start_date,
    currentPeriodEnd: user?.current_period_end,
    workspaceId: workspaceId,
    isEmailVerified: Boolean(user?.email_verified),
    twoFactorEnabled: false,
    backupCodes: [],
    failedLoginAttempts: 0,
    lastLoginAt: new Date().toISOString(),
    createdAt: user?.created_at || new Date().toISOString(),
    pendingPlan: pending ? { tier: pending.tier, billingCycle: pending.billing_cycle } : undefined
  };

  res.json({ success: true, user: userProfile });
});

// 14D. Logout Endpoint (/api/auth/logout)
app.post('/api/auth/logout', async (req, res) => {
  const token = extractAuthToken(req);
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress;
  clearAuthCookies(res);

  if (token) {
    const existingSession = sessionsDatabase.get(token) || (await db.sessions.get(token).catch(() => null));
    sessionsDatabase.delete(token);
    try {
      await db.sessions.delete(token);
    } catch (e: any) {
      console.warn('[Churnveda DB Error] Failed to delete session on logout:', e.message);
    }
    const actorId = (existingSession as any)?.userId || (existingSession as any)?.user_id || 'unknown';
    const workspaceId = (existingSession as any)?.workspaceId || (existingSession as any)?.workspace_id || 'global';
    const actorEmail = (existingSession as any)?.email || undefined;
    await db.auditLogs.record({
      workspaceId,
      actorId,
      actorEmail,
      action: 'auth.logout',
      targetType: 'session',
      targetId: hashSessionId(token),
      ipAddress: clientIp,
      userAgent: req.headers['user-agent'] as string
    }).catch(() => {});
  }

  res.json({ success: true, message: 'Logged out successfully.' });
});

function hashSessionId(token: string): string {
  return `sess_${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
}

// 14D2. Server-Verified Active Sessions Management
app.get('/api/auth/sessions', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const currentToken = extractAuthToken(req);
  const isFirebaseBearer = Boolean((req as any).firebaseAuth);

  try {
    const dbSessions = await db.sessions.listByUserId(authUser.id);
    const sessions: Array<{
      id: string;
      isCurrent: boolean;
      authProvider: 'session' | 'firebase';
      createdAt: string;
      expiresAt: string;
      workspaceId: string;
    }> = dbSessions.map((s) => ({
      id: hashSessionId(s.token),
      isCurrent: Boolean(currentToken && s.token === currentToken),
      authProvider: 'session',
      createdAt: s.created_at,
      expiresAt: new Date(Number(s.expires_at)).toISOString(),
      workspaceId: s.workspace_id
    }));

    if (isFirebaseBearer && !sessions.some((s) => s.isCurrent)) {
      sessions.unshift({
        id: currentToken ? hashSessionId(currentToken) : `fb_${authUser.id.slice(0, 12)}`,
        isCurrent: true,
        authProvider: 'firebase',
        createdAt: authUser.updated_at || authUser.created_at || new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
        workspaceId: authUser.workspace_id
      });
    }

    res.json({
      success: true,
      sessions,
      trackingCapabilities: {
        deviceMetadataTracked: false,
        ipAddressTracked: false,
        geolocationTracked: false
      }
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to retrieve active sessions.')
    });
  }
});

app.delete('/api/auth/sessions/:sessionId', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const currentToken = extractAuthToken(req);
  const { sessionId } = req.params;

  try {
    if (currentToken && hashSessionId(currentToken) === sessionId) {
      sessionsDatabase.delete(currentToken);
      await db.sessions.delete(currentToken).catch(() => {});
      clearAuthCookies(res);
      return res.json({
        success: true,
        loggedOutCurrent: true,
        message: 'Current session revoked. You have been signed out.'
      });
    }

    const dbSessions = await db.sessions.listByUserId(authUser.id);
    const match = dbSessions.find((s) => hashSessionId(s.token) === sessionId);
    if (!match) {
      return res.status(404).json({
        success: false,
        error: 'Session not found or already expired.'
      });
    }

    sessionsDatabase.delete(match.token);
    await db.sessions.delete(match.token);
    res.json({
      success: true,
      loggedOutCurrent: false,
      message: 'Session revoked successfully.'
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to revoke session.')
    });
  }
});

app.post('/api/auth/sessions/revoke-others', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const currentToken = extractAuthToken(req);

  try {
    const dbSessions = await db.sessions.listByUserId(authUser.id);
    for (const s of dbSessions) {
      if (!currentToken || s.token !== currentToken) {
        sessionsDatabase.delete(s.token);
      }
    }
    const revokedCount = await db.sessions.deleteOthersByUserId(authUser.id, currentToken || undefined);

    if ((req as any).firebaseAuth?.uid && firebaseAdminAuth) {
      try {
        await firebaseAdminAuth.revokeRefreshTokens((req as any).firebaseAuth.uid);
      } catch {
        // non-blocking if Firebase Admin SDK refresh revocation is unavailable
      }
    }

    res.json({
      success: true,
      revokedCount,
      message:
        revokedCount > 0
          ? `Revoked ${revokedCount} other server session${revokedCount === 1 ? '' : 's'}.`
          : 'No other active server sessions found for your account.'
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to revoke other sessions.')
    });
  }
});

// 14E. Forgot Password Endpoint (/api/auth/forgot-password) (Area 4, 19)
app.post('/api/auth/forgot-password', authRateLimiter, async (req, res) => {
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress;
  const captchaCheck = await verifyCaptchaToken(
    req.body.captchaToken,
    clientIp,
    req.body.website_hp || req.body._hp,
    req.body.formRenderTimeMs
  );
  if (!captchaCheck.success) {
    return res.status(400).json({
      error: captchaCheck.error || 'Bot verification failed. Please try again.',
      code: 'BOT_VERIFICATION_FAILED'
    });
  }

  const { email } = req.body;
  if (!email || !email.trim()) {
    return res.status(400).json({ error: 'Please enter your account email address.' });
  }

  const cleanEmail = email.trim().toLowerCase();
  let user = usersDatabase.find(u => u.email.toLowerCase() === cleanEmail);
  if (!user) {
    try {
      const dbUser = await db.users.getByEmail(cleanEmail);
      if (dbUser) {
        user = dbUser as unknown as DbUser;
        usersDatabase.push(user);
      }
    } catch {
      // ignore
    }
  }

  // Only create token if user exists (never return token in HTTP response)
  if (user) {
    const generatedToken = `rst_${Date.now()}_${crypto.randomBytes(24).toString('hex')}`;
    resetTokensDatabase.set(generatedToken, {
      email: cleanEmail,
      expiresAt: Date.now() + 24 * 3600000 // valid for 24 hours
    });

    try {
      await db.passwordResetTokens.set(generatedToken, cleanEmail, Date.now() + 24 * 3600000);
    } catch (e: any) {}

    // Dispatch reset email via Resend if configured
    const resendKey = process.env.RESEND_API_KEY?.trim();
    const resendFrom = process.env.RESEND_FROM_EMAIL?.trim() || 'Churnveda <onboarding@resend.dev>';
    const appBase = resolveCanonicalSiteUrl();
    const resetLink = `${appBase}/#reset-password?token=${encodeURIComponent(generatedToken)}`;
    const forgotMailGate = checkStagingEmailRecipientAllowed(cleanEmail);
    if (resendKey && forgotMailGate.allowed) {
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: resendFrom,
          to: [cleanEmail],
          subject: 'Reset your Churnveda password',
          text: `Hello ${user.full_name || 'there'},\n\nUse this single-use link (valid for 24 hours) to reset your Churnveda password:\n${resetLink}\n\nIf you did not request this, you can safely ignore this email.`
        })
      }).catch(() => {});
    }

    await db.auditLogs.record({
      workspaceId: user.workspace_id,
      actorId: user.id,
      actorEmail: cleanEmail,
      action: 'auth.forgot_password_request',
      targetType: 'user',
      targetId: user.id,
      ipAddress: clientIp,
      userAgent: req.headers['user-agent'] as string
    });
  }

  // Always return generic message to prevent account enumeration & token leakage (Area 18)
  res.json({
    success: true,
    message: 'If an account exists, we sent a password-reset link.'
  });
});

// 14F. Reset Password Endpoint (/api/auth/reset-password) (Area 17, 5)
app.post('/api/auth/reset-password', authRateLimiter, async (req, res) => {
  const { token, newPassword } = req.body || {};

  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'Password reset token is required.' });
  }

  let resetRecord = resetTokensDatabase.get(token);
  if (!resetRecord) {
    try {
      const dbReset = await db.passwordResetTokens.get(token);
      if (dbReset) {
        resetRecord = { email: dbReset.email, expiresAt: dbReset.expires_at };
      }
    } catch {
      // ignore DB lookup fallback error
    }
  }

  if (!resetRecord || resetRecord.expiresAt < Date.now()) {
    if (resetRecord) resetTokensDatabase.delete(token);
    return res.status(400).json({
      error: 'Invalid or expired password reset link. Please request a new one.'
    });
  }

  const complexity = validatePasswordComplexity(newPassword || '');
  if (!complexity.isValid) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters and include at least one uppercase letter, one lowercase letter, one number, and one special character.'
    });
  }

  let user = usersDatabase.find(u => u.email.toLowerCase() === resetRecord.email.toLowerCase());
  if (!user) {
    try {
      const dbUser = await db.users.getByEmail(resetRecord.email);
      if (dbUser) {
        user = dbUser as unknown as DbUser;
        usersDatabase.push(user);
      }
    } catch {
      // ignore
    }
  }
  if (!user) {
    return res.status(400).json({ error: 'Account not found for this reset token.' });
  }

  // Update password hash
  user.password_hash = hashPassword(newPassword);
  user.updated_at = new Date().toISOString();
  try {
    await db.users.upsert(user as any);
  } catch (e: any) {}

  // Invalidate single-use token
  resetTokensDatabase.delete(token);
  try {
    await db.passwordResetTokens.delete(token);
  } catch (e: any) {}

  // Invalidate all active user sessions across memory and persistent database (Area 17)
  for (const [sKey, sVal] of sessionsDatabase.entries()) {
    if (sVal.userId === user.id) {
      sessionsDatabase.delete(sKey);
    }
  }
  try {
    await db.sessions.deleteByUserId(user.id);
  } catch (e: any) {}

  // Audit log password update (Area 5)
  const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() || req.socket.remoteAddress;
  await db.auditLogs.record({
    workspaceId: user.workspace_id,
    actorId: user.id,
    actorEmail: user.email,
    action: 'auth.password_reset',
    targetType: 'user',
    targetId: user.id,
    ipAddress: clientIp,
    userAgent: req.headers['user-agent'] as string
  });

  res.json({
    success: true,
    message: 'Password updated. Please log in.'
  });
});

// ----------------------------------------------------
// 14F. REFER & EARN SYSTEM (Requirements 8, 9, 10, 11, 12, 13)
// ----------------------------------------------------
app.get('/api/referrals/my-code', requireAuth, (req, res) => {
  const user = (req as any).user as DbUser;
  const workspaceId = (req as any).workspaceId as string;
  const dbUser = usersDatabase.find(u => u.id === user.id || u.email.toLowerCase() === user.email.toLowerCase()) || user;
  const companyName = (dbUser as any).company_name || 'Founder';


  if (!(dbUser as any).referral_code) {
    (dbUser as any).referral_code = generateReferralCode(companyName);
  }

  const referralCode = (dbUser as any).referral_code;
  const baseUrl = resolveCanonicalSiteUrl();
  const referralLink = `${baseUrl}/signup?ref=${encodeURIComponent(String(referralCode))}`;

  const myReferrals = referralsDatabase.filter(
    r => r.referrer_user_id === user.id || r.referrer_workspace_id === workspaceId
  );
  const signedUpCount = myReferrals.length;
  const trialingCount = myReferrals.filter(r => r.status === 'TRIALING' || r.status === 'SIGNED_UP').length;
  const qualifiedCount = myReferrals.filter(r => r.status === 'QUALIFIED' || r.status === 'REWARDED').length;
  const rewardsEarnedDays = (dbUser as any).earned_reward_days || (qualifiedCount * 30);

  // Mask emails for privacy
  const sanitizedList = myReferrals.map(r => {
    let maskedEmail = 'Founder Account';
    if (r.referred_email && r.referred_email.includes('@')) {
      const [uName, uDomain] = r.referred_email.split('@');
      maskedEmail = `${uName.slice(0, 2)}***@${uDomain}`;
    }
    return {
      id: r.id,
      referralCode: r.referral_code,
      status: r.status,
      rewardDays: r.reward_days,
      rewardApplied: r.reward_applied,
      rewardAppliedAt: r.reward_applied_at,
      referredEmailMasked: maskedEmail,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    };
  });

  res.json({
    referralCode,
    referralLink,
    totalReferrals: signedUpCount,
    signedUpCount,
    trialingCount,
    qualifiedCount,
    rewardsEarnedDays,
    referrals: sanitizedList
  });
});

app.get('/api/referrals/validate', (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) {
    return res.status(400).json({ valid: false, error: 'Referral code is required.' });
  }

  const referrer = usersDatabase.find(u =>
    u.referral_code === code ||
    generateReferralCode(u.company_name || u.full_name) === code
  );

  if (!referrer) {
    return res.json({ valid: false, message: 'Referral code not found' });
  }

  res.json({
    valid: true,
    referrerName: referrer.company_name || referrer.full_name || 'A fellow SaaS Founder',
    reward: '30 days Churnveda credit upon active subscription'
  });
});

// ----------------------------------------------------
// 15. RAZORPAY BILLING PLANS & RECURRING SUBSCRIPTIONS
// ----------------------------------------------------
function sanitizeEnvSecret(value?: string): string {
  if (!value) return '';
  let cleaned = value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export const STRIPE_WEBHOOK_SECRET = sanitizeEnvSecret(process.env.STRIPE_WEBHOOK_SECRET);

/**
 * Synchronize subscription status to Firestore (/users/{userId} and /workspaces/{workspaceId})
 */
async function syncSubscriptionToFirestore(params: {
  userId?: string;
  workspaceId?: string;
  tier?: string;
  billingCycle?: string;
  status: 'active' | 'cancelled' | 'pending' | 'past_due' | 'halted' | 'trialing';
  razorpaySubscriptionId?: string;
  currentPeriodEnd?: string;
  amountUsd?: number;
  ctx?: FirebaseRequestContext | null;
}) {
  try {
    if (params.ctx && params.workspaceId) {
      await firebaseBackend.subscriptions.upsert(params.ctx, {
        id: params.razorpaySubscriptionId || `sub_${params.userId || params.workspaceId}`,
        tier: params.tier || 'growth',
        billingCycle: params.billingCycle || 'monthly',
        status: params.status,
        paymentVerificationStatus: params.status === 'active' ? 'verified' : 'pending',
        razorpaySubscriptionId: params.razorpaySubscriptionId,
        trialEndsAt: params.currentPeriodEnd
      });
      return;
    }
    if (!firebaseBackend.isReady()) {
      return;
    }
    if (params.workspaceId && params.userId) {
      await firebaseBackend.subscriptions.upsert(
        {
          uid: params.userId,
          email: 'billing@churnveda.app',
          emailVerified: true,
          workspaceId: params.workspaceId,
          plan: params.tier,
          billingCycle: params.billingCycle,
          billingStatus: params.status
        },
        {
          id: params.razorpaySubscriptionId || `sub_${params.userId}`,
          tier: params.tier || 'growth',
          billingCycle: params.billingCycle || 'monthly',
          status: params.status,
          paymentVerificationStatus: params.status === 'active' ? 'verified' : 'pending',
          razorpaySubscriptionId: params.razorpaySubscriptionId,
          trialEndsAt: params.currentPeriodEnd
        }
      );
    }
  } catch {
    // Gracefully skip if admin Firestore permissions are unavailable in local/preview container
  }
}

// In-memory / Database authoritative billing plans (Strictly USD Currency)
// SINGLE SOURCE OF TRUTH: Powered by buildAuthoritativeBillingPlans()
export let billingPlansDatabase: DbBillingPlan[] = buildAuthoritativeBillingPlans();

/**
 * Authoritative billing plan resolver:
 * - Always resolves by tier, cycle, and edition (Standard vs Founding Member Edition)
 * - Never trusts unverified frontend amounts or reuses Standard Razorpay Plan IDs for Founding $19/$59 plans
 */
export function getAuthoritativeBillingPlan(
  tier?: string,
  cycle?: string,
  editionOrFounding?: PlanEdition | boolean | null
): DbBillingPlan {
  const normTier = normalizePlanTier(tier);
  const normCycle = String(cycle).toLowerCase().trim() === 'annual' ? 'annual' : 'monthly';
  const reqEdition = normalizePlanEdition(editionOrFounding, 'standard');
  const effectiveEdition: PlanEdition = normTier === 'pro' ? 'standard' : reqEdition;

  const matchPlan = (list: Array<DbBillingPlan & { plan_edition?: PlanEdition; is_founding_offer?: boolean }>) =>
    list.find(p => {
      if (p.tier !== normTier || p.billing_cycle !== normCycle || p.is_active === false) return false;
      const pEdition: PlanEdition =
        p.plan_edition ||
        (p.id?.includes('founding') || p.is_founding_offer === true ? 'founding' : 'standard');
      return pEdition === effectiveEdition;
    });

  const found = matchPlan(billingPlansDatabase as any);
  if (found) return found;

  const fresh = buildAuthoritativeBillingPlans();
  const freshMatch = matchPlan(fresh as any);
  if (freshMatch) return freshMatch as any;

  return fresh[0] as any;
}

export let trialVerificationsDatabase: DbTrialVerification[] = [
  {
    id: 'tvr_init_001',
    workspace_id: 'ws-default',
    user_id: 'usr-admin-001',
    email: 'nageshsharat@gmail.com',
    tier: 'growth',
    billing_cycle: 'monthly',
    billing_plan_id: 'plan_tier_growth_monthly',
    razorpay_plan_id: '',
    razorpay_order_id: 'order_test_init_001',
    amount_cents: 100,
    amount_paise: 100,
    currency: 'USD',
    status: 'verified',
    payment_id: 'pay_test_init_verified_001',
    verified_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    updated_at: new Date(Date.now() - 2 * 86400000).toISOString()
  }
];

export let subscriptionsDatabase: DbSubscription[] = [
  {
    id: 'subrec_init_001',
    workspace_id: 'ws-default',
    user_id: 'usr-admin-001',
    email: 'nageshsharat@gmail.com',
    tier: 'growth',
    billing_cycle: 'monthly',
    billing_plan_id: 'plan_tier_growth_monthly',
    razorpay_plan_id: '',
    status: 'trialing',
    trial_started_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    trial_ends_at: new Date(Date.now() + 12 * 86400000).toISOString(),
    payment_verification_status: 'verified',
    razorpay_verification_order_id: 'order_test_init_001',
    razorpay_verification_payment_id: 'pay_test_init_verified_001',
    created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
    updated_at: new Date(Date.now() - 2 * 86400000).toISOString()
  }
];
export let subscriptionPaymentsDatabase: DbSubscriptionPayment[] = [];
export const processedWebhookEvents = new Set<string>();

/**
 * Authoritative Server-Side Plan Limit Enforcement
 * Enforces EDITION_PLAN_LIMITS from src/config/pricing.ts:
 * Standard: Starter ($99/mo) 250 cust, 150 msgs | Growth ($199/mo) 2,500 cust, 1,000 msgs | Enterprise ($349/mo) Unlimited cust, 5,000 msgs
 * Founding: Starter ($19/mo) 100 cust, 50 msgs  | Growth ($59/mo) 1,000 cust, 500 msgs   | Enterprise ($349/mo) Unlimited cust, 2,500 msgs
 */
export function getWorkspacePlanTier(workspaceId: string): 'starter' | 'growth' | 'pro' {
  const sub = subscriptionsDatabase.find(
    s => s.workspace_id === workspaceId && (s.status === 'active' || s.status === 'trialing')
  ) || subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  if (sub && sub.tier) {
    return normalizePlanTier(sub.tier);
  }
  const user = usersDatabase.find(u => u.workspace_id === workspaceId);
  if (user && user.selected_plan) {
    return normalizePlanTier(user.selected_plan);
  }
  return 'growth'; // Default workspace tier
}

export function getFoundingMemberLimit(): number {
  // Founding Member Edition exclusive pricing has been discontinued.
  return 0;
}

export function getFoundingEligibility(_workspaceId?: string): {
  eligible: boolean;
  isExistingFounding: boolean;
  enabled: boolean;
} {
  return {
    eligible: false,
    isExistingFounding: false,
    enabled: false
  };
}

export function getWorkspacePlanEdition(workspaceId: string): PlanEdition {
  const sub = subscriptionsDatabase.find(
    s => s.workspace_id === workspaceId && (s.status === 'active' || s.status === 'trialing')
  ) || subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  if (sub?.plan_edition) {
    return normalizePlanEdition(sub.plan_edition, 'standard');
  }
  if (sub?.billing_plan_id?.includes('founding')) {
    return 'founding';
  }
  if (sub?.billing_plan_id?.includes('standard')) {
    return 'standard';
  }
  const user = usersDatabase.find(u => u.workspace_id === workspaceId);
  if (user?.plan_edition) {
    return normalizePlanEdition(user.plan_edition, 'standard');
  }
  if (user?.billing_plan_id?.includes('founding')) {
    return 'founding';
  }
  if (user?.billing_plan_id?.includes('standard')) {
    return 'standard';
  }
  return 'standard';
}

export function resolveAgreedWorkspacePriceUsd(
  workspaceId: string,
  cycle?: 'monthly' | 'annual'
): number {
  const sub = subscriptionsDatabase.find(
    s => s.workspace_id === workspaceId && (s.status === 'active' || s.status === 'trialing')
  ) || subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  const user = usersDatabase.find(u => u.workspace_id === workspaceId);
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const targetCycle: 'monthly' | 'annual' = cycle || (sub?.billing_cycle === 'annual' ? 'annual' : 'monthly');

  if (sub && typeof (sub as any).amount_usd === 'number' && (sub as any).amount_usd > 0 && sub.billing_cycle === targetCycle) {
    return (sub as any).amount_usd;
  }
  if (user && typeof user.plan_price === 'number' && user.plan_price > 0) {
    const userTierMatches = normalizePlanTier(user.selected_plan) === tier;
    const subCycleMatches = !sub || sub.billing_cycle === targetCycle;
    if (userTierMatches && subCycleMatches) {
      return user.plan_price;
    }
  }

  // Grandfathering fallback: inspect persisted Razorpay/Billing Plan ID before assuming new pricing
  const storedRzpId = sub?.razorpay_plan_id || user?.razorpay_plan_id;
  if (storedRzpId) {
    const matchedByRzp = buildAuthoritativeBillingPlans().find(
      p => p.razorpay_plan_id && p.razorpay_plan_id === storedRzpId && p.tier === tier && p.billing_cycle === targetCycle
    );
    if (matchedByRzp) {
      return matchedByRzp.amount_usd;
    }
  }

  const storedPlanId = sub?.billing_plan_id || user?.billing_plan_id;
  if (storedPlanId) {
    const matchedById = buildAuthoritativeBillingPlans().find(
      p => p.id === storedPlanId && p.tier === tier && p.billing_cycle === targetCycle
    );
    if (matchedById) {
      return matchedById.amount_usd;
    }
  }

  return getExpectedPlanAmount(tier, targetCycle, edition).amountUsd;
}

export function getWorkspacePlanLimits(workspaceId: string) {
  return getPlanLimits(getWorkspacePlanTier(workspaceId), getWorkspacePlanEdition(workspaceId));
}

export function getPlanCustomerLimit(tier: 'starter' | 'growth' | 'pro', edition: PlanEdition = 'standard'): number {
  return getPlanLimits(tier, edition).customers;
}

export function getPlanDailyScanLimit(tier: 'starter' | 'growth' | 'pro', edition: PlanEdition = 'standard'): number {
  return getPlanLimits(tier, edition).aiScansPerDay;
}

export function getPlanMonthlyMessageLimit(tier: 'starter' | 'growth' | 'pro', channel?: 'whatsapp' | 'email', edition: PlanEdition = 'standard'): number {
  const limits = getPlanLimits(tier, edition);
  if (channel === 'whatsapp') return limits.whatsappMessagesPerMonth;
  if (channel === 'email') return limits.emailMessagesPerMonth;
  return limits.aiRetentionMessagesPerMonth;
}

// In-memory usage trackers for rate and volume limit enforcement
export const workspaceDailyScans = new Map<string, { date: string; count: number }>();
export const workspaceMonthlyMessages = new Map<string, { month: string; whatsapp: number; email: number; total: number }>();
export const workspaceMonthlyImports = new Map<string, { month: string; csv: number; pdf: number }>();

export function getMonthKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function getUtcDateKey(now: Date | number = new Date()): string {
  const d = typeof now === 'number' ? new Date(now) : now;
  return d.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(now: Date | number = new Date()): string {
  const d = typeof now === 'number' ? new Date(now) : now;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0)).toISOString();
}

export interface DailyScanQuotaResult {
  allowed: boolean;
  tier: 'starter' | 'growth' | 'pro';
  edition: PlanEdition;
  limit: number;
  current: number;
  remaining: number;
  date: string;
  resetsAt: string;
  error?: string;
}

export function getDailyScanQuotaStatus(workspaceId: string, now: Date | number = new Date()): DailyScanQuotaResult {
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const maxScans = getPlanLimits(tier, edition).aiScansPerDay;
  const date = getUtcDateKey(now);
  const resetsAt = getNextUtcMidnightIso(now);
  const existing = workspaceDailyScans.get(workspaceId);
  const count = existing && existing.date === date ? existing.count : 0;
  const allowed = maxScans === Infinity || count < maxScans;
  const remaining = maxScans === Infinity ? Infinity : Math.max(0, maxScans - count);
  return {
    allowed,
    tier,
    edition,
    limit: maxScans,
    current: count,
    remaining,
    date,
    resetsAt,
    ...(allowed
      ? {}
      : {
          error: `Daily AI Employee scan limit reached (${count}/${maxScans}) for your ${tier.toUpperCase()} (${getEditionLabel(edition)}) plan. Quota resets at ${resetsAt}.`
        })
  };
}

/**
 * Atomically reserves one daily scan slot in Node's synchronous event loop
 * (zero awaits between check and increment, preventing concurrent request bypass).
 * Always pair with releaseDailyScanSlot(workspaceId, reservation.date) on failure/dedup.
 */
export function reserveDailyScanSlot(workspaceId: string, now: Date | number = new Date()): DailyScanQuotaResult {
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const maxScans = getPlanLimits(tier, edition).aiScansPerDay;
  const date = getUtcDateKey(now);
  const resetsAt = getNextUtcMidnightIso(now);

  let entry = workspaceDailyScans.get(workspaceId);
  if (!entry || entry.date !== date) {
    entry = { date, count: 0 };
    workspaceDailyScans.set(workspaceId, entry);
  }

  if (maxScans !== Infinity && entry.count >= maxScans) {
    return {
      allowed: false,
      tier,
      edition,
      limit: maxScans,
      current: entry.count,
      remaining: 0,
      date,
      resetsAt,
      error: `Daily AI Employee scan limit reached (${entry.count}/${maxScans}) for your ${tier.toUpperCase()} (${getEditionLabel(edition)}) plan. Quota resets at ${resetsAt}.`
    };
  }

  entry.count += 1;
  workspaceDailyScans.set(workspaceId, entry);
  const remaining = maxScans === Infinity ? Infinity : Math.max(0, maxScans - entry.count);
  return {
    allowed: true,
    tier,
    edition,
    limit: maxScans,
    current: entry.count,
    remaining,
    date,
    resetsAt
  };
}

/**
 * Refunds a reserved daily scan slot when a scan fails or is deduplicated.
 * Safe across UTC midnight rollover: ignores release if bucket date no longer matches.
 */
export function releaseDailyScanSlot(workspaceId: string, dateKey: string): void {
  const entry = workspaceDailyScans.get(workspaceId);
  if (!entry || entry.date !== dateKey) return;
  entry.count = Math.max(0, entry.count - 1);
  workspaceDailyScans.set(workspaceId, entry);
}

export function sendScanLimitReachedResponse(res: express.Response, quota: DailyScanQuotaResult) {
  return res.status(403).json({
    success: false,
    code: 'SCAN_LIMIT_REACHED',
    error: quota.error || 'Daily AI scan limit reached for your plan.',
    tier: quota.tier,
    edition: quota.edition,
    limit: quota.limit,
    current: quota.current,
    remaining: 0,
    resetsAt: quota.resetsAt
  });
}

export function checkAndRecordScanUsage(workspaceId: string, now: Date | number = new Date()): { allowed: boolean; limit: number; current: number; date: string; resetsAt: string; error?: string } {
  const res = reserveDailyScanSlot(workspaceId, now);
  return {
    allowed: res.allowed,
    limit: res.limit,
    current: res.current,
    date: res.date,
    resetsAt: res.resetsAt,
    error: res.error
  };
}

export function filterRecordsByHistoryWindow<T>(
  records: T[],
  getDateStr: (item: T) => string | undefined | null,
  historyDays: number
): T[] {
  if (!Number.isFinite(historyDays) || historyDays <= 0) return records;
  const cutoffMs = Date.now() - historyDays * 86400000;
  return records.filter((item) => {
    const raw = getDateStr(item);
    if (!raw) return true;
    const ms = new Date(raw).getTime();
    return Number.isNaN(ms) || ms >= cutoffMs;
  });
}

export function checkAndRecordMessageUsage(workspaceId: string, channel: 'whatsapp' | 'email'): { allowed: boolean; limit: number; current: number; error?: string } {
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const limits = getPlanLimits(tier, edition);
  const channelLimit = getPlanMonthlyMessageLimit(tier, channel, edition);
  const totalMonthlyLimit = limits.aiRetentionMessagesPerMonth;
  const monthKey = getMonthKey();
  const usage = workspaceMonthlyMessages.get(workspaceId) || { month: monthKey, whatsapp: 0, email: 0, total: 0 };
  if (usage.month !== monthKey) {
    usage.month = monthKey;
    usage.whatsapp = 0;
    usage.email = 0;
    usage.total = 0;
  }

  const currentChannelCount = channel === 'whatsapp' ? usage.whatsapp : usage.email;
  if (totalMonthlyLimit !== Infinity && usage.total >= totalMonthlyLimit) {
    return {
      allowed: false,
      limit: totalMonthlyLimit,
      current: usage.total,
      error: `Monthly retention message limit reached (${usage.total}/${totalMonthlyLimit}) for your ${tier.toUpperCase()} (${getEditionLabel(edition)}) plan. Upgrade to increase message capacity.`
    };
  }
  if (channelLimit !== Infinity && currentChannelCount >= channelLimit) {
    return {
      allowed: false,
      limit: channelLimit,
      current: currentChannelCount,
      error: `Monthly ${channel.toUpperCase()} message limit reached (${currentChannelCount}/${channelLimit}) for your ${tier.toUpperCase()} (${getEditionLabel(edition)}) plan. Upgrade to increase message capacity.`
    };
  }

  if (channel === 'whatsapp') usage.whatsapp++;
  else usage.email++;
  usage.total++;
  workspaceMonthlyMessages.set(workspaceId, usage);
  return { allowed: true, limit: totalMonthlyLimit, current: usage.total };
}

export function checkAndRecordImportUsage(workspaceId: string, type: 'csv' | 'pdf'): { allowed: boolean; limit: number; current: number; error?: string } {
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const limits = getPlanLimits(tier, edition);
  const limit = type === 'pdf' ? limits.pdfImportsPerMonth : limits.csvImportsPerMonth;
  const monthKey = getMonthKey();
  const usage = workspaceMonthlyImports.get(workspaceId) || { month: monthKey, csv: 0, pdf: 0 };
  if (usage.month !== monthKey) {
    usage.month = monthKey;
    usage.csv = 0;
    usage.pdf = 0;
  }

  const currentCount = type === 'pdf' ? usage.pdf : usage.csv;
  if (limit !== Infinity && currentCount >= limit) {
    return {
      allowed: false,
      limit,
      current: currentCount,
      error: `Monthly ${type.toUpperCase()} import limit reached (${currentCount}/${limit}) for your ${tier.toUpperCase()} (${getEditionLabel(edition)}) plan. Upgrade your plan to increase monthly imports.`
    };
  }

  if (type === 'pdf') usage.pdf++;
  else usage.csv++;
  workspaceMonthlyImports.set(workspaceId, usage);
  return { allowed: true, limit, current: currentCount + 1 };
}

/**
 * Refer & Earn System Schema & In-Memory Store
 */
export interface DbReferral {
  id: string;
  referrer_user_id: string;
  referrer_workspace_id: string;
  referral_code: string;
  referred_user_id?: string;
  referred_workspace_id?: string;
  referred_email?: string;
  status: 'CLICKED' | 'SIGNED_UP' | 'TRIALING' | 'QUALIFIED' | 'REWARDED' | 'REJECTED';
  reward_days: number;
  reward_applied: boolean;
  reward_applied_at?: string;
  rejection_reason?: string;
  created_at: string;
  updated_at: string;
}

export let referralsDatabase: DbReferral[] = [];

export function generateReferralCode(seedName?: string): string {
  const clean = (seedName || 'FOUNDER')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 7) || 'FOUNDER';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `CHURNVEDA-${clean}-${suffix}`;
}

/**
 * Authoritative Server-Side Trial & Subscription Access Control (Requirements 3, 4, 6)
 * TRIALING: Full MVP access
 * ACTIVE: Full access based on tier
 * TRIAL_EXPIRED: Product actions restricted, billing & view-only data accessible
 */
export function getWorkspaceAccessStatus(workspaceId: string): {
  status: 'trialing' | 'active' | 'trial_expired' | 'cancelled' | 'past_due';
  tier: 'starter' | 'growth' | 'pro';
  daysRemaining: number;
  trialEndsAt?: string;
  isAllowedAccess: boolean;
  message?: string;
} {
  const now = Date.now();
  const sub = subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  const user = usersDatabase.find(u => u.workspace_id === workspaceId);

  // Check active paid subscription (including period expiry enforcement)
  if (sub && sub.status === 'active') {
    const periodEndMs = user?.current_period_end ? new Date(user.current_period_end).getTime() : null;
    if (periodEndMs && !Number.isNaN(periodEndMs) && periodEndMs <= now) {
      sub.status = 'trial_expired';
      if (user) user.billing_status = 'trial_expired';
      return {
        status: 'trial_expired',
        tier: sub.tier || 'growth',
        daysRemaining: 0,
        trialEndsAt: user?.current_period_end,
        isAllowedAccess: false,
        message: 'Your subscription billing period has expired. Please renew to continue using Churnveda.'
      };
    }
    return {
      status: 'active',
      tier: sub.tier || 'growth',
      daysRemaining: periodEndMs ? Math.max(0, Math.ceil((periodEndMs - now) / 86400000)) : 0,
      isAllowedAccess: true
    };
  }

  // Explicitly block halted / cancelled / past_due / expired subscription records (no fallthrough!)
  if (sub && (sub.status === 'cancelled' || sub.status === 'halted' || sub.status === 'past_due' || sub.status === 'trial_expired')) {
    const mappedStatus = sub.status === 'halted' ? 'past_due' : sub.status;
    return {
      status: mappedStatus,
      tier: sub.tier || 'growth',
      daysRemaining: 0,
      trialEndsAt: sub.trial_ends_at,
      isAllowedAccess: false,
      message:
        mappedStatus === 'cancelled'
          ? 'Your subscription has been cancelled. Reactivate a plan to resume automated retention actions.'
          : mappedStatus === 'past_due'
            ? 'Your subscription payment failed or was halted. Update your payment method to restore access.'
            : 'Your 14-day free trial has ended. Choose a plan to continue using Churnveda.'
    };
  }

  // Active trial on subscription record
  if (sub && (sub.status === 'trialing' || sub.status === 'pending' || !sub.status)) {
    const endsAtMs = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : (now + 14 * 86400000);
    if (endsAtMs > now) {
      const daysRemaining = Math.max(0, Math.ceil((endsAtMs - now) / 86400000));
      return {
        status: 'trialing',
        tier: sub.tier || 'growth',
        daysRemaining,
        trialEndsAt: sub.trial_ends_at,
        isAllowedAccess: true
      };
    } else {
      sub.status = 'trial_expired';
      if (user) user.billing_status = 'trial_expired';
      return {
        status: 'trial_expired',
        tier: sub.tier || 'growth',
        daysRemaining: 0,
        trialEndsAt: sub.trial_ends_at,
        isAllowedAccess: false,
        message: 'Your 14-day free trial has ended. Choose a plan to continue using Churnveda.'
      };
    }
  }

  // Check user record directly if no sub record
  if (user) {
    if (user.billing_status === 'active') {
      const periodEndMs = user.current_period_end ? new Date(user.current_period_end).getTime() : null;
      if (periodEndMs && !Number.isNaN(periodEndMs) && periodEndMs <= now) {
        user.billing_status = 'trial_expired';
        return {
          status: 'trial_expired',
          tier: (user.selected_plan as any) || 'growth',
          daysRemaining: 0,
          trialEndsAt: user.current_period_end,
          isAllowedAccess: false,
          message: 'Your subscription billing period has expired. Please renew to continue.'
        };
      }
      return {
        status: 'active',
        tier: (user.selected_plan as any) || 'growth',
        daysRemaining: periodEndMs ? Math.max(0, Math.ceil((periodEndMs - now) / 86400000)) : 0,
        isAllowedAccess: true
      };
    }
    if (user.billing_status === 'cancelled' || user.billing_status === 'past_due' || user.billing_status === 'trial_expired') {
      return {
        status: user.billing_status,
        tier: (user.selected_plan as any) || 'growth',
        daysRemaining: 0,
        trialEndsAt: user.trial_end_date,
        isAllowedAccess: false,
        message:
          user.billing_status === 'cancelled'
            ? 'Your subscription has been cancelled. Reactivate a plan to resume access.'
            : user.billing_status === 'past_due'
              ? 'Your subscription payment is past due. Update your billing method to continue.'
              : 'Your 14-day free trial has ended. Choose a plan to continue using Churnveda.'
      };
    }
    const endsAtMs = user.trial_end_date ? new Date(user.trial_end_date).getTime() : (now + 14 * 86400000);
    if (endsAtMs > now) {
      const daysRemaining = Math.max(0, Math.ceil((endsAtMs - now) / 86400000));
      return {
        status: 'trialing',
        tier: (user.selected_plan as any) || 'growth',
        daysRemaining,
        trialEndsAt: user.trial_end_date,
        isAllowedAccess: true
      };
    } else {
      user.billing_status = 'trial_expired';
      return {
        status: 'trial_expired',
        tier: (user.selected_plan as any) || 'growth',
        daysRemaining: 0,
        trialEndsAt: user.trial_end_date,
        isAllowedAccess: false,
        message: 'Your 14-day free trial has ended. Choose a plan to continue using Churnveda.'
      };
    }
  }

  // Only allow default workspace fallback; unknown/unprovisioned workspaces fail closed
  if (workspaceId === 'ws-default') {
    return {
      status: 'trialing',
      tier: 'growth',
      daysRemaining: 14,
      isAllowedAccess: true
    };
  }
  return {
    status: 'trial_expired',
    tier: 'starter',
    daysRemaining: 0,
    isAllowedAccess: false,
    message: 'No active trial or subscription found for this workspace.'
  };
}

// 15A. Payment gateway integration removed — ready for PayU or another provider
const paymentGatewayDisabledHandler = (_req: express.Request, res: express.Response) => {
  return res.status(503).json({
    success: false,
    code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
    error: 'Online payment checkout is currently unavailable while a new payment provider is configured.'
  });
};

app.post('/api/create-order', requireAuth, paymentGatewayDisabledHandler);
app.post('/api/verify-payment', requireAuth, paymentGatewayDisabledHandler);
app.post('/api/create-subscription', requireAuth, paymentGatewayDisabledHandler);
app.post('/api/create-checkout-session', requireAuth, paymentGatewayDisabledHandler);
app.post('/api/billing/trial-verification-order', paymentGatewayDisabledHandler);
app.post('/api/billing/verify-trial-payment', paymentGatewayDisabledHandler);
app.post('/api/billing/retry-mandate', requireAuth, paymentGatewayDisabledHandler);
app.post('/api/billing/activate-subscription', requireAuth, paymentGatewayDisabledHandler);

// 15A2. Cashfree Payment Gateway (PG v2025-01-01) — Ready when CASHFREE_APP_ID & CASHFREE_SECRET_KEY are set
const pendingCashfreeOrders = new Map<
  string,
  {
    orderId: string;
    workspaceId: string;
    userId: string;
    tier: 'starter' | 'growth' | 'pro';
    billingCycle: 'monthly' | 'annual';
    planId: string;
    currency: CashfreeCurrency;
    expectedAmount: number;
    expectedUsd: number;
    expectedInr: number;
    createdAt: string;
  }
>();

async function activateWorkspaceFromCashfreePayment(params: {
  orderId: string;
  cfPaymentId?: string;
  workspaceId: string;
  userId?: string;
  tier: 'starter' | 'growth' | 'pro';
  billingCycle: 'monthly' | 'annual';
  currency: CashfreeCurrency;
  paidAmount: number;
  paymentMethodType?: string;
  cashfreeSubscriptionId?: string;
  cfSubscriptionId?: string;
  cashfreePlanId?: string;
  isRenewal?: boolean;
  eventTimeIso?: string;
  rawEvent?: any;
  source: 'verify_endpoint' | 'webhook' | 'subscription_webhook' | 'subscription_verify';
}): Promise<{ alreadyProcessed: boolean; subscription: DbSubscription; paymentId: string }> {
  const billingPlan = getAuthoritativeBillingPlan(params.tier, params.billingCycle, 'standard');
  const paymentRef = params.cfPaymentId ? `cf_pay_${params.cfPaymentId}` : `cf_ord_${params.orderId}`;
  const idempotencyKey = params.cashfreeSubscriptionId && params.cfPaymentId
    ? `cashfree_sub_pay:${params.cashfreeSubscriptionId}:${params.cfPaymentId}`
    : `cashfree_paid:${params.orderId}`;

  const isNew = await db.webhookEvents.recordIfNew(
    paymentRef,
    params.source === 'subscription_webhook'
      ? 'CASHFREE_SUBSCRIPTION_PAYMENT_SUCCESS'
      : params.source === 'webhook'
        ? 'CASHFREE_PAYMENT_SUCCESS_WEBHOOK'
        : 'CASHFREE_ORDER_VERIFIED',
    idempotencyKey,
    {
      orderId: params.orderId,
      cashfreeSubscriptionId: params.cashfreeSubscriptionId || null,
      cfPaymentId: params.cfPaymentId || null,
      tier: params.tier,
      billingCycle: params.billingCycle,
      currency: params.currency,
      paidAmount: params.paidAmount,
      source: params.source
    },
    params.workspaceId
  );

  const existingSub = subscriptionsDatabase.find(s => s.workspace_id === params.workspaceId);
  if (
    !isNew &&
    existingSub &&
    existingSub.payment_verification_status === 'verified' &&
    ((params.isRenewal && existingSub.payment_id === paymentRef) ||
      (!params.isRenewal && (existingSub.razorpay_verification_order_id === params.orderId || existingSub.payment_id === paymentRef)))
  ) {
    return { alreadyProcessed: true, subscription: existingSub, paymentId: existingSub.payment_id || paymentRef };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const incomingEventIso = params.eventTimeIso || nowIso;
  const incomingEventMs = new Date(incomingEventIso).getTime();
  const existingLastEventStr = (existingSub as any)?.last_webhook_event_at;
  const existingLastEventMs = existingLastEventStr ? new Date(existingLastEventStr).getTime() : 0;

  // Never allow a delayed out-of-order payment webhook to resurrect a newer cancellation or rewind last_webhook_event_at.
  if (
    existingSub &&
    existingSub.status === 'cancelled' &&
    Number.isFinite(incomingEventMs) &&
    Number.isFinite(existingLastEventMs) &&
    existingLastEventMs > 0 &&
    incomingEventMs < existingLastEventMs
  ) {
    return { alreadyProcessed: true, subscription: existingSub, paymentId: existingSub.payment_id || paymentRef };
  }

  const nextLastWebhookEventAt =
    Number.isFinite(existingLastEventMs) &&
    existingLastEventMs > 0 &&
    (!Number.isFinite(incomingEventMs) || existingLastEventMs > incomingEventMs)
      ? existingLastEventStr
      : incomingEventIso;

  const periodDays = params.billingCycle === 'annual' ? 365 : 30;
  // On verified renewals, extend from the later of now or existing active period end so early charges preserve full time.
  let basePeriodMs = now.getTime();
  if (params.isRenewal && existingSub) {
    const prevEndStr = (existingSub as any).current_period_end || existingSub.next_billing_at;
    const prevEndMs = prevEndStr ? new Date(prevEndStr).getTime() : 0;
    if (Number.isFinite(prevEndMs) && prevEndMs > basePeriodMs) {
      basePeriodMs = prevEndMs;
    }
  }
  const nextBillingIso = new Date(basePeriodMs + periodDays * 86400000).toISOString();

  let userRecord =
    (params.userId ? usersDatabase.find(u => u.id === params.userId) : undefined) ||
    usersDatabase.find(u => u.workspace_id === params.workspaceId);
  if (!userRecord && params.userId) {
    userRecord = ((await db.users.getById(params.userId).catch(() => null)) as DbUser | null) || undefined;
  }

  const resolvedCashfreePlanId = params.cashfreePlanId || existingSub?.cashfree_plan_id || resolveCashfreePlanId(params.tier, params.billingCycle) || undefined;
  const resolvedCashfreeSubId = params.cashfreeSubscriptionId || (existingSub as any)?.cashfree_subscription_id || undefined;
  const resolvedCfSubId = params.cfSubscriptionId || (existingSub as any)?.cf_subscription_id || undefined;

  const updatedSub: DbSubscription = {
    ...(existingSub || {
      id: `sub_cf_${params.workspaceId}`,
      created_at: nowIso
    }),
    id: existingSub?.id || `sub_cf_${params.workspaceId}`,
    workspace_id: params.workspaceId,
    user_id: userRecord?.id || params.userId || existingSub?.user_id || '',
    email: userRecord?.email || existingSub?.email || '',
    tier: params.tier,
    plan_edition: 'standard',
    billing_cycle: params.billingCycle,
    billing_interval: params.billingCycle,
    billing_plan_id: billingPlan.id,
    razorpay_plan_id: '',
    currency: params.currency,
    amount: params.paidAmount,
    amount_usd: billingPlan.amount_usd,
    amount_inr: billingPlan.amount_inr,
    payment_id: paymentRef,
    payment_provider: 'cashfree',
    provider_subscription_id: resolvedCashfreeSubId,
    provider_plan_id: resolvedCashfreePlanId,
    provider_order_id: params.orderId,
    provider_payment_id: paymentRef,
    cashfree_subscription_id: resolvedCashfreeSubId,
    cf_subscription_id: resolvedCfSubId,
    cashfree_plan_id: resolvedCashfreePlanId,
    cashfree_order_id: params.orderId,
    cashfree_payment_id: paymentRef,
    current_period_end: nextBillingIso,
    status: 'active',
    subscription_status: 'active',
    autopay_status: 'active',
    payment_method_type: params.paymentMethodType || 'cashfree',
    billing_frequency: params.billingCycle,
    next_billing_at: nextBillingIso,
    mandate_authorized_at: existingSub?.mandate_authorized_at || nowIso,
    payment_verification_status: 'verified',
    razorpay_verification_order_id: params.orderId,
    razorpay_verification_payment_id: paymentRef,
    refunded_amount: params.isRenewal ? 0 : ((existingSub as any)?.refunded_amount ?? 0),
    last_webhook_event_at: nextLastWebhookEventAt,
    consent_accepted_at: existingSub?.consent_accepted_at || nowIso,
    updated_at: nowIso
  } as any;

  const updatedUser: DbUser | null = userRecord
    ? {
        ...userRecord,
        selected_plan: params.tier,
        plan_edition: 'standard',
        plan_price: billingPlan.amount_usd,
        billing_plan_id: billingPlan.id,
        billing_status: 'active',
        payment_status: 'paid',
        autopay_status: 'active',
        subscription_start_date: userRecord.subscription_start_date || nowIso,
        current_period_end: nextBillingIso,
        payment_provider: 'cashfree',
        provider_subscription_id: resolvedCashfreeSubId || userRecord.provider_subscription_id,
        provider_plan_id: resolvedCashfreePlanId || userRecord.provider_plan_id,
        cashfree_subscription_id: resolvedCashfreeSubId || userRecord.cashfree_subscription_id,
        cashfree_plan_id: resolvedCashfreePlanId || userRecord.cashfree_plan_id,
        updated_at: nowIso
      }
    : null;

  const paymentRow: DbSubscriptionPayment = {
    id: `pay_${crypto.randomBytes(8).toString('hex')}`,
    workspace_id: params.workspaceId,
    user_id: userRecord?.id || params.userId,
    subscription_id: updatedSub.id,
    razorpay_payment_id: paymentRef,
    payment_provider: 'cashfree',
    provider_payment_id: paymentRef,
    provider_order_id: params.orderId,
    provider_subscription_id: resolvedCashfreeSubId,
    cashfree_payment_id: paymentRef,
    cashfree_order_id: params.orderId,
    cashfree_subscription_id: resolvedCashfreeSubId,
    currency: params.currency,
    amount_usd: billingPlan.amount_usd,
    amount_cents: billingPlan.amount_cents,
    converted_inr_amount: params.currency === 'INR' ? params.paidAmount : billingPlan.amount_inr,
    settlement_status: 'settled',
    refunded_amount: 0,
    raw_event: params.rawEvent || { provider: 'cashfree', orderId: params.orderId, source: params.source },
    created_at: nowIso,
    updated_at: nowIso
  };

  // Persist all authoritative billing state BEFORE mutating in-memory caches; roll back webhook_events on failure so provider retries succeed.
  try {
    await db.subscriptions.upsert(updatedSub as any);
    if (updatedUser) {
      await db.users.upsert(updatedUser as any);
    }
    await db.subscriptionPayments.recordPayment(paymentRow);
  } catch (dbErr) {
    if (isNew) {
      await db.webhookEvents.deleteByIdempotencyKey(idempotencyKey).catch(() => {});
    }
    throw dbErr;
  }

  const subIdx = subscriptionsDatabase.findIndex(s => s.workspace_id === params.workspaceId);
  if (subIdx >= 0) subscriptionsDatabase[subIdx] = updatedSub;
  else subscriptionsDatabase.push(updatedSub);

  if (userRecord && updatedUser) {
    Object.assign(userRecord, updatedUser);
  }

  const existingPayIdx = subscriptionPaymentsDatabase.findIndex(p => p.razorpay_payment_id === paymentRef);
  if (existingPayIdx >= 0) subscriptionPaymentsDatabase[existingPayIdx] = paymentRow;
  else subscriptionPaymentsDatabase.push(paymentRow);

  await syncSubscriptionToFirestore({
    userId: userRecord?.id || params.userId || '',
    workspaceId: params.workspaceId,
    tier: params.tier,
    billingCycle: params.billingCycle,
    status: 'active'
  }).catch(() => {});

  await db.auditLogs.record({
    workspaceId: params.workspaceId,
    actorId: userRecord?.id || params.userId || 'cashfree_webhook',
    actorEmail: userRecord?.email || 'system@cashfree.webhook',
    action: params.isRenewal ? 'billing.cashfree_renewal_verified' : 'billing.cashfree_payment_verified',
    targetType: 'subscription',
    targetId: resolvedCashfreeSubId || params.orderId,
    metadata: {
      provider: 'cashfree',
      orderId: params.orderId,
      cashfreeSubscriptionId: resolvedCashfreeSubId || null,
      paymentRef,
      tier: params.tier,
      billingCycle: params.billingCycle,
      currency: params.currency,
      paidAmount: params.paidAmount,
      isRenewal: Boolean(params.isRenewal),
      nextBillingAt: nextBillingIso,
      source: params.source
    }
  });

  pendingCashfreeOrders.delete(params.orderId);
  return { alreadyProcessed: false, subscription: updatedSub, paymentId: paymentRef };
}

// Public safe status (never leaks credentials)
app.get('/api/billing/cashfree/status', (_req, res) => {
  res.json({
    success: true,
    ...getCashfreePublicStatus()
  });
});

// Create server-verified Cashfree PG order (never trusts client-supplied amount)
app.post('/api/billing/cashfree/create-order', requireAuth, async (req, res) => {
  try {
    const cfg = getCashfreeConfig();
    if (!cfg.configured) {
      return res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        provider: 'cashfree',
        error: 'Cashfree credentials (CASHFREE_APP_ID and CASHFREE_SECRET_KEY) are not configured yet.'
      });
    }

    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;

    const requestedEdition = req.body?.planEdition ?? req.body?.plan_edition;
    if (requestedEdition && normalizePlanEdition(requestedEdition, 'standard') === 'founding') {
      return res.status(403).json({
        success: false,
        code: 'FOUNDING_ELIGIBILITY_UNAVAILABLE',
        error: 'Founding Member Edition pricing has been discontinued. Standard plans are available at regular pricing.'
      });
    }

    const rawTier = String(req.body?.tier || authUser.selected_plan || 'starter').trim().toLowerCase();
    const tier = normalizePlanTier(rawTier);
    if (!['starter', 'growth', 'pro'].includes(tier)) {
      return res.status(400).json({ success: false, error: 'Invalid plan tier.' });
    }

    const rawCycle = String(req.body?.billingCycle || req.body?.billing_cycle || 'monthly').trim().toLowerCase();
    const billingCycle: 'monthly' | 'annual' = rawCycle === 'annual' || rawCycle === 'yearly' ? 'annual' : 'monthly';

    const rawCurrency = req.body?.currency !== undefined && req.body?.currency !== null && String(req.body.currency).trim() !== ''
      ? req.body.currency
      : 'INR';
    const currency = parseCashfreeOrderCurrency(rawCurrency);
    if (!currency) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_CURRENCY',
        error: `Unsupported Cashfree order currency: ${String(rawCurrency)}. Only INR and USD are supported.`
      });
    }

    const customerPhone = sanitizeCashfreePhone(req.body?.customerPhone ?? req.body?.phone ?? (authUser as any).phone);
    if (!customerPhone) {
      return res.status(400).json({
        success: false,
        code: 'CUSTOMER_PHONE_REQUIRED',
        error: 'Please enter a valid phone number (10–15 digits) for Cashfree checkout verification.'
      });
    }

    const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');
    const cashfreePlanId = resolveCashfreePlanId(tier, billingCycle, cfg.mode);
    const orderAmount = currency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;
    const orderId = buildCashfreeOrderId(workspaceId, tier, billingCycle);
    const canonicalBase = resolveCanonicalSiteUrl();
    const returnUrl = `${canonicalBase}/?view=billing&cf_order_id={order_id}`;
    const notifyUrl = `${canonicalBase}/api/billing/cashfree/webhook`;

    const cfOrder = await createCashfreeOrder({
      orderId,
      orderAmount,
      orderCurrency: currency,
      customerId: authUser.id,
      customerEmail: authUser.email,
      customerName: authUser.full_name || authUser.company_name || 'Churnveda Customer',
      customerPhone,
      returnUrl,
      notifyUrl,
      orderNote: `Churnveda ${tier.toUpperCase()} (${billingCycle})`,
      orderTags: {
        workspace_id: workspaceId,
        user_id: authUser.id,
        tier,
        billing_cycle: billingCycle,
        plan_id: billingPlan.id,
        ...(cashfreePlanId ? { cashfree_plan_id: cashfreePlanId } : {}),
        currency
      }
    });

    pendingCashfreeOrders.set(orderId, {
      orderId,
      workspaceId,
      userId: authUser.id,
      tier,
      billingCycle,
      planId: billingPlan.id,
      currency,
      expectedAmount: orderAmount,
      expectedUsd: billingPlan.amount_usd,
      expectedInr: billingPlan.amount_inr,
      createdAt: new Date().toISOString()
    });

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'billing.cashfree_order_created',
      targetType: 'order',
      targetId: orderId,
      metadata: {
        provider: 'cashfree',
        mode: cfg.mode,
        tier,
        billingCycle,
        planId: billingPlan.id,
        currency,
        amount: orderAmount
      }
    });

    return res.status(201).json({
      success: true,
      provider: 'cashfree',
      mode: cfg.mode,
      orderId: cfOrder.order_id,
      paymentSessionId: cfOrder.payment_session_id,
      amount: orderAmount,
      currency,
      tier,
      billingCycle,
      planId: billingPlan.id,
      cashfreePlanId,
      returnUrl
    });
  } catch (err: any) {
    if (isCashfreeCurrencyNotEnabledError(err) || err?.code === 'CURRENCY_NOT_ENABLED') {
      const cfgMode = getCashfreeConfig().mode;
      const reqCurrency: CashfreeCurrency = String(req.body?.currency || 'INR').trim().toUpperCase() === 'USD' ? 'USD' : 'INR';
      markCashfreeCurrencyUnsupported(cfgMode, reqCurrency);
      const statusInfo = getCashfreePublicStatus();
      console.warn(`[Cashfree Create Order] Currency ${reqCurrency} is not enabled for this merchant account (${cfgMode}).`);
      return res.status(400).json({
        success: false,
        code: 'CURRENCY_NOT_ENABLED',
        currency: reqCurrency,
        supportedCurrencies: statusInfo.supportedCurrencies,
        error: `${reqCurrency} is not enabled for this Cashfree merchant account yet. Switch to INR to pay now, or enable ${reqCurrency} (International Payments) in your Cashfree Dashboard.`
      });
    }
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    console.error('[Cashfree Create Order Error]:', err?.message);
    return res.status(status).json({
      success: false,
      code: err?.code || 'CASHFREE_ORDER_ERROR',
      error: sanitizeErrorMessage(err?.message || 'Unable to create Cashfree payment order.')
    });
  }
});

// Verify Cashfree order status server-side directly against Cashfree API
app.post('/api/billing/cashfree/verify-order', requireAuth, async (req, res) => {
  try {
    const cfg = getCashfreeConfig();
    if (!cfg.configured) {
      return res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        provider: 'cashfree',
        error: 'Cashfree credentials are not configured yet.'
      });
    }

    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const orderId = String(req.body?.orderId || req.body?.order_id || '').trim();
    if (!isValidCashfreeOrderId(orderId)) {
      return res.status(400).json({ success: false, error: 'Invalid Cashfree order ID.' });
    }

    const tracked = pendingCashfreeOrders.get(orderId);
    if (tracked && tracked.workspaceId !== workspaceId) {
      return res.status(403).json({ success: false, error: 'This payment order belongs to a different workspace.' });
    }

    const cfOrder = await fetchCashfreeOrder(orderId);
    const taggedWorkspace = cfOrder.order_tags?.workspace_id;
    if (!tracked && taggedWorkspace !== workspaceId) {
      return res.status(403).json({ success: false, error: 'Order workspace verification failed.' });
    }
    if (taggedWorkspace && taggedWorkspace !== workspaceId) {
      return res.status(403).json({ success: false, error: 'Order workspace mismatch.' });
    }
    if (/^cv_(?:str|grw|ent)[my]_/i.test(orderId) && !verifyCashfreeOrderWorkspaceHash(orderId, workspaceId)) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Order ID does not belong to this workspace.' });
    }

    if (cfOrder.order_status !== 'PAID') {
      return res.status(402).json({
        success: false,
        verified: false,
        orderStatus: cfOrder.order_status,
        error: `Payment is not completed yet (status: ${cfOrder.order_status}).`
      });
    }

    const tier = normalizePlanTier(tracked?.tier || cfOrder.order_tags?.tier || authUser.selected_plan || 'starter');
    const billingCycle: 'monthly' | 'annual' =
      (tracked?.billingCycle || cfOrder.order_tags?.billing_cycle) === 'annual' ? 'annual' : 'monthly';
    const currency = parseCashfreeOrderCurrency(cfOrder.order_currency);
    if (!currency) {
      return res.status(400).json({
        success: false,
        verified: false,
        code: 'INVALID_CURRENCY',
        error: `Unsupported Cashfree order currency: ${String(cfOrder.order_currency || 'unknown')}.`
      });
    }
    const taggedCurrency = cfOrder.order_tags?.currency ? parseCashfreeOrderCurrency(cfOrder.order_tags.currency) : null;
    if (cfOrder.order_tags?.currency && taggedCurrency !== currency) {
      return res.status(400).json({
        success: false,
        verified: false,
        code: 'CURRENCY_MISMATCH',
        error: 'Verified Cashfree order currency does not match the tagged currency.'
      });
    }
    const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');
    const expectedAmount = currency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;

    if (Math.abs(Number(cfOrder.order_amount) - expectedAmount) > 0.01) {
      return res.status(400).json({
        success: false,
        verified: false,
        code: 'AMOUNT_MISMATCH',
        error: 'Verified Cashfree payment amount does not match the authoritative plan price.'
      });
    }

    const payments = await fetchCashfreeOrderPayments(orderId);
    const successPayment = payments.find(p => p.payment_status === 'SUCCESS') || payments[0];

    const activated = await activateWorkspaceFromCashfreePayment({
      orderId,
      cfPaymentId: successPayment?.cf_payment_id ? String(successPayment.cf_payment_id) : undefined,
      workspaceId,
      userId: authUser.id,
      tier,
      billingCycle,
      currency,
      paidAmount: Number(cfOrder.order_amount),
      paymentMethodType: successPayment?.payment_group || 'cashfree',
      rawEvent: { cfOrder, successPayment },
      source: 'verify_endpoint'
    });

    return res.json({
      success: true,
      verified: true,
      alreadyProcessed: activated.alreadyProcessed,
      paymentId: activated.paymentId,
      subscription: activated.subscription,
      tier,
      billingCycle,
      planEdition: 'standard',
      message: `Payment verified via Cashfree. Your ${tier.toUpperCase()} (${billingCycle}) plan is now active.`
    });
  } catch (err: any) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    console.error('[Cashfree Verify Order Error]:', err?.message);
    return res.status(status).json({
      success: false,
      code: err?.code || 'CASHFREE_VERIFY_ERROR',
      error: sanitizeErrorMessage(err?.message || 'Unable to verify Cashfree payment.')
    });
  }
});

// Cashfree PG Webhook (HMAC-SHA256 verified with replay protection + idempotency)
app.post('/api/billing/cashfree/webhook', async (req, res) => {
  try {
    const cfg = getCashfreeConfig();
    if (!cfg.webhookSecret) {
      return res.status(503).json({
        success: false,
        code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        error: 'Cashfree webhook secret is not configured.'
      });
    }

    const rawBodyBuf = (req as any).rawBody;
    if (!Buffer.isBuffer(rawBodyBuf)) {
      return res.status(400).json({
        success: false,
        code: 'RAW_BODY_REQUIRED',
        error: 'Raw webhook request body is required for signature verification.'
      });
    }
    const rawBody: Buffer = rawBodyBuf;
    const timestamp = req.headers['x-webhook-timestamp'] as string | undefined;
    const signature = req.headers['x-webhook-signature'] as string | undefined;

    const sigCheck = verifyCashfreeWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secret: cfg.webhookSecret
    });

    if (!sigCheck.valid) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: `Cashfree webhook signature verification failed (${sigCheck.reason}).`
      });
    }

    const eventType = String(req.body?.type || '').trim();
    const orderData = req.body?.data?.order || {};
    const paymentData = req.body?.data?.payment || {};
    const refundData = req.body?.data?.refund || {};
    const orderId = String(orderData.order_id || refundData.order_id || '').trim();
    const eventTimeTag = String(req.body?.event_time || timestamp || '');

    if (eventType === 'PAYMENT_SUCCESS_WEBHOOK' && isValidCashfreeOrderId(orderId)) {
      const tracked = pendingCashfreeOrders.get(orderId);
      let workspaceId = tracked?.workspaceId || orderData.order_tags?.workspace_id || '';
      let userId = tracked?.userId || orderData.order_tags?.user_id || '';
      let rawTier = tracked?.tier || orderData.order_tags?.tier || '';
      let rawCycle = String(tracked?.billingCycle || orderData.order_tags?.billing_cycle || '').trim().toLowerCase();
      let verifiedAmount = Number(paymentData.payment_amount ?? orderData.order_amount ?? 0);
      let rawCurrency: unknown = paymentData.payment_currency || orderData.order_currency || '';

      // If Cashfree API credentials are configured and tags are missing, re-fetch order server-side as source of truth
      if (cfg.configured && (!workspaceId || !rawTier)) {
        const remoteOrder = await fetchCashfreeOrder(orderId);
        if (remoteOrder.order_status !== 'PAID') {
          return res.json({ success: true, ignored: true, reason: 'order_not_paid' });
        }
        workspaceId = workspaceId || remoteOrder.order_tags?.workspace_id || '';
        userId = userId || remoteOrder.order_tags?.user_id || '';
        rawTier = rawTier || remoteOrder.order_tags?.tier || '';
        rawCycle = rawCycle || String(remoteOrder.order_tags?.billing_cycle || '').trim().toLowerCase();
        verifiedAmount = Number(remoteOrder.order_amount);
        rawCurrency = remoteOrder.order_currency || rawCurrency;
      }

      if (!workspaceId || !['starter', 'growth', 'pro'].includes(rawTier)) {
        return res.status(400).json({ success: false, error: 'Missing authoritative workspace or tier tags on order.' });
      }
      if (/^cv_(?:str|grw|ent)[my]_/i.test(orderId) && !verifyCashfreeOrderWorkspaceHash(orderId, workspaceId)) {
        return res.status(403).json({
          success: false,
          code: 'WORKSPACE_MISMATCH',
          error: 'Order ID workspace hash does not match order_tags.workspace_id.'
        });
      }
      if (rawCycle !== 'monthly' && rawCycle !== 'annual') {
        return res.status(400).json({
          success: false,
          code: 'INVALID_BILLING_CYCLE',
          error: `Invalid billing cycle tag: ${rawCycle || 'missing'}.`
        });
      }
      const currency = parseCashfreeOrderCurrency(rawCurrency);
      if (!currency) {
        return res.status(400).json({
          success: false,
          code: 'INVALID_CURRENCY',
          error: `Unsupported webhook currency: ${String(rawCurrency || 'missing')}.`
        });
      }
      if (
        paymentData.payment_currency &&
        orderData.order_currency &&
        parseCashfreeOrderCurrency(paymentData.payment_currency) !== parseCashfreeOrderCurrency(orderData.order_currency)
      ) {
        return res.status(400).json({
          success: false,
          code: 'CURRENCY_MISMATCH',
          error: 'Payment currency does not match order currency.'
        });
      }

      const tier = normalizePlanTier(rawTier);
      const billingCycle: 'monthly' | 'annual' = rawCycle;
      const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');
      const expectedAmount = currency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;

      if (Math.abs(verifiedAmount - expectedAmount) > 0.01) {
        return res.status(400).json({ success: false, code: 'AMOUNT_MISMATCH', error: 'Webhook amount mismatch.' });
      }

      const activated = await activateWorkspaceFromCashfreePayment({
        orderId,
        cfPaymentId: paymentData.cf_payment_id ? String(paymentData.cf_payment_id) : undefined,
        workspaceId,
        userId: userId || undefined,
        tier,
        billingCycle,
        currency,
        paidAmount: verifiedAmount,
        paymentMethodType: paymentData.payment_group || 'cashfree',
        rawEvent: req.body,
        source: 'webhook'
      });

      return res.json({ success: true, handled: eventType, orderId, alreadyProcessed: activated.alreadyProcessed });
    }

    if (
      eventType === 'PAYMENT_PENDING_WEBHOOK' ||
      eventType === 'PAYMENT_FAILED_WEBHOOK' ||
      eventType === 'PAYMENT_USER_DROPPED_WEBHOOK'
    ) {
      const wsId = orderData.order_tags?.workspace_id || pendingCashfreeOrders.get(orderId)?.workspaceId || 'unknown';
      const cfPayId = paymentData.cf_payment_id ? String(paymentData.cf_payment_id) : orderId || 'unknown';
      const idemKey = `cashfree_${eventType.toLowerCase()}:${orderId || 'unknown'}:${cfPayId}`;
      const isNew = await db.webhookEvents.recordIfNew(
        `cf_${eventType.toLowerCase()}_${cfPayId}`,
        `CASHFREE_${eventType}`,
        idemKey,
        { orderId, cfPaymentId: paymentData.cf_payment_id || null, paymentMessage: paymentData.payment_message || null },
        wsId !== 'unknown' ? wsId : undefined
      );
      if (isNew) {
        const action =
          eventType === 'PAYMENT_PENDING_WEBHOOK'
            ? 'billing.cashfree_payment_pending'
            : eventType === 'PAYMENT_FAILED_WEBHOOK'
              ? 'billing.cashfree_payment_failed'
              : 'billing.cashfree_payment_dropped';
        await db.auditLogs.record({
          workspaceId: wsId,
          actorId: 'cashfree_webhook',
          actorEmail: 'system@cashfree.webhook',
          action,
          targetType: 'order',
          targetId: orderId || 'unknown',
          metadata: { provider: 'cashfree', eventType, paymentMessage: paymentData.payment_message || null, eventTime: eventTimeTag }
        });
      }
      return res.json({ success: true, handled: eventType, orderId, duplicate: !isNew });
    }

    if (eventType === 'REFUND_STATUS_WEBHOOK') {
      const refundId = String(refundData.cf_refund_id || refundData.refund_id || `ref_${orderId || 'unknown'}`).trim();
      const refundStatus = String(refundData.refund_status || '').trim().toUpperCase();
      const refundAmountRaw = refundData.refund_amount;
      const refundAmountNum = refundAmountRaw !== undefined && refundAmountRaw !== null ? Number(refundAmountRaw) : NaN;
      const wsId = orderData.order_tags?.workspace_id || refundData.order_tags?.workspace_id || 'unknown';
      const idemKey = `cashfree_refund:${refundId}:${refundStatus}`;
      const isNew = await db.webhookEvents.recordIfNew(
        `cf_ref_${refundId}_${refundStatus.toLowerCase()}`,
        'CASHFREE_REFUND_STATUS_WEBHOOK',
        idemKey,
        { orderId, refundId, refundStatus, refundAmount: Number.isFinite(refundAmountNum) ? refundAmountNum : null },
        wsId !== 'unknown' ? wsId : undefined
      );

      let accessRevoked = false;
      let refundType: 'full' | 'partial' | 'unknown' = 'unknown';
      if (isNew && refundStatus === 'SUCCESS') {
        try {
          const explicitPayRef = refundData.cf_payment_id ? `cf_pay_${refundData.cf_payment_id}` : '';
          const payByOrder =
            (explicitPayRef
              ? subscriptionPaymentsDatabase.find((p) => p.razorpay_payment_id === explicitPayRef || p.cashfree_payment_id === explicitPayRef)
              : undefined) ||
            (orderId
              ? subscriptionPaymentsDatabase.find((p) => p.cashfree_order_id === orderId || p.provider_order_id === orderId || (p.raw_event as any)?.orderId === orderId)
              : undefined);
          const matchedSub =
            (payByOrder ? subscriptionsDatabase.find((s) => s.workspace_id === payByOrder.workspace_id) : undefined) ||
            subscriptionsDatabase.find(
              (s) =>
                (orderId && (s.razorpay_verification_order_id === orderId || (s as any).cashfree_order_id === orderId)) ||
                (wsId !== 'unknown' && s.workspace_id === wsId && s.razorpay_verification_order_id === orderId)
            );
          const targetWs = payByOrder?.workspace_id || matchedSub?.workspace_id || (wsId !== 'unknown' ? wsId : '');
          if (targetWs && (!orderId || !/^cv_(?:str|grw|ent)[my]_/i.test(orderId) || verifyCashfreeOrderWorkspaceHash(orderId, targetWs))) {
            const paymentRef =
              payByOrder?.razorpay_payment_id ||
              explicitPayRef ||
              (orderId && matchedSub && matchedSub.razorpay_verification_order_id === orderId ? matchedSub.payment_id : '') ||
              (orderId ? `cf_ord_${orderId}` : '');
            const nowIso = new Date().toISOString();
            const payRow =
              payByOrder ||
              (paymentRef
                ? subscriptionPaymentsDatabase.find((p) => p.razorpay_payment_id === paymentRef || p.cashfree_payment_id === paymentRef)
                : undefined);

            const isCurrentActivePayment = Boolean(
              matchedSub && (!paymentRef || matchedSub.payment_id === paymentRef || matchedSub.razorpay_verification_order_id === orderId)
            );

            // Determine original paid amount in the refund's currency to distinguish full vs partial refund
            const refundCurrency = parseCashfreeOrderCurrency(refundData.refund_currency || payRow?.currency || (matchedSub as any)?.currency);
            const originalPaidAmount = Number(
              refundCurrency === 'INR'
                ? (payRow?.converted_inr_amount ?? (matchedSub as any)?.amount_inr ?? (matchedSub as any)?.amount ?? 0)
                : (payRow?.amount_usd ?? (matchedSub as any)?.amount_usd ?? (matchedSub as any)?.amount ?? 0)
            );
            const prevRefunded = Number(payRow?.refunded_amount ?? (isCurrentActivePayment ? (matchedSub as any)?.refunded_amount : 0) ?? 0);
            const cumulativeRefunded = Number.isFinite(refundAmountNum) && refundAmountNum > 0
              ? Number((prevRefunded + refundAmountNum).toFixed(2))
              : originalPaidAmount;
            const isFullRefund =
              !Number.isFinite(refundAmountNum) ||
              originalPaidAmount <= 0 ||
              cumulativeRefunded >= originalPaidAmount - 0.01;
            refundType = isFullRefund ? 'full' : 'partial';

            const newSettlementStatus: DbSubscriptionPayment['settlement_status'] = isFullRefund ? 'refunded' : 'partially_refunded';
            if (paymentRef) {
              await db.subscriptionPayments.updateSettlement(paymentRef, {
                settlement_status: newSettlementStatus,
                refunded_amount: cumulativeRefunded,
                last_refund_id: refundId
              });
            }

            let nextSub: DbSubscription | null = null;
            if (matchedSub && isCurrentActivePayment) {
              const incomingMs = eventTimeTag ? new Date(eventTimeTag).getTime() : NaN;
              const prevMs = (matchedSub as any).last_webhook_event_at ? new Date((matchedSub as any).last_webhook_event_at).getTime() : 0;
              const monotonicEventAt =
                Number.isFinite(prevMs) && prevMs > 0 && (!Number.isFinite(incomingMs) || prevMs > incomingMs)
                  ? (matchedSub as any).last_webhook_event_at
                  : (eventTimeTag || nowIso);
              nextSub = {
                ...matchedSub,
                refunded_amount: cumulativeRefunded,
                last_webhook_event_at: monotonicEventAt,
                updated_at: nowIso,
                ...(isFullRefund
                  ? {
                      status: 'cancelled' as const,
                      subscription_status: 'cancelled',
                      autopay_status: 'cancelled' as const,
                      payment_verification_status: 'failed' as const
                    }
                  : {})
              };
              await db.subscriptions.upsert(nextSub as any);
            }

            const userRecord = usersDatabase.find((u) => u.workspace_id === targetWs);
            let nextUser: DbUser | null = null;
            if (isFullRefund && isCurrentActivePayment && userRecord) {
              nextUser = {
                ...userRecord,
                billing_status: 'cancelled',
                autopay_status: 'cancelled',
                payment_status: 'failed',
                updated_at: nowIso
              };
              await db.users.upsert(nextUser as any);
            }

            // Apply in-memory updates only after DB persistence succeeds
            if (payRow) {
              payRow.settlement_status = newSettlementStatus;
              payRow.refunded_amount = cumulativeRefunded;
              payRow.last_refund_id = refundId;
              payRow.updated_at = nowIso;
            }
            if (matchedSub && nextSub) {
              Object.assign(matchedSub, nextSub);
            }
            if (userRecord && nextUser) {
              Object.assign(userRecord, nextUser);
            }

            if (isFullRefund && isCurrentActivePayment) {
              await syncSubscriptionToFirestore({
                userId: userRecord?.id || matchedSub?.user_id || '',
                workspaceId: targetWs,
                tier: matchedSub?.tier || (userRecord?.selected_plan as any) || 'starter',
                billingCycle: matchedSub?.billing_cycle || 'monthly',
                status: 'cancelled'
              }).catch(() => {});
              accessRevoked = Boolean(matchedSub || userRecord);
            }

            await db.auditLogs.record({
              workspaceId: targetWs,
              actorId: 'cashfree_webhook',
              actorEmail: 'system@cashfree.webhook',
              action: isFullRefund ? 'billing.cashfree_full_refund_processed' : 'billing.cashfree_partial_refund_processed',
              targetType: 'order',
              targetId: orderId || refundId,
              metadata: {
                provider: 'cashfree',
                refundId,
                refundStatus,
                refundType,
                refundAmount: Number.isFinite(refundAmountNum) ? refundAmountNum : null,
                cumulativeRefunded,
                originalPaidAmount,
                isCurrentActivePayment,
                accessRevoked
              }
            });
          }
        } catch (dbErr) {
          await db.webhookEvents.deleteByIdempotencyKey(idemKey).catch(() => {});
          throw dbErr;
        }
      }
      return res.json({ success: true, handled: eventType, orderId, refundId, refundStatus, refundType, duplicate: !isNew, accessRevoked });
    }

    if (eventType === 'SUBSCRIPTION_PAYMENT_SUCCESS') {
      const subDetails = req.body?.data?.subscription_details || req.body?.data?.subscription || {};
      const payDetails = req.body?.data?.payment_details || req.body?.data?.payment || {};
      const subId = String(subDetails.subscription_id || '').trim();
      const cfPayId = payDetails.cf_payment_id ? String(payDetails.cf_payment_id).trim() : '';
      if (!isValidCashfreeSubscriptionId(subId) || !cfPayId) {
        return res.status(400).json({ success: false, code: 'INVALID_SUBSCRIPTION_WEBHOOK', error: 'Missing subscription_id or cf_payment_id.' });
      }

      const matchedSub =
        subscriptionsDatabase.find((s) => (s as any).cashfree_subscription_id === subId || s.provider_subscription_id === subId) ||
        (await db.subscriptions.getBySubscriptionId(subId).catch(() => null)) ||
        undefined;
      const tags = subDetails.subscription_tags || {};
      const workspaceId = matchedSub?.workspace_id || String(tags.workspace_id || '').trim();
      if (!workspaceId) {
        return res.status(400).json({ success: false, code: 'WORKSPACE_NOT_FOUND', error: 'Cannot resolve workspace for subscription payment.' });
      }
      if (/^cvsub_(?:str|grw|ent)[my]_/i.test(subId) && !verifyCashfreeSubscriptionWorkspaceHash(subId, workspaceId)) {
        return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Subscription ID does not match workspace ownership.' });
      }
      if (tags.workspace_id && String(tags.workspace_id).trim() !== workspaceId) {
        return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Subscription tag workspace mismatch.' });
      }

      const rawTier = String(matchedSub?.tier || tags.tier || '').trim().toLowerCase();
      const rawCycle = String(matchedSub?.billing_cycle || tags.billing_cycle || '').trim().toLowerCase();
      if (!['starter', 'growth', 'pro'].includes(rawTier) || (rawCycle !== 'monthly' && rawCycle !== 'annual')) {
        return res.status(400).json({ success: false, code: 'INVALID_PLAN_METADATA', error: 'Invalid tier or billing cycle on subscription.' });
      }
      const currency = parseCashfreeOrderCurrency(payDetails.currency || payDetails.payment_currency || (matchedSub as any)?.currency);
      if (!currency) {
        return res.status(400).json({ success: false, code: 'INVALID_CURRENCY', error: 'Unsupported subscription payment currency.' });
      }
      const tier = normalizePlanTier(rawTier);
      const billingCycle: 'monthly' | 'annual' = rawCycle;
      const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');
      const paidAmount = Number(payDetails.payment_amount ?? 0);
      const expectedAmount = currency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;
      if (Math.abs(paidAmount - expectedAmount) > 0.01) {
        return res.status(400).json({ success: false, code: 'AMOUNT_MISMATCH', error: 'Subscription payment amount does not match authoritative plan price.' });
      }

      const isRenewal = Boolean(matchedSub && matchedSub.payment_verification_status === 'verified' && matchedSub.status === 'active');
      const activated = await activateWorkspaceFromCashfreePayment({
        orderId: String(payDetails.order_id || `cfsub_ord_${cfPayId}`),
        cfPaymentId: cfPayId,
        workspaceId,
        userId: matchedSub?.user_id || tags.user_id || undefined,
        tier,
        billingCycle,
        currency,
        paidAmount,
        paymentMethodType: payDetails.payment_group || 'cashfree_subscription',
        cashfreeSubscriptionId: subId,
        cfSubscriptionId: subDetails.cf_subscription_id ? String(subDetails.cf_subscription_id) : undefined,
        cashfreePlanId: subDetails.plan_id || matchedSub?.cashfree_plan_id || undefined,
        isRenewal,
        eventTimeIso: req.body?.event_time || new Date().toISOString(),
        rawEvent: req.body,
        source: 'subscription_webhook'
      });

      return res.json({
        success: true,
        handled: eventType,
        subscriptionId: subId,
        paymentId: activated.paymentId,
        isRenewal,
        alreadyProcessed: activated.alreadyProcessed,
        nextBillingAt: activated.subscription.next_billing_at
      });
    }

    if (eventType === 'SUBSCRIPTION_PAYMENT_FAILED') {
      const subDetails = req.body?.data?.subscription_details || req.body?.data?.subscription || {};
      const payDetails = req.body?.data?.payment_details || req.body?.data?.payment || {};
      const subId = String(subDetails.subscription_id || '').trim();
      const cfPayId = String(payDetails.cf_payment_id || eventTimeTag || 'unknown').trim();
      const matchedSub =
        (subId ? subscriptionsDatabase.find((s) => (s as any).cashfree_subscription_id === subId || s.provider_subscription_id === subId) : undefined) ||
        (subId ? await db.subscriptions.getBySubscriptionId(subId).catch(() => null) : null) ||
        undefined;
      const wsId = matchedSub?.workspace_id || String(subDetails.subscription_tags?.workspace_id || 'unknown');
      const idemKey = `cashfree_sub_fail:${subId || 'unknown'}:${cfPayId}`;
      const isNew = await db.webhookEvents.recordIfNew(
        `cf_sub_fail_${crypto.createHash('sha256').update(idemKey).digest('hex').slice(0, 16)}`,
        'CASHFREE_SUBSCRIPTION_PAYMENT_FAILED',
        idemKey,
        { subscriptionId: subId, cfPaymentId: cfPayId, reason: payDetails.payment_message || payDetails.failure_details || null },
        wsId !== 'unknown' ? wsId : undefined
      );

      let staleIgnored = false;
      if (isNew && matchedSub) {
        const eventTimeIso = String(req.body?.event_time || new Date().toISOString());
        const eventTimeMs = new Date(eventTimeIso).getTime();
        const lastEventMs = (matchedSub as any).last_webhook_event_at ? new Date((matchedSub as any).last_webhook_event_at).getTime() : 0;
        if (Number.isFinite(eventTimeMs) && Number.isFinite(lastEventMs) && lastEventMs > 0 && eventTimeMs < lastEventMs) {
          staleIgnored = true;
        } else {
          try {
            const nowIso = new Date().toISOString();
            const failReason = String(payDetails.payment_message || 'Recurring payment failed').slice(0, 240);
            const nextSub: DbSubscription = {
              ...matchedSub,
              status: 'past_due',
              subscription_status: 'past_due',
              autopay_status: 'failed',
              mandate_failure_reason: failReason,
              last_webhook_event_at: eventTimeIso,
              updated_at: nowIso
            };
            await db.subscriptions.upsert(nextSub as any);

            const userRecord = usersDatabase.find((u) => u.workspace_id === matchedSub.workspace_id);
            let nextUser: DbUser | null = null;
            if (userRecord) {
              nextUser = {
                ...userRecord,
                billing_status: 'past_due',
                autopay_status: 'failed',
                payment_status: 'failed',
                updated_at: nowIso
              };
              await db.users.upsert(nextUser as any);
            }

            Object.assign(matchedSub, nextSub);
            if (userRecord && nextUser) Object.assign(userRecord, nextUser);

            await db.auditLogs.record({
              workspaceId: matchedSub.workspace_id,
              actorId: 'cashfree_webhook',
              actorEmail: 'system@cashfree.webhook',
              action: 'billing.cashfree_recurring_payment_failed',
              targetType: 'subscription',
              targetId: subId,
              metadata: { provider: 'cashfree', cfPayId, reason: failReason }
            });
          } catch (dbErr) {
            await db.webhookEvents.deleteByIdempotencyKey(idemKey).catch(() => {});
            throw dbErr;
          }
        }
      }
      return res.json({ success: true, handled: eventType, subscriptionId: subId, duplicate: !isNew, staleIgnored });
    }

    if (eventType === 'SUBSCRIPTION_STATUS_CHANGED') {
      const subDetails = req.body?.data?.subscription_details || req.body?.data?.subscription || {};
      const subId = String(subDetails.subscription_id || '').trim();
      const cfStatus = String(subDetails.subscription_status || subDetails.status || '').trim().toUpperCase();
      const eventTimeIso = String(req.body?.event_time || new Date().toISOString());
      const eventTimeMs = new Date(eventTimeIso).getTime();
      const idemKey = `cashfree_sub_status:${subId || 'unknown'}:${cfStatus}:${eventTimeIso}`;
      const matchedSub =
        (subId ? subscriptionsDatabase.find((s) => (s as any).cashfree_subscription_id === subId || s.provider_subscription_id === subId) : undefined) ||
        (subId ? await db.subscriptions.getBySubscriptionId(subId).catch(() => null) : null) ||
        undefined;
      const wsId = matchedSub?.workspace_id || String(subDetails.subscription_tags?.workspace_id || 'unknown');

      const isNew = await db.webhookEvents.recordIfNew(
        `cf_sub_st_${crypto.createHash('sha256').update(idemKey).digest('hex').slice(0, 16)}`,
        'CASHFREE_SUBSCRIPTION_STATUS_CHANGED',
        idemKey,
        { eventType, subscriptionId: subId, status: cfStatus, eventTime: eventTimeIso },
        wsId !== 'unknown' ? wsId : undefined
      );

      let staleIgnored = false;
      if (isNew && matchedSub) {
        const lastEventMs = (matchedSub as any).last_webhook_event_at ? new Date((matchedSub as any).last_webhook_event_at).getTime() : 0;
        if (Number.isFinite(eventTimeMs) && Number.isFinite(lastEventMs) && lastEventMs > 0 && eventTimeMs < lastEventMs) {
          staleIgnored = true;
        } else {
          try {
            const nowIso = new Date().toISOString();
            const userRecord = usersDatabase.find((u) => u.workspace_id === matchedSub.workspace_id);
            const nextSub: DbSubscription = { ...matchedSub, last_webhook_event_at: eventTimeIso, updated_at: nowIso };
            let nextUser: DbUser | null = null;

            if (cfStatus === 'CANCELLED' || cfStatus === 'CUSTOMER_CANCELLED') {
              nextSub.status = 'cancelled';
              nextSub.subscription_status = 'cancelled';
              nextSub.autopay_status = 'cancelled';
              if (userRecord) {
                nextUser = { ...userRecord, billing_status: 'cancelled', autopay_status: 'cancelled', updated_at: nowIso };
              }
            } else if (cfStatus === 'ON_HOLD' || cfStatus === 'CARD_EXPIRED' || cfStatus === 'EXPIRED' || cfStatus === 'LINK_EXPIRED') {
              nextSub.status = 'past_due';
              nextSub.subscription_status = 'past_due';
              nextSub.autopay_status = cfStatus === 'CARD_EXPIRED' || cfStatus === 'EXPIRED' || cfStatus === 'LINK_EXPIRED' ? 'expired' : 'failed';
              if (userRecord) {
                nextUser = { ...userRecord, billing_status: 'past_due', autopay_status: nextSub.autopay_status, updated_at: nowIso };
              }
            } else if (cfStatus === 'CUSTOMER_PAUSED') {
              nextSub.autopay_status = 'pending';
              if (userRecord) {
                nextUser = { ...userRecord, autopay_status: 'pending', updated_at: nowIso };
              }
            } else if (cfStatus === 'ACTIVE') {
              // Never grant paid access from SUBSCRIPTION_STATUS_CHANGED alone; only mark mandate active.
              nextSub.autopay_status = 'active';
              if (userRecord) {
                nextUser = { ...userRecord, autopay_status: 'active', updated_at: nowIso };
              }
            }

            await db.subscriptions.upsert(nextSub as any);
            if (nextUser) {
              await db.users.upsert(nextUser as any);
            }

            Object.assign(matchedSub, nextSub);
            if (userRecord && nextUser) Object.assign(userRecord, nextUser);
          } catch (dbErr) {
            await db.webhookEvents.deleteByIdempotencyKey(idemKey).catch(() => {});
            throw dbErr;
          }
        }
      }
      return res.json({ success: true, handled: eventType, subscriptionId: subId, status: cfStatus, duplicate: !isNew, staleIgnored });
    }

    return res.json({ success: true, ignored: true, eventType });
  } catch (err: any) {
    console.error('[Cashfree Webhook Error]:', err?.message);
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Cashfree webhook processing error.')
    });
  }
});

// 15B4. Get Full Workspace Billing & Subscription Details (Area 2, 3)
app.get('/api/billing/subscription-details', requireAuth, (req, res) => {
  const authUser = (req as any).user as DbUser;
  const workspaceId = (req as any).workspaceId as string;
  const user = authUser;

  const subscription = subscriptionsDatabase.find(s => s.workspace_id === workspaceId) || null;
  const verification =
    trialVerificationsDatabase.find(t => t.workspace_id === workspaceId && t.status === 'verified') ||
    trialVerificationsDatabase.find(t => t.workspace_id === workspaceId) ||
    null;

  const tier = getWorkspacePlanTier(workspaceId);
  const planEdition = getWorkspacePlanEdition(workspaceId);
  const editionLabel = getEditionLabel(planEdition);
  const editionMarketing = getEditionMarketing(planEdition);
  const limits = getPlanLimits(tier, planEdition);
  const cycle = subscription?.billing_cycle || 'monthly';
  const agreedPriceUsd = resolveAgreedWorkspacePriceUsd(workspaceId, cycle);
  const currentPlan =
    billingPlansDatabase.find(p => subscription?.billing_plan_id && p.id === subscription.billing_plan_id) ||
    getAuthoritativeBillingPlan(tier, cycle, planEdition);
  const foundingEligibility = getFoundingEligibility(workspaceId);

  const derivedAutopayStatus: AutopayStatus =
    subscription?.autopay_status ||
    (subscription?.status === 'active'
      ? 'active'
      : subscription?.status === 'cancelled'
      ? 'cancelled'
      : subscription?.status === 'trial_expired'
      ? 'expired'
      : subscription?.status === 'halted'
      ? 'failed'
      : subscription?.razorpay_subscription_id && subscription?.payment_verification_status === 'verified'
      ? 'authenticated'
      : 'not_established');

  res.json({
    success: true,
    workspaceId,
    tier,
    planEdition,
    editionLabel,
    editionMarketing,
    agreedPriceUsd,
    foundingEligibility,
    limits,
    subscription: subscription
      ? {
          ...subscription,
          plan_edition: subscription.plan_edition || planEdition,
          amount_usd: agreedPriceUsd,
          autopay_status: derivedAutopayStatus
        }
      : null,
    trialVerification: verification,
    currentPlan,
    autopay: {
      status: derivedAutopayStatus,
      subscriptionId: subscription?.provider_subscription_id || subscription?.cashfree_subscription_id || subscription?.razorpay_subscription_id || verification?.razorpay_subscription_id || null,
      planId: subscription?.cashfree_plan_id || subscription?.provider_plan_id || resolveCashfreePlanId(tier, cycle === 'annual' ? 'annual' : 'monthly') || null,
      mandateId: subscription?.razorpay_mandate_id || verification?.razorpay_mandate_id || null,
      tokenId: subscription?.razorpay_token_id || verification?.razorpay_token_id || null,
      paymentMethodType: subscription?.payment_method_type || verification?.payment_method_type || null,
      billingFrequency: subscription?.billing_frequency || cycle,
      nextBillingAt: subscription?.next_billing_at || subscription?.trial_ends_at || null,
      mandateAuthorizedAt: subscription?.mandate_authorized_at || null,
      failureReason: subscription?.mandate_failure_reason || verification?.mandate_failure_reason || null,
      verificationAmountCents: subscription?.verification_amount_cents ?? verification?.amount_cents ?? 100,
      verificationCurrency: subscription?.verification_currency || verification?.currency || 'USD',
      consentAcceptedAt: subscription?.consent_accepted_at || verification?.consent_accepted_at || null
    },
    trialEndBehavior:
      derivedAutopayStatus === 'authenticated' || derivedAutopayStatus === 'active'
        ? 'autopay_mandate_authorized'
        : 'autopay_mandate_required',
    plans: billingPlansDatabase.filter(p => p.is_active !== false)
  });
});

// 15B4b. Get Authoritative Workspace Plan Limits & Current Real-time Usage (Area 2, 3)
app.get('/api/billing/limits', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const tier = getWorkspacePlanTier(workspaceId);
  const edition = getWorkspacePlanEdition(workspaceId);
  const editionLabel = getEditionLabel(edition);
  const limits = getPlanLimits(tier, edition);

  // Current real-time usage metrics
  const activeCustomers = customersDatabase.filter(c => (c.workspaceId || 'ws-default') === workspaceId).length;
  const scanQuotaStatus = getDailyScanQuotaStatus(workspaceId);
  const scansToday = scanQuotaStatus.current;

  const monthKey = getMonthKey();
  const msgData = workspaceMonthlyMessages.get(workspaceId);
  const messagesThisMonth = (msgData && msgData.month === monthKey) ? msgData.total : 0;
  const whatsappThisMonth = (msgData && msgData.month === monthKey) ? msgData.whatsapp : 0;
  const emailThisMonth = (msgData && msgData.month === monthKey) ? msgData.email : 0;

  const importData = workspaceMonthlyImports.get(workspaceId);
  const csvImportsThisMonth = (importData && importData.month === monthKey) ? importData.csv : 0;
  const pdfImportsThisMonth = (importData && importData.month === monthKey) ? importData.pdf : 0;

  const wsIntegrations = await getWorkspaceIntegrations(workspaceId);
  const customIntegrationsActive = wsIntegrations.filter(i => i.isConnected && !['whatsapp', 'email', 'resend', 'stripe', 'razorpay', 'gmail'].includes(i.id.toLowerCase())).length;
  const wsMembersCount = Math.max(1, workspaceMembersDatabase.filter(m => m.workspace_id === workspaceId).length);

  res.json({
    success: true,
    workspaceId,
    tier,
    edition,
    editionLabel,
    planName: tier === 'starter' ? 'Starter' : tier === 'growth' ? 'Growth' : 'Enterprise',
    limits,
    usage: {
      activeCustomers,
      customersLimit: limits.customers,
      scansToday,
      scansDailyLimit: limits.aiScansPerDay,
      scansResetsAt: scanQuotaStatus.resetsAt,
      messagesThisMonth,
      messagesMonthlyLimit: limits.aiRetentionMessagesPerMonth,
      whatsappThisMonth,
      whatsappMonthlyLimit: limits.whatsappMessagesPerMonth,
      emailThisMonth,
      emailMonthlyLimit: limits.emailMessagesPerMonth,
      csvImportsThisMonth,
      csvImportsMonthlyLimit: limits.csvImportsPerMonth,
      pdfImportsThisMonth,
      pdfImportsMonthlyLimit: limits.pdfImportsPerMonth,
      customIntegrationsActive,
      customIntegrationsLimit: limits.customIntegrations,
      teamMembers: wsMembersCount,
      teamMembersLimit: limits.teamMembers,
      workspaces: 1,
      workspacesLimit: limits.workspaces,
      apiAccess: limits.apiAccess,
      webhooks: limits.webhooks,
      advancedAutomation: limits.advancedAutomation,
      customRiskRules: limits.customRiskRules,
      customerHistoryDays: limits.customerHistoryDays === Infinity ? 'unlimited' : limits.customerHistoryDays,
      topAtRiskCustomers: limits.topAtRiskCustomers
    }
  });
});

// 15B5. Cancel Subscription / Trial Endpoint (Synchronized with Cashfree Subscriptions API when linked)
const cancelSubscriptionHandler = async (req: express.Request, res: express.Response) => {
  const authUser = (req as any).user as DbUser;
  const workspaceId = (req as any).workspaceId as string;
  const user = authUser;

  const sub = subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
  const cfSubId = (sub as any)?.cashfree_subscription_id || (user as any)?.cashfree_subscription_id;
  let merchantCancelled = false;
  let merchantCancelError: string | undefined;

  if (cfSubId && getCashfreeConfig().configured) {
    try {
      await cancelCashfreeSubscription(cfSubId);
      merchantCancelled = true;
    } catch (err: any) {
      merchantCancelError = sanitizeErrorMessage(err?.message || 'Cashfree merchant cancellation failed.');
      console.warn('[Cashfree Cancel Subscription Warning]:', merchantCancelError);
      await db.auditLogs.record({
        workspaceId,
        actorId: authUser.id,
        actorEmail: authUser.email,
        action: 'billing.cashfree_cancel_failed',
        targetType: 'subscription',
        targetId: cfSubId,
        metadata: { cashfreeSubscriptionId: cfSubId, merchantCancelError }
      });
      return res.status(502).json({
        success: false,
        code: 'MERCHANT_CANCEL_FAILED',
        merchantCancelled: false,
        merchantCancelError,
        error: 'Unable to cancel recurring billing with Cashfree right now. Your subscription remains active so billing state stays accurate—please retry or contact support.'
      });
    }
  }

  const nowIso = new Date().toISOString();
  if (user) {
    user.billing_status = 'cancelled';
    user.autopay_status = 'cancelled';
    user.updated_at = nowIso;
    await db.users.upsert(user as any);
  }

  if (sub) {
    sub.status = 'cancelled';
    sub.subscription_status = 'cancelled';
    sub.autopay_status = 'cancelled';
    sub.updated_at = nowIso;
    await db.subscriptions.upsert(sub as any);
  }

  // Synchronize to Firestore
  await syncSubscriptionToFirestore({
    userId: authUser.id,
    workspaceId,
    tier: sub?.tier || authUser.selected_plan || 'growth',
    billingCycle: sub?.billing_cycle || 'monthly',
    status: 'cancelled',
    razorpaySubscriptionId: sub?.razorpay_subscription_id
  }).catch(() => {});

  await db.auditLogs.record({
    workspaceId,
    actorId: authUser.id,
    actorEmail: authUser.email,
    action: 'billing.subscription_cancelled',
    targetType: 'subscription',
    targetId: cfSubId || sub?.id || workspaceId,
    metadata: {
      cashfreeSubscriptionId: cfSubId || null,
      merchantCancelled
    }
  });

  res.json({
    success: true,
    message: merchantCancelled
      ? 'Subscription has been cancelled in Churnveda and Cashfree. Your account will not be charged again.'
      : 'Subscription has been cancelled locally. No Cashfree recurring mandate is linked to this workspace.',
    billingStatus: 'cancelled',
    merchantCancelled
  });
};

// 15A3. Cashfree Periodic Subscriptions & Refund Endpoints (Official PG v2025-01-01)
app.post('/api/billing/cashfree/create-subscription', requireAuth, async (req, res) => {
  try {
    const cfg = getCashfreeConfig();
    if (!cfg.configured) {
      return res.status(503).json({
        success: false,
        code: cfg.configError || 'PAYMENT_GATEWAY_NOT_CONFIGURED',
        provider: 'cashfree',
        error: cfg.configError === 'UNKNOWN_KEY_PREFIX'
          ? 'Cashfree credentials have an unrecognized key prefix. Failing closed.'
          : cfg.configError === 'MISMATCHED_KEY_ENV'
            ? 'Cashfree TEST app ID cannot be combined with a production secret key.'
            : 'Cashfree credentials (CASHFREE_APP_ID and CASHFREE_SECRET_KEY) are not configured yet.'
      });
    }

    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;

    const requestedEdition = req.body?.planEdition ?? req.body?.plan_edition;
    if (requestedEdition && normalizePlanEdition(requestedEdition, 'standard') === 'founding') {
      return res.status(403).json({
        success: false,
        code: 'FOUNDING_ELIGIBILITY_UNAVAILABLE',
        error: 'Founding Member Edition pricing has been discontinued.'
      });
    }

    const tier = normalizePlanTier(String(req.body?.tier || authUser.selected_plan || 'starter').trim().toLowerCase());
    if (!['starter', 'growth', 'pro'].includes(tier)) {
      return res.status(400).json({ success: false, error: 'Invalid plan tier.' });
    }
    const rawCycle = String(req.body?.billingCycle || req.body?.billing_cycle || 'monthly').trim().toLowerCase();
    if (rawCycle !== 'monthly' && rawCycle !== 'annual' && rawCycle !== 'yearly') {
      return res.status(400).json({ success: false, code: 'INVALID_BILLING_CYCLE', error: 'Invalid billing cycle.' });
    }
    const billingCycle: 'monthly' | 'annual' = rawCycle === 'annual' || rawCycle === 'yearly' ? 'annual' : 'monthly';
    const customerPhone = sanitizeCashfreePhone(req.body?.customerPhone ?? req.body?.phone ?? (authUser as any).phone);
    if (!customerPhone) {
      return res.status(400).json({
        success: false,
        code: 'CUSTOMER_PHONE_REQUIRED',
        error: 'Please enter a valid phone number (10–15 digits) for Cashfree subscription authorization.'
      });
    }

    const cashfreePlanId = resolveCashfreePlanId(tier, billingCycle, cfg.mode);
    if (!cashfreePlanId) {
      return res.status(503).json({
        success: false,
        code: 'CASHFREE_PLAN_ID_MISSING',
        error: `No Cashfree ${cfg.mode} plan ID is configured for ${tier}_${billingCycle}.`
      });
    }

    const planKey = `${tier}_${billingCycle}` as CashfreePlanKey;
    const planMeta = CASHFREE_PLAN_AUDIT_METADATA[planKey];

    const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');

    // Live merchant plan verification (checks status, currency, amount, interval & max_cycles)
    const remotePlan = await fetchCashfreePlan(cashfreePlanId);
    if (remotePlan.plan_status && String(remotePlan.plan_status).toUpperCase() !== 'ACTIVE') {
      return res.status(409).json({
        success: false,
        code: 'PLAN_CONFIGURATION_MISMATCH',
        planId: cashfreePlanId,
        error: `Cashfree plan ${cashfreePlanId} is not ACTIVE (status: ${remotePlan.plan_status}).`
      });
    }
    if (remotePlan.plan_max_cycles !== undefined && remotePlan.plan_max_cycles < 2) {
      return res.status(409).json({
        success: false,
        code: 'PLAN_AUTO_RENEWAL_BLOCKED',
        planId: cashfreePlanId,
        maxCycles: remotePlan.plan_max_cycles,
        error: `Cashfree plan ${cashfreePlanId} only permits ${remotePlan.plan_max_cycles} debit(s). Update max cycles in Cashfree Dashboard before enabling recurring billing.`
      });
    }
    const remoteCurrency = parseCashfreeOrderCurrency(remotePlan.plan_currency);
    if (!remoteCurrency) {
      return res.status(409).json({
        success: false,
        code: 'PLAN_CONFIGURATION_MISMATCH',
        planId: cashfreePlanId,
        error: `Cashfree plan ${cashfreePlanId} uses unsupported currency: ${String(remotePlan.plan_currency || 'missing')}.`
      });
    }
    const expectedPlanAmount = remoteCurrency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;
    if (
      remotePlan.plan_recurring_amount !== undefined &&
      Math.abs(Number(remotePlan.plan_recurring_amount) - expectedPlanAmount) > 0.01
    ) {
      return res.status(409).json({
        success: false,
        code: 'PLAN_CONFIGURATION_MISMATCH',
        planId: cashfreePlanId,
        error: `Cashfree plan ${cashfreePlanId} amount (${remotePlan.plan_recurring_amount} ${remoteCurrency}) does not match Churnveda pricing (${expectedPlanAmount} ${remoteCurrency}).`
      });
    }
    const expectedIntervalType = billingCycle === 'annual' ? 'YEAR' : 'MONTH';
    if (remotePlan.plan_interval_type && String(remotePlan.plan_interval_type).toUpperCase() !== expectedIntervalType) {
      return res.status(409).json({
        success: false,
        code: 'PLAN_CONFIGURATION_MISMATCH',
        planId: cashfreePlanId,
        error: `Cashfree plan ${cashfreePlanId} interval (${remotePlan.plan_interval_type}) does not match ${expectedIntervalType}.`
      });
    }
    if (remotePlan.plan_intervals !== undefined && Number(remotePlan.plan_intervals) !== 1) {
      return res.status(409).json({
        success: false,
        code: 'PLAN_CONFIGURATION_MISMATCH',
        planId: cashfreePlanId,
        error: `Cashfree plan ${cashfreePlanId} interval count (${remotePlan.plan_intervals}) must be 1.`
      });
    }

    const subscriptionId = buildCashfreeSubscriptionId(workspaceId, tier, billingCycle);
    const canonicalBase = resolveCanonicalSiteUrl();
    const returnUrl = `${canonicalBase}/?view=billing&cf_sub_id=${encodeURIComponent(subscriptionId)}`;

    const cfSub = await createCashfreeSubscription({
      subscriptionId,
      planId: cashfreePlanId,
      customerEmail: authUser.email,
      customerName: authUser.full_name || authUser.company_name || 'Churnveda Customer',
      customerPhone,
      returnUrl,
      subscriptionNote: `Churnveda ${tier.toUpperCase()} (${billingCycle})`,
      subscriptionTags: {
        workspace_id: workspaceId,
        user_id: authUser.id,
        tier,
        billing_cycle: billingCycle,
        plan_id: billingPlan.id
      },
      paymentMethods: ['card']
    });

    const nowIso = new Date().toISOString();
    const existingSub = subscriptionsDatabase.find(s => s.workspace_id === workspaceId);
    // Do NOT overwrite an already-active subscription's live IDs or autopay_status with an unverified checkout attempt.
    if (!existingSub || existingSub.status !== 'active') {
      const pendingSub: DbSubscription = {
        ...(existingSub || { id: `sub_cf_${workspaceId}`, created_at: nowIso }),
        id: existingSub?.id || `sub_cf_${workspaceId}`,
        workspace_id: workspaceId,
        user_id: authUser.id,
        email: authUser.email,
        tier,
        plan_edition: 'standard',
        billing_cycle: billingCycle,
        billing_interval: billingCycle,
        billing_plan_id: billingPlan.id,
        razorpay_plan_id: '',
        payment_provider: 'cashfree',
        provider_subscription_id: cfSub.subscription_id,
        provider_plan_id: cashfreePlanId,
        cashfree_subscription_id: cfSub.subscription_id,
        cf_subscription_id: cfSub.cf_subscription_id ? String(cfSub.cf_subscription_id) : undefined,
        cashfree_plan_id: cashfreePlanId,
        currency: remoteCurrency,
        amount_usd: billingPlan.amount_usd,
        amount_inr: billingPlan.amount_inr,
        status: 'pending',
        autopay_status: 'pending',
        payment_verification_status: 'pending',
        updated_at: nowIso
      } as any;
      await db.subscriptions.upsert(pendingSub as any);
      const subIdx = subscriptionsDatabase.findIndex(s => s.workspace_id === workspaceId);
      if (subIdx >= 0) subscriptionsDatabase[subIdx] = pendingSub;
      else subscriptionsDatabase.push(pendingSub);
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'billing.cashfree_subscription_created',
      targetType: 'subscription',
      targetId: cfSub.subscription_id,
      metadata: { provider: 'cashfree', mode: cfg.mode, tier, billingCycle, cashfreePlanId, currency: remoteCurrency, amount: expectedPlanAmount }
    });

    return res.status(201).json({
      success: true,
      provider: 'cashfree',
      mode: cfg.mode,
      subscriptionId: cfSub.subscription_id,
      cfSubscriptionId: cfSub.cf_subscription_id || null,
      subscriptionSessionId: cfSub.subscription_session_id || null,
      planId: billingPlan.id,
      cashfreePlanId,
      autoRenewalSupported: planMeta.autoRenewalSupported,
      ...(planMeta.warning ? { warning: planMeta.warning } : {}),
      returnUrl
    });
  } catch (err: any) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    return res.status(status).json({
      success: false,
      code: err?.code || 'CASHFREE_SUBSCRIPTION_ERROR',
      error: sanitizeErrorMessage(err?.message || 'Unable to create Cashfree subscription.')
    });
  }
});

app.post('/api/billing/cashfree/verify-subscription', requireAuth, async (req, res) => {
  try {
    const cfg = getCashfreeConfig();
    if (!cfg.configured) {
      return res.status(503).json({ success: false, code: cfg.configError || 'PAYMENT_GATEWAY_NOT_CONFIGURED', error: 'Cashfree is not configured.' });
    }
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const subscriptionId = String(req.body?.subscriptionId || req.body?.subscription_id || '').trim();
    if (!isValidCashfreeSubscriptionId(subscriptionId)) {
      return res.status(400).json({ success: false, error: 'Invalid Cashfree subscription ID.' });
    }
    const isCvSubId = /^cvsub_(?:str|grw|ent)[my]_/i.test(subscriptionId);
    if (isCvSubId && !verifyCashfreeSubscriptionWorkspaceHash(subscriptionId, workspaceId)) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Subscription does not belong to this workspace.' });
    }

    const localMatch =
      subscriptionsDatabase.find((s) => s.cashfree_subscription_id === subscriptionId || s.provider_subscription_id === subscriptionId) ||
      (await db.subscriptions.getBySubscriptionId(subscriptionId).catch(() => null));
    if (localMatch && localMatch.workspace_id && localMatch.workspace_id !== workspaceId) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Subscription belongs to a different workspace.' });
    }

    const cfSub = await fetchCashfreeSubscription(subscriptionId);
    const taggedWs = cfSub.subscription_tags?.workspace_id ? String(cfSub.subscription_tags.workspace_id).trim() : '';
    if (taggedWs && taggedWs !== workspaceId) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Subscription workspace mismatch.' });
    }
    // Require at least one positive workspace binding (cvsub hash, tag, or owned local DB row)
    const hasPositiveBinding =
      (isCvSubId && verifyCashfreeSubscriptionWorkspaceHash(subscriptionId, workspaceId)) ||
      taggedWs === workspaceId ||
      Boolean(localMatch && localMatch.workspace_id === workspaceId);
    if (!hasPositiveBinding) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_BINDING_REQUIRED', error: 'Subscription ownership could not be verified for this workspace.' });
    }

    const payments = await fetchCashfreeSubscriptionPayments(subscriptionId);
    const successPay = payments.find((p) => p.payment_status === 'SUCCESS');
    if (!successPay || !successPay.cf_payment_id) {
      return res.status(402).json({
        success: false,
        verified: false,
        subscriptionStatus: cfSub.subscription_status,
        error: 'No verified successful subscription payment found yet.'
      });
    }

    const planLookup = resolveTierCycleByCashfreePlanId(cfSub.plan_details?.plan_id, cfg.mode);
    const rawTier = String(planLookup?.tier || cfSub.subscription_tags?.tier || localMatch?.tier || '').trim().toLowerCase();
    const rawCycle = String(planLookup?.billingCycle || cfSub.subscription_tags?.billing_cycle || localMatch?.billing_cycle || '').trim().toLowerCase();
    if (!['starter', 'growth', 'pro'].includes(rawTier) || (rawCycle !== 'monthly' && rawCycle !== 'annual')) {
      return res.status(400).json({ success: false, code: 'INVALID_PLAN_METADATA', error: 'Unable to determine authoritative plan tier or billing cycle for subscription.' });
    }
    const tier = normalizePlanTier(rawTier);
    const billingCycle: 'monthly' | 'annual' = rawCycle;
    if (cfSub.subscription_tags?.tier && planLookup && normalizePlanTier(cfSub.subscription_tags.tier) !== planLookup.tier) {
      return res.status(400).json({ success: false, code: 'PLAN_MISMATCH', error: 'Subscription plan ID does not match tagged tier.' });
    }

    const currency = parseCashfreeOrderCurrency(successPay.payment_currency || cfSub.plan_details?.plan_currency);
    if (!currency) {
      return res.status(400).json({ success: false, code: 'INVALID_CURRENCY', error: 'Unsupported subscription currency.' });
    }
    const billingPlan = getAuthoritativeBillingPlan(tier, billingCycle, 'standard');
    const expectedAmount = currency === 'INR' ? billingPlan.amount_inr : billingPlan.amount_usd;
    if (Math.abs(Number(successPay.payment_amount) - expectedAmount) > 0.01) {
      return res.status(400).json({ success: false, code: 'AMOUNT_MISMATCH', error: 'Verified subscription payment amount mismatch.' });
    }

    const existingWsSub = subscriptionsDatabase.find((s) => s.workspace_id === workspaceId);
    const isRenewal = Boolean(existingWsSub && existingWsSub.payment_verification_status === 'verified' && existingWsSub.status === 'active');

    const activated = await activateWorkspaceFromCashfreePayment({
      orderId: successPay.order_id || `cfsub_ord_${successPay.cf_payment_id}`,
      cfPaymentId: String(successPay.cf_payment_id),
      workspaceId,
      userId: authUser.id,
      tier,
      billingCycle,
      currency,
      paidAmount: Number(successPay.payment_amount),
      paymentMethodType: successPay.payment_group || 'cashfree_subscription',
      cashfreeSubscriptionId: subscriptionId,
      cfSubscriptionId: cfSub.cf_subscription_id ? String(cfSub.cf_subscription_id) : undefined,
      cashfreePlanId: cfSub.plan_details?.plan_id || undefined,
      isRenewal,
      eventTimeIso: successPay.payment_time || new Date().toISOString(),
      rawEvent: { cfSub, successPay },
      source: 'subscription_verify'
    });

    return res.json({
      success: true,
      verified: true,
      alreadyProcessed: activated.alreadyProcessed,
      paymentId: activated.paymentId,
      isRenewal,
      subscription: activated.subscription
    });
  } catch (err: any) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    return res.status(status).json({ success: false, code: err?.code || 'CASHFREE_VERIFY_ERROR', error: sanitizeErrorMessage(err?.message || 'Unable to verify Cashfree subscription.') });
  }
});

app.post('/api/billing/cashfree/refund', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    if (authUser.role !== 'Admin') {
      return res.status(403).json({ success: false, error: 'Only workspace Admins can initiate refunds.' });
    }
    const cfg = getCashfreeConfig();
    if (!cfg.configured) {
      return res.status(503).json({ success: false, code: cfg.configError || 'PAYMENT_GATEWAY_NOT_CONFIGURED', error: 'Cashfree is not configured.' });
    }
    const workspaceId = (req as any).workspaceId as string;
    const orderId = String(req.body?.orderId || req.body?.order_id || '').trim();
    const refundAmount = Number(req.body?.refundAmount ?? req.body?.amount ?? 0);
    if (!isValidCashfreeOrderId(orderId) || !Number.isFinite(refundAmount) || refundAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Valid orderId and positive refundAmount are required.' });
    }
    if (/^cv_(?:str|grw|ent)[my]_/i.test(orderId) && !verifyCashfreeOrderWorkspaceHash(orderId, workspaceId)) {
      return res.status(403).json({ success: false, code: 'WORKSPACE_MISMATCH', error: 'Order does not belong to this workspace.' });
    }

    const payRow = subscriptionPaymentsDatabase.find(
      (p) =>
        p.workspace_id === workspaceId &&
        (p.cashfree_order_id === orderId || p.provider_order_id === orderId || (p.raw_event as any)?.orderId === orderId)
    );
    if (!payRow) {
      return res.status(404).json({
        success: false,
        code: 'PAYMENT_NOT_FOUND',
        error: 'No verified payment record found for this order in your workspace.'
      });
    }
    const maxRefundable =
      Number(payRow.currency === 'INR' ? (payRow.converted_inr_amount ?? 0) : payRow.amount_usd) - Number(payRow.refunded_amount ?? 0);
    if (refundAmount > maxRefundable + 0.01) {
      return res.status(400).json({ success: false, code: 'REFUND_EXCEEDS_PAYMENT', error: `Refund amount exceeds refundable balance (${maxRefundable.toFixed(2)}).` });
    }

    const refundId = `cvref_${crypto.randomBytes(8).toString('hex')}`;
    const cfRefund = await createCashfreeRefund({
      orderId,
      refundId,
      refundAmount,
      refundNote: typeof req.body?.reason === 'string' ? req.body.reason : undefined
    });

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'billing.cashfree_refund_initiated',
      targetType: 'order',
      targetId: orderId,
      metadata: {
        provider: 'cashfree',
        refundId,
        cfRefundId: cfRefund.cf_refund_id || null,
        refundAmount,
        currency: payRow.currency,
        refundStatus: cfRefund.refund_status
      }
    });

    return res.status(201).json({
      success: true,
      refund: cfRefund
    });
  } catch (err: any) {
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
    return res.status(status).json({ success: false, code: err?.code || 'CASHFREE_REFUND_ERROR', error: sanitizeErrorMessage(err?.message || 'Unable to initiate Cashfree refund.') });
  }
});

app.post('/api/billing/cancel-trial', requireAuth, cancelSubscriptionHandler);
app.post('/api/cancel-subscription', requireAuth, cancelSubscriptionHandler);

// 15B3. Upgrade Plan Endpoint (payment gateway disabled after Razorpay removal)
app.post('/api/billing/upgrade', requireAuth, paymentGatewayDisabledHandler);

// 15B3b. Upgrade Edition (Founding Member Edition -> Standard on verified/trialing same-tier plan)
app.post('/api/billing/upgrade-edition', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const targetEdition = normalizePlanEdition(req.body?.planEdition ?? req.body?.plan_edition, 'standard');

    const currentEdition = getWorkspacePlanEdition(workspaceId);
    if (targetEdition === 'founding' && currentEdition !== 'founding') {
      const eligibility = getFoundingEligibility(workspaceId);
      if (!eligibility.isExistingFounding) {
        return res.status(403).json({
          success: false,
          code: 'FOUNDING_ELIGIBILITY_UNAVAILABLE',
          error: 'Founding Member Edition pricing has been discontinued. Standard plans are available at regular pricing.'
        });
      }
    }

    const subIndex = subscriptionsDatabase.findIndex(s => s.workspace_id === workspaceId);
    const sub = subIndex >= 0
      ? subscriptionsDatabase[subIndex]
      : ((await db.subscriptions.getByWorkspace(workspaceId).catch(() => null)) as DbSubscription | null);

    const hasVerifiedEntitlement = Boolean(
      (sub && (sub.status === 'active' || sub.status === 'trialing') && sub.payment_verification_status === 'verified') ||
      authUser.billing_status === 'active' ||
      (authUser.billing_status === 'trialing' && authUser.payment_status === 'paid')
    );

    if (!hasVerifiedEntitlement) {
      return res.status(402).json({
        success: false,
        requiresPayment: true,
        error: 'An active paid subscription is required before switching plan editions.'
      });
    }

    const tier = getWorkspacePlanTier(workspaceId);
    const cycle = sub?.billing_cycle || 'monthly';
    const currentAgreedUsd = resolveAgreedWorkspacePriceUsd(workspaceId, cycle);
    const billingPlan = getAuthoritativeBillingPlan(tier, cycle, targetEdition);
    const priceDiffUsd = Math.max(0, billingPlan.amount_usd - currentAgreedUsd);

    // Protect active paid subscriptions from unbilled price increases (require verified checkout when already active at lower rate)
    if (priceDiffUsd > 0 && sub?.status === 'active') {
      return res.status(402).json({
        success: false,
        requiresPayment: true,
        currentPriceUsd: currentAgreedUsd,
        targetPriceUsd: billingPlan.amount_usd,
        priceDifferenceUsd: priceDiffUsd,
        error: `Upgrading from $${currentAgreedUsd} to $${billingPlan.amount_usd} requires checkout verification.`
      });
    }

    const nowIso = new Date().toISOString();
    const requiresMandateReauth = Boolean(
      priceDiffUsd > 0 &&
      sub?.razorpay_plan_id &&
      billingPlan.razorpay_plan_id &&
      sub.razorpay_plan_id !== billingPlan.razorpay_plan_id
    );

    if (sub) {
      const updatedSub: DbSubscription = {
        ...sub,
        plan_edition: targetEdition,
        billing_plan_id: billingPlan.id,
        razorpay_plan_id: billingPlan.razorpay_plan_id || sub.razorpay_plan_id,
        amount_usd: billingPlan.amount_usd,
        updated_at: nowIso
      };
      if (subIndex >= 0) subscriptionsDatabase[subIndex] = updatedSub;
      else subscriptionsDatabase.push(updatedSub);
      await db.subscriptions.upsert(updatedSub as any).catch(() => {});
    }

    authUser.plan_edition = targetEdition;
    authUser.plan_price = billingPlan.amount_usd;
    authUser.billing_plan_id = billingPlan.id;
    if (billingPlan.razorpay_plan_id) {
      authUser.razorpay_plan_id = billingPlan.razorpay_plan_id;
    }
    authUser.updated_at = nowIso;
    await db.users.upsert(authUser as any).catch(() => {});

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'billing.edition_updated',
      targetType: 'subscription',
      targetId: sub?.razorpay_subscription_id || workspaceId,
      metadata: {
        tier,
        planEdition: targetEdition,
        editionLabel: getEditionLabel(targetEdition),
        agreedPriceUsd: billingPlan.amount_usd
      }
    });

    res.json({
      success: true,
      tier,
      planEdition: targetEdition,
      editionLabel: getEditionLabel(targetEdition),
      agreedPriceUsd: billingPlan.amount_usd,
      requiresMandateReauth,
      limits: getPlanLimits(tier, targetEdition),
      message: `Workspace updated to ${tier.toUpperCase()} (${getEditionLabel(targetEdition)}). Higher limits are active immediately.`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to update plan edition' });
  }
});

// 15B4. Add / Save Payment Method (PCI-DSS Safe: Disallows raw PAN/CVC; never grants paid status)
app.post('/api/billing/payment-method', requireAuth, async (req, res) => {
  const authUser = (req as any).user as DbUser;
  const user = authUser;

  if (!user) {
    return res.status(401).json({ error: 'Please log in to add a payment method.' });
  }

  const {
    cardNumber = '',
    cardholderName = '',
    expMonth = 12,
    expYear = 2028,
    cvc = '',
    isDefault = true,
    razorpayTokenId = ''
  } = req.body || {};

  // Reject raw primary account numbers or CVC codes — payment tokenization must happen via hosted checkout
  if (String(cardNumber).replace(/\D/g, '').length > 4 || String(cvc).trim().length > 0) {
    return res.status(400).json({
      error: 'Raw card numbers and CVV/CVC must never be sent to Churnveda servers. Please complete payment setup through hosted checkout once a payment provider is enabled.'
    });
  }

  if (!razorpayTokenId && !String(cardNumber).trim()) {
    return res.status(400).json({ error: 'A payment provider token or masked last4 metadata is required.' });
  }

  const rawDigits = String(cardNumber).replace(/\D/g, '');
  const last4 = rawDigits.length >= 4 ? rawDigits.slice(-4) : '4242';

  let brand = 'visa';
  if (/^5[1-5]/.test(rawDigits) || /^2[2-7]/.test(rawDigits)) {
    brand = 'mastercard';
  } else if (/^3[47]/.test(rawDigits)) {
    brand = 'amex';
  } else if (/^6(?:011|5)/.test(rawDigits)) {
    brand = 'discover';
  }

  const newPaymentMethod = {
    id: `pm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    brand,
    last4,
    expMonth: Number(expMonth) || 12,
    expYear: Number(expYear) || 2028,
    cardholderName: cardholderName.trim() || user.full_name || 'Cardholder',
    isDefault: true,
    createdAt: new Date().toISOString()
  };

  if (!user.payment_methods) {
    user.payment_methods = [];
  }

  if (isDefault || user.payment_methods.length === 0) {
    user.payment_methods.forEach(pm => { pm.isDefault = false; });
    newPaymentMethod.isDefault = true;
  }

  user.payment_methods.unshift(newPaymentMethod);
  user.card_last4 = newPaymentMethod.last4;
  user.card_brand = newPaymentMethod.brand;
  user.card_exp = `${String(newPaymentMethod.expMonth).padStart(2, '0')}/${String(newPaymentMethod.expYear).slice(-2)}`;
  user.cardholder_name = newPaymentMethod.cardholderName;
  user.razorpay_customer_id = user.razorpay_customer_id || `cust_${Date.now()}`;
  user.updated_at = new Date().toISOString();
  await db.users.upsert(user as any).catch(() => {});

  const userProfile = {
    id: user.id,
    name: user.full_name,
    email: user.email,
    company: user.company_name,
    phone: user.phone,
    role: user.role,
    plan: (user.selected_plan.charAt(0).toUpperCase() + user.selected_plan.slice(1)) as any,
    selectedPlan: user.selected_plan,
    planEdition: getWorkspacePlanEdition(user.workspace_id),
    planEditionLabel: getEditionLabel(getWorkspacePlanEdition(user.workspace_id)),
    planPrice: resolveAgreedWorkspacePriceUsd(user.workspace_id),
    billingStatus: user.billing_status,
    trialStartDate: user.trial_start_date,
    trialEndDate: user.trial_end_date,
    paymentStatus: user.payment_status || 'pending',
    cardLast4: user.card_last4,
    cardBrand: user.card_brand,
    cardExp: user.card_exp,
    cardholderName: user.cardholder_name,
    paymentMethods: user.payment_methods,
    razorpayCustomerId: user.razorpay_customer_id,
    razorpaySubscriptionId: user.razorpay_subscription_id,
    subscriptionStartDate: user.subscription_start_date,
    currentPeriodEnd: user.current_period_end,
    workspaceId: user.workspace_id,
    isEmailVerified: user.email_verified,
    twoFactorEnabled: false,
    backupCodes: [],
    failedLoginAttempts: 0,
    lastLoginAt: new Date().toISOString(),
    createdAt: user.created_at
  };

  res.json({
    success: true,
    message: 'Payment method masked metadata saved.',
    paymentMethod: newPaymentMethod,
    paymentMethods: user.payment_methods,
    user: userProfile
  });
});

// 15B5. Get User's Payment Methods (Area 2, 3)
app.get('/api/billing/payment-methods', requireAuth, (req, res) => {
  const authUser = (req as any).user as DbUser;
  const user = authUser;

  res.json({
    success: true,
    paymentMethods: user.payment_methods || [],
    defaultMethod: (user.payment_methods || []).find(pm => pm.isDefault) || null
  });
});

// 15B6. Delete Payment Method (Area 2, 3)
app.delete('/api/billing/payment-method/:id', requireAuth, (req, res) => {
  const authUser = (req as any).user as DbUser;
  const user = authUser;

  const { id } = req.params;
  if (!user.payment_methods) user.payment_methods = [];

  const initialCount = user.payment_methods.length;
  user.payment_methods = user.payment_methods.filter(pm => pm.id !== id);

  if (user.payment_methods.length < initialCount) {
    if (user.payment_methods.length > 0) {
      if (!user.payment_methods.some(pm => pm.isDefault)) {
        user.payment_methods[0].isDefault = true;
      }
      const def = user.payment_methods.find(pm => pm.isDefault) || user.payment_methods[0];
      user.card_last4 = def.last4;
      user.card_brand = def.brand;
      user.card_exp = `${String(def.expMonth).padStart(2, '0')}/${String(def.expYear).slice(-2)}`;
      user.cardholder_name = def.cardholderName;
    } else {
      user.card_last4 = undefined;
      user.card_brand = undefined;
      user.card_exp = undefined;
      user.cardholder_name = undefined;
      user.payment_status = 'pending';
    }
    user.updated_at = new Date().toISOString();
    db.users.upsert(user as any).catch(() => {});
  }

  res.json({
    success: true,
    message: 'Payment method removed.',
    paymentMethods: user.payment_methods
  });
});

// 15B7. Set Default Payment Method (Area 2, 3)
app.post('/api/billing/payment-method/:id/default', requireAuth, (req, res) => {
  const authUser = (req as any).user as DbUser;
  const user = authUser;

  const { id } = req.params;
  if (user.payment_methods) {
    user.payment_methods.forEach(pm => {
      pm.isDefault = pm.id === id;
      if (pm.isDefault) {
        user.card_last4 = pm.last4;
        user.card_brand = pm.brand;
        user.card_exp = `${String(pm.expMonth).padStart(2, '0')}/${String(pm.expYear).slice(-2)}`;
        user.cardholder_name = pm.cardholderName;
      }
    });
    user.updated_at = new Date().toISOString();
    db.users.upsert(user as any).catch(() => {});
  }

  res.json({
    success: true,
    message: 'Default payment method updated.',
    paymentMethods: user.payment_methods
  });
});

// ----------------------------------------------------
// 16. BILLING LEDGER & EXCHANGE RATE (Razorpay endpoints removed)

// 16A2. Billing & Subscription Payments Ledger
app.get('/api/billing/transactions', requireAuth, async (req, res) => {
  try {
    const targetWorkspace = (req as any).workspaceId as string;

    let transactions: DbSubscriptionPayment[] = [];
    try {
      transactions = await db.subscriptionPayments.getByWorkspace(targetWorkspace);
    } catch {
      transactions = subscriptionPaymentsDatabase.filter(p => p.workspace_id === targetWorkspace);
    }

    // Merge in-memory records
    for (const mem of subscriptionPaymentsDatabase.filter(p => p.workspace_id === targetWorkspace)) {
      if (!transactions.some(t => t.razorpay_payment_id === mem.razorpay_payment_id)) {
        transactions.push(mem);
      }
    }

    res.json({
      success: true,
      workspaceId: targetWorkspace,
      currency: 'USD',
      settlementCurrency: 'INR',
      count: transactions.length,
      transactions: transactions.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch billing transactions' });
  }
});

// Internal admin billing test-plan routes disabled in customer-facing API
app.all(['/api/admin/billing/plans', '/api/admin/billing/plans/create-missing', '/admin/billing/plans/create-missing'], (_req, res) => {
  res.status(404).json({ success: false, error: 'Endpoint not found' });
});

// 16C2. Fetch Current USD -> INR Exchange Rate
app.get('/api/billing/exchange-rate', async (req, res) => {
  try {
    const rateData = await getVerifiedUsdToInrRate();
    res.json({
      success: true,
      base: rateData.base,
      target: rateData.target,
      rate: rateData.rate,
      displayRate: `1 USD = ₹${rateData.rate.toFixed(2)}`,
      source: rateData.source,
      updatedAt: rateData.lastUpdatedIso
    });
  } catch (err: any) {
    console.error('[API Exchange Rate Error]:', err.message);
    res.status(503).json({
      success: false,
      error: 'Exchange rate service temporarily unavailable. Please retry in a few moments.'
    });
  }
});

// 16D. Razorpay order & payment/subscription verification routes removed.

// 16E. Secure Stripe Webhook Ingestion & Lifecycle Automation
app.post('/api/stripe/webhook', async (req, res) => {
  try {
    const sigHeader = req.headers['stripe-signature'] as string;
    const webhookSecret = STRIPE_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error('[Stripe Webhook Error]: STRIPE_WEBHOOK_SECRET is not configured on the server.');
      return res.status(500).json({ success: false, error: 'Stripe webhook secret is not configured on the server.' });
    }

    if (!sigHeader) {
      console.warn('[Stripe Webhook]: Missing required stripe-signature header.');
      return res.status(401).json({ success: false, error: 'Missing required stripe-signature header' });
    }

    const rawBody = (req as any).rawBody || JSON.stringify(req.body);
    const parts = sigHeader.split(',');
    let timestamp = '';
    let signature = '';
    for (const part of parts) {
      const [key, val] = part.split('=');
      if (key === 't') timestamp = val;
      if (key === 'v1') signature = val;
    }

    if (!timestamp || !signature) {
      return res.status(400).json({ success: false, error: 'Malformed stripe-signature header' });
    }

    const signedPayload = `${timestamp}.${rawBody}`;
    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(signedPayload)
      .digest('hex');

    let isSignatureValid = false;
    try {
      const expectedBuf = Buffer.from(expectedSignature, 'utf8');
      const sigBuf = Buffer.from(signature, 'utf8');
      if (expectedBuf.length === sigBuf.length && crypto.timingSafeEqual(expectedBuf, sigBuf)) {
        isSignatureValid = true;
      }
    } catch (e) {
      isSignatureValid = false;
    }

    if (!isSignatureValid) {
      console.warn('[Stripe Webhook]: Rejected invalid or forged Stripe signature.');
      return res.status(400).json({ success: false, error: 'Invalid Stripe webhook signature' });
    }

    const event = req.body;
    const eventId = event?.id || `stripe_${Date.now()}`;
    const eventType = event?.type || 'unknown';

    const isNew = await db.webhookEvents.recordIfNew(eventId, eventType, eventId, event);
    if (!isNew) {
      console.log(`[Stripe Webhook Idempotency]: Event ${eventId} already recorded in DB. Skipping.`);
      return res.json({ status: 'ok', message: 'Event already processed' });
    }

    console.log(`[Stripe Webhook Ingested]: Event ${eventType} (${eventId})`);

    const dataObj = event?.data?.object || {};
    const customerEmail = dataObj.customer_email || dataObj.receipt_email || '';
    const stripeAccountId = event?.account ? String(event.account) : null;

    if (eventType === 'invoice.payment_failed' || eventType === 'customer.subscription.deleted') {
      let targetWorkspaceId: string | null = null;
      if (stripeAccountId) {
        const mappedConn = await db.integrationConnections.findByStripeAccountId(stripeAccountId).catch(() => null);
        if (mappedConn) {
          targetWorkspaceId = mappedConn.workspace_id;
        }
      }

      if (customerEmail && targetWorkspaceId) {
        const foundCust = customersDatabase.find(
          (c) =>
            (c.workspaceId || 'ws-default') === targetWorkspaceId &&
            c.email.toLowerCase() === String(customerEmail).toLowerCase()
        );
        if (foundCust) {
          foundCust.paymentStatus = 'Failed';
          foundCust.riskScore = Math.min(98, (foundCust.riskScore || 50) + 25);
          foundCust.riskCategory = getCategory(foundCust.riskScore);
          foundCust.risk_score = foundCust.riskScore;
          foundCust.risk_level = 'High';
          foundCust.risk_reason =
            eventType === 'invoice.payment_failed' ? 'Stripe invoice payment failed' : 'Stripe subscription cancelled';
          foundCust.recommendedAction =
            eventType === 'invoice.payment_failed'
              ? 'Send payment update link & schedule founder check-in'
              : 'Subscription cancelled — trigger save outreach';
          if (eventType === 'customer.subscription.deleted') {
            foundCust.status = 'churned';
          }
          await db.customers.upsert(targetWorkspaceId, foundCust).catch(() => {});
        }
      }
    }

    res.json({ received: true, eventId, eventType });
  } catch (err: any) {
    console.error('[Stripe Webhook Error]:', err?.message);
    res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'Stripe webhook processing error') });
  }
});

// Stripe Connect OAuth Routes (One-Click Real Authorization Flow)
app.get('/api/stripe/oauth/connect', requireAuth, (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const clientId = (process.env.STRIPE_CLIENT_ID || '').trim();
  const stripeSecret = (process.env.STRIPE_SECRET_KEY || '').trim();

  if (!clientId || !stripeSecret) {
    return res.status(400).json({
      success: false,
      code: 'STRIPE_PLATFORM_NOT_CONFIGURED',
      error: 'Stripe Connect platform OAuth credentials (STRIPE_CLIENT_ID and STRIPE_SECRET_KEY) are not configured.'
    });
  }

  const canonicalUrl = new URL(resolveCanonicalSiteUrl());
  const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || canonicalUrl.protocol.replace(':', '')).split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || canonicalUrl.host).split(',')[0].trim();
  const redirectUri = `${forwardedProto}://${host}/api/stripe/oauth/callback`;
  const state = crypto.randomBytes(24).toString('hex');

  sessionsDatabase.set(`stripe_state_${state}`, {
    userId: (req as any).user.id,
    email: (req as any).user.email,
    workspaceId,
    expiresAt: Date.now() + 600000
  });

  const stripeConnectUrl = `https://connect.stripe.com/oauth/authorize?response_type=code&client_id=${encodeURIComponent(
    clientId
  )}&scope=read_write&state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`;

  res.redirect(stripeConnectUrl);
});

app.get('/api/stripe/oauth/callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;
  if (error) {
    const errText = String(error_description || error);
    return res.redirect('/?view=integrations&stripe_error=' + encodeURIComponent(errText));
  }

  const stateKey = `stripe_state_${String(state || '')}`;
  const stateSession = sessionsDatabase.get(stateKey);
  if (!stateSession || stateSession.expiresAt < Date.now()) {
    return res.redirect('/?view=integrations&stripe_error=' + encodeURIComponent('Authorization session expired. Please try connecting Stripe again.'));
  }
  sessionsDatabase.delete(stateKey);

  if (!code) {
    return res.redirect('/?view=integrations&stripe_error=' + encodeURIComponent('Missing Stripe authorization code.'));
  }

  const workspaceId = stateSession.workspaceId;

  try {
    const tokenInfo = await exchangeStripeConnectCode(String(code));
    const acctDetails = await fetchStripeAccountDetails(tokenInfo.accessToken, tokenInfo.stripeUserId);

    const { syncedCount, customers } = await syncStripeWorkspaceCustomers(workspaceId, tokenInfo.accessToken);
    await upsertSyncedWorkspaceCustomers(workspaceId, customers, null);

    await saveEncryptedWorkspaceConnection({
      workspaceId,
      providerId: 'stripe',
      accountLabel: acctDetails.accountName,
      credentials: {
        accessToken: tokenInfo.accessToken,
        refreshToken: tokenInfo.refreshToken,
        stripeUserId: tokenInfo.stripeUserId,
        livemode: tokenInfo.livemode,
        scope: tokenInfo.scope
      },
      syncedRecordsCount: syncedCount,
      metadata: {
        stripe_user_id: tokenInfo.stripeUserId,
        webhookStatus: STRIPE_WEBHOOK_SECRET ? 'Webhook Active' : 'Connect Webhook Pending',
        livemode: tokenInfo.livemode
      },
      statusText: `Connected (${syncedCount} accounts synced)`
    });

    return res.redirect(
      `/?view=integrations&stripe_connected=true&stripe_account=${encodeURIComponent(acctDetails.accountName)}`
    );
  } catch (err: any) {
    const safeMsg = sanitizeErrorMessage(err?.message || 'Failed to complete Stripe authorization.');
    return res.redirect('/?view=integrations&stripe_error=' + encodeURIComponent(safeMsg));
  }
});

// 16F. Razorpay webhook removed.

// 17. SUPABASE REST DATABASE INTEGRATION
// Internal database inspection endpoints disabled in customer-facing API
app.all([
  '/api/supabase/status',
  '/api/firebase/status',
  '/api/supabase/sync',
  '/api/firebase/sync',
  '/api/supabase/test',
  '/api/firebase/test'
], (_req, res) => {
  res.status(404).json({ success: false, error: 'Endpoint not found' });
});

// 17D. Admin Audit Logs Endpoint (Area 5, 7)
app.get('/api/admin/audit-logs', requirePlatformAdmin, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const fbCtx = getFirebaseCtx(req);
    const limit = parseInt(req.query.limit as string) || 100;
    const [localLogs, remoteLogs] = await Promise.all([
      db.auditLogs.listByWorkspace(workspaceId, limit),
      fbCtx ? firebaseBackend.auditLogs.list(fbCtx).catch(() => []) : Promise.resolve([])
    ]);
    const logs = localLogs.length >= remoteLogs.length ? localLogs : remoteLogs;
    res.json({
      success: true,
      workspaceId,
      count: logs.length,
      logs
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve audit log records'
    });
  }
});

// Duplicate /api/storage/signed-url consolidated into canonical route in Section 12C.


// ----------------------------------------------------
// 18. REAL OUTBOUND DISPATCH & INTEGRATION VERIFICATION
// (WHATSAPP BUSINESS CLOUD API & RESEND EMAIL API)
// ----------------------------------------------------

const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN?.trim() || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || '';
const WHATSAPP_BUSINESS_ACCOUNT_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || '';

const RESEND_API_KEY = process.env.RESEND_API_KEY?.trim() || '';
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL?.trim() || 'Churnveda <onboarding@resend.dev>';

/**
 * Safely masks sensitive identifiers (showing only first 3 and last 4 characters).
 * Never exposes full tokens or keys.
 */
function maskSecret(val?: string | null): string | null {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Strips any potential secret tokens from error strings so they never reach the client or logs.
 */
function sanitizeErrorMessage(errorStr: string): string {
  if (!errorStr) return 'Unknown provider error';
  let sanitized = String(errorStr);
  if (WHATSAPP_ACCESS_TOKEN && WHATSAPP_ACCESS_TOKEN.length > 5) {
    sanitized = sanitized.split(WHATSAPP_ACCESS_TOKEN).join('[REDACTED_WHATSAPP_TOKEN]');
  }
  if (RESEND_API_KEY && RESEND_API_KEY.length > 5) {
    sanitized = sanitized.split(RESEND_API_KEY).join('[REDACTED_RESEND_KEY]');
  }
  // Sanitize generic Bearer tokens or re_ keys
  sanitized = sanitized.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [REDACTED]');
  sanitized = sanitized.replace(/re_[A-Za-z0-9_]{16,}/gi, 're_[REDACTED]');
  return sanitized;
}

/**
 * Validates international E.164 phone numbers for WhatsApp Business Cloud API.
 * Allowed: e.g. +14155552671, +919876543210, 14155552671
 */
function validateWhatsAppPhone(phone?: string | null): { isValid: boolean; normalized?: string; error?: string } {
  if (!phone || typeof phone !== 'string') {
    return { isValid: false, error: 'Customer phone number is missing.' };
  }
  const cleaned = phone.replace(/[\s\(\)\-\.]/g, '');
  const e164Regex = /^\+?[1-9]\d{9,14}$/;
  if (!e164Regex.test(cleaned)) {
    return {
      isValid: false,
      error: `Invalid phone number format: "${phone}". WhatsApp Business API requires a valid international E.164 phone number (e.g., +14155552671 or 14155552671, 10-15 digits).`
    };
  }
  const normalizedForApi = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  return { isValid: true, normalized: normalizedForApi };
}

/**
 * Validates email address format for Resend API.
 */
function validateCustomerEmail(email?: string | null): { isValid: boolean; error?: string } {
  if (!email || typeof email !== 'string') {
    return { isValid: false, error: 'Customer email address is missing.' };
  }
  const trimmed = email.trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(trimmed)) {
    return { isValid: false, error: `Invalid email address format: "${email}".` };
  }
  return { isValid: true };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// 17E. Workspace & Platform Admin Console Endpoints (Strictly RBAC + Tenant Isolated)
async function requirePlatformAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  await requireAuth(req, res, async () => {
    const authUser = (req as any).user as DbUser | undefined;
    if (!isPlatformAdminUser(authUser)) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: Application owner privileges required.',
        code: 'FORBIDDEN'
      });
    }
    next();
  });
}

function sanitizeAdminUser(u: any) {
  if (!u) return null;
  return {
    id: u.id,
    fullName: u.full_name || '',
    companyName: u.company_name || '',
    email: u.email || '',
    role: (u.role || 'Admin') as 'Admin' | 'Analyst' | 'Viewer',
    workspaceId: u.workspace_id || 'ws-default',
    selectedPlan: u.selected_plan || 'growth',
    billingStatus: u.billing_status || 'trialing',
    emailVerified: Boolean(u.email_verified),
    twoFactorEnabled: Boolean(u.two_factor_enabled),
    createdAt: u.created_at,
    updatedAt: u.updated_at
  };
}

app.get('/api/admin/overview', requirePlatformAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;

    const [
      workspaceRecord,
      dbCustomers,
      subscription,
      rawMembers,
      payments,
      orders,
      trialVerifications,
      imports,
      storageListing,
      firebaseIamReady
    ] = await Promise.all([
      db.workspaces.getById(workspaceId),
      db.customers.listByWorkspace(workspaceId),
      db.subscriptions.getByWorkspace(workspaceId),
      db.workspaceMembers.listMembers(workspaceId),
      db.subscriptionPayments.getByWorkspace(workspaceId),
      db.razorpayOrders.listByWorkspace(workspaceId, 100),
      db.trialVerifications.getByWorkspace(workspaceId),
      db.csvImports.listByWorkspace(workspaceId),
      listWorkspaceStorageFiles(workspaceId),
      checkAdcAdminIamAccess(false).catch(() => false)
    ]);

    const customers =
      dbCustomers.length > 0
        ? dbCustomers
        : customersDatabase.filter(c => (c.workspaceId || 'ws-default') === workspaceId);

    const atRiskCustomers = customers.filter(c => isAtRiskScore(c.riskScore) && c.status !== 'saved');
    const savedCustomers = customers.filter(c => c.status === 'saved');
    const totalMrr = customers.reduce((sum, c) => sum + Number(c.mrr || 0), 0);
    const atRiskMrr = atRiskCustomers.reduce((sum, c) => sum + Number(c.mrr || 0), 0);
    const savedMrr = savedCustomers.reduce((sum, c) => sum + Number(c.mrr || 0), 0);

    const ownerId = workspaceRecord?.owner_id || authUser.id;
    const memberIds = new Set<string>([ownerId, ...rawMembers.map(m => m.user_id)]);
    const allUsers = await db.users.listAll().catch(() => usersDatabase as any[]);
    const userById = new Map<string, any>();
    for (const u of allUsers) {
      if (u?.id) userById.set(u.id, u);
    }
    for (const u of usersDatabase) {
      if (u?.id && !userById.has(u.id)) userById.set(u.id, u);
    }

    const members = Array.from(memberIds).map(uid => {
      const mRow = rawMembers.find(m => m.user_id === uid);
      const u = userById.get(uid);
      const workspaceRole: 'owner' | 'admin' | 'member' =
        uid === ownerId ? 'owner' : (mRow?.role || 'member');
      return {
        userId: uid,
        email: u?.email || 'unknown@churnveda.app',
        fullName: u?.full_name || 'Workspace User',
        systemRole: u?.role || 'Member',
        workspaceRole,
        joinedAt: mRow?.created_at || u?.created_at || workspaceRecord?.created_at || new Date().toISOString(),
        twoFactorEnabled: Boolean(u?.two_factor_enabled)
      };
    });

    const dbStatus = getDatabaseStatusInfo();
    const storageSnapshot = getStorageStatusSnapshot();
    const schedulerStatus = getSchedulerStatus(workspaceId);
    const whatsappConfigured = Boolean(
      WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID && WHATSAPP_BUSINESS_ACCOUNT_ID
    );
    const emailConfigured = Boolean(RESEND_API_KEY);
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);

    return res.json({
      success: true,
      isPlatformAdmin: isPlatformAdminUser(authUser),
      workspace: {
        id: workspaceId,
        name: workspaceRecord?.name || authUser.company_name || 'Workspace',
        ownerId,
        createdAt: workspaceRecord?.created_at || authUser.created_at
      },
      metrics: {
        totalCustomers: customers.length,
        atRiskCount: atRiskCustomers.length,
        savedCount: savedCustomers.length,
        totalMrr,
        atRiskMrr,
        savedMrr,
        importCount: imports.length,
        memberCount: members.length,
        storageFileCount: storageListing.files.length
      },
      subscription: subscription || {
        workspace_id: workspaceId,
        tier: authUser.selected_plan || 'growth',
        billing_cycle: 'monthly',
        status: authUser.billing_status || 'trialing',
        payment_verification_status: 'pending',
        trial_ends_at: authUser.trial_end_date || null
      },
      members,
      payments,
      orders,
      trialVerifications,
      storage: {
        status: storageSnapshot,
        backend: storageListing.storageBackend,
        files: storageListing.files
      },
      scheduler: schedulerStatus,
      health: {
        database: {
          engine: dbStatus.engine,
          target: dbStatus.target,
          connected: dbStatus.initialized
        },
        firebaseAdmin: {
          configured: firebaseIamReady,
          status: firebaseIamReady ? 'connected' : 'awaiting_iam'
        },
        cloudStorage: {
          bucket: storageSnapshot.bucket,
          cloudConnected: storageSnapshot.cloudConnected,
          status: storageSnapshot.cloudConnected ? 'connected' : 'local_fallback'
        },
        whatsapp: {
          configured: whatsappConfigured,
          status: whatsappConfigured ? 'connected' : 'not_configured'
        },
        email: {
          configured: emailConfigured,
          status: emailConfigured ? 'connected' : 'not_configured',
          fromEmail: emailConfigured ? RESEND_FROM_EMAIL : null
        },
        aiEngine: {
          configured: geminiConfigured,
          model: geminiConfigured ? 'gemini-3.1-flash-lite' : 'rule-based-fallback'
        }
      }
    });
  } catch (err: any) {
    console.error('[Admin Overview Error]:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: 'Failed to load workspace administration overview.'
    });
  }
});

app.post('/api/admin/members', requireWorkspaceAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const rawEmail = String(req.body?.email || '').trim().toLowerCase();
    const rawRole = String(req.body?.role || 'member').trim().toLowerCase();

    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid member email address.'
      });
    }
    if (rawRole !== 'admin' && rawRole !== 'member') {
      return res.status(400).json({
        success: false,
        error: 'Invalid workspace role. Allowed values: "admin" or "member".'
      });
    }

    const existingUser =
      (await db.users.getByEmail(rawEmail)) ||
      (usersDatabase.find(u => u.email.toLowerCase() === rawEmail) as any);

    if (!existingUser) {
      return res.status(404).json({
        success: false,
        error: 'No registered Churnveda account exists for that email address yet. Ask them to sign up first, then add them to this workspace.'
      });
    }

    const ws = await db.workspaces.getById(workspaceId);
    if (ws?.owner_id === existingUser.id) {
      return res.status(400).json({
        success: false,
        error: 'This user is already the workspace owner.'
      });
    }

    const tier = getWorkspacePlanTier(workspaceId);
    const edition = getWorkspacePlanEdition(workspaceId);
    const limits = getPlanLimits(tier, edition);
    const existingMembers = await db.workspaceMembers.listMembers(workspaceId);
    const alreadyMember = existingMembers.some((m: any) => m.user_id === existingUser.id);
    if (!alreadyMember && Number.isFinite(limits.teamMembers) && existingMembers.length >= limits.teamMembers) {
      return res.status(403).json({
        success: false,
        error: `Team member limit reached (${existingMembers.length}/${limits.teamMembers}) for ${tier.toUpperCase()} (${getEditionLabel(edition)}). Upgrade to Standard or a higher tier to add more team members.`,
        limit: limits.teamMembers,
        current: existingMembers.length
      });
    }

    await db.workspaceMembers.addMember(workspaceId, existingUser.id, rawRole);
    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'admin.member_added',
      targetType: 'workspace_member',
      targetId: existingUser.id,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { memberEmail: rawEmail, role: rawRole }
    });

    return res.status(201).json({
      success: true,
      member: {
        userId: existingUser.id,
        email: existingUser.email,
        fullName: existingUser.full_name,
        systemRole: existingUser.role || 'Member',
        workspaceRole: rawRole,
        joinedAt: new Date().toISOString(),
        twoFactorEnabled: Boolean(existingUser.two_factor_enabled)
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'Failed to add member to workspace.'
    });
  }
});

app.patch('/api/admin/members/:userId', requireWorkspaceAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const targetUserId = String(req.params.userId || '').trim();
    const rawRole = String(req.body?.role || '').trim().toLowerCase();

    if (!targetUserId) {
      return res.status(400).json({ success: false, error: 'Member userId is required.' });
    }
    if (rawRole !== 'admin' && rawRole !== 'member') {
      return res.status(400).json({
        success: false,
        error: 'Invalid workspace role. Allowed values: "admin" or "member".'
      });
    }

    const ws = await db.workspaces.getById(workspaceId);
    if (ws?.owner_id === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'Workspace owner role cannot be modified.'
      });
    }

    const updated = await db.workspaceMembers.updateRole(workspaceId, targetUserId, rawRole);
    if (!updated) {
      return res.status(404).json({
        success: false,
        error: 'Workspace member not found.'
      });
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'admin.member_role_updated',
      targetType: 'workspace_member',
      targetId: targetUserId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { role: rawRole }
    });

    return res.json({ success: true, userId: targetUserId, role: rawRole });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'Failed to update workspace member role.'
    });
  }
});

app.delete('/api/admin/members/:userId', requireWorkspaceAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const targetUserId = String(req.params.userId || '').trim();

    if (!targetUserId) {
      return res.status(400).json({ success: false, error: 'Member userId is required.' });
    }
    const ws = await db.workspaces.getById(workspaceId);
    if (ws?.owner_id === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'Workspace owner cannot be removed.'
      });
    }
    if (targetUserId === authUser.id) {
      return res.status(400).json({
        success: false,
        error: 'You cannot remove your own active session from the workspace.'
      });
    }

    const removed = await db.workspaceMembers.removeMember(workspaceId, targetUserId);
    if (!removed) {
      return res.status(404).json({
        success: false,
        error: 'Workspace member not found.'
      });
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'admin.member_removed',
      targetType: 'workspace_member',
      targetId: targetUserId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined
    });

    return res.json({ success: true, userId: targetUserId });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'Failed to remove workspace member.'
    });
  }
});

app.delete('/api/admin/storage/file', requirePlatformAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const bucket = String(req.query.bucket || req.body?.bucket || 'customer-imports') as StorageBucketId;
    const filePath = String(req.query.path || req.body?.path || '').trim();

    if (!(bucket in STORAGE_BUCKET_CONFIG)) {
      return res.status(400).json({ success: false, error: 'Invalid storage bucket category.' });
    }
    if (!filePath) {
      return res.status(400).json({ success: false, error: 'Parameter "path" is required.' });
    }

    const delRes = await deleteWorkspaceStorageFile({
      workspaceId,
      bucketId: bucket,
      storagePath: filePath
    });

    if (!delRes.success) {
      return res.status(404).json({ success: false, error: delRes.error || 'File not found.' });
    }

    await db.auditLogs.record({
      workspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'admin.storage_file_deleted',
      targetType: 'storage_object',
      targetId: filePath,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { bucket }
    });

    return res.json({ success: true, bucket, path: filePath });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: 'Failed to delete storage file.'
    });
  }
});

app.get('/api/admin/platform/overview', requirePlatformAdmin, async (_req, res) => {
  try {
    const [
      workspaces,
      rawUsers,
      subscriptions,
      payments,
      orders,
      trialVerifications,
      webhookEvents
    ] = await Promise.all([
      db.workspaces.listAll(),
      db.users.listAll(),
      db.subscriptions.listAll(),
      db.subscriptionPayments.listAll(),
      db.razorpayOrders.listAll(100),
      db.trialVerifications.listAll(),
      db.webhookEvents.listRecent(50)
    ]);

    const users = rawUsers.map(sanitizeAdminUser);
    const activeSubscriptions = subscriptions.filter(s => s.status === 'active').length;
    const trialingSubscriptions = subscriptions.filter(s => s.status === 'trialing').length;
    const totalCapturedUsd = payments.reduce((sum, p) => sum + Number(p.amount_usd || 0), 0);

    return res.json({
      success: true,
      summary: {
        totalWorkspaces: workspaces.length,
        totalUsers: users.length,
        activeSubscriptions,
        trialingSubscriptions,
        totalOrders: orders.length,
        totalPayments: payments.length,
        totalCapturedUsd
      },
      workspaces,
      users,
      subscriptions,
      orders,
      payments,
      trialVerifications,
      webhookEvents
    });
  } catch (err: any) {
    console.error('[Platform Admin Overview Error]:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: 'Failed to load platform administration directory.'
    });
  }
});

app.patch('/api/admin/platform/workspaces/:workspaceId/subscription', requirePlatformAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const targetWorkspaceId = String(req.params.workspaceId || '').trim();
    const rawTier = String(req.body?.tier || '').trim().toLowerCase();
    const rawCycle = String(req.body?.billingCycle || 'monthly').trim().toLowerCase();
    const rawStatus = String(req.body?.status || '').trim().toLowerCase();

    const allowedTiers = ['starter', 'growth', 'pro'] as const;
    const allowedCycles = ['monthly', 'annual'] as const;
    const allowedStatuses = ['active', 'trialing', 'pending', 'cancelled', 'halted', 'past_due', 'trial_expired'] as const;

    if (!targetWorkspaceId) {
      return res.status(400).json({ success: false, error: 'workspaceId is required.' });
    }
    if (!allowedTiers.includes(rawTier as any)) {
      return res.status(400).json({ success: false, error: 'Invalid tier. Allowed: starter, growth, pro.' });
    }
    if (!allowedCycles.includes(rawCycle as any)) {
      return res.status(400).json({ success: false, error: 'Invalid billingCycle. Allowed: monthly, annual.' });
    }
    if (!allowedStatuses.includes(rawStatus as any)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid status. Allowed: active, trialing, pending, cancelled, halted, past_due, trial_expired.'
      });
    }

    const ws = await db.workspaces.getById(targetWorkspaceId);
    if (!ws) {
      return res.status(404).json({ success: false, error: 'Workspace not found.' });
    }

    const existingSub = await db.subscriptions.getByWorkspace(targetWorkspaceId);
    const ownerUser = (await db.users.getById(ws.owner_id)) || (await db.users.getByWorkspace(targetWorkspaceId));
    const preservedEdition = normalizePlanEdition(
      existingSub?.plan_edition ?? ownerUser?.plan_edition,
      'standard'
    );
    const plan = getAuthoritativeBillingPlan(rawTier, rawCycle, preservedEdition);
    const nowIso = new Date().toISOString();

    const updatedSub = await db.subscriptions.upsert({
      id: existingSub?.id || `sub_${targetWorkspaceId}`,
      workspace_id: targetWorkspaceId,
      user_id: existingSub?.user_id || ownerUser?.id || ws.owner_id,
      email: existingSub?.email || ownerUser?.email || authUser.email,
      tier: rawTier as 'starter' | 'growth' | 'pro',
      billing_cycle: rawCycle as 'monthly' | 'annual',
      billing_plan_id: plan.id,
      razorpay_plan_id: plan.razorpay_plan_id,
      razorpay_subscription_id: existingSub?.razorpay_subscription_id,
      status: rawStatus as any,
      trial_started_at: existingSub?.trial_started_at || nowIso,
      trial_ends_at: existingSub?.trial_ends_at || new Date(Date.now() + 14 * 86400000).toISOString(),
      payment_verification_status:
        rawStatus === 'active'
          ? 'verified'
          : (existingSub?.payment_verification_status || 'pending'),
      razorpay_verification_order_id: existingSub?.razorpay_verification_order_id,
      razorpay_verification_payment_id: existingSub?.razorpay_verification_payment_id,
      created_at: existingSub?.created_at || nowIso,
      updated_at: nowIso
    });

    const subIdx = subscriptionsDatabase.findIndex(s => s.workspace_id === targetWorkspaceId);
    if (subIdx >= 0) {
      subscriptionsDatabase[subIdx] = updatedSub as any;
    } else {
      subscriptionsDatabase.push(updatedSub as any);
    }

    const mappedUserBillingStatus =
      rawStatus === 'pending' ? 'pending_payment' : rawStatus;

    if (ownerUser) {
      await db.users.updateAdminFields(ownerUser.id, {
        selected_plan: rawTier,
        billing_status: mappedUserBillingStatus,
        billing_plan_id: plan.id,
        razorpay_plan_id: plan.razorpay_plan_id
      });
      const memUser = usersDatabase.find(u => u.id === ownerUser.id);
      if (memUser) {
        memUser.selected_plan = rawTier;
        memUser.billing_status = mappedUserBillingStatus as any;
        memUser.billing_plan_id = plan.id;
        memUser.razorpay_plan_id = plan.razorpay_plan_id;
        memUser.updated_at = nowIso;
      }
    }

    await db.auditLogs.record({
      workspaceId: targetWorkspaceId,
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'platform.subscription_updated',
      targetType: 'subscription',
      targetId: updatedSub.id,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { tier: rawTier, billingCycle: rawCycle, status: rawStatus }
    });

    return res.json({ success: true, subscription: updatedSub });
  } catch (err: any) {
    console.error('[Platform Subscription Update Error]:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update workspace subscription.'
    });
  }
});

app.patch('/api/admin/platform/users/:userId/role', requirePlatformAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const targetUserId = String(req.params.userId || '').trim();
    const rawRole = String(req.body?.role || '').trim();
    const allowedRoles = ['Admin', 'Analyst', 'Viewer'] as const;

    if (!targetUserId) {
      return res.status(400).json({ success: false, error: 'userId is required.' });
    }
    if (!allowedRoles.includes(rawRole as any)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid role. Allowed values: "Admin", "Analyst", or "Viewer".'
      });
    }

    const targetUser = await db.users.getById(targetUserId);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }
    if (isPlatformAdminUser(targetUser as any) && rawRole !== 'Admin') {
      return res.status(400).json({
        success: false,
        error: 'Primary platform administrator cannot be demoted.'
      });
    }
    if (targetUser.id === authUser.id && rawRole !== 'Admin') {
      return res.status(400).json({
        success: false,
        error: 'You cannot demote your own administrator role.'
      });
    }

    const updated = await db.users.updateAdminFields(targetUserId, {
      role: rawRole as 'Admin' | 'Analyst' | 'Viewer'
    });
    const memUser = usersDatabase.find(u => u.id === targetUserId);
    if (memUser) {
      memUser.role = rawRole as 'Admin' | 'Analyst' | 'Viewer';
      memUser.updated_at = new Date().toISOString();
    }

    await db.auditLogs.record({
      workspaceId: targetUser.workspace_id || 'ws-default',
      actorId: authUser.id,
      actorEmail: authUser.email,
      action: 'platform.user_role_updated',
      targetType: 'user',
      targetId: targetUserId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { role: rawRole, targetEmail: targetUser.email }
    });

    return res.json({
      success: true,
      user: sanitizeAdminUser(updated || { ...targetUser, role: rawRole })
    });
  } catch (err: any) {
    console.error('[Platform User Role Error]:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update user role.'
    });
  }
});

// 18A. Get Outbound Integrations Status (Workspace-Aware, Sanitized)
app.get('/api/integrations/outbound-status', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const [waCfg, resendCfg] = await Promise.all([
    getEffectiveWhatsAppConfig(workspaceId),
    getEffectiveResendConfig(workspaceId)
  ]);

  res.json({
    whatsapp: {
      configured: waCfg.configured,
      status: waCfg.configured ? 'connected' : 'not_configured',
      provider: 'WhatsApp Business',
      lastCheckedAt: new Date().toISOString()
    },
    email: {
      configured: resendCfg.configured,
      status: resendCfg.configured ? 'connected' : 'not_configured',
      provider: 'Email Outreach',
      fromEmail: resendCfg.configured ? resendCfg.fromEmail : null,
      lastCheckedAt: new Date().toISOString()
    }
  });
});

// 18B. Safe Outbound Configuration Verification Test (NO customer messages sent)
app.post('/api/integrations/test-config', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const { channel } = req.body;
    if (channel !== 'whatsapp' && channel !== 'email') {
      return res.status(400).json({
        success: false,
        error: 'Invalid channel. Allowed values: "whatsapp" or "email".'
      });
    }

    if (channel === 'whatsapp') {
      const waCfg = await getEffectiveWhatsAppConfig(workspaceId);
      if (!waCfg.configured) {
        return res.json({
          channel: 'whatsapp',
          verified: false,
          status: 'not_configured',
          message: 'WhatsApp Business messaging is not connected yet for this workspace.'
        });
      }

      // Safe test against Meta Graph API endpoint for phone number metadata (NO message sent)
      try {
        const metaRes = await fetch(
          `https://graph.facebook.com/v18.0/${waCfg.phoneNumberId}?fields=verified_name,code_verification_status,display_phone_number,quality_rating`,
          {
            headers: {
              'Authorization': `Bearer ${waCfg.accessToken}`
            }
          }
        );
        const metaData = await metaRes.json().catch(() => ({}));

        if (metaRes.ok && metaData.id) {
          return res.json({
            channel: 'whatsapp',
            verified: true,
            status: 'connected',
            message: `WhatsApp Business channel verified${metaData.display_phone_number ? ` (${metaData.display_phone_number})` : ''}.`,
            safeDetails: `Verified Name: ${metaData.verified_name || 'Active'}, Quality: ${metaData.quality_rating || 'GREEN'}`
          });
        } else {
          const errDetail = metaData?.error?.message || 'WhatsApp verification failed.';
          return res.json({
            channel: 'whatsapp',
            verified: false,
            status: 'error',
            message: `WhatsApp verification failed: ${sanitizeErrorMessage(errDetail)}`
          });
        }
      } catch (networkErr: any) {
        return res.json({
          channel: 'whatsapp',
          verified: false,
          status: 'error',
          message: `Network error verifying WhatsApp channel: ${sanitizeErrorMessage(networkErr.message)}`
        });
      }
    }

    if (channel === 'email') {
      const resendCfg = await getEffectiveResendConfig(workspaceId);
      if (!resendCfg.configured) {
        return res.json({
          channel: 'email',
          verified: false,
          status: 'not_configured',
          message: 'Resend email outreach is not connected yet for this workspace.'
        });
      }

      try {
        const resendRes = await fetch('https://api.resend.com/api-keys', {
          headers: {
            'Authorization': `Bearer ${resendCfg.apiKey}`
          }
        });
        const resendData = await resendRes.json().catch(() => ({}));

        if (resendRes.ok) {
          return res.json({
            channel: 'email',
            verified: true,
            status: 'connected',
            message: 'Email outreach channel verified successfully.',
            safeDetails: `Sender Address: ${resendCfg.fromEmail}`
          });
        } else {
          const errDetail = resendData?.message || 'Email verification failed.';
          return res.json({
            channel: 'email',
            verified: false,
            status: 'error',
            message: `Resend API verification failed: ${sanitizeErrorMessage(errDetail)}`,
            distinction: 'CONFIGURATION_VERIFIED_ONLY_NO_MESSAGE_SENT'
          });
        }
      } catch (networkErr: any) {
        return res.json({
          channel: 'email',
          verified: false,
          status: 'error',
          message: `Network error verifying Resend API: ${sanitizeErrorMessage(networkErr.message)}`,
          distinction: 'CONFIGURATION_VERIFIED_ONLY_NO_MESSAGE_SENT'
        });
      }
    }
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to verify configuration')
    });
  }
});

// 18B2. Meta WhatsApp Cloud API Webhook (Verification Challenge + HMAC-SHA256 Signature + STOP Opt-Out)
app.get('/api/whatsapp/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const expectedToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();

  if (!expectedToken) {
    return res.status(503).send('WhatsApp webhook verification token not configured.');
  }

  let matches = false;
  try {
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(expectedToken, 'utf8');
    matches = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    matches = false;
  }

  if (mode === 'subscribe' && matches) {
    return res.status(200).type('text/plain').send(challenge);
  }
  return res.status(403).send('Forbidden');
});

app.post('/api/whatsapp/webhook', async (req, res) => {
  try {
    const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();
    const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;

    if (!appSecret) {
      if (isProd) {
        return res.status(503).json({ success: false, error: 'WHATSAPP_APP_SECRET is not configured on the server.' });
      }
      return res.status(503).json({ success: false, error: 'WhatsApp webhook signature secret not configured.' });
    }

    const sigHeader = String(req.headers['x-hub-signature-256'] || '').trim();
    if (!sigHeader.startsWith('sha256=')) {
      return res.status(401).json({ success: false, error: 'Missing required x-hub-signature-256 header.' });
    }

    const rawBody = (req as any).rawBody || JSON.stringify(req.body);
    const expectedSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');

    let isValid = false;
    try {
      const a = Buffer.from(expectedSig, 'utf8');
      const b = Buffer.from(sigHeader, 'utf8');
      isValid = a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      isValid = false;
    }

    if (!isValid) {
      return res.status(403).json({ success: false, error: 'Invalid Meta WhatsApp webhook signature.' });
    }

    // Handle incoming STOP / UNSUBSCRIBE keywords
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
        for (const msg of messages) {
          const from = String(msg?.from || '').replace(/[\s\(\)\-\.]/g, '').replace(/^\+/, '');
          const bodyText = String(msg?.text?.body || '').trim().toUpperCase();
          if (from && /^(STOP|UNSUBSCRIBE|CANCEL|END|QUIT|OPTOUT)$/.test(bodyText)) {
            markPhoneOptedOut(from);
            await db.unsubscribes.add('whatsapp', from).catch(() => {});
          }
        }

        // Handle Meta WhatsApp delivery receipts for reconciliation by provider_message_id
        const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
        for (const st of statuses) {
          const wamid = String(st?.id || '').trim();
          const stName = String(st?.status || '').trim().toLowerCase();
          if (!wamid || !['sent', 'delivered', 'read', 'failed'].includes(stName)) continue;
          const tsIso = st?.timestamp && Number.isFinite(Number(st.timestamp))
            ? new Date(Number(st.timestamp) * 1000).toISOString()
            : new Date().toISOString();

          const matchedMsg = await db.retentionMessages.findByProviderMessageId(wamid).catch(() => null);
          const matchedQueue = matchedMsg ? null : await db.outboundQueue.findByProviderMessageId(wamid).catch(() => null);
          const wsId = matchedMsg?.workspace_id || matchedQueue?.workspace_id;
          const msgId = matchedMsg?.id || matchedQueue?.message_id;
          if (!wsId || !msgId) continue;

          if (stName === 'failed') {
            const errTitle = sanitizeErrorMessage(String(st?.errors?.[0]?.title || st?.errors?.[0]?.message || 'WhatsApp delivery failed'));
            await db.outboundQueue.reconcileConfirmedNotSent(wsId, msgId, errTitle, tsIso).catch(() => {});
            await db.retentionMessages.syncStatusFromQueue({
              workspaceId: wsId,
              messageId: msgId,
              status: matchedMsg?.status === 'sent' ? 'sent' : 'failed',
              deliveryStatus: 'failed',
              error: errTitle,
              failedAt: tsIso,
              lastAttemptAt: tsIso
            }).catch(() => {});
            await db.outboundAttempts.record({
              workspace_id: wsId,
              message_id: msgId,
              attempt_number: 1,
              channel: 'whatsapp',
              provider: 'whatsapp_webhook',
              outcome: 'webhook_status',
              provider_message_id: wamid,
              error: errTitle,
              started_at: tsIso,
              completed_at: tsIso
            }).catch(() => {});
          } else {
            await db.outboundQueue.reconcileConfirmedSent(wsId, msgId, wamid, tsIso).catch(() => {});
            await db.messageApprovals.resolveReconciledSent(wsId, msgId, wamid, { email: 'whatsapp_webhook' }, `Meta webhook status: ${stName}`).catch(() => {});
            await db.retentionMessages.syncStatusFromQueue({
              workspaceId: wsId,
              messageId: msgId,
              status: 'sent',
              sentVia: 'whatsapp',
              deliveryStatus: stName,
              providerMessageId: wamid,
              sentAt: matchedMsg?.sent_at || tsIso,
              lastAttemptAt: tsIso
            }).catch(() => {});
            await db.outboundAttempts.record({
              workspace_id: wsId,
              message_id: msgId,
              attempt_number: 1,
              channel: 'whatsapp',
              provider: 'whatsapp_webhook',
              outcome: 'webhook_status',
              provider_message_id: wamid,
              reconciliation_note: `Meta webhook confirmed ${stName}`,
              started_at: tsIso,
              completed_at: tsIso
            }).catch(() => {});
          }
        }
      }
    }

    return res.json({ status: 'ok', received: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: sanitizeErrorMessage(err?.message || 'WhatsApp webhook error') });
  }
});

// 18B-0. List Persisted Canonical Retention Messages for Authenticated Workspace
app.get('/api/messages', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const rows = await db.retentionMessages.listByWorkspace(workspaceId);
    const messages = rows.map(mapDbRetentionMessageToClient);
    return res.json({ success: true, messages });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load workspace messages.')
    });
  }
});

// 18B-0b. Edit Message Draft (Persists user-edited content/subject; invalidates approval if changed)
app.post('/api/messages/:messageId/edit', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    const { content, subject, channel, customerId, customerName, customerEmail, customerPhone, reason, purpose } = req.body || {};

    if (!messageId || messageId.length > 160) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }
    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ success: false, error: 'Message content cannot be empty.' });
    }

    let existing = await db.retentionMessages.get(workspaceId, messageId);
    const approval = await db.messageApprovals.get(workspaceId, messageId);
    const queueItem = await getQueueItemAsync(messageId, workspaceId);

    if (
      existing?.status === 'sent' ||
      approval?.status === 'sent' ||
      queueItem?.status === 'SENT'
    ) {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_ALREADY_SENT',
        error: 'Sent messages cannot be edited.'
      });
    }
    if (
      existing?.status === 'sending' ||
      approval?.status === 'sending' ||
      queueItem?.status === 'SENDING'
    ) {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_SEND_IN_PROGRESS',
        error: 'Cannot edit a message while it is actively processing.'
      });
    }

    // If caller provides a messageId that does not exist yet in this workspace, ensure customer belongs to workspace
    if (!existing) {
      const targetChannel: 'whatsapp' | 'email' = channel === 'whatsapp' ? 'whatsapp' : 'email';
      const targetCustomerId = String(customerId || approval?.customer_id || '').trim();
      if (!targetCustomerId) {
        return res.status(404).json({ success: false, code: 'MESSAGE_NOT_FOUND', error: 'Message not found in this workspace.' });
      }
      const wsCustomer = customersDatabase.find(
        (c) => (c.workspaceId || 'ws-default') === workspaceId && c.id === targetCustomerId
      ) || (await db.customers.listByWorkspace(workspaceId).catch(() => [])).find((c) => c.id === targetCustomerId);
      if (!wsCustomer) {
        return res.status(404).json({ success: false, code: 'CUSTOMER_NOT_FOUND', error: 'Customer not found in this workspace.' });
      }
      const nowIso = new Date().toISOString();
      existing = {
        id: messageId,
        workspace_id: workspaceId,
        customer_id: wsCustomer.id,
        customer_name: String(customerName || wsCustomer.name || wsCustomer.company_name || 'Customer'),
        company_name: wsCustomer.company_name || null,
        customer_email: String(customerEmail || wsCustomer.email || ''),
        customer_phone: customerPhone ? String(customerPhone) : ((wsCustomer as any).phone || null),
        channel: targetChannel,
        subject: targetChannel === 'email' ? (subject !== undefined ? String(subject) : '') : null,
        content: String(content),
        generated_subject: null,
        generated_content: null,
        content_source: 'user_edited',
        is_user_edited: true,
        edited_by_user_id: authUser.id,
        edited_by_email: authUser.email,
        edited_at: nowIso,
        purpose: purpose ? String(purpose) : null,
        reason: reason ? String(reason) : '',
        status: 'ready',
        mrr_protected: wsCustomer.mrr ?? null,
        created_at: nowIso,
        updated_at: nowIso
      };
    }

    const nextSubject = existing.channel === 'email'
      ? (subject !== undefined ? String(subject) : (existing.subject ?? ''))
      : null;
    const nextContent = String(content);
    const contentChanged =
      nextContent !== existing.content ||
      String(nextSubject ?? '').trim() !== String(existing.subject ?? '').trim();

    let approvalInvalidated = false;
    const nowIso = new Date().toISOString();

    // Any edit to an approved/queued message requires admin privilege and invalidates the old approval
    const hasActiveApproval =
      approval?.status === 'approved' ||
      existing.status === 'approved' ||
      existing.status === 'queued' ||
      queueItem?.status === 'QUEUED';

    if (hasActiveApproval && contentChanged) {
      const isAdmin = await isUserWorkspaceAdmin(authUser, workspaceId);
      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Only workspace owners or admins can edit an approved message.'
        });
      }
      if (approval?.status === 'approved') {
        const rev = await db.messageApprovals.revoke({
          workspaceId,
          messageId,
          revokedByUserId: authUser.id,
          revokedByEmail: authUser.email
        });
        if (!rev.ok) {
          const denied = rev as { ok: false; statusCode: number; code: string; error: string };
          return res.status(denied.statusCode).json({
            success: false,
            code: denied.code,
            error: denied.error
          });
        }
        approvalInvalidated = true;
      }
      if (queueItem?.status === 'QUEUED') {
        await db.outboundQueue.failIfQueued(
          workspaceId,
          messageId,
          'Approval invalidated because message content was edited.'
        );
        approvalInvalidated = true;
      }
    }

    const nextStatus: DbRetentionMessage['status'] = approvalInvalidated
      ? 'ready'
      : existing.status === 'failed'
      ? 'ready'
      : existing.status;

    const updated = await db.retentionMessages.save({
      ...existing,
      subject: nextSubject,
      content: nextContent,
      content_source: 'user_edited',
      is_user_edited: true,
      edited_by_user_id: authUser.id,
      edited_by_email: authUser.email,
      edited_at: nowIso,
      status: nextStatus,
      ...(approvalInvalidated
        ? {
            approved_by_user_id: null,
            approved_by_email: null,
            approved_at: null,
            revoked_by_user_id: authUser.id,
            revoked_by_email: authUser.email,
            revoked_at: nowIso,
            queued_at: null,
            failure_reason: 'Approval revoked after draft edit. Re-approval required before sending.'
          }
        : {}),
      updated_at: nowIso
    });

    await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});

    return res.json({
      success: true,
      approvalInvalidated,
      message: mapDbRetentionMessageToClient(updated)
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to save message edit.')
    });
  }
});

// 18B-0c. Regenerate Message Draft (Protects user-edited drafts unless overwriteEdited=true; revokes approval)
app.post('/api/messages/:messageId/regenerate', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    const { overwriteEdited = false, tone } = req.body || {};

    if (!messageId || messageId.length > 160) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }

    const existing = await db.retentionMessages.get(workspaceId, messageId);
    if (!existing) {
      return res.status(404).json({ success: false, code: 'MESSAGE_NOT_FOUND', error: 'Message not found in this workspace.' });
    }

    const approval = await db.messageApprovals.get(workspaceId, messageId);
    const queueItem = await getQueueItemAsync(messageId, workspaceId);

    if (existing.status === 'sent' || approval?.status === 'sent' || queueItem?.status === 'SENT') {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_ALREADY_SENT',
        error: 'Sent messages cannot be regenerated.'
      });
    }
    if (existing.status === 'sending' || approval?.status === 'sending' || queueItem?.status === 'SENDING') {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_SEND_IN_PROGRESS',
        error: 'Cannot regenerate a message while it is actively processing.'
      });
    }

    // Never silently overwrite user-edited drafts!
    if ((existing.is_user_edited || existing.content_source === 'user_edited') && overwriteEdited !== true) {
      return res.status(409).json({
        success: false,
        code: 'EDITED_DRAFT_PROTECTED',
        error: 'This draft has been edited by a user. Confirm overwrite to replace your edited content with newly generated copy.'
      });
    }

    const hasActiveApproval =
      approval?.status === 'approved' ||
      existing.status === 'approved' ||
      existing.status === 'queued' ||
      queueItem?.status === 'QUEUED';

    let approvalInvalidated = false;
    const nowIso = new Date().toISOString();

    if (hasActiveApproval) {
      const isAdmin = await isUserWorkspaceAdmin(authUser, workspaceId);
      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Only workspace owners or admins can regenerate an approved message.'
        });
      }
      if (approval?.status === 'approved') {
        const rev = await db.messageApprovals.revoke({
          workspaceId,
          messageId,
          revokedByUserId: authUser.id,
          revokedByEmail: authUser.email
        });
        if (!rev.ok) {
          const denied = rev as { ok: false; statusCode: number; code: string; error: string };
          return res.status(denied.statusCode).json({
            success: false,
            code: denied.code,
            error: denied.error
          });
        }
        approvalInvalidated = true;
      }
      if (queueItem?.status === 'QUEUED') {
        await db.outboundQueue.failIfQueued(
          workspaceId,
          messageId,
          'Approval invalidated because draft was regenerated.'
        );
        approvalInvalidated = true;
      }
    }

    const wsCustomer =
      customersDatabase.find((c) => (c.workspaceId || 'ws-default') === workspaceId && c.id === existing.customer_id) ||
      (await db.customers.listByWorkspace(workspaceId).catch(() => [])).find((c) => c.id === existing.customer_id);

    const customerForDraft: Customer = wsCustomer || ({
      id: existing.customer_id,
      name: existing.customer_name || 'Customer',
      company_name: existing.company_name || undefined,
      email: existing.customer_email || '',
      phone: existing.customer_phone || undefined
    } as Customer);

    const effectiveTone: 'Empathetic' | 'Professional' | 'Direct' =
      tone === 'Direct' || tone === 'Professional' || tone === 'Empathetic' ? tone : 'Direct';
    const urgency = assessUrgency(customerForDraft);
    const nextAction = selectSpecificNextAction(customerForDraft, urgency);
    const drafts = buildCustomerDraftMessages(customerForDraft, nextAction.actionType, nextAction.concreteNextAction, effectiveTone);

    const nextSubject = existing.channel === 'email' ? drafts.emailSubject : null;
    const nextContent = existing.channel === 'whatsapp' ? drafts.whatsappDraft : drafts.emailDraft;

    const updated = await db.retentionMessages.save({
      ...existing,
      subject: nextSubject,
      content: nextContent,
      generated_subject: nextSubject,
      generated_content: nextContent,
      content_source: 'generated',
      is_user_edited: false,
      edited_by_user_id: null,
      edited_by_email: null,
      edited_at: null,
      purpose: nextAction.actionType,
      status: 'ready',
      approved_by_user_id: null,
      approved_by_email: null,
      approved_at: null,
      ...(approvalInvalidated
        ? {
            revoked_by_user_id: authUser.id,
            revoked_by_email: authUser.email,
            revoked_at: nowIso,
            queued_at: null,
            failure_reason: 'Approval revoked after draft regeneration. Re-approval required.'
          }
        : {}),
      updated_at: nowIso
    });

    await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});

    return res.json({
      success: true,
      approvalInvalidated,
      message: mapDbRetentionMessageToClient(updated)
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to regenerate message.')
    });
  }
});

// 18B-0d. Reject Message Draft (Server-persisted; revokes active approval & fails queued job)
app.post('/api/messages/:messageId/reject', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    const { channel, customerId, customerName, customerEmail, customerPhone, subject, content, reason } = req.body || {};

    if (!messageId || messageId.length > 160) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }

    let existing = await db.retentionMessages.get(workspaceId, messageId);
    const approval = await db.messageApprovals.get(workspaceId, messageId);
    const queueItem = await getQueueItemAsync(messageId, workspaceId);

    if (existing?.status === 'sent' || approval?.status === 'sent' || queueItem?.status === 'SENT') {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_ALREADY_SENT',
        error: 'Sent messages cannot be rejected.'
      });
    }
    if (existing?.status === 'sending' || approval?.status === 'sending' || queueItem?.status === 'SENDING') {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_SEND_IN_PROGRESS',
        error: 'Cannot reject a message while it is actively processing.'
      });
    }

    const hasActiveApproval =
      approval?.status === 'approved' ||
      existing?.status === 'approved' ||
      existing?.status === 'queued' ||
      queueItem?.status === 'QUEUED';

    const nowIso = new Date().toISOString();
    let approvalRevoked = false;

    if (hasActiveApproval) {
      const isAdmin = await isUserWorkspaceAdmin(authUser, workspaceId);
      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Only workspace owners or admins can reject an approved message.'
        });
      }
      if (approval?.status === 'approved') {
        const rev = await db.messageApprovals.revoke({
          workspaceId,
          messageId,
          revokedByUserId: authUser.id,
          revokedByEmail: authUser.email
        });
        if (!rev.ok) {
          const denied = rev as { ok: false; statusCode: number; code: string; error: string };
          return res.status(denied.statusCode).json({
            success: false,
            code: denied.code,
            error: denied.error
          });
        }
        approvalRevoked = true;
      }
      if (queueItem?.status === 'QUEUED') {
        await db.outboundQueue.failIfQueued(workspaceId, messageId, 'Message rejected by reviewer.');
        approvalRevoked = true;
      }
    }

    if (!existing) {
      const targetChannel: 'whatsapp' | 'email' = channel === 'whatsapp' ? 'whatsapp' : 'email';
      const targetCustomerId = String(customerId || approval?.customer_id || 'cust-generic').trim();
      existing = {
        id: messageId,
        workspace_id: workspaceId,
        customer_id: targetCustomerId,
        customer_name: String(customerName || 'Customer'),
        customer_email: String(customerEmail || ''),
        customer_phone: customerPhone ? String(customerPhone) : null,
        channel: targetChannel,
        subject: subject !== undefined ? String(subject) : null,
        content: String(content || ''),
        content_source: 'generated',
        is_user_edited: false,
        reason: String(reason || ''),
        status: 'rejected',
        created_at: nowIso,
        updated_at: nowIso
      };
    }

    const updated = await db.retentionMessages.save({
      ...existing,
      status: 'rejected',
      rejected_by_user_id: authUser.id,
      rejected_by_email: authUser.email,
      rejected_at: nowIso,
      ...(approvalRevoked
        ? {
            approved_by_user_id: null,
            approved_by_email: null,
            approved_at: null,
            revoked_by_user_id: authUser.id,
            revoked_by_email: authUser.email,
            revoked_at: nowIso,
            queued_at: null
          }
        : {}),
      updated_at: nowIso
    });

    await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});

    return res.json({
      success: true,
      approvalRevoked,
      message: mapDbRetentionMessageToClient(updated)
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to reject message.')
    });
  }
});

// 18B-0e. Record Manual Copy (Never downgrades approved/queued/sending/sent/rejected)
app.post('/api/messages/:messageId/copy', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    if (!messageId) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }
    const existing = await db.retentionMessages.get(workspaceId, messageId);
    if (!existing) {
      return res.status(404).json({ success: false, code: 'MESSAGE_NOT_FOUND', error: 'Message not found in this workspace.' });
    }
    const nowIso = new Date().toISOString();
    const keepStatus = ['approved', 'queued', 'sending', 'sent', 'rejected'].includes(existing.status);
    const updated = await db.retentionMessages.save({
      ...existing,
      status: keepStatus ? existing.status : 'copied',
      copied_at: nowIso,
      updated_at: nowIso
    });
    if (!keepStatus) {
      await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});
    }
    return res.json({ success: true, message: mapDbRetentionMessageToClient(updated) });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to record copy status.')
    });
  }
});

// 18B-1. Persist Explicit Human Approval for an Outbound Retention Message (Owner/Admin only; never auto-sends)
app.post('/api/messages/:messageId/approve', requireWorkspaceAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    const { channel, customerId, recipientEmail, recipientPhone, subject, content, customerName, reason } = req.body || {};

    if (!messageId || messageId.length > 160) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }
    if (channel !== 'whatsapp' && channel !== 'email') {
      return res.status(400).json({ success: false, error: 'Invalid channel. Allowed: "whatsapp" or "email".' });
    }
    if (!content || !String(content).trim()) {
      return res.status(400).json({ success: false, error: 'Message content is required to record approval.' });
    }

    const recipient = channel === 'email' ? String(recipientEmail || '') : String(recipientPhone || '');
    const result = await db.messageApprovals.approve({
      workspaceId,
      messageId,
      customerId: customerId ? String(customerId) : undefined,
      channel,
      recipient,
      subject: subject ? String(subject) : undefined,
      content: String(content),
      approvedByUserId: authUser.id,
      approvedByEmail: authUser.email
    });

    if (!result.ok) {
      const denied = result as { ok: false; statusCode: number; code: string; error: string };
      return res.status(denied.statusCode).json({
        success: false,
        code: denied.code,
        error: denied.error
      });
    }

    // Keep durable retention_messages row synchronized with approved content/status
    const existingMsg = await db.retentionMessages.get(workspaceId, messageId);
    const nowIso = result.approval.approved_at || new Date().toISOString();
    const normalizedSubj = channel === 'email' ? (subject !== undefined ? String(subject) : (existingMsg?.subject ?? null)) : null;
    await db.retentionMessages.save({
      ...(existingMsg || {
        id: messageId,
        workspace_id: workspaceId,
        customer_id: customerId ? String(customerId) : 'cust-generic',
        customer_name: String(customerName || 'Customer'),
        customer_email: channel === 'email' ? String(recipientEmail || '') : '',
        customer_phone: channel === 'whatsapp' ? String(recipientPhone || '') : null,
        channel,
        content_source: 'generated' as const,
        is_user_edited: false,
        reason: String(reason || ''),
        created_at: nowIso
      }),
      subject: normalizedSubj,
      content: String(content),
      customer_email: channel === 'email' ? String(recipientEmail || existingMsg?.customer_email || '') : (existingMsg?.customer_email || ''),
      customer_phone: channel === 'whatsapp' ? String(recipientPhone || existingMsg?.customer_phone || '') : (existingMsg?.customer_phone || null),
      status: 'approved',
      approved_by_user_id: authUser.id,
      approved_by_email: authUser.email,
      approved_at: nowIso,
      revoked_by_user_id: null,
      revoked_by_email: null,
      revoked_at: null,
      rejected_by_user_id: null,
      rejected_by_email: null,
      rejected_at: null,
      failure_reason: null,
      updated_at: nowIso
    }).catch(() => {});

    await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});

    return res.json({
      success: true,
      approval: {
        messageId: result.approval.message_id,
        workspaceId: result.approval.workspace_id,
        channel: result.approval.channel,
        status: result.approval.status,
        approvedByEmail: result.approval.approved_by_email,
        approvedAt: result.approval.approved_at,
        expiresAt: result.approval.expires_at
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to record message approval.')
    });
  }
});

// 18B-2. Revoke Persisted Message Approval (Owner/Admin only)
app.post('/api/messages/:messageId/revoke-approval', requireWorkspaceAdmin, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();

    if (!messageId) {
      return res.status(400).json({ success: false, error: 'Valid messageId is required.' });
    }

    const result = await db.messageApprovals.revoke({
      workspaceId,
      messageId,
      revokedByUserId: authUser.id,
      revokedByEmail: authUser.email
    });

    if (!result.ok) {
      const denied = result as { ok: false; statusCode: number; code: string; error: string };
      return res.status(denied.statusCode).json({
        success: false,
        code: denied.code,
        error: denied.error
      });
    }

    // Also fail any QUEUED outbound job so worker cannot dispatch after revocation
    await db.outboundQueue.failIfQueued(workspaceId, messageId, 'Approval revoked by administrator.').catch(() => {});

    // Synchronize durable retention_messages back to 'ready' (preserving user-edited content!)
    const existingMsg = await db.retentionMessages.get(workspaceId, messageId);
    if (existingMsg && existingMsg.status !== 'sent' && existingMsg.status !== 'sending') {
      const nowIso = result.approval.revoked_at || new Date().toISOString();
      await db.retentionMessages.save({
        ...existingMsg,
        status: 'ready',
        approved_by_user_id: null,
        approved_by_email: null,
        approved_at: null,
        revoked_by_user_id: authUser.id,
        revoked_by_email: authUser.email,
        revoked_at: nowIso,
        queued_at: null,
        failure_reason: 'Approval revoked by administrator.',
        updated_at: nowIso
      }).catch(() => {});
    }

    await computeAndPersistWorkspaceWeeklyBrief(workspaceId).catch(() => {});

    return res.json({
      success: true,
      approval: {
        messageId: result.approval.message_id,
        workspaceId: result.approval.workspace_id,
        status: result.approval.status,
        revokedByEmail: result.approval.revoked_by_email,
        revokedAt: result.approval.revoked_at
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to revoke message approval.')
    });
  }
});

// 18B-3. Read Persisted Message Approval Status (scoped to authenticated workspace)
app.get('/api/messages/:messageId/approval', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    const approval = await db.messageApprovals.get(workspaceId, messageId);
    if (!approval) {
      return res.status(404).json({ success: false, status: 'unapproved', error: 'No approval record found for this message.' });
    }
    return res.json({
      success: true,
      approval: {
        messageId: approval.message_id,
        workspaceId: approval.workspace_id,
        channel: approval.channel,
        status: approval.status,
        approvedByEmail: approval.approved_by_email,
        approvedAt: approval.approved_at,
        expiresAt: approval.expires_at,
        revokedAt: approval.revoked_at,
        sentAt: approval.sent_at
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load approval status.')
    });
  }
});

// 18B-1. Durable Attempt History for a Message (Workspace-Scoped)
app.get('/api/messages/:messageId/attempts', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const messageId = String(req.params.messageId || '').trim();
    if (!messageId) {
      return res.status(400).json({ success: false, error: 'Missing messageId.' });
    }
    const existing = await db.retentionMessages.get(workspaceId, messageId);
    const queueRow = existing ? null : await db.outboundQueue.get(workspaceId, messageId);
    const rows = await db.outboundAttempts.listByMessage(workspaceId, messageId);
    if (!existing && !queueRow && rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Message not found in this workspace.' });
    }
    const attempts = rows.map((a) => ({
      id: a.id,
      workspaceId: a.workspace_id,
      messageId: a.message_id,
      attemptNumber: a.attempt_number,
      workerId: a.worker_id || undefined,
      channel: a.channel,
      provider: a.provider,
      outcome: a.outcome,
      providerMessageId: a.provider_message_id || undefined,
      error: a.error || undefined,
      startedAt: a.started_at,
      completedAt: a.completed_at || undefined,
      reconciledByUserId: a.reconciled_by_user_id || undefined,
      reconciledByEmail: a.reconciled_by_email || undefined,
      reconciledAt: a.reconciled_at || undefined,
      reconciliationNote: a.reconciliation_note || undefined
    }));
    return res.json({ success: true, attempts });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to load message attempts.')
    });
  }
});

// 18B-2. Authorized Manual Reconciliation for DELIVERY_UNKNOWN / Interrupted Sends
app.post('/api/messages/:messageId/reconcile', requireWorkspaceAdmin, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as { id?: string; email?: string } | undefined;
    const actor = {
      userId: String(authUser?.id || (req as any).userId || '').trim() || null,
      email: String(authUser?.email || (req as any).userEmail || '').trim() || null
    };
    const messageId = String(req.params.messageId || '').trim();
    const decision = String(req.body?.decision || '').trim();
    const providerMessageId = String(req.body?.providerMessageId || '').trim();
    const note = String(req.body?.note || '').trim().slice(0, 1000);

    if (!messageId) {
      return res.status(400).json({ success: false, error: 'Missing messageId.' });
    }
    if (decision !== 'confirm_sent' && decision !== 'confirm_not_sent') {
      return res.status(400).json({
        success: false,
        error: 'Invalid reconciliation decision. Allowed values: "confirm_sent" or "confirm_not_sent".'
      });
    }

    const existingMsg = await db.retentionMessages.get(workspaceId, messageId);
    const existingQueue = await db.outboundQueue.get(workspaceId, messageId);
    if (!existingMsg && !existingQueue) {
      return res.status(404).json({ success: false, error: 'Message not found in this workspace.' });
    }

    const currentStatus = existingMsg?.status || normalizeMessageStatus(existingQueue?.status);
    if (currentStatus === 'sent' && decision === 'confirm_not_sent') {
      return res.status(409).json({
        success: false,
        code: 'MESSAGE_ALREADY_SENT',
        error: 'Cannot mark an already-confirmed sent message as not sent.'
      });
    }
    if (currentStatus !== 'delivery_unknown' && existingQueue?.status !== 'DELIVERY_UNKNOWN' && currentStatus !== 'sending') {
      return res.status(409).json({
        success: false,
        code: 'NOT_RECONCILABLE',
        error: `Message is currently "${currentStatus}" and does not require unknown-delivery reconciliation.`
      });
    }

    const nowIso = new Date().toISOString();
    const priorAttempts = await db.outboundAttempts.listByMessage(workspaceId, messageId);
    const nextAttemptNumber = priorAttempts.length + 1;
    const channel: 'whatsapp' | 'email' = existingMsg?.channel || existingQueue?.channel || 'email';

    if (decision === 'confirm_sent') {
      const verifiedProviderId =
        providerMessageId ||
        existingMsg?.provider_message_id ||
        existingQueue?.provider_message_id ||
        '';
      if (!verifiedProviderId) {
        return res.status(400).json({
          success: false,
          code: 'PROVIDER_ID_REQUIRED',
          error: 'Confirming a message as sent requires a verified providerMessageId receipt (never fabricate a receipt).'
        });
      }

      await db.outboundQueue.reconcileConfirmedSent(workspaceId, messageId, verifiedProviderId, nowIso).catch(() => {});
      await db.messageApprovals.resolveReconciledSent(workspaceId, messageId, verifiedProviderId, actor, note || 'Admin confirmed sent during reconciliation').catch(() => {});

      const customerId = existingMsg?.customer_id || existingQueue?.customer_id || 'unknown';
      const recipient =
        channel === 'email'
          ? (existingMsg?.customer_email || existingQueue?.recipient_email || '')
          : (existingMsg?.customer_phone || existingQueue?.recipient_phone || '');
      const content = existingMsg?.content || existingQueue?.content || '';
      if (content) {
        await recordPersistentOutboundSend({
          workspaceId,
          messageId,
          channel,
          customerId,
          recipient,
          content,
          providerMessageId: verifiedProviderId
        }).catch(() => {});
      }

      const attempt = await db.outboundAttempts.record({
        workspace_id: workspaceId,
        message_id: messageId,
        attempt_number: nextAttemptNumber,
        channel,
        provider: 'manual_reconciliation',
        outcome: 'reconciled_sent',
        provider_message_id: verifiedProviderId,
        started_at: nowIso,
        completed_at: nowIso,
        reconciled_by_user_id: actor.userId,
        reconciled_by_email: actor.email,
        reconciled_at: nowIso,
        reconciliation_note: note || 'Admin confirmed delivery via provider logs.'
      });

      const savedMsg = existingMsg
        ? await db.retentionMessages.save({
            ...existingMsg,
            status: 'sent',
            provider_message_id: verifiedProviderId,
            delivery_status: existingMsg.delivery_status === 'delivered' || existingMsg.delivery_status === 'read' ? existingMsg.delivery_status : 'accepted',
            sent_at: existingMsg.sent_at || nowIso,
            failure_reason: null,
            reconciled_by_user_id: actor.userId,
            reconciled_by_email: actor.email,
            reconciled_at: nowIso,
            reconciliation_note: note || 'Admin confirmed delivery via provider logs.',
            updated_at: nowIso
          })
        : null;

      await db.auditLogs.record({
        workspaceId,
        actorId: actor.userId || undefined,
        actorEmail: actor.email || undefined,
        action: 'message.reconciled_sent',
        targetType: 'message',
        targetId: messageId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent') || undefined,
        metadata: { channel, providerMessageId: verifiedProviderId, note: note || undefined }
      }).catch(() => {});

      return res.json({
        success: true,
        decision,
        message: savedMsg ? mapDbRetentionMessageToClient(savedMsg) : undefined,
        attempt,
        attemptCount: nextAttemptNumber
      });
    }

    // decision === 'confirm_not_sent'
    const reasonText = note || 'Admin confirmed provider did not send the message. Approval revoked — explicit re-approval is required before retrying.';
    await db.outboundQueue.reconcileConfirmedNotSent(workspaceId, messageId, reasonText, nowIso).catch(() => {});
    await db.messageApprovals.resolveReconciledNotSent(workspaceId, messageId, actor, reasonText).catch(() => {});

    const attempt = await db.outboundAttempts.record({
      workspace_id: workspaceId,
      message_id: messageId,
      attempt_number: nextAttemptNumber,
      channel,
      provider: 'manual_reconciliation',
      outcome: 'reconciled_not_sent',
      error: reasonText,
      started_at: nowIso,
      completed_at: nowIso,
      reconciled_by_user_id: actor.userId,
      reconciled_by_email: actor.email,
      reconciled_at: nowIso,
      reconciliation_note: reasonText
    });

    const savedMsg = existingMsg
      ? await db.retentionMessages.save({
          ...existingMsg,
          status: 'ready',
          delivery_status: 'not_connected',
          approved_at: null,
          approved_by_email: null,
          approved_by_user_id: null,
          revoked_at: nowIso,
          revoked_by_email: actor.email,
          revoked_by_user_id: actor.userId,
          failure_reason: reasonText,
          reconciled_by_user_id: actor.userId,
          reconciled_by_email: actor.email,
          reconciled_at: nowIso,
          reconciliation_note: reasonText,
          updated_at: nowIso
        })
      : null;

    await db.auditLogs.record({
      workspaceId,
      actorId: actor.userId || undefined,
      actorEmail: actor.email || undefined,
      action: 'message.reconciled_not_sent',
      targetType: 'message',
      targetId: messageId,
      ipAddress: req.ip,
      userAgent: req.get('user-agent') || undefined,
      metadata: { channel, note: reasonText }
    }).catch(() => {});

    return res.json({
      success: true,
      decision,
      requiresReapproval: true,
      message: savedMsg ? mapDbRetentionMessageToClient(savedMsg) : undefined,
      attempt,
      attemptCount: nextAttemptNumber
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to reconcile message delivery.')
    });
  }
});

// 18B-3. Record Client-Side Gmail OAuth Send Outcome Server-Side (Does NOT force Gmail into outbound queue)
app.post('/api/messages/:messageId/record-gmail-sent', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const authUser = (req as any).user as { id?: string; email?: string } | undefined;
    const actor = {
      userId: String(authUser?.id || (req as any).userId || '').trim() || null,
      email: String(authUser?.email || (req as any).userEmail || '').trim() || null
    };
    const requestedMessageId = String(req.params.messageId || '').trim();
    const {
      outcome,
      gmailMessageId,
      gmailThreadId,
      customerId,
      customerName,
      companyName,
      customerEmail,
      subject,
      content,
      error: clientError,
      purpose,
      lifecycleKey,
      reason,
      mrrProtected
    } = req.body || {};

    if (!customerId || !content) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: customerId and content are required.'
      });
    }

    const normalizedOutcome = String(outcome || '').trim().toLowerCase();
    if (normalizedOutcome !== 'confirmed' && normalizedOutcome !== 'uncertain' && normalizedOutcome !== 'failed') {
      return res.status(400).json({
        success: false,
        error: 'Invalid outcome. Allowed values: "confirmed", "uncertain", or "failed".'
      });
    }

    const cleanGmailId = String(gmailMessageId || '').trim();
    if (normalizedOutcome === 'confirmed' && !cleanGmailId) {
      return res.status(400).json({
        success: false,
        code: 'GMAIL_MESSAGE_ID_REQUIRED',
        error: 'A confirmed Gmail send requires a verified Gmail API message ID. Record uncertain outcomes as "uncertain".'
      });
    }

    // Verify customer belongs to this workspace when present in the workspace catalog (prevents cross-workspace ID binding)
    const wsCustomer = await db.customers.getById(workspaceId, String(customerId)).catch(() => null);
    if (!wsCustomer) {
      const otherWsExists = await db.retentionMessages.get(workspaceId, requestedMessageId).catch(() => null);
      if (!otherWsExists) {
        return res.status(404).json({
          success: false,
          code: 'CUSTOMER_NOT_IN_WORKSPACE',
          error: 'Customer not found in the authenticated workspace.'
        });
      }
    }

    const scopeKey = typeof lifecycleKey === 'string' && lifecycleKey.trim()
      ? lifecycleKey.trim()
      : undefined;
    const canonicalId =
      requestedMessageId && requestedMessageId !== 'auto'
        ? requestedMessageId
        : buildCanonicalMessageId(workspaceId, String(customerId), 'email', scopeKey);

    const existing = await db.retentionMessages.get(workspaceId, canonicalId);
    const nowIso = new Date().toISOString();
    const priorAttempts = await db.outboundAttempts.listByMessage(workspaceId, canonicalId);
    const attemptNumber = priorAttempts.length + 1;
    const providerReceiptId = cleanGmailId ? (cleanGmailId.startsWith('gmail:') ? cleanGmailId : `gmail:${cleanGmailId}`) : null;
    const safeClientError = clientError ? sanitizeErrorMessage(String(clientError)) : null;

    if (normalizedOutcome === 'confirmed') {
      const base: DbRetentionMessage = existing || {
        id: canonicalId,
        workspace_id: workspaceId,
        customer_id: String(customerId),
        customer_name: String(customerName || wsCustomer?.name || 'Customer'),
        company_name: companyName ?? wsCustomer?.company_name ?? null,
        customer_email: String(customerEmail || wsCustomer?.email || ''),
        customer_phone: wsCustomer?.phone || null,
        channel: 'email',
        subject: subject !== undefined ? String(subject) : null,
        content: String(content),
        generated_subject: subject !== undefined ? String(subject) : null,
        generated_content: String(content),
        content_source: 'user_edited',
        is_user_edited: true,
        purpose: purpose ? String(purpose) : 'Gmail outreach',
        lifecycle_key: scopeKey || null,
        reason: String(reason || 'Manual Gmail retention outreach'),
        status: 'sent',
        mrr_protected: mrrProtected !== undefined ? Number(mrrProtected) : (wsCustomer?.mrr ?? null),
        created_at: nowIso,
        updated_at: nowIso
      };

      const savedMsg = await db.retentionMessages.save({
        ...base,
        subject: subject !== undefined ? String(subject) : base.subject,
        content: String(content),
        status: 'sent',
        sent_via: 'gmail',
        provider_message_id: providerReceiptId,
        // Honest status: Gmail API acceptance confirms the message entered Gmail's sent pipeline, NOT recipient inbox delivery.
        delivery_status: 'accepted',
        sent_at: nowIso,
        last_attempt_at: nowIso,
        failure_reason: null,
        lifecycle_key: base.lifecycle_key || scopeKey || null,
        updated_at: nowIso
      });

      await recordPersistentOutboundSend({
        workspaceId,
        messageId: canonicalId,
        channel: 'email',
        customerId: String(customerId),
        recipient: savedMsg.customer_email || 'gmail-recipient',
        content: String(content),
        providerMessageId: providerReceiptId!
      }).catch(() => {});

      await db.outboundAttempts.record({
        workspace_id: workspaceId,
        message_id: canonicalId,
        attempt_number: attemptNumber,
        channel: 'email',
        provider: 'gmail_oauth',
        outcome: 'gmail_confirmed',
        provider_message_id: providerReceiptId,
        reconciliation_note: gmailThreadId ? `Gmail thread ${String(gmailThreadId).slice(0, 120)}` : 'Accepted by Gmail API',
        started_at: nowIso,
        completed_at: nowIso,
        reconciled_by_user_id: actor.userId,
        reconciled_by_email: actor.email
      }).catch(() => {});

      return res.json({
        success: true,
        outcome: 'confirmed',
        message: mapDbRetentionMessageToClient(savedMsg),
        providerMessageId: providerReceiptId,
        deliveryStatus: 'accepted'
      });
    }

    if (normalizedOutcome === 'uncertain') {
      const uncertaintyMsg =
        safeClientError ||
        'Gmail send outcome is uncertain (request timed out or returned no Gmail message ID). Check your Gmail Sent folder before retrying.';
      const base: DbRetentionMessage = existing || {
        id: canonicalId,
        workspace_id: workspaceId,
        customer_id: String(customerId),
        customer_name: String(customerName || wsCustomer?.name || 'Customer'),
        company_name: companyName ?? wsCustomer?.company_name ?? null,
        customer_email: String(customerEmail || wsCustomer?.email || ''),
        customer_phone: wsCustomer?.phone || null,
        channel: 'email',
        subject: subject !== undefined ? String(subject) : null,
        content: String(content),
        generated_subject: subject !== undefined ? String(subject) : null,
        generated_content: String(content),
        content_source: 'user_edited',
        is_user_edited: true,
        purpose: purpose ? String(purpose) : 'Gmail outreach',
        lifecycle_key: scopeKey || null,
        reason: String(reason || 'Manual Gmail retention outreach'),
        status: 'delivery_unknown',
        mrr_protected: mrrProtected !== undefined ? Number(mrrProtected) : (wsCustomer?.mrr ?? null),
        created_at: nowIso,
        updated_at: nowIso
      };

      const savedMsg = await db.retentionMessages.save({
        ...base,
        status: base.status === 'sent' ? 'sent' : 'delivery_unknown',
        sent_via: 'gmail',
        provider_message_id: base.status === 'sent' ? base.provider_message_id : null,
        delivery_status: base.status === 'sent' ? base.delivery_status : 'unknown',
        failure_reason: uncertaintyMsg,
        last_attempt_at: nowIso,
        lifecycle_key: base.lifecycle_key || scopeKey || null,
        updated_at: nowIso
      });

      await db.outboundAttempts.record({
        workspace_id: workspaceId,
        message_id: canonicalId,
        attempt_number: attemptNumber,
        channel: 'email',
        provider: 'gmail_oauth',
        outcome: 'gmail_uncertain',
        error: uncertaintyMsg,
        started_at: nowIso,
        completed_at: nowIso,
        reconciled_by_user_id: actor.userId,
        reconciled_by_email: actor.email
      }).catch(() => {});

      return res.json({
        success: true,
        outcome: 'uncertain',
        message: mapDbRetentionMessageToClient(savedMsg),
        deliveryStatus: savedMsg.delivery_status
      });
    }

    // normalizedOutcome === 'failed' — preserve draft status, never fabricate 'sent'
    const failMsg = safeClientError || 'Gmail API rejected the send request.';
    await db.outboundAttempts.record({
      workspace_id: workspaceId,
      message_id: canonicalId,
      attempt_number: attemptNumber,
      channel: 'email',
      provider: 'gmail_oauth',
      outcome: 'gmail_failed',
      error: failMsg,
      started_at: nowIso,
      completed_at: nowIso,
      reconciled_by_user_id: actor.userId,
      reconciled_by_email: actor.email
    }).catch(() => {});

    if (existing && existing.status !== 'sent' && existing.status !== 'delivery_unknown') {
      const updated = await db.retentionMessages.save({
        ...existing,
        failure_reason: failMsg,
        last_attempt_at: nowIso,
        updated_at: nowIso
      });
      return res.json({
        success: true,
        outcome: 'failed',
        message: mapDbRetentionMessageToClient(updated)
      });
    }

    return res.json({
      success: true,
      outcome: 'failed',
      message: existing ? mapDbRetentionMessageToClient(existing) : undefined
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to record Gmail send outcome.')
    });
  }
});

// 18C. Send Message via Real WhatsApp Business Cloud API or Resend Email API (Consent, Dedup & Retry Hardened)
app.post('/api/messages/send', requireAuth, messagingLimiter, async (req, res) => {
  try {
    const {
      messageId,
      channel,
      recipientEmail,
      recipientPhone,
      subject,
      content,
      customerId,
      customerName,
      templateName,
      templateLanguage,
      templateParams
    } = req.body;

    if (!messageId || !channel || !content) {
      return res.status(400).json({
        success: false,
        status: 'FAILED',
        error: 'Missing required fields: messageId, channel, and content are required.'
      });
    }

    if (channel !== 'whatsapp' && channel !== 'email') {
      return res.status(400).json({
        success: false,
        status: 'FAILED',
        error: `Invalid channel "${channel}". Allowed channels: "whatsapp" or "email".`
      });
    }

    const targetWorkspace = (req as any).workspaceId as string;
    const access = getWorkspaceAccessStatus(targetWorkspace);
    if (!access.isAllowedAccess) {
      return res.status(403).json({
        success: false,
        status: 'FAILED',
        error: access.message || 'Your subscription or trial is inactive. Please choose a plan to dispatch outreach messages.',
        code: access.status === 'trial_expired' ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_INACTIVE',
        trialExpired: access.status === 'trial_expired'
      });
    }

    // 1. ATOMICALLY CLAIM PERSISTED SERVER-SIDE HUMAN APPROVAL (never trust req.body.isApproved)
    const approvalRecipient = channel === 'email' ? String(recipientEmail || '') : String(recipientPhone || '');
    const approvalClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: targetWorkspace,
      messageId: String(messageId),
      channel,
      recipient: approvalRecipient,
      subject: subject ? String(subject) : undefined,
      content: String(content)
    });
    if (!approvalClaim.allowed) {
      const denied = approvalClaim as { allowed: false; statusCode: number; code: string; error: string };
      return res.status(denied.statusCode).json({
        success: false,
        status: denied.statusCode === 409 ? 'DUPLICATE_SUPPRESSED' : 'FAILED',
        code: denied.code,
        error: denied.error
      });
    }

    const claimToken = approvalClaim.claimToken;
    let finalizedSent = false;

    try {
      // 1A. Persistent Duplicate & Same-Day Customer Outreach Prevention
      const dupCheck = await checkPersistentIdempotencyOrDailyDuplicate({
        workspaceId: targetWorkspace,
        messageId: String(messageId),
        channel,
        customerId: customerId ? String(customerId) : undefined,
        content: String(content)
      });
      if (dupCheck.isDuplicate) {
        if (dupCheck.existingProviderId) {
          await db.messageApprovals.markSent(targetWorkspace, String(messageId), dupCheck.existingProviderId, claimToken).catch(() => {});
          finalizedSent = true;
        }
        return res.status(409).json({
          success: false,
          status: 'DUPLICATE_SUPPRESSED',
          duplicate: true,
          providerMessageId: dupCheck.existingProviderId,
          error: dupCheck.reason || 'Duplicate outbound message prevented.'
        });
      }

      // 1B. Check customer consent / opt-out BEFORE deducting monthly quota or dispatching
      if (channel === 'whatsapp') {
        const waCfg = await getEffectiveWhatsAppConfig(targetWorkspace);
        if (!waCfg.configured) {
          return res.status(400).json({
            success: false,
            status: 'FAILED',
            error: 'WhatsApp Business messaging is not connected yet for this workspace.'
          });
        }

        const phoneValidation = validateWhatsAppPhone(recipientPhone);
        if (!phoneValidation.isValid || !phoneValidation.normalized) {
          return res.status(400).json({
            success: false,
            status: 'FAILED',
            error: phoneValidation.error || 'Invalid customer phone number.'
          });
        }

        const optedOut =
          isPhoneOptedOut(phoneValidation.normalized) ||
          (await db.unsubscribes.has('whatsapp', phoneValidation.normalized).catch(() => false)) ||
          (await db.unsubscribes.has('whatsapp', `+${phoneValidation.normalized}`).catch(() => false));
        if (optedOut) {
          markPhoneOptedOut(phoneValidation.normalized);
          return res.status(403).json({
            success: false,
            status: 'OPTED_OUT',
            code: 'RECIPIENT_OPTED_OUT',
            error: 'Recipient has opted out of WhatsApp retention messages (STOP).'
          });
        }

        const stagingWaGate = checkStagingWhatsappRecipientAllowed(phoneValidation.normalized);
        if (!stagingWaGate.allowed) {
          return res.status(403).json({
            success: false,
            status: 'BLOCKED_STAGING_SANDBOX',
            code: 'STAGING_OUTBOUND_BLOCKED',
            error: stagingWaGate.reason || 'WhatsApp recipient blocked by staging sandbox guard.'
          });
        }

        const msgUsage = checkAndRecordMessageUsage(targetWorkspace, channel);
        if (!msgUsage.allowed) {
          return res.status(403).json({
            success: false,
            status: 'FAILED',
            error: msgUsage.error,
            code: 'MESSAGE_LIMIT_REACHED'
          });
        }

        const waEndpoint = `https://graph.facebook.com/v18.0/${waCfg.phoneNumberId}/messages`;
        const attemptStartedAt = new Date().toISOString();
        try {
          const waRes = await fetch(waEndpoint, {
            method: 'POST',
            signal: AbortSignal.timeout(10000),
            headers: {
              'Authorization': `Bearer ${waCfg.accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(
              buildWhatsAppOutboundPayload({
                toNormalized: phoneValidation.normalized,
                textBody: String(content),
                templateName: typeof templateName === 'string' && templateName.trim() ? templateName.trim() : undefined,
                templateLanguage: typeof templateLanguage === 'string' && templateLanguage.trim() ? templateLanguage.trim() : 'en_US',
                templateParams: Array.isArray(templateParams) ? templateParams.map((p) => String(p)) : undefined
              })
            )
          });

          const waData = await waRes.json().catch(() => ({}));
          if (waRes.ok) {
            const providerMessageId = typeof waData?.messages?.[0]?.id === 'string'
              ? waData.messages[0].id.trim()
              : '';
            if (!providerMessageId) {
              // Never fabricate a provider receipt; lock approval and require manual reconciliation.
              const errMsg = 'WhatsApp API returned HTTP 2xx without a provider message ID. Delivery status is unknown — reconcile before retrying.';
              await db.outboundAttempts.record({
                workspace_id: targetWorkspace,
                message_id: String(messageId),
                attempt_number: 1,
                channel: 'whatsapp',
                provider: 'whatsapp',
                outcome: 'ambiguous_unknown',
                error: errMsg,
                started_at: attemptStartedAt,
                completed_at: new Date().toISOString()
              }).catch(() => {});
              await db.retentionMessages.syncStatusFromQueue({
                workspaceId: targetWorkspace,
                messageId: String(messageId),
                status: 'delivery_unknown',
                sentVia: 'whatsapp',
                deliveryStatus: 'unknown',
                error: errMsg
              }).catch(() => {});
              finalizedSent = true;
              return res.status(202).json({
                success: false,
                status: 'DELIVERY_UNKNOWN',
                code: 'DELIVERY_UNKNOWN',
                messageId,
                channel: 'whatsapp',
                error: errMsg
              });
            }

            await db.messageApprovals.markSent(targetWorkspace, String(messageId), providerMessageId, claimToken).catch(() => {});
            finalizedSent = true;
            await recordPersistentOutboundSend({
              workspaceId: targetWorkspace,
              messageId: String(messageId),
              channel: 'whatsapp',
              customerId: customerId ? String(customerId) : undefined,
              recipient: phoneValidation.normalized,
              content: String(content),
              providerMessageId
            });
            await db.outboundAttempts.record({
              workspace_id: targetWorkspace,
              message_id: String(messageId),
              attempt_number: 1,
              channel: 'whatsapp',
              provider: 'whatsapp',
              outcome: 'sent',
              provider_message_id: providerMessageId,
              started_at: attemptStartedAt,
              completed_at: new Date().toISOString()
            }).catch(() => {});
            await db.retentionMessages.syncStatusFromQueue({
              workspaceId: targetWorkspace,
              messageId: String(messageId),
              status: 'sent',
              sentVia: 'whatsapp',
              deliveryStatus: 'accepted',
              providerMessageId,
              sentAt: new Date().toISOString()
            }).catch(() => {});
            const fbCtx = getFirebaseCtx(req);
            if (fbCtx) {
              await firebaseBackend.outboundMessages.upsert(fbCtx, {
                id: messageId,
                customerId,
                customerName,
                channel: 'whatsapp',
                recipient: String(recipientPhone || ''),
                content,
                status: 'SENT',
                providerMessageId
              }).catch(() => {});
            }
            return res.json({
              success: true,
              status: 'SENT',
              messageId,
              channel: 'whatsapp',
              providerMessageId,
              deliveryStatus: 'accepted',
              sentAt: new Date().toISOString(),
              message: `WhatsApp message accepted for delivery to ${recipientPhone}.`
            });
          }

          const rawErr = waData?.error?.message || waData?.error?.error_user_msg || `Meta API HTTP ${waRes.status}`;
          const lastWaErr = sanitizeErrorMessage(rawErr);
          if (waRes.status >= 400 && waRes.status < 500) {
            await db.outboundAttempts.record({
              workspace_id: targetWorkspace,
              message_id: String(messageId),
              attempt_number: 1,
              channel: 'whatsapp',
              provider: 'whatsapp',
              outcome: 'failed',
              error: lastWaErr,
              started_at: attemptStartedAt,
              completed_at: new Date().toISOString()
            }).catch(() => {});
            return res.status(400).json({
              success: false,
              status: 'FAILED',
              error: `WhatsApp delivery rejected: ${lastWaErr}`
            });
          }

          // 5xx / 502-504: outcome may be ambiguous; do NOT auto-retry POST in a blind loop.
          const ambiguousErr = `WhatsApp provider returned HTTP ${waRes.status} (${lastWaErr}). Delivery status is unknown — reconcile before retrying.`;
          await db.outboundAttempts.record({
            workspace_id: targetWorkspace,
            message_id: String(messageId),
            attempt_number: 1,
            channel: 'whatsapp',
            provider: 'whatsapp',
            outcome: 'ambiguous_unknown',
            error: ambiguousErr,
            started_at: attemptStartedAt,
            completed_at: new Date().toISOString()
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: targetWorkspace,
            messageId: String(messageId),
            status: 'delivery_unknown',
            sentVia: 'whatsapp',
            deliveryStatus: 'unknown',
            error: ambiguousErr
          }).catch(() => {});
          finalizedSent = true;
          return res.status(502).json({
            success: false,
            status: 'DELIVERY_UNKNOWN',
            code: 'DELIVERY_UNKNOWN',
            messageId,
            channel: 'whatsapp',
            error: ambiguousErr
          });
        } catch (networkErr: any) {
          const lastWaErr = sanitizeErrorMessage(networkErr?.message || 'Network error calling WhatsApp API');
          const ambiguousErr = `WhatsApp request ended without confirmation (${lastWaErr}). Delivery status is unknown — reconcile before retrying.`;
          await db.outboundAttempts.record({
            workspace_id: targetWorkspace,
            message_id: String(messageId),
            attempt_number: 1,
            channel: 'whatsapp',
            provider: 'whatsapp',
            outcome: 'ambiguous_unknown',
            error: ambiguousErr,
            started_at: attemptStartedAt,
            completed_at: new Date().toISOString()
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: targetWorkspace,
            messageId: String(messageId),
            status: 'delivery_unknown',
            sentVia: 'whatsapp',
            deliveryStatus: 'unknown',
            error: ambiguousErr
          }).catch(() => {});
          finalizedSent = true;
          return res.status(502).json({
            success: false,
            status: 'DELIVERY_UNKNOWN',
            code: 'DELIVERY_UNKNOWN',
            messageId,
            channel: 'whatsapp',
            error: ambiguousErr
          });
        }
      }

      // 3. DISPATCH THROUGH REAL RESEND EMAIL API
      if (channel === 'email') {
        const resendCfg = await getEffectiveResendConfig(targetWorkspace);
        if (!resendCfg.configured) {
          return res.status(400).json({
            success: false,
            status: 'FAILED',
            error: 'Email delivery is not connected yet for this workspace.'
          });
        }

        const emailValidation = validateCustomerEmail(recipientEmail);
        if (!emailValidation.isValid) {
          return res.status(400).json({
            success: false,
            status: 'FAILED',
            error: emailValidation.error || 'Invalid customer email address.'
          });
        }

        const recipientEmailClean = String(recipientEmail).trim().toLowerCase();
        const unsubscribed =
          isEmailUnsubscribed(recipientEmailClean) ||
          (await db.unsubscribes.has('email', recipientEmailClean).catch(() => false));
        if (unsubscribed) {
          markEmailUnsubscribed(recipientEmailClean);
          return res.status(403).json({
            success: false,
            status: 'OPTED_OUT',
            code: 'RECIPIENT_UNSUBSCRIBED',
            error: 'Recipient has unsubscribed from outbound retention emails.'
          });
        }

        const stagingEmailGate = checkStagingEmailRecipientAllowed(recipientEmailClean);
        if (!stagingEmailGate.allowed) {
          return res.status(403).json({
            success: false,
            status: 'BLOCKED_STAGING_SANDBOX',
            code: 'STAGING_OUTBOUND_BLOCKED',
            error: stagingEmailGate.reason || 'Email recipient blocked by staging sandbox guard.'
          });
        }

        const msgUsage = checkAndRecordMessageUsage(targetWorkspace, channel);
        if (!msgUsage.allowed) {
          return res.status(403).json({
            success: false,
            status: 'FAILED',
            error: msgUsage.error,
            code: 'MESSAGE_LIMIT_REACHED'
          });
        }

        const emailSubject = subject || `Checking in regarding your ${customerName || 'workspace'} account`;
        const siteBase = resolveCanonicalSiteUrl();
        const unsubscribeUrl = `${siteBase}/api/communications/unsubscribe?email=${encodeURIComponent(recipientEmailClean)}`;
        const postalAddress = (process.env.POSTAL_ADDRESS || 'Churnveda Support · Business Postal Address').trim();
        const textWithFooter = String(content).includes('/unsubscribe')
          ? String(content)
          : `${content}\n\n---\nUnsubscribe: ${unsubscribeUrl}\n${postalAddress}`;
        const htmlBody = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #111827;"><div style="white-space: pre-wrap;">${escapeHtml(content)}</div><hr style="margin: 24px 0 12px; border: 0; border-top: 1px solid #e5e7eb;" /><div style="font-size: 12px; color: #6b7280; line-height: 1.5;"><p style="margin: 0 0 4px;"><a href="${unsubscribeUrl}" style="color: #1e3a8a; text-decoration: underline;">Unsubscribe from future emails</a></p><p style="margin: 0;">${escapeHtml(postalAddress)}</p></div></div>`;

        const attemptStartedAt = new Date().toISOString();
        const resendIdempotencyKey = crypto
          .createHash('sha256')
          .update(`${targetWorkspace}\0${messageId}\0email\0${content}`)
          .digest('hex')
          .slice(0, 48);
        try {
          const resendRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            signal: AbortSignal.timeout(10000),
            headers: {
              'Authorization': `Bearer ${resendCfg.apiKey}`,
              'Content-Type': 'application/json',
              'Idempotency-Key': resendIdempotencyKey
            },
            body: JSON.stringify({
              from: resendCfg.fromEmail,
              to: [recipientEmailClean],
              subject: emailSubject,
              headers: {
                'List-Unsubscribe': `<${unsubscribeUrl}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
              },
              text: textWithFooter,
              html: htmlBody
            })
          });

          const resendData = await resendRes.json().catch(() => ({}));
          if (resendRes.ok) {
            const providerMessageId = typeof resendData?.id === 'string'
              ? resendData.id.trim()
              : '';
            if (!providerMessageId) {
              const errMsg = 'Resend API returned HTTP 2xx without a provider email ID. Delivery status is unknown — reconcile before retrying.';
              await db.outboundAttempts.record({
                workspace_id: targetWorkspace,
                message_id: String(messageId),
                attempt_number: 1,
                channel: 'email',
                provider: 'resend',
                outcome: 'ambiguous_unknown',
                error: errMsg,
                started_at: attemptStartedAt,
                completed_at: new Date().toISOString()
              }).catch(() => {});
              await db.retentionMessages.syncStatusFromQueue({
                workspaceId: targetWorkspace,
                messageId: String(messageId),
                status: 'delivery_unknown',
                sentVia: 'resend',
                deliveryStatus: 'unknown',
                error: errMsg
              }).catch(() => {});
              finalizedSent = true;
              return res.status(202).json({
                success: false,
                status: 'DELIVERY_UNKNOWN',
                code: 'DELIVERY_UNKNOWN',
                messageId,
                channel: 'email',
                error: errMsg
              });
            }

            await db.messageApprovals.markSent(targetWorkspace, String(messageId), providerMessageId, claimToken).catch(() => {});
            finalizedSent = true;
            await recordPersistentOutboundSend({
              workspaceId: targetWorkspace,
              messageId: String(messageId),
              channel: 'email',
              customerId: customerId ? String(customerId) : undefined,
              recipient: recipientEmailClean,
              content: String(content),
              providerMessageId
            });
            await db.outboundAttempts.record({
              workspace_id: targetWorkspace,
              message_id: String(messageId),
              attempt_number: 1,
              channel: 'email',
              provider: 'resend',
              outcome: 'sent',
              provider_message_id: providerMessageId,
              started_at: attemptStartedAt,
              completed_at: new Date().toISOString()
            }).catch(() => {});
            await db.retentionMessages.syncStatusFromQueue({
              workspaceId: targetWorkspace,
              messageId: String(messageId),
              status: 'sent',
              sentVia: 'resend',
              deliveryStatus: 'accepted',
              providerMessageId,
              sentAt: new Date().toISOString()
            }).catch(() => {});
            const fbCtx = getFirebaseCtx(req);
            if (fbCtx) {
              await firebaseBackend.outboundMessages.upsert(fbCtx, {
                id: messageId,
                customerId,
                customerName,
                channel: 'email',
                recipient: recipientEmailClean,
                subject: emailSubject,
                content,
                status: 'SENT',
                providerMessageId
              }).catch(() => {});
            }
            return res.json({
              success: true,
              status: 'SENT',
              messageId,
              channel: 'email',
              providerMessageId,
              deliveryStatus: 'accepted',
              sentAt: new Date().toISOString(),
              message: `Email accepted by Resend API for ${recipientEmail}.`
            });
          }

          const rawErr = resendData?.message || resendData?.name || `Resend API HTTP ${resendRes.status}`;
          const lastResendErr = sanitizeErrorMessage(rawErr);
          if (resendRes.status >= 400 && resendRes.status < 500) {
            await db.outboundAttempts.record({
              workspace_id: targetWorkspace,
              message_id: String(messageId),
              attempt_number: 1,
              channel: 'email',
              provider: 'resend',
              outcome: 'failed',
              error: lastResendErr,
              started_at: attemptStartedAt,
              completed_at: new Date().toISOString()
            }).catch(() => {});
            return res.status(400).json({
              success: false,
              status: 'FAILED',
              error: `Resend API rejected email send: ${lastResendErr}`
            });
          }

          const ambiguousErr = `Resend API returned HTTP ${resendRes.status} (${lastResendErr}). Delivery status is unknown — reconcile before retrying.`;
          await db.outboundAttempts.record({
            workspace_id: targetWorkspace,
            message_id: String(messageId),
            attempt_number: 1,
            channel: 'email',
            provider: 'resend',
            outcome: 'ambiguous_unknown',
            error: ambiguousErr,
            started_at: attemptStartedAt,
            completed_at: new Date().toISOString()
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: targetWorkspace,
            messageId: String(messageId),
            status: 'delivery_unknown',
            sentVia: 'resend',
            deliveryStatus: 'unknown',
            error: ambiguousErr
          }).catch(() => {});
          finalizedSent = true;
          return res.status(502).json({
            success: false,
            status: 'DELIVERY_UNKNOWN',
            code: 'DELIVERY_UNKNOWN',
            messageId,
            channel: 'email',
            error: ambiguousErr
          });
        } catch (networkErr: any) {
          const lastResendErr = sanitizeErrorMessage(networkErr?.message || 'Network error calling Resend API');
          const ambiguousErr = `Resend request ended without confirmation (${lastResendErr}). Delivery status is unknown — reconcile before retrying.`;
          await db.outboundAttempts.record({
            workspace_id: targetWorkspace,
            message_id: String(messageId),
            attempt_number: 1,
            channel: 'email',
            provider: 'resend',
            outcome: 'ambiguous_unknown',
            error: ambiguousErr,
            started_at: attemptStartedAt,
            completed_at: new Date().toISOString()
          }).catch(() => {});
          await db.retentionMessages.syncStatusFromQueue({
            workspaceId: targetWorkspace,
            messageId: String(messageId),
            status: 'delivery_unknown',
            sentVia: 'resend',
            deliveryStatus: 'unknown',
            error: ambiguousErr
          }).catch(() => {});
          finalizedSent = true;
          return res.status(502).json({
            success: false,
            status: 'DELIVERY_UNKNOWN',
            code: 'DELIVERY_UNKNOWN',
            messageId,
            channel: 'email',
            error: ambiguousErr
          });
        }
      }
    } finally {
      if (!finalizedSent) {
        await db.messageApprovals.releaseClaim(targetWorkspace, String(messageId), claimToken).catch(() => {});
      }
    }
  } catch (err: any) {
    res.status(500).json({
      success: false,
      status: 'FAILED',
      error: sanitizeErrorMessage(err?.message || 'Failed to dispatch message')
    });
  }
});

// ----------------------------------------------------
// 19. AUTOMATIC SENDING QUEUE & SCHEDULER API
// ----------------------------------------------------

// 19A. Enqueue Approved Retention Messages (Area 2, 4)
app.post('/api/queue/enqueue', requireAuth, messagingLimiter, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;

    // Support single item or batch items
    const rawMessages: any[] = Array.isArray(req.body.messages)
      ? req.body.messages
      : [req.body];

    if (!rawMessages || rawMessages.length === 0) {
      return res.status(400).json({ success: false, error: 'No messages provided to enqueue.' });
    }

    const enqueuedItems: any[] = [];
    let newlyEnqueuedCount = 0;
    let duplicatesBlocked = 0;

    for (const msg of rawMessages) {
      if (!msg.messageId || !msg.channel || !msg.content) {
        continue;
      }

      if (msg.channel !== 'whatsapp' && msg.channel !== 'email') {
        return res.status(400).json({
          success: false,
          error: `Invalid channel "${msg.channel}" for message ${msg.messageId}.`
        });
      }

      const recipient =
        msg.channel === 'email'
          ? String(msg.recipientEmail || msg.customerEmail || '')
          : String(msg.recipientPhone || msg.customerPhone || '');

      const outcome = await withEnqueueKeyLock(workspaceId, String(msg.messageId), async () => {
        // Independent server-side persisted approval gate (never trust msg.isApproved)
        const approvalCheck = await db.messageApprovals.verifyForDispatch({
          workspaceId,
          messageId: String(msg.messageId),
          channel: msg.channel,
          recipient,
          subject: msg.subject ? String(msg.subject) : undefined,
          content: String(msg.content)
        });
        if (!approvalCheck.allowed) {
          const denied = approvalCheck as { allowed: false; statusCode: number; code: string; error: string };
          if (denied.code === 'MESSAGE_ALREADY_SENT' || denied.code === 'MESSAGE_SEND_IN_PROGRESS') {
            return { kind: 'duplicate' as const, queueItem: await getQueueItemAsync(String(msg.messageId), workspaceId) };
          }
          return { kind: 'denied' as const, denied };
        }

        // Prevent duplicate queue jobs OR quota double-charges across concurrent requests (DB-backed)
        const existingQueued = await getQueueItemAsync(String(msg.messageId), workspaceId);
        if (existingQueued && (existingQueued.status === 'QUEUED' || existingQueued.status === 'SENDING' || existingQueued.status === 'SENT')) {
          const dupResult = await enqueueApprovedMessageDurable({
            messageId: msg.messageId,
            workspaceId,
            channel: msg.channel,
            customerId: msg.customerId || 'cust-generic',
            customerName: msg.customerName || 'Customer',
            recipientPhone: msg.recipientPhone || msg.customerPhone,
            recipientEmail: msg.recipientEmail || msg.customerEmail,
            subject: msg.subject,
            content: msg.content,
            isApproved: true
          });
          return { kind: 'duplicate' as const, queueItem: dupResult.queueItem };
        }

        // Server-side monthly message quota check (only for new queue jobs)
        const msgUsage = checkAndRecordMessageUsage(workspaceId, msg.channel);
        if (!msgUsage.allowed) {
          return { kind: 'quota_exceeded' as const, error: msgUsage.error };
        }

        const result = await enqueueApprovedMessageDurable({
          messageId: msg.messageId,
          workspaceId,
          channel: msg.channel,
          customerId: msg.customerId || 'cust-generic',
          customerName: msg.customerName || 'Customer',
          recipientPhone: msg.recipientPhone || msg.customerPhone,
          recipientEmail: msg.recipientEmail || msg.customerEmail,
          subject: msg.subject,
          content: msg.content,
          isApproved: true
        });
        return { kind: result.isDuplicate ? ('duplicate' as const) : ('enqueued' as const), queueItem: result.queueItem };
      });

      if (outcome.kind === 'denied') {
        return res.status(outcome.denied.statusCode).json({
          success: false,
          code: outcome.denied.code,
          error: outcome.denied.error
        });
      }
      if (outcome.kind === 'quota_exceeded') {
        return res.status(403).json({
          success: false,
          error: outcome.error,
          code: 'MESSAGE_LIMIT_REACHED'
        });
      }
      if (outcome.queueItem) {
        enqueuedItems.push(outcome.queueItem);
      }
      if (outcome.kind === 'duplicate') {
        duplicatesBlocked++;
      } else {
        newlyEnqueuedCount++;
        const fbCtx = getFirebaseCtx(req);
        if (fbCtx) {
          await firebaseBackend.outboundMessages.upsert(fbCtx, {
            id: msg.messageId,
            customerId: msg.customerId || 'cust-generic',
            customerName: msg.customerName || 'Customer',
            channel: msg.channel === 'whatsapp' ? 'whatsapp' : 'email',
            recipient: String(msg.recipientEmail || msg.customerEmail || msg.recipientPhone || msg.customerPhone || 'recipient@churnveda.app'),
            subject: msg.subject,
            content: msg.content,
            status: 'PENDING'
          }).catch(() => {});
        }
      }
    }

    // Trigger queue processing in the background immediately
    processOutboundQueue().catch(() => {});

    const queueStats = await getOutboundQueueStatusAsync(workspaceId);

    res.json({
      success: true,
      enqueuedCount: newlyEnqueuedCount,
      duplicatesBlocked,
      items: enqueuedItems,
      queueStatus: queueStats,
      message:
        newlyEnqueuedCount > 0
          ? `Enqueued ${newlyEnqueuedCount} approved message(s) for delivery. Processing in sending queue.`
          : `Duplicate enqueue blocked (${duplicatesBlocked} already queued or sent).`
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to enqueue messages')
    });
  }
});

// 19B. Process Outbound Queue on Demand (Area 2)
app.post('/api/queue/process', requireAuth, async (req, res) => {
  try {
    const workspaceId = (req as any).workspaceId as string;
    const result = await processOutboundQueue();
    const status = await getOutboundQueueStatusAsync(workspaceId);
    res.json({
      success: true,
      result,
      status
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Queue processing error')
    });
  }
});

// 19C. Get Queue Status & Duplicate Protection Metrics (Area 2)
app.get('/api/queue/status', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const status = await getOutboundQueueStatusAsync(workspaceId);
  res.json({
    success: true,
    status
  });
});

// 19D. List Queue Items for Authenticated Workspace (Area 1, 2)
app.get('/api/queue/items', requireAuth, async (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const fbCtx = getFirebaseCtx(req);
  let items = await listQueueItemsAsync(workspaceId);
  if (items.length === 0 && fbCtx) {
    const remoteItems = await firebaseBackend.outboundMessages.list(fbCtx).catch(() => []);
    if (remoteItems.length > 0) {
      items = remoteItems as any;
    }
  }
  res.json({
    success: true,
    items
  });
});

// 19E. Get Scheduler Status (Area 2 — Tenant Isolated)
app.get('/api/scheduler/status', requireAuth, (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const status = getSchedulerStatus(workspaceId);
  res.json({
    success: true,
    ...status
  });
});

// 19F. Update Scheduler Settings (Area 2, 5 — Tenant Isolated + Persistent)
app.post('/api/scheduler/update', requireAuth, async (req, res) => {
  try {
    const authUser = (req as any).user as DbUser;
    const workspaceId = (req as any).workspaceId as string;
    const fbCtx = getFirebaseCtx(req);
    const { scanTime, timezone, ownerNotificationEmail, enabled } = req.body;
    const tier = getWorkspacePlanTier(workspaceId);
    const edition = getWorkspacePlanEdition(workspaceId);
    const limits = getPlanLimits(tier, edition);
    if (enabled === true && !limits.advancedAutomation) {
      return res.status(403).json({
        success: false,
        error: `Automated daily brief scheduling requires Standard edition or Growth/Enterprise tier (current plan: ${tier.toUpperCase()} ${getEditionLabel(edition)}).`,
        tier,
        edition
      });
    }
    const updated = await updateSchedulerSettings(workspaceId, {
      ...(scanTime ? { scanTime } : {}),
      ...(timezone ? { timezone } : {}),
      ...(ownerNotificationEmail !== undefined ? { ownerNotificationEmail } : {}),
      ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {})
    });

    await Promise.all([
      db.auditLogs.record({
        workspaceId,
        actorId: authUser.id,
        actorEmail: authUser.email,
        action: 'scheduler.updated',
        targetType: 'scheduler',
        metadata: { scanTime: updated.scanTime, timezone: updated.timezone, enabled: updated.enabled }
      }),
      fbCtx
        ? firebaseBackend.schedulerSettings.upsert(fbCtx, {
            enabled: updated.enabled,
            ownerEmail: updated.ownerNotificationEmail || authUser.email,
            cronExpression: `0 ${String(updated.scanTime).split(':')[0] || '9'} * * *`
          }).catch(() => {})
        : Promise.resolve(),
      fbCtx
        ? firebaseBackend.auditLogs.record(fbCtx, {
            action: 'scheduler.updated',
            targetType: 'scheduler',
            targetId: 'default'
          }).catch(() => {})
        : Promise.resolve()
    ]);

    res.json({
      success: true,
      scheduler: updated,
      message: 'Scheduler settings updated successfully.'
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Failed to update scheduler settings')
    });
  }
});

// 19G. Trigger Daily Scan (Scheduled / Cron API / UI) (Area 2, 4)
app.post('/api/cron/daily-scan', cronScanLimiter, async (req, res) => {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers['authorization'];
    const customCronSecret = req.headers['x-cron-secret'];
    const user = await resolveAuthUser(req);

    const isCronTokenValid = Boolean(
      cronSecret && (authHeader === `Bearer ${cronSecret}` || customCronSecret === cronSecret)
    );
    if (!isCronTokenValid && !user) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Valid authentication or cron secret required'
      });
    }

    const workspaceId = isCronTokenValid
      ? ((req.headers['x-workspace-id'] as string) || (req.body.workspaceId as string) || 'ws-default')
      : await resolveAuthorizedWorkspace(req, user!);
    const ownerEmail = user?.email || req.body.ownerEmail;

    // Server-side centralized AI Scan Quota Check (enforced across BOTH manual & cron API triggers)
    const tier = getWorkspacePlanTier(workspaceId);
    const edition = getWorkspacePlanEdition(workspaceId);
    const planLimits = getPlanLimits(tier, edition);
    const isCronTrigger = isCronTokenValid;
    const isAlreadyCompletedCronToday = isCronTrigger && hasCompletedAutomatedDailyScanToday(workspaceId).completed;

    const scanCheck = isAlreadyCompletedCronToday ? null : reserveDailyScanSlot(workspaceId);
    if (scanCheck && !scanCheck.allowed) {
      return sendScanLimitReachedResponse(res, scanCheck);
    }

    try {
      // Strict tenant isolation and customersAnalyzedPerScan limit (sort highest risk & MRR first before slicing)
      const allWorkspaceCustomers = customersDatabase
        .filter(c => (c.workspaceId || 'ws-default') === workspaceId)
        .sort((a, b) => (b.riskScore - a.riskScore) || ((b.mrr || 0) - (a.mrr || 0)));
      const maxAnalyzed = planLimits.customersAnalyzedPerScan;
      const customers = maxAnalyzed === Infinity ? allWorkspaceCustomers : allWorkspaceCustomers.slice(0, maxAnalyzed);

      const scanResult = await executeDailyRetentionScan({
        workspaceId,
        customers,
        ownerEmail,
        triggerType: isCronTrigger ? 'cron_api' : 'manual',
        topLimit: planLimits.topAtRiskCustomers
      });
      await computeAndPersistWorkspaceWeeklyBrief(workspaceId, { resetGeneratedAt: true }).catch(() => {});

      if (scanCheck && scanResult?.deduplicated) {
        releaseDailyScanSlot(workspaceId, scanCheck.date);
      }

      const effectiveQuota = scanCheck
        ? {
            limit: scanCheck.limit,
            used: scanResult?.deduplicated ? Math.max(0, scanCheck.current - 1) : scanCheck.current,
            remaining: scanCheck.limit === Infinity
              ? Infinity
              : Math.max(0, scanCheck.limit - (scanResult?.deduplicated ? Math.max(0, scanCheck.current - 1) : scanCheck.current)),
            resetsAt: scanCheck.resetsAt
          }
        : undefined;

      res.json({
        success: true,
        ...scanResult,
        ...(effectiveQuota ? { quota: effectiveQuota } : {})
      });
    } catch (scanErr: any) {
      if (scanCheck) {
        releaseDailyScanSlot(workspaceId, scanCheck.date);
      }
      throw scanErr;
    }
  } catch (err: any) {
    if (err instanceof ForbiddenWorkspaceError || err?.status === 403) {
      return res.status(403).json({
        success: false,
        error: err.message,
        code: 'FORBIDDEN'
      });
    }
    res.status(500).json({
      success: false,
      error: sanitizeErrorMessage(err?.message || 'Daily retention scan failed')
    });
  }
});

// 19H. Get Historical Owner Retention Briefs (Area 2)
app.get('/api/scheduler/briefs', requireAuth, (req, res) => {
  const workspaceId = (req as any).workspaceId as string;
  const planLimits = getWorkspacePlanLimits(workspaceId);
  const historyWindowDays = planLimits?.customerHistoryDays ?? 90;
  const briefs = filterRecordsByHistoryWindow(
    getBriefHistory(workspaceId),
    (b: any) => b.date || b.createdAt,
    historyWindowDays
  );
  res.json({
    success: true,
    briefs,
    historyWindowDays: historyWindowDays === Infinity ? null : historyWindowDays
  });
});

// ----------------------------------------------------
// 20. 404 HANDLER FOR UNMATCHED API ENDPOINTS (Check 15)
// ----------------------------------------------------
app.all('/api/*', (req, res) => {
  res.status(404).json({
    success: false,
    error: `API endpoint not found: ${req.method} ${req.path}`,
    code: 'NOT_FOUND'
  });
});

// ----------------------------------------------------
// 21. GLOBAL ERROR HANDLER (Area 18 - Information Disclosure Prevention)
// ----------------------------------------------------
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[Churnveda Global Error]:', err?.message || err);
  const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
  res.status(err.status || 500).json({
    success: false,
    error: isProd ? 'An internal error occurred. Please try again later.' : (err?.message || 'Internal server error'),
    code: err.code || 'INTERNAL_ERROR'
  });
});


// Global process-level guards so transient network/pooler events never terminate the server
process.on('unhandledRejection', (reason: any) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error('[Churnveda Process] Unhandled Promise Rejection:', msg);
});

process.on('uncaughtException', (err: any) => {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    err?.code === 'ECONNRESET' ||
    err?.code === 'EPIPE' ||
    err?.code === 'ETIMEDOUT' ||
    err?.code === 'ECONNREFUSED' ||
    err?.code === 'EAI_AGAIN' ||
    msg.includes('Connection terminated unexpectedly')
  ) {
    console.warn('[Churnveda Process] Transient socket/network error handled:', msg);
    return;
  }
  console.error('[Churnveda Process] Uncaught Exception:', err);
});

interface ProcStatInfo {
  state: string;
  ppid: number;
  startTime: bigint;
}

function readProcStatInfo(pid: number | 'self'): ProcStatInfo | null {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rparen = raw.lastIndexOf(')');
    if (rparen === -1) return null;
    const fields = raw.slice(rparen + 2).trim().split(/\s+/);
    const state = fields[0] || '';
    const ppid = parseInt(fields[1] || '0', 10);
    const startTime = BigInt(fields[19] || '0');
    if (Number.isNaN(ppid)) return null;
    return { state, ppid, startTime };
  } catch {
    return null;
  }
}

function getAncestorPids(): Set<number> {
  const ancestors = new Set<number>([process.pid]);
  let currentPid = process.ppid;
  for (let depth = 0; depth < 16 && currentPid > 1; depth++) {
    if (ancestors.has(currentPid)) break;
    ancestors.add(currentPid);
    const stat = readProcStatInfo(currentPid);
    if (!stat || stat.ppid <= 1) break;
    currentPid = stat.ppid;
  }
  return ancestors;
}

/**
 * Signals any lingering older orphaned server.ts process holding targetPort
 * so it can run graceful shutdown and release the port without ever signaling
 * newer or ancestor processes.
 */
function signalOrphanedServerProcesses(targetPort: number): void {
  try {
    const selfStat = readProcStatInfo('self');
    const ancestors = getAncestorPids();
    const entries = fs.readdirSync('/proc', { withFileTypes: true });
    const candidates: Array<{ pid: number; ppid: number; isTsxWrapper: boolean }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
      const pid = parseInt(entry.name, 10);
      if (pid <= 1 || ancestors.has(pid)) continue;
      try {
        const stat = readProcStatInfo(pid);
        if (!stat || stat.state === 'Z') continue;
        // Never signal a process started at or after our own start time
        if (selfStat && stat.startTime >= selfStat.startTime) continue;

        const cmdlineRaw = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (!cmdlineRaw) continue;
        const args = cmdlineRaw.split('\0').filter(Boolean);
        const isNodeProc = args[0] && (args[0] === 'node' || args[0].endsWith('/node'));
        const runsServerTs = args.some(a => a === 'server.ts' || a.endsWith('/server.ts') || a.endsWith('/dist/server.cjs'));
        if (!isNodeProc || !runsServerTs) continue;

        const portIdx = args.findIndex(a => a === '--port' || a === '-p');
        const otherPort = portIdx !== -1 && args[portIdx + 1] ? parseInt(args[portIdx + 1], 10) : targetPort;
        if (otherPort !== targetPort) continue;

        const isTsxWrapper = Boolean(args[1] && (args[1] === 'tsx' || args[1].endsWith('/tsx')));
        candidates.push({ pid, ppid: stat.ppid, isTsxWrapper });
      } catch {
        // Process already exited or inaccessible
      }
    }

    // Prefer signaling only the leaf Node server process (never its parent tsx CLI wrapper)
    const candidateParentPids = new Set(candidates.map(c => c.ppid));
    const leafNodeTargets = candidates
      .filter(c => !c.isTsxWrapper && !candidateParentPids.has(c.pid))
      .map(c => c.pid);
    const leafFallbackTargets = candidates
      .filter(c => !candidateParentPids.has(c.pid))
      .map(c => c.pid);
    const targets = leafNodeTargets.length > 0 ? leafNodeTargets : leafFallbackTargets;

    for (const pid of targets) {
      try {
        console.warn(`[Server] Sending SIGTERM to older server process (PID ${pid}) holding port ${targetPort}...`);
        process.kill(pid, 'SIGTERM');
      } catch {
        // Process already exited
      }
    }
  } catch {
    // /proc unavailable on non-Linux hosts
  }
}

// ----------------------------------------------------
// SERVER START & VITE MIDDLEWARE
// ----------------------------------------------------
async function startServer() {
  if (isStagingRuntime()) {
    const isolationReport = validateStagingIsolationOrThrow();
    console.log('[Staging Isolation] Verified staging isolation gates:', {
      databaseTarget: isolationReport.databaseTarget,
      sqliteAutoMigrationDisabled: isolationReport.sqliteAutoMigrationDisabled
    });
  }

  const server = http.createServer(app);
  server.keepAliveTimeout = 5000;
  server.headersTimeout = 10000;

  let isShuttingDown = false;
  let viteServer: { close: () => Promise<void> } | null = null;
  const MAX_PORT_RETRIES = 20;
  const PORT_RETRY_DELAY_MS = 300;
  let portRetryCount = 0;

  server.on('listening', () => {
    portRetryCount = 0;
    console.log(`Churnveda Server running on http://0.0.0.0:${PORT}`);
  });

  const startListening = () => {
    if (isShuttingDown || server.listening) return;
    server.listen(PORT, '0.0.0.0');
  };

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE' && !isShuttingDown) {
      portRetryCount++;
      // Allow a brief grace window for an already-terminating server before signaling older processes
      if (portRetryCount === 2 || portRetryCount === 6) {
        signalOrphanedServerProcesses(PORT);
      }
      if (portRetryCount <= MAX_PORT_RETRIES) {
        console.warn(
          `[Server] Port ${PORT} is currently in use (attempt ${portRetryCount}/${MAX_PORT_RETRIES}). Retrying in ${PORT_RETRY_DELAY_MS}ms...`
        );
        setTimeout(startListening, PORT_RETRY_DELAY_MS);
        return;
      }
      console.error(`[Server] Port ${PORT} remained in use after ${MAX_PORT_RETRIES} retries. Exiting.`);
      process.exit(1);
    } else if (err.code !== 'ERR_SERVER_NOT_RUNNING') {
      console.error('[Server] Server error:', err);
    }
  });

  const gracefulShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[Server] Received ${signal}. Draining connections and shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
      try {
        (server as any).closeAllConnections?.();
      } catch {}
      process.exit(0);
    }, 300);
    if (forceExitTimer.unref) forceExitTimer.unref();

    try {
      (server as any).closeIdleConnections?.();
    } catch {}

    if (viteServer) {
      try {
        await viteServer.close();
      } catch {}
    }

    const finalizeShutdown = async () => {
      try {
        await db.closePool();
        console.log('[Server] Database pool closed successfully.');
      } catch (err: any) {
        console.error('[Server] Error closing database pool:', err?.message || err);
      }
      clearTimeout(forceExitTimer);
      process.exit(0);
    };

    if (server.listening) {
      server.close(finalizeShutdown);
    } else {
      await finalizeShutdown();
    }
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));

  // Bind HTTP port immediately so pre-warming/health probes succeed without waiting for remote DB/Vite warm-up
  startListening();

  // Mount static production assets & SPA fallback immediately so frontend paints independently of remote DB boot
  const distPath = path.join(process.cwd(), 'dist');
  const distIndexPath = path.join(distPath, 'index.html');
  const shouldUseViteDev = process.env.NODE_ENV !== 'production' || !fs.existsSync(distIndexPath);

  const serveProdStaticAndSpa = () => {
    try {
      cachedDistIndexHtml = fs.readFileSync(distIndexPath, 'utf8');
    } catch {
      cachedDistIndexHtml = null;
    }
    // Never expose compiled backend bundles or source maps from dist/
    app.use((req, res, next) => {
      const p = req.path.toLowerCase();
      if (p.endsWith('.cjs') || p.endsWith('.map') || p === '/server' || p === '/migrate') {
        return res.status(404).type('text/plain').send('Not Found');
      }
      next();
    });
    app.use(
      express.static(distPath, {
        index: false,
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        }
      })
    );
    app.get('*', (req, res) => {
      try {
        const rawHtml = cachedDistIndexHtml ?? fs.readFileSync(distIndexPath, 'utf8');
        if (!cachedDistIndexHtml) cachedDistIndexHtml = rawHtml;
        const html = injectSeoAndAnalytics(rawHtml, req);
        res.setHeader('Cache-Control', 'no-cache');
        res.type('text/html').send(html);
      } catch {
        res.sendFile(distIndexPath);
      }
    });
  };

  if (!shouldUseViteDev) {
    serveProdStaticAndSpa();
  }

  // Run database initialization/sync concurrently with Vite dev middleware setup
  try {
    await Promise.all([
      syncDatabaseOnBoot().catch((err: any) => {
        dbBootError = String(err?.message || 'Database initialization failed').slice(0, 200);
        if (isStagingRuntime()) {
          console.error('[NoChurn Database] Fatal staging boot database error:', err?.message || err);
          process.exit(1);
        }
        console.warn('[NoChurn Database] Boot sync warning:', err?.message || err);
      }),
      (async () => {
        if (!shouldUseViteDev) return;
        try {
          const vite = await createViteServer({
            server: { middlewareMode: true, hmr: false, ws: false, watch: null },
            appType: 'spa'
          });
          viteServer = vite;

          // Serve static public assets explicitly before SPA fallback (ensures /og-image.jpg always serves image/jpeg for WhatsApp previews)
          app.use(express.static(path.join(process.cwd(), 'public'), { index: false, maxAge: '7d' }));

          // Inject dynamic absolute OpenGraph/Twitter/GA4 tags for page requests in dev/preview too
          app.get('*', async (req, res, next) => {
            if (
              req.path.startsWith('/api/') ||
              req.path.startsWith('/@') ||
              req.path.startsWith('/src/') ||
              req.path.startsWith('/node_modules/') ||
              path.extname(req.path) !== ''
            ) {
              return next();
            }
            try {
              const rawTemplate = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
              const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
              const finalHtml = injectSeoAndAnalytics(transformed, req);
              res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(finalHtml);
            } catch {
              return next();
            }
          });

          app.use(vite.middlewares);
        } catch (viteErr: any) {
          console.error('[Server] Failed to initialize Vite middleware:', viteErr?.message || viteErr);
          if (fs.existsSync(distIndexPath)) {
            serveProdStaticAndSpa();
          }
        }
      })()
    ]);
  } finally {
    isBootComplete = true;
    resolveBootReady();
  }

  // Hydrate persistent email & WhatsApp opt-out suppression lists
  try {
    const optOuts = await db.unsubscribes.listAll();
    for (const row of optOuts) {
      if (row.channel === 'email') markEmailUnsubscribed(row.contact_value);
      else if (row.channel === 'whatsapp') markPhoneOptedOut(row.contact_value);
    }
  } catch (unsubErr: any) {
    console.warn('[Unsubscribe] Failed hydrating opt-out list:', unsubErr?.message || unsubErr);
  }

  // Verify storage buckets asynchronously without delaying port readiness
  void ensureStorageBuckets().catch((bucketErr: any) => {
    console.warn('[Storage] Notice initializing storage buckets:', bucketErr?.message || bucketErr);
  });

  // Start background Outbound Queue Runner & Scheduler Runner
  startOutboundQueueRunner();
  startSchedulerRunner(
    async (workspaceId) => {
      return customersDatabase.filter(
        c => (c.workspaceId || 'ws-default') === workspaceId
      );
    },
    {
      reserve: (workspaceId) => reserveDailyScanSlot(workspaceId),
      release: (workspaceId, dateKey) => releaseDailyScanSlot(workspaceId, dateKey),
      getTopLimit: (workspaceId) => getWorkspacePlanLimits(workspaceId).topAtRiskCustomers
    }
  );
}

startServer().catch((err) => {
  console.error('Fatal error starting Churnveda Server:', err);
  process.exit(1);
});
