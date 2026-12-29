import crypto from 'node:crypto';

export type CashfreeMode = 'sandbox' | 'production';
export type CashfreeCurrency = 'INR' | 'USD';

export interface CashfreeConfig {
  configured: boolean;
  mode: CashfreeMode;
  apiBaseUrl: string;
  apiVersion: string;
  appId: string;
  secretKey: string;
  webhookSecret: string;
}

export interface CashfreePublicStatus {
  provider: 'cashfree';
  configured: boolean;
  mode: CashfreeMode;
  apiVersion: string;
  supportedCurrencies: CashfreeCurrency[];
  webhookConfigured: boolean;
  sdkUrl: string;
  planIds: Record<string, string | null>;
}

export interface CreateCashfreeOrderParams {
  orderId: string;
  orderAmount: number;
  orderCurrency: CashfreeCurrency;
  customerId: string;
  customerEmail: string;
  customerName: string;
  customerPhone: string;
  returnUrl: string;
  notifyUrl: string;
  orderNote: string;
  orderTags: Record<string, string>;
  idempotencyKey?: string;
}

export interface CashfreeOrderResponse {
  cf_order_id?: string | number;
  order_id: string;
  entity?: string;
  order_currency: string;
  order_amount: number;
  order_status: string;
  payment_session_id?: string;
  order_tags?: Record<string, string>;
  order_expiry_time?: string;
  customer_details?: {
    customer_id?: string;
    customer_email?: string;
    customer_name?: string;
    customer_phone?: string;
  };
}

export interface CashfreePaymentItem {
  cf_payment_id?: string | number;
  order_id?: string;
  payment_status?: string;
  payment_amount?: number;
  payment_currency?: string;
  payment_group?: string;
  payment_time?: string;
  payment_message?: string;
}

const DEFAULT_API_VERSION = '2025-01-01';
const SANDBOX_API_BASE = 'https://sandbox.cashfree.com/pg';
const PRODUCTION_API_BASE = 'https://api.cashfree.com/pg';
const CASHFREE_SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';
const MAX_WEBHOOK_SKEW_MS = 5 * 60 * 1000;
const UNSUPPORTED_CURRENCY_TTL_MS = 60 * 60 * 1000;

const unsupportedCurrencyCache = new Map<string, number>();

export function isCashfreeCurrencyNotEnabledError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const code = String((err as any)?.code || '').toLowerCase();
  return (
    code.includes('currency_not_enabled') ||
    msg.includes('currency not enabled') ||
    (msg.includes('currency') && msg.includes('not enabled for this merchant'))
  );
}

export function markCashfreeCurrencyUnsupported(mode: CashfreeMode, currency: CashfreeCurrency): void {
  unsupportedCurrencyCache.set(`${mode}:${currency}`, Date.now() + UNSUPPORTED_CURRENCY_TTL_MS);
}

export function clearCashfreeCurrencyUnsupportedCache(): void {
  unsupportedCurrencyCache.clear();
}

export function getCashfreeSupportedCurrencies(mode: CashfreeMode = getCashfreeConfig().mode): CashfreeCurrency[] {
  const envRaw = (process.env.CASHFREE_ENABLED_CURRENCIES || '').trim();
  const base: CashfreeCurrency[] = envRaw
    ? Array.from(
        new Set(
          envRaw
            .split(',')
            .map((c) => c.trim().toUpperCase())
            .filter((c): c is CashfreeCurrency => c === 'INR' || c === 'USD')
        )
      )
    : ['INR', 'USD'];

  const now = Date.now();
  const filtered = base.filter((curr) => {
    const expiresAt = unsupportedCurrencyCache.get(`${mode}:${curr}`);
    if (!expiresAt) return true;
    if (expiresAt <= now) {
      unsupportedCurrencyCache.delete(`${mode}:${curr}`);
      return true;
    }
    return false;
  });

  return filtered.length > 0 ? filtered : ['INR'];
}

/**
 * Resolves Cashfree configuration strictly from CASHFREE_APP_ID and CASHFREE_SECRET_KEY.
 * Mode is automatically derived from the key prefix (test keys -> sandbox, prod keys -> production),
 * and webhook signatures are always verified using CASHFREE_SECRET_KEY per Cashfree PG spec.
 */
export function getCashfreeConfig(): CashfreeConfig {
  const appId = (process.env.CASHFREE_APP_ID || '').trim();
  const secretKey = (process.env.CASHFREE_SECRET_KEY || '').trim();
  const apiVersion = (process.env.CASHFREE_API_VERSION || DEFAULT_API_VERSION).trim() || DEFAULT_API_VERSION;

  const isTestKey = /^cfsk_ma_test_/i.test(secretKey) || /^TEST/i.test(appId);
  const isProdKey = /^cfsk_ma_prod_/i.test(secretKey);
  const mode: CashfreeMode = isTestKey ? 'sandbox' : isProdKey ? 'production' : 'sandbox';

  return {
    configured: Boolean(appId && secretKey),
    mode,
    apiBaseUrl: mode === 'production' ? PRODUCTION_API_BASE : SANDBOX_API_BASE,
    apiVersion,
    appId,
    secretKey,
    webhookSecret: secretKey
  };
}

/**
 * Cashfree Periodic Subscription Plan IDs created in Cashfree Test Environment (29 Dec 2026).
 * Note: Test Environment plan IDs only exist in sandbox. For production, create matching plans
 * in Cashfree Live mode and set CASHFREE_PLAN_ID_<TIER>_<CYCLE> environment variables.
 */
export const CASHFREE_SANDBOX_PLAN_IDS = {
  starter_monthly: 'plan_1798528885329_hpaop3', // USD 99.00 / 1 Month (10000 debits)
  starter_annual: 'plan_1798528938207_5j2adj',  // USD 999.00 / 1 Year (10000 debits)
  growth_monthly: 'plan_1798529016068_1mjv1c',  // USD 199.00 / 1 Month (1000 debits)
  growth_annual: 'plan_1798529072356_c7cmoo',   // USD 1999.00 / 1 Year (10000 debits)
  pro_monthly: 'plan_1798529175265_tz26b2',     // USD 349.00 / 1 Month (1000 debits)
  pro_annual: 'plan_1798529321591_vpl8ft'       // USD 3490.00 / 1 Year (1 debit — review in Cashfree)
} as const;

export type CashfreePlanKey = keyof typeof CASHFREE_SANDBOX_PLAN_IDS;

const CASHFREE_PLAN_ENV_KEYS: Record<CashfreePlanKey, string> = {
  starter_monthly: 'CASHFREE_PLAN_ID_STARTER_MONTHLY',
  starter_annual: 'CASHFREE_PLAN_ID_STARTER_ANNUAL',
  growth_monthly: 'CASHFREE_PLAN_ID_GROWTH_MONTHLY',
  growth_annual: 'CASHFREE_PLAN_ID_GROWTH_ANNUAL',
  pro_monthly: 'CASHFREE_PLAN_ID_ENTERPRISE_MONTHLY',
  pro_annual: 'CASHFREE_PLAN_ID_ENTERPRISE_ANNUAL'
};

export function resolveCashfreePlanId(
  tier: 'starter' | 'growth' | 'pro',
  billingCycle: 'monthly' | 'annual',
  mode: CashfreeMode = getCashfreeConfig().mode
): string | null {
  const key = `${tier}_${billingCycle}` as CashfreePlanKey;
  const envOverride = (process.env[CASHFREE_PLAN_ENV_KEYS[key]] || '').trim();
  if (envOverride) return envOverride;
  if (mode === 'sandbox') {
    return CASHFREE_SANDBOX_PLAN_IDS[key] || null;
  }
  // Never send sandbox/test plan IDs against Cashfree production API
  return null;
}

export function getCashfreePlanCatalog(mode: CashfreeMode = getCashfreeConfig().mode): Record<CashfreePlanKey, string | null> {
  return {
    starter_monthly: resolveCashfreePlanId('starter', 'monthly', mode),
    starter_annual: resolveCashfreePlanId('starter', 'annual', mode),
    growth_monthly: resolveCashfreePlanId('growth', 'monthly', mode),
    growth_annual: resolveCashfreePlanId('growth', 'annual', mode),
    pro_monthly: resolveCashfreePlanId('pro', 'monthly', mode),
    pro_annual: resolveCashfreePlanId('pro', 'annual', mode)
  };
}

export function getCashfreePublicStatus(): CashfreePublicStatus {
  const cfg = getCashfreeConfig();
  return {
    provider: 'cashfree',
    configured: cfg.configured,
    mode: cfg.mode,
    apiVersion: cfg.apiVersion,
    supportedCurrencies: getCashfreeSupportedCurrencies(cfg.mode),
    webhookConfigured: Boolean(cfg.webhookSecret),
    sdkUrl: CASHFREE_SDK_URL,
    planIds: getCashfreePlanCatalog(cfg.mode)
  };
}

export function sanitizeCashfreePhone(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return null;
}

export function isValidCashfreeOrderId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{6,50}$/.test(raw.trim());
}

export function buildCashfreeOrderId(workspaceId: string, tier: string, billingCycle: string): string {
  const wsHash = crypto.createHash('sha256').update(workspaceId).digest('hex').slice(0, 8);
  const tierCode = tier === 'pro' ? 'ent' : tier === 'growth' ? 'grw' : 'str';
  const cycleCode = billingCycle === 'annual' ? 'y' : 'm';
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `cv_${tierCode}${cycleCode}_${wsHash}_${ts}_${rand}`.slice(0, 45);
}

function buildAuthHeaders(cfg: CashfreeConfig, idempotencyKey?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-api-version': cfg.apiVersion,
    'x-client-id': cfg.appId,
    'x-client-secret': cfg.secretKey,
    ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {})
  };
}

export async function createCashfreeOrder(params: CreateCashfreeOrderParams): Promise<CashfreeOrderResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured) {
    throw new Error('CASHFREE_NOT_CONFIGURED');
  }

  const sanitizedCustomerId = params.customerId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'cust_default';
  const payload = {
    order_id: params.orderId,
    order_amount: Number(params.orderAmount.toFixed(2)),
    order_currency: params.orderCurrency,
    customer_details: {
      customer_id: sanitizedCustomerId,
      customer_email: params.customerEmail,
      customer_name: (params.customerName || 'Churnveda Customer').slice(0, 100),
      customer_phone: params.customerPhone
    },
    order_meta: {
      return_url: params.returnUrl,
      notify_url: params.notifyUrl
    },
    order_note: params.orderNote.slice(0, 200),
    order_tags: params.orderTags
  };

  const res = await fetch(`${cfg.apiBaseUrl}/orders`, {
    method: 'POST',
    headers: buildAuthHeaders(cfg, params.idempotencyKey || params.orderId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });

  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.payment_session_id) {
    const errMsg = data?.message || data?.error || `Cashfree order creation failed (HTTP ${res.status})`;
    const err: any = new Error(errMsg);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_ORDER_ERROR';
    if (isCashfreeCurrencyNotEnabledError(err)) {
      markCashfreeCurrencyUnsupported(cfg.mode, params.orderCurrency);
      err.code = 'CURRENCY_NOT_ENABLED';
      err.status = 400;
    }
    throw err;
  }

  return data as CashfreeOrderResponse;
}

export async function fetchCashfreeOrder(orderId: string): Promise<CashfreeOrderResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured) {
    throw new Error('CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeOrderId(orderId)) {
    throw new Error('INVALID_CASHFREE_ORDER_ID');
  }

  const res = await fetch(`${cfg.apiBaseUrl}/orders/${encodeURIComponent(orderId.trim())}`, {
    method: 'GET',
    headers: buildAuthHeaders(cfg),
    signal: AbortSignal.timeout(15000)
  });

  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.order_id) {
    const err: any = new Error(data?.message || `Cashfree order lookup failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_LOOKUP_ERROR';
    throw err;
  }
  return data as CashfreeOrderResponse;
}

export async function fetchCashfreeOrderPayments(orderId: string): Promise<CashfreePaymentItem[]> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured) {
    throw new Error('CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeOrderId(orderId)) {
    throw new Error('INVALID_CASHFREE_ORDER_ID');
  }

  const res = await fetch(`${cfg.apiBaseUrl}/orders/${encodeURIComponent(orderId.trim())}/payments`, {
    method: 'GET',
    headers: buildAuthHeaders(cfg),
    signal: AbortSignal.timeout(15000)
  });

  const data = await res.json().catch(() => []);
  if (!res.ok) {
    return [];
  }
  return Array.isArray(data) ? (data as CashfreePaymentItem[]) : [];
}

/**
 * Verifies Cashfree PG webhook signature:
 *   expected = base64(HMAC-SHA256(secret, timestamp + rawBody))
 * Uses timing-safe comparison and rejects stale timestamps (>5m) to prevent replay attacks.
 */
export function verifyCashfreeWebhookSignature(params: {
  rawBody: string | Buffer;
  timestamp: string | undefined;
  signature: string | undefined;
  secret?: string;
  nowMs?: number;
  maxSkewMs?: number;
}): { valid: boolean; reason?: string } {
  const secret = (params.secret ?? getCashfreeConfig().webhookSecret).trim();
  if (!secret) {
    return { valid: false, reason: 'webhook_secret_not_configured' };
  }
  const timestamp = String(params.timestamp || '').trim();
  const signature = String(params.signature || '').trim();
  if (!timestamp || !signature) {
    return { valid: false, reason: 'missing_signature_headers' };
  }

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0) {
    return { valid: false, reason: 'invalid_timestamp' };
  }
  // Cashfree sends timestamp in milliseconds (handle seconds defensively if ever passed)
  const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
  const nowMs = params.nowMs ?? Date.now();
  const maxSkewMs = params.maxSkewMs ?? MAX_WEBHOOK_SKEW_MS;
  if (Math.abs(nowMs - tsMs) > maxSkewMs) {
    return { valid: false, reason: 'timestamp_out_of_tolerance' };
  }

  const bodyStr = Buffer.isBuffer(params.rawBody) ? params.rawBody.toString('utf8') : String(params.rawBody || '');
  const signedPayload = `${timestamp}${bodyStr}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('base64');

  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) {
    return { valid: false, reason: 'signature_mismatch' };
  }
  return crypto.timingSafeEqual(a, b) ? { valid: true } : { valid: false, reason: 'signature_mismatch' };
}
