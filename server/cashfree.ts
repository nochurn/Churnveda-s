import crypto from 'node:crypto';

export type CashfreeMode = 'sandbox' | 'production' | 'invalid';
export type CashfreeCurrency = 'INR' | 'USD';

export interface CashfreeConfig {
  configured: boolean;
  mode: CashfreeMode;
  configError?: 'UNKNOWN_KEY_PREFIX' | 'MISMATCHED_KEY_ENV' | 'MISSING_CREDENTIALS';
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
  configError?: string;
  apiVersion: string;
  supportedCurrencies: CashfreeCurrency[];
  webhookConfigured: boolean;
  sdkUrl: string;
  planIds: Record<string, string | null>;
  subscriptionsApiReady: boolean;
  planWarnings: Record<string, string>;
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
// Cashfree retains the original x-webhook-timestamp on automatic retries (2m, 10m, 30m+) and manual resends (up to 24h).
const MAX_WEBHOOK_PAST_SKEW_MS = 24 * 60 * 60 * 1000;
const MAX_WEBHOOK_FUTURE_SKEW_MS = 5 * 60 * 1000;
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

  if (!appId || !secretKey) {
    return {
      configured: false,
      mode: 'sandbox',
      configError: 'MISSING_CREDENTIALS',
      apiBaseUrl: SANDBOX_API_BASE,
      apiVersion,
      appId,
      secretKey,
      webhookSecret: ''
    };
  }

  const hasTestAppId = /^TEST/i.test(appId);
  const hasTestSecret = /^cfsk_ma_test_/i.test(secretKey);
  const hasProdSecret = /^cfsk_ma_prod_/i.test(secretKey);

  // Never allow mixed sandbox/production credentials in either direction
  if ((hasTestAppId && hasProdSecret) || (!hasTestAppId && hasTestSecret)) {
    return {
      configured: false,
      mode: 'invalid',
      configError: 'MISMATCHED_KEY_ENV',
      apiBaseUrl: '',
      apiVersion,
      appId,
      secretKey,
      webhookSecret: ''
    };
  }

  // Fail closed when credentials are provided with an unrecognized prefix (never silently default to sandbox)
  if (!hasTestAppId && !hasTestSecret && !hasProdSecret) {
    return {
      configured: false,
      mode: 'invalid',
      configError: 'UNKNOWN_KEY_PREFIX',
      apiBaseUrl: '',
      apiVersion,
      appId,
      secretKey,
      webhookSecret: ''
    };
  }

  const mode: CashfreeMode = hasProdSecret ? 'production' : 'sandbox';
  return {
    configured: true,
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

export const CASHFREE_PLAN_AUDIT_METADATA: Record<
  CashfreePlanKey,
  {
    expectedUsd: number;
    expectedInr: number;
    intervalType: 'MONTH' | 'YEAR';
    documentedMaxCycles: number;
    autoRenewalSupported: boolean;
    warning?: string;
  }
> = {
  starter_monthly: { expectedUsd: 99, expectedInr: 9409, intervalType: 'MONTH', documentedMaxCycles: 10000, autoRenewalSupported: true },
  starter_annual: { expectedUsd: 999, expectedInr: 94945, intervalType: 'YEAR', documentedMaxCycles: 10000, autoRenewalSupported: true },
  growth_monthly: { expectedUsd: 199, expectedInr: 18913, intervalType: 'MONTH', documentedMaxCycles: 1000, autoRenewalSupported: true },
  growth_annual: { expectedUsd: 1999, expectedInr: 189985, intervalType: 'YEAR', documentedMaxCycles: 10000, autoRenewalSupported: true },
  pro_monthly: { expectedUsd: 349, expectedInr: 33169, intervalType: 'MONTH', documentedMaxCycles: 1000, autoRenewalSupported: true },
  pro_annual: {
    expectedUsd: 3490,
    expectedInr: 331690,
    intervalType: 'YEAR',
    documentedMaxCycles: 1,
    autoRenewalSupported: false,
    warning: 'ENTERPRISE_ANNUAL_ONE_DEBIT_LIMIT: Plan plan_1798529321591_vpl8ft is documented with 1 debit max; automatic renewal is blocked until updated in Cashfree Dashboard.'
  }
};

export function resolveCashfreePlanId(
  tier: 'starter' | 'growth' | 'pro',
  billingCycle: 'monthly' | 'annual',
  mode: CashfreeMode = getCashfreeConfig().mode
): string | null {
  if (mode === 'invalid') return null;
  const key = `${tier}_${billingCycle}` as CashfreePlanKey;
  const envOverride = (process.env[CASHFREE_PLAN_ENV_KEYS[key]] || '').trim();
  const sandboxValues = new Set<string>(Object.values(CASHFREE_SANDBOX_PLAN_IDS));
  if (envOverride) {
    // Never allow a known sandbox plan ID to be used in production mode
    if (mode === 'production' && sandboxValues.has(envOverride)) {
      return null;
    }
    return envOverride;
  }
  if (mode === 'sandbox') {
    return CASHFREE_SANDBOX_PLAN_IDS[key] || null;
  }
  // Never send sandbox/test plan IDs against Cashfree production API
  return null;
}

export function resolveTierCycleByCashfreePlanId(
  planId: string | undefined | null,
  mode: CashfreeMode = getCashfreeConfig().mode
): { tier: 'starter' | 'growth' | 'pro'; billingCycle: 'monthly' | 'annual' } | null {
  const clean = String(planId || '').trim();
  if (!clean || mode === 'invalid') return null;
  const catalog = getCashfreePlanCatalog(mode);
  for (const [key, id] of Object.entries(catalog)) {
    if (id && id === clean) {
      const [tier, cycle] = key.split('_') as ['starter' | 'growth' | 'pro', 'monthly' | 'annual'];
      return { tier, billingCycle: cycle };
    }
  }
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
  const planWarnings: Record<string, string> = {};
  for (const [k, meta] of Object.entries(CASHFREE_PLAN_AUDIT_METADATA)) {
    if (meta.warning) planWarnings[k] = meta.warning;
  }
  return {
    provider: 'cashfree',
    configured: cfg.configured,
    mode: cfg.mode,
    ...(cfg.configError ? { configError: cfg.configError } : {}),
    apiVersion: cfg.apiVersion,
    supportedCurrencies: getCashfreeSupportedCurrencies(cfg.mode),
    webhookConfigured: Boolean(cfg.webhookSecret),
    sdkUrl: CASHFREE_SDK_URL,
    planIds: getCashfreePlanCatalog(cfg.mode),
    subscriptionsApiReady: cfg.configured,
    planWarnings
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

/**
 * Strictly parses supported Cashfree currencies without silently coercing unknown codes (e.g. EUR/GBP) to INR.
 */
export function parseCashfreeOrderCurrency(raw: unknown): CashfreeCurrency | null {
  const code = String(raw ?? '').trim().toUpperCase();
  if (code === 'INR' || code === 'USD') return code;
  return null;
}

/**
 * Verifies that a Churnveda-generated Cashfree order ID (cv_<tier><cycle>_<wsHash>_...) belongs to the claimed workspace.
 * Uses constant-time comparison against sha256(workspaceId).slice(0, 8).
 */
export function verifyCashfreeOrderWorkspaceHash(orderId: string, workspaceId: string): boolean {
  if (!isValidCashfreeOrderId(orderId) || !workspaceId) return false;
  const match = /^cv_(?:str|grw|ent)[my]_([0-9a-f]{8})_/i.exec(orderId.trim());
  if (!match) return false;
  const expectedHash = crypto.createHash('sha256').update(workspaceId).digest('hex').slice(0, 8);
  const a = Buffer.from(match[1].toLowerCase(), 'utf8');
  const b = Buffer.from(expectedHash.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isValidCashfreeSubscriptionId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{6,50}$/.test(raw.trim());
}

export function buildCashfreeSubscriptionId(workspaceId: string, tier: string, billingCycle: string): string {
  const wsHash = crypto.createHash('sha256').update(workspaceId).digest('hex').slice(0, 8);
  const tierCode = tier === 'pro' ? 'ent' : tier === 'growth' ? 'grw' : 'str';
  const cycleCode = billingCycle === 'annual' ? 'y' : 'm';
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `cvsub_${tierCode}${cycleCode}_${wsHash}_${ts}_${rand}`.slice(0, 45);
}

export function verifyCashfreeSubscriptionWorkspaceHash(subscriptionId: string, workspaceId: string): boolean {
  if (!isValidCashfreeSubscriptionId(subscriptionId) || !workspaceId) return false;
  const match = /^cvsub_(?:str|grw|ent)[my]_([0-9a-f]{8})_/i.exec(subscriptionId.trim());
  if (!match) return false;
  const expectedHash = crypto.createHash('sha256').update(workspaceId).digest('hex').slice(0, 8);
  const a = Buffer.from(match[1].toLowerCase(), 'utf8');
  const b = Buffer.from(expectedHash.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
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

// -----------------------------------------------------------------------------
// Official Cashfree Periodic Subscriptions API (x-api-version: 2025-01-01)
// Docs: https://www.cashfree.com/docs/api-reference/payments/latest/subscription
// -----------------------------------------------------------------------------

export interface CashfreePlanResponse {
  plan_id: string;
  plan_name?: string;
  plan_type?: string;
  plan_currency?: string;
  plan_recurring_amount?: number;
  plan_max_amount?: number;
  plan_max_cycles?: number;
  plan_intervals?: number;
  plan_interval_type?: string;
  plan_status?: string;
}

export interface CreateCashfreeSubscriptionParams {
  subscriptionId: string;
  planId: string;
  customerEmail: string;
  customerName: string;
  customerPhone: string;
  returnUrl: string;
  subscriptionNote?: string;
  subscriptionTags?: Record<string, string>;
  paymentMethods?: Array<'card' | 'upi' | 'enach'>;
  idempotencyKey?: string;
}

export interface CashfreeSubscriptionResponse {
  cf_subscription_id?: string | number;
  subscription_id: string;
  subscription_status?: string;
  subscription_session_id?: string;
  plan_details?: {
    plan_id?: string;
    plan_name?: string;
    plan_type?: string;
    plan_currency?: string;
    plan_recurring_amount?: number;
    plan_max_amount?: number;
    plan_max_cycles?: number;
    plan_intervals?: number;
    plan_interval_type?: string;
  };
  next_schedule_date?: string;
  subscription_tags?: Record<string, string>;
}

export interface CashfreeRefundResponse {
  cf_refund_id?: string | number;
  cf_payment_id?: string | number;
  refund_id: string;
  order_id: string;
  refund_amount: number;
  refund_currency?: string;
  refund_status: string;
  status_description?: string;
}

export async function fetchCashfreePlan(planId: string): Promise<CashfreePlanResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  const res = await fetch(`${cfg.apiBaseUrl}/plans/${encodeURIComponent(planId.trim())}`, {
    method: 'GET',
    headers: buildAuthHeaders(cfg),
    signal: AbortSignal.timeout(15000)
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.plan_id) {
    const err: any = new Error(data?.message || `Cashfree plan lookup failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_PLAN_LOOKUP_ERROR';
    throw err;
  }
  return data as CashfreePlanResponse;
}

export async function createCashfreeSubscription(
  params: CreateCashfreeSubscriptionParams
): Promise<CashfreeSubscriptionResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  const payload = {
    subscription_id: params.subscriptionId,
    customer_details: {
      customer_name: (params.customerName || 'Churnveda Customer').slice(0, 100),
      customer_email: params.customerEmail,
      customer_phone: params.customerPhone
    },
    plan_details: {
      plan_id: params.planId
    },
    authorization_details: {
      payment_methods: params.paymentMethods || ['card']
    },
    subscription_meta: {
      return_url: params.returnUrl
    },
    ...(params.subscriptionNote ? { subscription_note: params.subscriptionNote.slice(0, 200) } : {}),
    ...(params.subscriptionTags ? { subscription_tags: params.subscriptionTags } : {})
  };
  const res = await fetch(`${cfg.apiBaseUrl}/subscriptions`, {
    method: 'POST',
    headers: buildAuthHeaders(cfg, params.idempotencyKey || params.subscriptionId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.subscription_id) {
    const err: any = new Error(data?.message || `Cashfree subscription creation failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_SUBSCRIPTION_ERROR';
    throw err;
  }
  return data as CashfreeSubscriptionResponse;
}

export async function fetchCashfreeSubscription(subscriptionId: string): Promise<CashfreeSubscriptionResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeSubscriptionId(subscriptionId)) {
    throw new Error('INVALID_CASHFREE_SUBSCRIPTION_ID');
  }
  const res = await fetch(`${cfg.apiBaseUrl}/subscriptions/${encodeURIComponent(subscriptionId.trim())}`, {
    method: 'GET',
    headers: buildAuthHeaders(cfg),
    signal: AbortSignal.timeout(15000)
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.subscription_id) {
    const err: any = new Error(data?.message || `Cashfree subscription lookup failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_SUBSCRIPTION_LOOKUP_ERROR';
    throw err;
  }
  return data as CashfreeSubscriptionResponse;
}

export async function cancelCashfreeSubscription(subscriptionId: string): Promise<CashfreeSubscriptionResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeSubscriptionId(subscriptionId)) {
    throw new Error('INVALID_CASHFREE_SUBSCRIPTION_ID');
  }
  const res = await fetch(`${cfg.apiBaseUrl}/subscriptions/${encodeURIComponent(subscriptionId.trim())}/manage`, {
    method: 'POST',
    headers: buildAuthHeaders(cfg, `cancel_${subscriptionId}_${Date.now()}`),
    body: JSON.stringify({
      subscription_id: subscriptionId.trim(),
      action: 'CANCEL'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const err: any = new Error(data?.message || `Cashfree subscription cancellation failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_SUBSCRIPTION_CANCEL_ERROR';
    throw err;
  }
  return data as CashfreeSubscriptionResponse;
}

export async function fetchCashfreeSubscriptionPayments(subscriptionId: string): Promise<CashfreePaymentItem[]> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeSubscriptionId(subscriptionId)) {
    throw new Error('INVALID_CASHFREE_SUBSCRIPTION_ID');
  }
  const res = await fetch(`${cfg.apiBaseUrl}/subscriptions/${encodeURIComponent(subscriptionId.trim())}/payments`, {
    method: 'GET',
    headers: buildAuthHeaders(cfg),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => []);
  if (!res.ok) return [];
  return Array.isArray(data) ? (data as CashfreePaymentItem[]) : [];
}

// -----------------------------------------------------------------------------
// Official Cashfree PG Refunds API (x-api-version: 2025-01-01)
// -----------------------------------------------------------------------------

export async function createCashfreeRefund(params: {
  orderId: string;
  refundId: string;
  refundAmount: number;
  refundNote?: string;
  refundSpeed?: 'STANDARD' | 'INSTANT';
}): Promise<CashfreeRefundResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeOrderId(params.orderId)) {
    throw new Error('INVALID_CASHFREE_ORDER_ID');
  }
  const res = await fetch(`${cfg.apiBaseUrl}/orders/${encodeURIComponent(params.orderId.trim())}/refunds`, {
    method: 'POST',
    headers: buildAuthHeaders(cfg, params.refundId),
    body: JSON.stringify({
      refund_amount: Number(params.refundAmount.toFixed(2)),
      refund_id: params.refundId,
      ...(params.refundNote ? { refund_note: params.refundNote.slice(0, 100) } : {}),
      refund_speed: params.refundSpeed || 'STANDARD'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.refund_id) {
    const err: any = new Error(data?.message || `Cashfree refund creation failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_REFUND_ERROR';
    throw err;
  }
  return data as CashfreeRefundResponse;
}

export async function fetchCashfreeRefund(orderId: string, refundId: string): Promise<CashfreeRefundResponse> {
  const cfg = getCashfreeConfig();
  if (!cfg.configured || !cfg.apiBaseUrl) {
    throw new Error(cfg.configError || 'CASHFREE_NOT_CONFIGURED');
  }
  if (!isValidCashfreeOrderId(orderId)) {
    throw new Error('INVALID_CASHFREE_ORDER_ID');
  }
  const res = await fetch(
    `${cfg.apiBaseUrl}/orders/${encodeURIComponent(orderId.trim())}/refunds/${encodeURIComponent(refundId.trim())}`,
    {
      method: 'GET',
      headers: buildAuthHeaders(cfg),
      signal: AbortSignal.timeout(15000)
    }
  );
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || !data?.refund_id) {
    const err: any = new Error(data?.message || `Cashfree refund lookup failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || 'CASHFREE_REFUND_LOOKUP_ERROR';
    throw err;
  }
  return data as CashfreeRefundResponse;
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
  maxPastSkewMs?: number;
  maxFutureSkewMs?: number;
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
  const envPastSkew = Number(process.env.CASHFREE_WEBHOOK_MAX_PAST_SKEW_MS || 0);
  const maxPastSkewMs =
    params.maxPastSkewMs ??
    params.maxSkewMs ??
    (Number.isFinite(envPastSkew) && envPastSkew > 0 ? envPastSkew : MAX_WEBHOOK_PAST_SKEW_MS);
  const maxFutureSkewMs = params.maxFutureSkewMs ?? params.maxSkewMs ?? MAX_WEBHOOK_FUTURE_SKEW_MS;
  const ageMs = nowMs - tsMs;
  if (ageMs > maxPastSkewMs || ageMs < -maxFutureSkewMs) {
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
