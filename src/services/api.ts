import {
  Customer,
  IntegrationStatus,
  DailyAlert,
  RetentionRecommendation,
  CustomerUsageIntelligenceResponse,
  PostHogProjectOption,
  Ga4PropertyOption,
  WeeklyAttentionBrief,
  RetentionMessage
} from '../types';

const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as any).env : undefined;
const rawEnvApiUrl: string = (
  metaEnv && typeof metaEnv.VITE_API_URL === 'string'
) ? metaEnv.VITE_API_URL.replace(/\/+$/, '') : '';

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    // In AI Studio preview (.run.app) or local full-stack hosts, use same-origin Express backend
    if (
      host.endsWith('.run.app') ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0'
    ) {
      return '';
    }
  }
  return rawEnvApiUrl;
}

export const API_BASE_URL: string = getApiBaseUrl();

export function apiUrl(path: string): string {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) return path;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${baseUrl}${cleanPath}`;
}

const PUBLIC_API_PREFIXES = [
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/config',
  '/api/health',
  '/api/billing/plans'
];

let firebaseClientModulePromise: Promise<typeof import('../lib/firebaseClient')> | null = null;
function getFirebaseClientModule() {
  if (!firebaseClientModulePromise) {
    firebaseClientModulePromise = import('../lib/firebaseClient');
  }
  return firebaseClientModulePromise;
}

export function isFirebaseJwtExpired(token?: string | null, bufferSeconds: number = 0): boolean {
  if (!token || typeof token !== 'string') return false;
  const clean = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
  if (!clean.startsWith('ey')) return false;
  const parts = clean.split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    if (typeof payload?.exp !== 'number') return false;
    return Date.now() >= (payload.exp - bufferSeconds) * 1000;
  } catch {
    return false;
  }
}

async function withFreshFirebaseToken(
  path: string,
  init?: RequestInit,
  forceRefresh: boolean = false
): Promise<RequestInit | undefined> {
  if (typeof window === 'undefined') return init;
  const cleanPath = path.split('?')[0];
  if (PUBLIC_API_PREFIXES.some((prefix) => cleanPath === prefix || cleanPath.startsWith(`${prefix}/`))) {
    return init;
  }

  try {
    const { auth: fbAuth } = await getFirebaseClientModule();
    if (typeof (fbAuth as { authStateReady?: () => Promise<void> })?.authStateReady === 'function') {
      await (fbAuth as { authStateReady: () => Promise<void> }).authStateReady();
    }

    const headers = new Headers(init?.headers || {});
    const existingAuth = headers.get('Authorization') || headers.get('authorization');
    const existingBearer = existingAuth?.startsWith('Bearer ') ? existingAuth.slice(7).trim() : null;
    const storedToken = getStoredAuthToken();
    const candidateJwt = existingBearer?.startsWith('ey')
      ? existingBearer
      : storedToken?.startsWith('ey')
      ? storedToken
      : null;

    const currentUser = fbAuth?.currentUser;
    if (currentUser) {
      const isUsingFirebaseJwt =
        !existingAuth ||
        Boolean(existingBearer && existingBearer.startsWith('ey') && existingBearer.includes('.')) ||
        Boolean(storedToken && storedToken.startsWith('ey') && storedToken.includes('.'));

      if (isUsingFirebaseJwt) {
        const needsForce = forceRefresh || isFirebaseJwtExpired(candidateJwt, 60);
        const freshIdToken = await currentUser.getIdToken(needsForce);
        if (freshIdToken) {
          if (storedToken !== freshIdToken) {
            setStoredAuthToken(freshIdToken);
          }
          headers.set('Authorization', `Bearer ${freshIdToken}`);
          return { ...init, headers };
        }
      }
    } else if (candidateJwt && isFirebaseJwtExpired(candidateJwt, 0)) {
      // No active Firebase user and the cached JWT is already expired — clear it instead of sending a stale token
      setStoredAuthToken(null);
      if (existingBearer && existingBearer === candidateJwt) {
        headers.delete('Authorization');
        return { ...init, headers };
      }
    }
  } catch {
    // Non-fatal; proceed with caller's existing headers
  }
  return init;
}

// When frontend is hosted separately (e.g. Catalyst Slate / Netlify) and VITE_API_URL points to the backend,
// transparently route /api requests to the backend domain with credentials without mutating window.fetch.
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const baseUrl = getApiBaseUrl();
  if (typeof input === 'string' && input.startsWith('/api')) {
    const targetUrl = apiUrl(input);
    const enrichedInit = await withFreshFirebaseToken(input, init, false);
    const requestInit: RequestInit = {
      ...enrichedInit,
      ...(baseUrl ? { credentials: enrichedInit?.credentials || 'include' } : {})
    };
    const emitServerStatus = (status: 'ready' | 'waking' | 'unavailable', detail?: string) => {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('churnveda:server-status', { detail: { status, detail } }));
      }
    };
    const slowTimer = typeof window !== 'undefined'
      ? window.setTimeout(() => emitServerStatus('waking', 'Waking backend service...'), 2800)
      : null;
    const abortCtrl = typeof AbortController !== 'undefined' && !requestInit.signal ? new AbortController() : null;
    const timeoutTimer = abortCtrl
      ? setTimeout(() => abortCtrl.abort(), 25000)
      : null;
    const effectiveInit: RequestInit = abortCtrl ? { ...requestInit, signal: abortCtrl.signal } : requestInit;
    try {
      let response = await nativeFetch(targetUrl, effectiveInit);
      if (slowTimer !== null) clearTimeout(slowTimer);
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);

      // If server rejects with 401 (e.g. auth/id-token-expired due to clock skew or tab wake), force-refresh once and retry
      const cleanPath = input.split('?')[0];
      const isPublic = PUBLIC_API_PREFIXES.some((prefix) => cleanPath === prefix || cleanPath.startsWith(`${prefix}/`));
      if (response.status === 401 && !isPublic && typeof window !== 'undefined') {
        try {
          const { auth: fbAuth } = await getFirebaseClientModule();
          if (fbAuth?.currentUser) {
            const refreshedInit = await withFreshFirebaseToken(input, init, true);
            const retryRequestInit: RequestInit = {
              ...refreshedInit,
              ...(baseUrl ? { credentials: refreshedInit?.credentials || 'include' } : {})
            };
            response = await nativeFetch(targetUrl, retryRequestInit);
          } else {
            const authErrHeader = response.headers.get('X-Auth-Error');
            const stored = getStoredAuthToken();
            if (authErrHeader === 'id-token-expired' || isFirebaseJwtExpired(stored, 0)) {
              setStoredAuthToken(null);
            }
          }
        } catch {
          // fall through to original 401 response
        }
      }

      const contentType = response.headers.get('content-type') || '';
      if (response.status === 503 && contentType.includes('application/json')) {
        emitServerStatus('waking', 'Server is finishing startup...');
      } else if (response.ok || response.status < 500) {
        emitServerStatus('ready');
      }

      const isTransientHtmlGateway =
        contentType.includes('text/html') &&
        (response.status === 502 || response.status === 503 || response.status === 504 || response.status === 200);
      if (isTransientHtmlGateway) {
        emitServerStatus('waking', 'Reconnecting to server...');
        await new Promise(resolve => setTimeout(resolve, 800));
        return await nativeFetch(targetUrl, requestInit);
      }
      return response;
    } catch (err: any) {
      if (slowTimer !== null) clearTimeout(slowTimer);
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      if (err?.name === 'AbortError') {
        emitServerStatus('unavailable', 'Request timed out while waking backend. Please retry.');
        throw new Error('Server took too long to respond (waking from cold start). Please retry in a few seconds.');
      }
      if (baseUrl) {
        emitServerStatus('waking', 'Retrying backend connection...');
        // Retry once after brief delay for cross-origin backend cold-start / transient network hiccups
        await new Promise(resolve => setTimeout(resolve, 1200));
        return nativeFetch(targetUrl, requestInit);
      }
      emitServerStatus('unavailable', 'Unable to reach backend service.');
      throw err;
    }
  }
  return nativeFetch(input, init);
}

export async function parseJsonResponse<T = any>(
  res: Response,
  fallbackError: string = 'Unexpected response from server. Please try again.'
): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (res.status === 405) {
    throw new Error(
      `${fallbackError} (HTTP 405: This host only serves static files and cannot run backend /api routes. Deploy full-stack with npm start/Dockerfile, or rebuild the frontend with VITE_API_URL pointing to your Node backend.)`
    );
  }

  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }
    return {} as T;
  }

  const looksLikeHtml =
    contentType.includes('text/html') ||
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed);

  if (looksLikeHtml) {
    throw new Error(
      `Server returned an HTML page instead of JSON (HTTP ${res.status}). Please refresh or try again in a moment.`
    );
  }

  let data: any;
  try {
    data = JSON.parse(trimmed);
  } catch {
    throw new Error(
      res.ok ? `${fallbackError} (Invalid JSON response)` : `${fallbackError} (HTTP ${res.status})`
    );
  }

  if (!res.ok) {
    const rawError =
      typeof data?.error === 'string'
        ? data.error
        : typeof data?.error?.message === 'string'
        ? data.error.message
        : typeof data?.message === 'string'
        ? data.message
        : typeof data?.message?.message === 'string'
        ? data.message.message
        : '';
    const err: any = new Error(rawError || `${fallbackError} (HTTP ${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data as T;
}

export interface SafeJsonOptions<T> {
  endpointName?: string;
  preserveAuthError?: boolean;
}

export async function safeJson<T = any>(
  res: Response,
  fallback: T,
  options?: SafeJsonOptions<T>
): Promise<T> {
  // Strip query parameters to prevent exposing tokens, user IDs, or PII in logs
  let safeEndpoint = 'unknown_endpoint';
  try {
    safeEndpoint = res.url ? new URL(res.url, 'http://localhost').pathname : 'unknown_endpoint';
  } catch {
    safeEndpoint = 'api_endpoint';
  }

  const status = res.status;
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');

  // 1. Handle Auth Failures (401 Unauthorized / 403 Forbidden)
  if (status === 401 || status === 403) {
    if (isJson) {
      try {
        const errorJson = await res.json();
        return errorJson as T;
      } catch {
        // malformed json in error response
      }
    }

    if (options?.preserveAuthError) {
      throw new Error(`Authentication error (HTTP ${status}) at ${safeEndpoint}`);
    }
    return fallback;
  }

  // 2. Handle Client / Server Errors (404, 500, 502, 503, etc.)
  if (!res.ok) {
    if (isJson) {
      try {
        return await res.json();
      } catch {
        // non-json or malformed error body
      }
    }
    return fallback;
  }

  // 3. Handle Non-JSON Responses
  if (!isJson) {
    return fallback;
  }

  // 4. Handle Empty Responses and Malformed JSON
  try {
    const rawText = await res.text();
    if (!rawText || rawText.trim().length === 0) {
      return fallback;
    }
    return JSON.parse(rawText) as T;
  } catch {
    return fallback;
  }
}

export function getStoredAuthToken(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return (
    localStorage.getItem('cs_auth_token') ||
    localStorage.getItem('churnveda_auth_token') ||
    localStorage.getItem('churnshield_auth_token')
  );
}

export function setStoredAuthToken(token: string | null): void {
  if (typeof localStorage === 'undefined') return;
  if (token) {
    localStorage.setItem('cs_auth_token', token);
    localStorage.removeItem('churnveda_auth_token');
    localStorage.removeItem('churnshield_auth_token');
  } else {
    localStorage.removeItem('cs_auth_token');
    localStorage.removeItem('churnveda_auth_token');
    localStorage.removeItem('churnshield_auth_token');
  }
}

export function getAuthHeaders(extraHeaders: Record<string, string> = {}): Record<string, string> {
  const token = getStoredAuthToken();
  return {
    'Accept': 'application/json',
    ...extraHeaders,
    ...(token ? { 'Authorization': `Bearer ${token}` } : {})
  };
}

export async function fetchHealth(): Promise<{ status: string; geminiConfigured?: boolean }> {
  try {
    const res = await apiFetch('/api/health', {
      headers: { 'Accept': 'application/json' }
    });
    return await safeJson(res, { status: 'error' });
  } catch {
    return { status: 'error' };
  }
}

export async function fetchCustomers(params?: {
  search?: string;
  riskLevel?: string;
  mrrRange?: string;
  plan?: string;
  factor?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}): Promise<{
  customers: Customer[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  const query = new URLSearchParams();
  if (params?.search) query.set('search', params.search);
  if (params?.riskLevel) query.set('riskLevel', params.riskLevel);
  if (params?.mrrRange) query.set('mrrRange', params.mrrRange);
  if (params?.plan) query.set('plan', params.plan);
  if (params?.factor) query.set('factor', params.factor);
  if (params?.sortBy) query.set('sortBy', params.sortBy);
  if (params?.sortOrder) query.set('sortOrder', params.sortOrder);
  if (params?.page) query.set('page', params.page.toString());
  if (params?.limit) query.set('limit', params.limit.toString());

  const res = await apiFetch(`/api/customers?${query.toString()}`, {
    headers: getAuthHeaders()
  });
  return await safeJson(res, {
    customers: [],
    total: 0,
    page: params?.page || 1,
    limit: params?.limit || 25,
    totalPages: 1
  });
}

export async function fetchCustomerById(id: string): Promise<Customer> {
  const res = await apiFetch(`/api/customers/${id}`, {
    headers: getAuthHeaders()
  });
  return await parseJsonResponse<Customer>(res, 'Failed to load customer');
}

export async function updateCustomerStatus(
  id: string,
  payload: {
    status?: 'active' | 'saved' | 'churned';
    savedNotes?: string;
    recommendedAction?: string;
    retentionRecommendation?: RetentionRecommendation;
  }
): Promise<Customer> {
  const res = await apiFetch(`/api/customers/${id}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse<Customer>(res, 'Failed to update customer status');
}

export async function predictCustomerChurn(customerId: string): Promise<{
  success: boolean;
  analysis: any;
  source: string;
  warning?: string;
}> {
  const res = await apiFetch('/api/churn/predict', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ customerId })
  });
  return await parseJsonResponse(res, 'Failed to run churn prediction');
}

export async function recommendCustomerRetention(customerId: string): Promise<{
  success: boolean;
  recommendation: RetentionRecommendation;
  source: string;
}> {
  const res = await apiFetch('/api/churn/recommend', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ customerId })
  });
  return await parseJsonResponse(res, 'Failed to generate retention recommendation');
}

export async function batchPredictChurn(customerIds?: string[]): Promise<{
  success: boolean;
  analyzedCount: number;
  message: string;
}> {
  const res = await apiFetch('/api/churn/batch-predict', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ customerIds })
  });
  return await parseJsonResponse(res, 'Failed to run batch churn analysis');
}

export const DEFAULT_INTEGRATIONS: IntegrationStatus[] = [
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'billing',
    categoryLabel: 'Billing & Subscription Data',
    icon: 'CreditCard',
    description: 'One-click Stripe Connect sync for SaaS subscriptions, MRR, failed invoices, and renewal dates.',
    dataImported: 'Customers, subscriptions, invoices, cancellations, renewal dates, and payment failures',
    benefit: 'Automatically surface revenue at risk, past-due renewals, and payment failure churn signals.',
    connectionType: 'coming_soon',
    recommended: false,
    status: 'coming_soon',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Real-time',
    statusText: 'Coming Soon',
    isFallbackCatalog: true
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Mail',
    description: 'Authorize your Gmail inbox to read customer email threads and send founder retention outreach.',
    dataImported: 'Recent customer reply threads and email conversation context (read & send with permission)',
    benefit: 'Send personalized retention check-ins directly from your own email address and spot silent accounts.',
    connectionType: 'workspace_google',
    recommended: true,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Manual',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp Cloud API',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Smartphone',
    description: 'Deliver approved retention messages to consented customer phone numbers via Meta WhatsApp Cloud API.',
    dataImported: 'Delivery receipts, opt-out (STOP) webhook events, and verified sender status',
    benefit: 'Reach high-value founders faster on WhatsApp for urgent billing recovery and onboarding check-ins.',
    connectionType: 'platform_channel',
    recommended: true,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Real-time',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'resend',
    name: 'Resend',
    category: 'communication',
    categoryLabel: 'Customer Communication',
    icon: 'Mail',
    description: 'Send transactional retention outreach and daily morning risk digests through your verified domain.',
    dataImported: 'Verified sender domain status, outbound email message IDs, and unsubscribe suppression',
    benefit: 'Reliable inbox delivery for automated retention campaigns and founder brief notifications.',
    connectionType: 'platform_channel',
    recommended: false,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Real-time',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'posthog',
    name: 'PostHog',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Sync customer product events, feature adoption, active users, and declining workflows from PostHog.',
    dataImported: 'Product events, unique users, person properties, feature frequency, and retention baselines',
    benefit: 'Automatically score feature adoption, spot missed workflows, and detect usage drops before renewal.',
    connectionType: 'api_key',
    recommended: true,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'mixpanel',
    name: 'Mixpanel',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Sync user profiles, feature adoption cohorts, and engagement drops from your Mixpanel project.',
    dataImported: 'User profiles, last seen dates, feature event activity, and weekly active cohorts',
    benefit: 'Distinguish activation gaps from disengagement and catch silent usage drops early.',
    connectionType: 'api_key',
    recommended: true,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'amplitude',
    name: 'Amplitude',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Activity',
    description: 'Connect Amplitude project metrics to track feature adoption velocity, active cohorts, and event trends.',
    dataImported: 'Event segmentation totals, unique users per feature, and matched user activity streams',
    benefit: 'Identify shrinking power-user workflows and low-adoption features across your customer base.',
    connectionType: 'api_key',
    recommended: true,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'ga4',
    name: 'Google Analytics 4',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'BarChart3',
    description: 'Connect a GA4 property via Service Account JSON or Google OAuth for traffic, engagement, and conversion trends.',
    dataImported: 'Aggregate sessions, engaged sessions, engagement rate, conversions, top pages, and devices',
    benefit: 'Pair macro web engagement and conversion shifts with customer-level retention intelligence.',
    connectionType: 'api_key',
    recommended: false,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'clarity',
    name: 'Microsoft Clarity',
    category: 'analytics',
    categoryLabel: 'Product & Web Analytics',
    icon: 'Eye',
    description: 'Pull Clarity Data Export live insights on rage clicks, dead clicks, scroll depth, and script errors.',
    dataImported: 'Aggregate sessions, scroll depth, rage clicks, dead clicks, quickbacks, and top URLs (1–3 day window)',
    benefit: 'Surface UX friction hotspots like rage clicks and script errors that silently hurt retention.',
    connectionType: 'api_key',
    recommended: false,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Manual',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'intercom',
    name: 'Intercom',
    category: 'behavior',
    categoryLabel: 'Customer & Product Behavior',
    icon: 'MessageSquare',
    description: 'Ingest open support conversations, unresolved customer issues, and support friction signals.',
    dataImported: 'Customer contacts, open conversation counts, and unresolved support threads',
    benefit: 'Spot frustrated customers with unresolved tickets so customer success can intervene early.',
    connectionType: 'api_key',
    recommended: false,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    category: 'crm',
    categoryLabel: 'CRM & Customer Management',
    icon: 'Building2',
    description: 'Sync CRM account owners, lifecycle stages, and renewal pipeline notes.',
    dataImported: 'Company records, lifecycle stages, deal renewals, and CSM account ownership',
    benefit: 'Align customer success and account managers around unified retention priorities.',
    connectionType: 'coming_soon',
    recommended: false,
    status: 'coming_soon',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Coming Soon',
    isFallbackCatalog: true
  },
  {
    id: 'zendesk',
    name: 'Zendesk',
    category: 'support',
    categoryLabel: 'Support & Feedback',
    icon: 'LifeBuoy',
    description: 'Track escalated support tickets, SLA breaches, and CSAT ratings.',
    dataImported: 'Support tickets, priority escalations, and customer satisfaction feedback',
    benefit: 'Automatically elevate churn risk when key accounts experience repeated support friction.',
    connectionType: 'api_key',
    recommended: false,
    status: 'not_connected',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Not Connected',
    isFallbackCatalog: true
  },
  {
    id: 'crisp',
    name: 'Crisp',
    category: 'support',
    categoryLabel: 'Support & Feedback',
    icon: 'MessageCircle',
    description: 'Monitor live chat support conversations and early onboarding questions.',
    dataImported: 'Live chat transcripts, unresolved conversations, and onboarding blockers',
    benefit: 'Identify customers struggling during onboarding before they abandon your product.',
    connectionType: 'coming_soon',
    recommended: false,
    status: 'coming_soon',
    isConnected: false,
    lastSyncAt: null,
    syncedRecordsCount: 0,
    syncFrequency: 'Every 24 Hours',
    statusText: 'Coming Soon',
    isFallbackCatalog: true
  }
];

export async function fetchIntegrations(): Promise<IntegrationStatus[]> {
  try {
    const res = await apiFetch('/api/integrations', {
      headers: getAuthHeaders({ 'Accept': 'application/json' })
    });
    const data = await safeJson<any>(res, null);
    if (!data) return DEFAULT_INTEGRATIONS;
    const list = Array.isArray(data) ? data : (Array.isArray(data?.integrations) ? data.integrations : []);
    return list.length > 0 ? list : DEFAULT_INTEGRATIONS;
  } catch (err) {
    console.warn('[API] Could not fetch integrations, using default catalog:', err);
    return DEFAULT_INTEGRATIONS;
  }
}

export async function syncIntegration(integrationId?: string): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  syncedCount?: number;
  integrations: IntegrationStatus[];
}> {
  const res = await apiFetch('/api/integrations/sync', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ integrationId })
  });
  return parseJsonResponse(res, 'Failed to synchronize integration');
}

export async function toggleIntegration(integrationId: string, isConnected: boolean): Promise<{
  success: boolean;
  integrations: IntegrationStatus[];
}> {
  const res = await apiFetch('/api/integrations/toggle', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ integrationId, isConnected })
  });
  return parseJsonResponse(res, 'Failed to update integration');
}

export async function startStripeConnect(): Promise<{ success: boolean; authUrl?: string; error?: string; code?: string }> {
  const res = await apiFetch('/api/integrations/stripe/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return parseJsonResponse(res, 'Could not start Stripe Connect authorization');
}

export async function disconnectStripeIntegration(): Promise<{ success: boolean; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/stripe/disconnect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return parseJsonResponse(res, 'Failed to disconnect Stripe');
}

export async function connectWhatsAppIntegration(payload: {
  accessToken: string;
  phoneNumberId: string;
  businessAccountId: string;
}): Promise<{ success: boolean; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/whatsapp/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect WhatsApp Cloud API');
}

export async function connectResendIntegration(payload: {
  apiKey: string;
  fromEmail?: string;
}): Promise<{ success: boolean; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/resend/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Resend email');
}

export async function connectIntercomIntegration(payload: {
  accessToken: string;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/intercom/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Intercom');
}

export async function connectFreshdeskIntegration(payload: {
  domain: string;
  apiKey: string;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/freshdesk/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Freshdesk');
}

export async function connectZendeskIntegration(payload: {
  subdomain: string;
  email: string;
  apiToken: string;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/zendesk/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Zendesk');
}

export async function fetchWhatsAppTemplates(): Promise<{
  success: boolean;
  count: number;
  approvedCount: number;
  templates: Array<{
    id: string;
    name: string;
    language: string;
    category: string;
    status: string;
    bodyPreview?: string;
  }>;
}> {
  const res = await apiFetch('/api/integrations/whatsapp/templates', {
    method: 'GET',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load WhatsApp message templates');
}

export async function fetchGmailServerStatus(): Promise<{
  success: boolean;
  provider: string;
  authMode: string;
  serverOAuthConfigured: boolean;
  scopes: string[];
  separateFromResend: boolean;
  resendConfigured: boolean;
  note: string;
}> {
  const res = await apiFetch('/api/integrations/gmail/status', {
    method: 'GET',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load Gmail integration status');
}

export async function fetchTelemetrySignals(params?: {
  customerId?: string;
  sourceIntegration?: string;
  limit?: number;
}): Promise<{ success: boolean; count: number; signals: any[] }> {
  const qs = new URLSearchParams();
  if (params?.customerId) qs.set('customerId', params.customerId);
  if (params?.sourceIntegration) qs.set('sourceIntegration', params.sourceIntegration);
  if (params?.limit) qs.set('limit', String(params.limit));
  const res = await apiFetch(`/api/telemetry/signals${qs.toString() ? `?${qs.toString()}` : ''}`, {
    method: 'GET',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load unified telemetry signals');
}

export async function fetchTelemetrySummary(): Promise<{
  success: boolean;
  totalSignals: number;
  coveredCustomerCount: number;
  bySource: Record<string, number>;
  byFreshness: Record<string, number>;
  scoringModelVersion: string;
}> {
  const res = await apiFetch('/api/telemetry/summary', {
    method: 'GET',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load telemetry summary');
}

export async function ingestTelemetrySignals(signals: any[]): Promise<{
  success: boolean;
  insertedCount: number;
  deduplicatedCount: number;
  rejectedAggregateCount: number;
  unmatchedIdentityCount: number;
  invalidCount: number;
  updatedCustomerCount: number;
  reasons: string[];
}> {
  const res = await apiFetch('/api/telemetry/ingest', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ signals })
  });
  return parseJsonResponse(res, 'Failed to ingest telemetry signals');
}

export async function connectMixpanelIntegration(payload: {
  projectId: string;
  region?: 'us' | 'eu';
  serviceAccountUser: string;
  serviceAccountSecret: string;
  periodDays?: number;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/mixpanel/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Mixpanel');
}

export async function fetchPostHogProjects(payload: {
  host: string;
  apiKey: string;
}): Promise<{ success: boolean; host: string; projects: PostHogProjectOption[] }> {
  const res = await apiFetch('/api/integrations/posthog/projects', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to list PostHog projects');
}

export async function connectPostHogIntegration(payload: {
  host: string;
  apiKey: string;
  projectId?: string;
  periodDays?: number;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/posthog/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect PostHog');
}

export async function connectAmplitudeIntegration(payload: {
  apiKey: string;
  secretKey: string;
  region?: 'us' | 'eu';
  periodDays?: number;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/amplitude/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Amplitude');
}

export async function fetchGa4Properties(payload: {
  serviceAccountJson?: string;
  accessToken?: string;
}): Promise<{ success: boolean; properties: Ga4PropertyOption[] }> {
  const res = await apiFetch('/api/integrations/ga4/properties', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to load GA4 properties');
}

export async function connectGa4Integration(payload: {
  serviceAccountJson?: string;
  accessToken?: string;
  propertyId?: string;
  periodDays?: number;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/ga4/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Google Analytics 4');
}

export async function connectClarityIntegration(payload: {
  projectApiToken: string;
  numOfDays?: number;
}): Promise<{ success: boolean; syncedCount: number; message: string; integrations: IntegrationStatus[] }> {
  const res = await apiFetch('/api/integrations/clarity/connect', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to connect Microsoft Clarity');
}

export async function fetchUsageIntelligence(params?: {
  periodDays?: number;
  provider?: string;
}): Promise<CustomerUsageIntelligenceResponse> {
  const qs = new URLSearchParams();
  if (params?.periodDays) qs.set('periodDays', String(params.periodDays));
  if (params?.provider && params.provider !== 'all') qs.set('provider', params.provider);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/analytics/usage-intelligence${query}`, {
    headers: getAuthHeaders({ Accept: 'application/json' })
  });
  return parseJsonResponse(res, 'Failed to fetch customer usage intelligence');
}

export async function syncUsageIntelligence(params?: {
  periodDays?: number;
  providerId?: string;
}): Promise<CustomerUsageIntelligenceResponse & { syncedCount?: number; syncErrors?: string[] }> {
  const res = await apiFetch('/api/analytics/usage-intelligence/sync', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(params || {})
  });
  return parseJsonResponse(res, 'Failed to synchronize customer usage intelligence');
}

export async function disconnectWorkspaceIntegration(providerId: string): Promise<{
  success: boolean;
  integrations: IntegrationStatus[];
}> {
  const res = await apiFetch(`/api/integrations/${encodeURIComponent(providerId)}/disconnect`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return parseJsonResponse(res, 'Failed to disconnect integration');
}

export async function importCustomers(customers: any[]): Promise<{ success: boolean; importedCount: number; totalCount: number }> {
  const res = await apiFetch('/api/customers/import', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ customers })
  });
  return safeJson(res, { success: false, importedCount: 0, totalCount: 0 });
}

export async function fetchAlerts(): Promise<DailyAlert[]> {
  try {
    const res = await apiFetch('/api/alerts', {
      headers: getAuthHeaders({ 'Accept': 'application/json' })
    });
    const data = await safeJson<any>(res, null);
    if (!data) return [];
    return Array.isArray(data) ? data : (Array.isArray(data?.alerts) ? data.alerts : []);
  } catch (err) {
    console.warn('[API] Could not fetch alerts:', err);
    return [];
  }
}

export async function triggerDailyAlert(): Promise<{ success: boolean; alert: DailyAlert }> {
  const res = await apiFetch('/api/alerts/trigger-daily', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return await parseJsonResponse(res, 'Failed to trigger daily alert');
}

export async function testSlackAlert(channel?: string, slackWebhook?: string, email?: string): Promise<{ success: boolean; delivered?: boolean; simulated?: boolean; message: string; payload: any }> {
  const res = await apiFetch('/api/alerts/test-slack', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ channel, slackWebhook, email })
  });
  return await parseJsonResponse(res, 'Failed to send test Slack alert');
}

export async function fetchRoiMetrics(): Promise<{
  savedCustomersCount: number;
  savedMrr: number;
  subscriptionCost: number;
  netGain: number;
  roiMultiplier: number;
  summaryText: string;
}> {
  const res = await apiFetch('/api/roi', {
    headers: getAuthHeaders()
  });
  return await safeJson(res, {
    savedCustomersCount: 0,
    savedMrr: 0,
    subscriptionCost: 0,
    netGain: 0,
    roiMultiplier: 0,
    summaryText: ''
  });
}

export async function exportAccountData(): Promise<Blob> {
  const res = await apiFetch('/api/auth/export-data', {
    headers: getAuthHeaders()
  });
  if (!res.ok) {
    throw new Error('Failed to download full account data export');
  }
  return res.blob();
}

export async function requestAccountDeletion(): Promise<{
  success: boolean;
  message: string;
  scheduledDeletionDate: string;
  confirmationEmailSent?: boolean;
  servicesCleaned?: string[];
}> {
  const res = await apiFetch('/api/auth/delete-account', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return await parseJsonResponse(res, 'Failed to request account deletion');
}

// Auth API Calls
export async function signupUser(payload: {
  fullName: string;
  companyName: string;
  email: string;
  password: string;
  confirmPassword: string;
  phone?: string;
  agreedToTerms: boolean;
  selectedPlan?: string;
  planEdition?: 'founding' | 'standard';
  billingCycle?: 'monthly' | 'annual';
  isFreeTrial?: boolean;
}) {
  const res = await apiFetch('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to sign up');
}

export async function cancelTrial(email?: string) {
  const res = await apiFetch('/api/billing/cancel-trial', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ email })
  });
  return await parseJsonResponse(res, 'Failed to cancel trial');
}

export async function upgradePlan(plan: string, email?: string, planEdition?: 'founding' | 'standard') {
  const res = await apiFetch('/api/billing/upgrade', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ plan, email, planEdition })
  });
  return await parseJsonResponse(res, 'Failed to upgrade plan');
}

export async function upgradePlanEdition(planEdition: 'founding' | 'standard'): Promise<{
  success: boolean;
  planEdition?: 'founding' | 'standard';
  editionLabel?: string;
  agreedPriceUsd?: number;
  requiresMandateReauth?: boolean;
  requiresPayment?: boolean;
  limits?: any;
  message?: string;
  error?: string;
}> {
  const res = await apiFetch('/api/billing/upgrade-edition', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ planEdition })
  });
  return await parseJsonResponse(res, 'Failed to switch plan edition');
}

export async function addPaymentMethod(payload: {
  cardNumber: string;
  cardholderName?: string;
  expMonth?: number;
  expYear?: number;
  cvc?: string;
  zip?: string;
  email?: string;
  isDefault?: boolean;
}) {
  const res = await apiFetch('/api/billing/payment-method', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to add payment method');
}

export async function fetchPaymentMethods() {
  const res = await apiFetch('/api/billing/payment-methods', {
    headers: getAuthHeaders()
  });
  return await safeJson(res, { paymentMethods: [] });
}

export async function deletePaymentMethod(id: string) {
  const res = await apiFetch(`/api/billing/payment-method/${id}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return await parseJsonResponse(res, 'Failed to delete payment method');
}

export async function setDefaultPaymentMethod(id: string) {
  const res = await apiFetch(`/api/billing/payment-method/${id}/default`, {
    method: 'POST',
    headers: getAuthHeaders()
  });
  return await parseJsonResponse(res, 'Failed to update default payment method');
}

export async function loginUser(payload: {
  email: string;
  password: string;
  rememberMe?: boolean;
}) {
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Invalid credentials');
}

export async function fetchCurrentUser(token?: string) {
  const resolvedToken = token || getStoredAuthToken();
  const headers: Record<string, string> = { 'Accept': 'application/json' };
  if (resolvedToken) {
    headers['Authorization'] = `Bearer ${resolvedToken}`;
  }
  const res = await apiFetch('/api/auth/me', { headers });
  if (!res.ok) return null;
  return await safeJson<any>(res, null);
}

export async function logoutUser(token?: string) {
  const resolvedToken = token || getStoredAuthToken();
  const headers: Record<string, string> = { 'Accept': 'application/json' };
  if (resolvedToken) {
    headers['Authorization'] = `Bearer ${resolvedToken}`;
  }
  const res = await apiFetch('/api/auth/logout', { method: 'POST', headers });
  return await safeJson(res, { success: true, message: 'Logged out.' });
}

export async function forgotPassword(email: string) {
  const res = await apiFetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ email })
  });
  return await parseJsonResponse(res, 'Failed to request password reset');
}

export async function resetPassword(token: string, newPassword: string) {
  const res = await apiFetch('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ token, newPassword })
  });
  return await parseJsonResponse(res, 'Failed to reset password');
}

export async function setupWorkspace(payload: {
  fullName?: string;
  companyName?: string;
  selectedPlan?: string;
  billingCycle?: string;
}, tokenOverride?: string) {
  const token = tokenOverride || getStoredAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await apiFetch('/api/auth/setup-workspace', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to set up workspace');
}

export async function setPendingPlan(payload: {
  tier: string;
  billing_cycle: string;
  planEdition?: 'founding' | 'standard';
}) {
  const token = getStoredAuthToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await apiFetch('/api/auth/pending-plan', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  return await safeJson(res, { success: false });
}

export async function resolvePostLoginRedirect(next?: string): Promise<{
  redirectTo: string;
  pendingPlan?: { tier: string; billing_cycle: string };
}> {
  const token = getStoredAuthToken();
  const headers: Record<string, string> = { 'Accept': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const query = next ? `?next=${encodeURIComponent(next)}` : '';
  const res = await apiFetch(`/api/auth/resolve-redirect${query}`, { headers });
  if (!res.ok) {
    return { redirectTo: '/dashboard' };
  }
  return await safeJson(res, { redirectTo: '/dashboard' });
}

export async function getAuthConfig(): Promise<{
  isConfigured: boolean;
  oauthProviders: { google: boolean; microsoft: boolean };
  siteUrl?: string;
}> {
  let backendData: any = null;
  try {
    const res = await apiFetch('/api/auth/config', { headers: { 'Accept': 'application/json' } });
    if (res.ok) {
      backendData = await safeJson<any>(res, null);
    }
  } catch {
    // backend offline or unconfigured
  }

  return {
    isConfigured: true,
    oauthProviders: backendData?.oauthProviders || { google: true, microsoft: false },
    siteUrl: backendData?.siteUrl || (typeof window !== 'undefined' ? window.location.origin : '')
  };
}

export interface InternationalBillingStatusResponse {
  success: boolean;
  isConfigured: boolean;
  internationalEnabled: boolean;
  domesticInrEnabled: boolean;
  liveVerified: boolean;
  currency: 'USD';
  settlementCurrency: 'INR';
  purposeCode: string;
  status: 'active_verified' | 'configured_pending_mandate_test' | 'merchant_activation_required';
  plans: Array<{ tier: string; name: string; priceUsd: number; amountCents: number; billing: string }>;
  settlementPolicy: {
    destinationBank: string;
    inrSettlementMode: string;
    dailyExchangeRateFixedInUsd: boolean;
    purposeCodeP0802Required: boolean;
  };
  checklist: {
    keysConfigured: boolean;
    webhookConfigured: boolean;
    internationalCardsApproved: boolean;
    purposeCodeP0802Configured: boolean;
    testMandateVerified: boolean;
  };
}

export interface BillingTransaction {
  id: string;
  workspace_id: string;
  user_id?: string;
  subscription_id: string;
  razorpay_payment_id: string;
  currency: string;
  amount_usd: number;
  amount_cents: number;
  converted_inr_amount?: number;
  fee?: number;
  tax?: number;
  settlement_status: string;
  created_at: string;
  updated_at: string;
}

export async function fetchBillingTransactions(): Promise<{
  success: boolean;
  workspaceId: string;
  currency: string;
  settlementCurrency: string;
  count: number;
  transactions: BillingTransaction[];
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/transactions', {
    headers: {
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    }
  });
  return res.json();
}

// CSV & Manual Data Ingestion Calls
export async function fetchImportHistory() {
  const res = await apiFetch('/api/imports/history', {
    headers: getAuthHeaders()
  });
  return await safeJson(res, { history: [] });
}

export async function clearImportHistory(): Promise<{ success: boolean; message: string }> {
  const res = await apiFetch('/api/imports/history', {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return await parseJsonResponse(res, 'Failed to clear import history');
}

export async function deleteCustomer(id: string): Promise<{ success: boolean; message: string; deletedCustomer?: Customer }> {
  const res = await apiFetch(`/api/customers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return await parseJsonResponse(res, 'Failed to delete customer');
}

export async function deleteCustomers(ids: string[]): Promise<{ success: boolean; deletedCount: number; message: string; deletedCustomers?: Customer[] }> {
  const res = await apiFetch('/api/customers/bulk-delete', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ids })
  });
  return await parseJsonResponse(res, 'Failed to bulk delete customers');
}

export async function clearDemoData(): Promise<{ success: boolean; removedCount: number; message: string }> {
  const res = await apiFetch('/api/customers/clear-demo', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return await parseJsonResponse(res, 'Failed to clear demo data');
}

export async function loadDemoData(): Promise<{ success: boolean; count: number; message: string }> {
  const res = await apiFetch('/api/customers/load-demo', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return await parseJsonResponse(res, 'Failed to load demo data');
}

export async function restoreDeletedCustomers(customers: Customer[]): Promise<{ success: boolean; restoredCount: number; message: string; restored?: Customer[] }> {
  const res = await apiFetch('/api/customers/restore', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ customers })
  });
  return await parseJsonResponse(res, 'Failed to restore customers');
}

export async function importCustomersData(payload: {
  rawCsv?: string;
  rawPdfBase64?: string;
  fileType?: 'csv' | 'pdf';
  customers?: any[];
  fileName?: string;
  deduplicationMode?: 'overwrite' | 'skip';
  validateOnly?: boolean;
  importValidOnly?: boolean;
  columnMapping?: Record<string, string>;
}) {
  const authHeaders = getAuthHeaders({ 'Content-Type': 'application/json' });

  const res = await apiFetch('/api/customers/import', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify(payload)
  });
  const data = await safeJson<any>(res, {});
  if (!res.ok) {
    const err: any = new Error(
      res.status === 401
        ? (data.error || 'Authentication required. Please sign in to import customer records.')
        : (data.error || 'Failed to import customer telemetry')
    );
    err.status = res.status;
    err.isAuthError = res.status === 401;
    err.missingColumns = data.missingColumns;
    err.errors = data.errors;
    throw err;
  }
  return data;
}

export const importCustomersCsv = importCustomersData;

export async function addCustomerManual(payload: {
  customerName: string;
  customerId: string;
  email?: string;
  plan?: string;
  mrr: number;
  lastLoginDate?: string;
  paymentStatus?: string;
  failedPaymentsCount?: number;
  ticketsLast30Days?: number;
  satisfactionScore?: number;
  emailOpenRate?: number;
}) {
  const res = await apiFetch('/api/customers/manual', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to add customer manually');
}

export async function fetchExchangeRate(): Promise<{
  success: boolean;
  base: string;
  target: string;
  rate: number;
  displayRate: string;
  source: string;
  updatedAt: string;
  error?: string;
}> {
  try {
    const res = await apiFetch('/api/billing/exchange-rate');
    return res.json();
  } catch (err: any) {
    return {
      success: false,
      base: 'USD',
      target: 'INR',
      rate: 86.85,
      displayRate: '1 USD = ₹86.85',
      source: 'offline',
      updatedAt: new Date().toISOString(),
      error: err?.message
    };
  }
}

// $1 Trial Verification API Calls (Authoritative server-side flow)
export async function createTrialVerificationOrder(payload: {
  tier: 'starter' | 'growth' | 'pro';
  billing_cycle: 'monthly' | 'annual';
  isFoundingOffer?: boolean;
  planEdition?: 'founding' | 'standard';
  currency?: 'USD' | 'INR';
  consentAccepted?: boolean;
}): Promise<{
  success: boolean;
  keyId: string;
  orderId?: string;
  subscriptionId?: string;
  planId?: string;
  authMode?: 'subscription_mandate' | 'one_time_inr';
  allowed_methods?: string[];
  amount: number;
  amountCents?: number;
  amountUsd?: number;
  currency: string;
  verification_currency?: string;
  exchange_rate?: number;
  tier: string;
  billing_cycle: string;
  planEdition?: 'founding' | 'standard';
  plan_name: string;
  formatted_amount: string;
  future_plan_price: number;
  trial_days: number;
  next_billing_at?: string;
  mandate_disclosure?: string;
  error?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/trial-verification-order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to initialize trial verification order');
}

export async function verifyTrialPayment(payload: {
  razorpay_payment_id: string;
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_signature: string;
}): Promise<{
  success: boolean;
  verified: boolean;
  message: string;
  trial_started: boolean;
  tier: string;
  billing_cycle: string;
  plan_edition?: 'founding' | 'standard';
  trial_ends_at: string;
  payment_captured?: boolean;
  autopay_authorized?: boolean;
  autopay_status?: 'not_established' | 'pending' | 'authenticated' | 'active' | 'failed' | 'cancelled' | 'expired';
  mandate_status?: string;
  retry_required?: boolean;
  mandate_id?: string;
  token_id?: string;
  payment_method_type?: string;
  mandate_failure_reason?: string;
  subscription?: any;
  error?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/verify-trial-payment', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Trial verification payment failed to verify');
}

export async function retryMandateAuthorization(payload: {
  tier?: 'starter' | 'growth' | 'pro';
  billing_cycle?: 'monthly' | 'annual';
  planEdition?: 'founding' | 'standard';
  consentAccepted: boolean;
}): Promise<{
  success: boolean;
  keyId: string;
  subscriptionId: string;
  planId: string;
  authMode: 'subscription_mandate';
  allowed_methods?: string[];
  tier: string;
  billing_cycle: string;
  planEdition?: 'founding' | 'standard';
  verification_fee_waived?: boolean;
  amount: number;
  currency: string;
  trial_ends_at?: string;
  mandate_disclosure?: string;
  message?: string;
  error?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/retry-mandate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to initiate recurring Autopay retry');
}

export async function activateSubscription(payload: {
  tier?: 'starter' | 'growth' | 'pro';
  billing_cycle?: 'monthly' | 'annual';
}): Promise<{
  success: boolean;
  message: string;
  subscriptionId?: string;
  plan?: any;
  error?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/activate-subscription', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    },
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function fetchSubscriptionDetails(): Promise<{
  success: boolean;
  workspaceId: string;
  tier?: string;
  planEdition?: 'founding' | 'standard';
  editionLabel?: string;
  editionMarketing?: { id: string; label: string; shortLabel: string; badge: string; description: string };
  agreedPriceUsd?: number;
  foundingEligibility?: {
    eligible: boolean;
    enabled: boolean;
    isExistingFounding: boolean;
  };
  limits?: any;
  subscription: any;
  trialVerification: any;
  currentPlan: any;
  autopay?: {
    status: string;
    authorized: boolean;
    mandateId?: string;
    tokenId?: string;
    paymentMethodType?: string;
    authorizedAt?: string;
    nextBillingAt?: string;
    failureReason?: string;
    billingFrequency?: string;
    verificationAmountUsd?: number;
    futureRecurringAmountUsd?: number;
    cardOnlyForUsd?: boolean;
  };
  trialEndBehavior: string;
  plans: any[];
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/subscription-details', {
    headers: {
      ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    }
  });
  return res.json();
}

export interface CashfreeStatusResponse {
  success: boolean;
  provider: 'cashfree';
  configured: boolean;
  mode: 'sandbox' | 'production';
  apiVersion: string;
  supportedCurrencies: Array<'INR' | 'USD'>;
  webhookConfigured: boolean;
  sdkUrl: string;
  planIds?: Record<string, string | null>;
}

export async function getCashfreeStatus(): Promise<CashfreeStatusResponse> {
  const res = await apiFetch('/api/billing/cashfree/status', {
    headers: { Accept: 'application/json' }
  });
  return await parseJsonResponse(res, 'Failed to check Cashfree status');
}

export async function createCashfreeOrder(payload: {
  tier: 'starter' | 'growth' | 'pro';
  billingCycle: 'monthly' | 'annual';
  currency: 'INR' | 'USD';
  customerPhone: string;
}): Promise<{
  success: boolean;
  provider: 'cashfree';
  mode: 'sandbox' | 'production';
  orderId: string;
  paymentSessionId: string;
  amount: number;
  currency: 'INR' | 'USD';
  tier: 'starter' | 'growth' | 'pro';
  billingCycle: 'monthly' | 'annual';
  planId: string;
  returnUrl: string;
  error?: string;
  code?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/cashfree/create-order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to initialize Cashfree payment order');
}

export async function verifyCashfreeOrder(orderId: string): Promise<{
  success: boolean;
  verified: boolean;
  alreadyProcessed?: boolean;
  paymentId?: string;
  subscription?: any;
  tier?: 'starter' | 'growth' | 'pro';
  billingCycle?: 'monthly' | 'annual';
  planEdition?: 'standard';
  message?: string;
  error?: string;
}> {
  const token = getStoredAuthToken();
  const res = await apiFetch('/api/billing/cashfree/verify-order', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ orderId })
  });
  return await parseJsonResponse(res, 'Failed to verify Cashfree payment');
}

// ----------------------------------------------------
// Outbound Integrations (WhatsApp & Email)
// ----------------------------------------------------

export interface OutboundStatusResponse {
  whatsapp: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    provider: string;
    lastCheckedAt: string;
  };
  email: {
    configured: boolean;
    status: 'connected' | 'not_configured' | 'error';
    provider: string;
    fromEmail?: string | null;
    lastCheckedAt: string;
  };
}

export interface TestOutboundConfigResponse {
  channel: 'whatsapp' | 'email';
  verified: boolean;
  status: 'connected' | 'not_configured' | 'error';
  message: string;
  safeDetails?: string;
}

export interface SendMessagePayload {
  messageId: string;
  channel: 'whatsapp' | 'email';
  recipientEmail?: string;
  recipientPhone?: string;
  subject?: string;
  content: string;
  customerId?: string;
  customerName?: string;
  isApproved?: boolean;
}

export interface SendMessageResponse {
  success: boolean;
  status: 'SENT' | 'FAILED';
  messageId?: string;
  channel?: 'whatsapp' | 'email';
  providerMessageId?: string;
  sentAt?: string;
  message?: string;
  error?: string;
}

export async function fetchOutboundStatus(): Promise<OutboundStatusResponse> {
  const res = await apiFetch('/api/integrations/outbound-status', {
    headers: getAuthHeaders()
  });
  if (!res.ok) {
    throw new Error('Failed to fetch outbound integrations status');
  }
  return res.json();
}

export async function testOutboundConfig(channel: 'whatsapp' | 'email'): Promise<TestOutboundConfigResponse> {
  const res = await apiFetch('/api/integrations/test-config', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ channel })
  });
  return res.json();
}

export async function approveRetentionMessageOnServer(
  messageId: string,
  payload: {
    channel: 'whatsapp' | 'email';
    customerId?: string;
    recipientEmail?: string;
    recipientPhone?: string;
    subject?: string;
    content: string;
  }
): Promise<{
  success: boolean;
  code?: string;
  error?: string;
  approval?: {
    messageId: string;
    workspaceId: string;
    channel: 'whatsapp' | 'email';
    status: string;
    approvedByEmail?: string | null;
    approvedAt?: string | null;
    expiresAt?: string | null;
  };
}> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/approve`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return res.json();
}

export interface MessageApiResult<T = RetentionMessage> {
  success: boolean;
  status?: number;
  code?: string;
  error?: string;
  approvalInvalidated?: boolean;
  approvalRevoked?: boolean;
  message?: T;
}

async function readJsonSafeWithStatus(res: Response): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const text = await res.text();
    const data = text && text.trim() ? JSON.parse(text) : {};
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: res.ok, status: res.status, data: {} };
  }
}

export async function fetchRetentionMessages(): Promise<{
  success: boolean;
  status?: number;
  messages: RetentionMessage[];
  error?: string;
}> {
  const res = await apiFetch('/api/messages', {
    headers: getAuthHeaders()
  });
  const parsed = await readJsonSafeWithStatus(res);
  if (!parsed.ok || !parsed.data?.success) {
    return {
      success: false,
      status: parsed.status,
      messages: [],
      error: parsed.data?.error || `Failed to load messages (HTTP ${parsed.status})`
    };
  }
  return {
    success: true,
    status: parsed.status,
    messages: Array.isArray(parsed.data?.messages) ? parsed.data.messages : []
  };
}

export async function editRetentionMessageOnServer(
  messageId: string,
  payload: {
    content: string;
    subject?: string;
    channel?: 'whatsapp' | 'email';
    customerId?: string;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    reason?: string;
    purpose?: string;
  }
): Promise<MessageApiResult> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/edit`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to save edit (HTTP ${parsed.status})` : undefined),
    approvalInvalidated: Boolean(parsed.data?.approvalInvalidated),
    message: parsed.data?.message
  };
}

export async function regenerateRetentionMessageOnServer(
  messageId: string,
  options?: { overwriteEdited?: boolean; tone?: 'Empathetic' | 'Professional' | 'Direct' }
): Promise<MessageApiResult> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/regenerate`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options || {})
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to regenerate message (HTTP ${parsed.status})` : undefined),
    approvalInvalidated: Boolean(parsed.data?.approvalInvalidated),
    message: parsed.data?.message
  };
}

export async function rejectRetentionMessageOnServer(
  messageId: string,
  payload?: {
    channel?: 'whatsapp' | 'email';
    customerId?: string;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    subject?: string;
    content?: string;
    reason?: string;
  }
): Promise<MessageApiResult> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/reject`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload || {})
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to reject message (HTTP ${parsed.status})` : undefined),
    approvalRevoked: Boolean(parsed.data?.approvalRevoked),
    message: parsed.data?.message
  };
}

export async function markRetentionMessageCopiedOnServer(
  messageId: string
): Promise<MessageApiResult> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/copy`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({})
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to record copy status (HTTP ${parsed.status})` : undefined),
    message: parsed.data?.message
  };
}

export async function revokeRetentionMessageApprovalOnServer(
  messageId: string
): Promise<{
  success: boolean;
  status?: number;
  code?: string;
  error?: string;
  approval?: {
    messageId: string;
    workspaceId: string;
    status: string;
    revokedByEmail?: string | null;
    revokedAt?: string | null;
  };
}> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/revoke-approval`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({})
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to revoke approval (HTTP ${parsed.status})` : undefined),
    approval: parsed.data?.approval
  };
}

export async function sendRetentionMessage(payload: SendMessagePayload): Promise<SendMessageResponse> {
  const res = await apiFetch('/api/messages/send', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return data;
}

export async function recordGmailSendOnServer(
  messageId: string,
  payload: {
    outcome: 'confirmed' | 'uncertain' | 'failed';
    gmailMessageId?: string;
    gmailThreadId?: string;
    customerId: string;
    customerName?: string;
    companyName?: string;
    customerEmail?: string;
    subject?: string;
    content: string;
    error?: string;
    purpose?: string;
    lifecycleKey?: string;
    reason?: string;
    mrrProtected?: number;
  }
): Promise<{
  success: boolean;
  status: number;
  outcome?: 'confirmed' | 'uncertain' | 'failed';
  message?: any;
  providerMessageId?: string;
  deliveryStatus?: string;
  code?: string;
  error?: string;
}> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/record-gmail-sent`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    outcome: parsed.data?.outcome,
    message: parsed.data?.message,
    providerMessageId: parsed.data?.providerMessageId,
    deliveryStatus: parsed.data?.deliveryStatus,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to record Gmail send outcome (HTTP ${parsed.status})` : undefined)
  };
}

export async function reconcileRetentionMessageOnServer(
  messageId: string,
  payload: {
    decision: 'confirm_sent' | 'confirm_not_sent';
    providerMessageId?: string;
    note?: string;
  }
): Promise<{
  success: boolean;
  status: number;
  decision?: 'confirm_sent' | 'confirm_not_sent';
  requiresReapproval?: boolean;
  message?: any;
  attempt?: any;
  attemptCount?: number;
  code?: string;
  error?: string;
}> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/reconcile`, {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    decision: parsed.data?.decision,
    requiresReapproval: parsed.data?.requiresReapproval,
    message: parsed.data?.message,
    attempt: parsed.data?.attempt,
    attemptCount: parsed.data?.attemptCount,
    code: parsed.data?.code,
    error: parsed.data?.error || (!parsed.ok ? `Failed to reconcile delivery status (HTTP ${parsed.status})` : undefined)
  };
}

export async function fetchMessageAttempts(messageId: string): Promise<{
  success: boolean;
  status: number;
  attempts: any[];
  error?: string;
}> {
  const res = await apiFetch(`/api/messages/${encodeURIComponent(messageId)}/attempts`, {
    headers: getAuthHeaders()
  });
  const parsed = await readJsonSafeWithStatus(res);
  return {
    success: Boolean(parsed.ok && parsed.data?.success),
    status: parsed.status,
    attempts: Array.isArray(parsed.data?.attempts) ? parsed.data.attempts : [],
    error: parsed.data?.error || (!parsed.ok ? `Failed to load attempt history (HTTP ${parsed.status})` : undefined)
  };
}

// Outbound Sending Queue
export async function enqueueRetentionMessages(messages: any[]): Promise<{
  success: boolean;
  enqueuedCount: number;
  duplicatesBlocked: number;
  items: any[];
  queueStatus: any;
  message: string;
  code?: string;
  error?: string;
}> {
  const res = await apiFetch('/api/queue/enqueue', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ messages })
  });
  return res.json();
}

export async function fetchQueueStatus(): Promise<any> {
  const res = await apiFetch('/api/queue/status', {
    headers: getAuthHeaders()
  });
  return res.json();
}

export async function processQueueNow(): Promise<any> {
  const res = await apiFetch('/api/queue/process', {
    method: 'POST',
    headers: getAuthHeaders()
  });
  return res.json();
}

export async function fetchQueueItems(): Promise<any> {
  const res = await apiFetch('/api/queue/items', {
    headers: getAuthHeaders()
  });
  return res.json();
}

// Scheduler & Daily Retention Briefs
export async function fetchSchedulerStatus(): Promise<any> {
  const res = await apiFetch('/api/scheduler/status', {
    headers: getAuthHeaders()
  });
  return res.json();
}

export async function updateSchedulerSettings(payload: any): Promise<any> {
  const res = await apiFetch('/api/scheduler/update', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function triggerDailyCronScan(ownerEmail?: string): Promise<any> {
  const res = await apiFetch('/api/cron/daily-scan', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ownerEmail })
  });
  return res.json();
}

export async function fetchRetentionBriefs(): Promise<any> {
  const res = await apiFetch('/api/scheduler/briefs', {
    headers: getAuthHeaders()
  });
  return res.json();
}

export async function fetchWeeklyBrief(
  tone: 'Empathetic' | 'Professional' | 'Direct' = 'Empathetic'
): Promise<{ success: boolean; brief: WeeklyAttentionBrief; source?: 'persisted' | 'refreshed' | 'generated'; error?: string }> {
  const res = await apiFetch(`/api/briefs/weekly?tone=${encodeURIComponent(tone)}`, {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load weekly attention brief');
}

export async function generateWeeklyBrief(payload?: {
  tone?: 'Empathetic' | 'Professional' | 'Direct';
  senderName?: string;
}): Promise<{ success: boolean; brief: WeeklyAttentionBrief; error?: string }> {
  const res = await apiFetch('/api/briefs/weekly/generate', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload || {})
  });
  return parseJsonResponse(res, 'Failed to generate weekly attention brief');
}

// Administrative & Security Audit Logging (Area 5, 7)
export async function fetchAdminAuditLogs(limit: number = 100): Promise<{
  success: boolean;
  workspaceId: string;
  count: number;
  logs: Array<{
    id: string;
    workspace_id: string;
    actor_id: string;
    actor_email: string;
    action: string;
    target_type: string;
    target_id?: string;
    ip_address?: string;
    user_agent?: string;
    metadata?: any;
    created_at: string;
  }>;
  error?: string;
}> {
  const res = await apiFetch(`/api/admin/audit-logs?limit=${limit}`, {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to retrieve audit log records');
}

export interface AdminMemberRecord {
  userId: string;
  email: string;
  fullName: string;
  systemRole: string;
  workspaceRole: 'owner' | 'admin' | 'member';
  joinedAt: string;
  twoFactorEnabled: boolean;
}

export interface AdminStorageFile {
  bucketId: 'customer-imports' | 'customer-exports' | 'generated-reports' | 'user-uploads';
  path: string;
  name: string;
  sizeBytes: number;
  contentType?: string;
  updatedAt: string;
  storageBackend: 'firebase' | 'local-fallback';
}

export interface AdminOverviewResponse {
  success: boolean;
  isPlatformAdmin: boolean;
  workspace: {
    id: string;
    name: string;
    ownerId: string;
    createdAt?: string;
  };
  metrics: {
    totalCustomers: number;
    atRiskCount: number;
    savedCount: number;
    totalMrr: number;
    atRiskMrr: number;
    savedMrr: number;
    importCount: number;
    memberCount: number;
    storageFileCount: number;
  };
  subscription: {
    id?: string;
    workspace_id: string;
    tier: string;
    billing_cycle: string;
    status: string;
    payment_verification_status: string;
    razorpay_subscription_id?: string | null;
    trial_ends_at?: string | null;
    updated_at?: string;
  };
  members: AdminMemberRecord[];
  payments: any[];
  orders: any[];
  trialVerifications: any[];
  storage: {
    status: {
      provider: string;
      bucket: string;
      cloudConnected: boolean;
      lastCheckedAt: string | null;
    };
    backend: 'firebase' | 'local-fallback';
    files: AdminStorageFile[];
  };
  scheduler: {
    enabled: boolean;
    scanTime: string;
    timezone: string;
    ownerNotificationEmail?: string | null;
    lastRunAt?: string | null;
    nextRunAt?: string | null;
  };
  health: {
    database: { engine: 'postgresql' | 'sqlite'; target: string; connected: boolean };
    firebaseAdmin: { configured: boolean; status: 'connected' | 'awaiting_iam' };
    cloudStorage: { bucket: string; cloudConnected: boolean; status: 'connected' | 'local_fallback' };
    whatsapp: { configured: boolean; status: 'connected' | 'not_configured' };
    email: { configured: boolean; status: 'connected' | 'not_configured'; fromEmail: string | null };
    aiEngine: { configured: boolean; model: string };
  };
}

export interface PlatformAdminUser {
  id: string;
  fullName: string;
  companyName: string;
  email: string;
  role: 'Admin' | 'Analyst' | 'Viewer';
  workspaceId: string;
  selectedPlan: string;
  billingStatus: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformAdminOverviewResponse {
  success: boolean;
  summary: {
    totalWorkspaces: number;
    totalUsers: number;
    activeSubscriptions: number;
    trialingSubscriptions: number;
    totalOrders: number;
    totalPayments: number;
    totalCapturedUsd: number;
  };
  workspaces: Array<{
    id: string;
    name: string;
    owner_id: string;
    created_at: string;
    updated_at: string;
  }>;
  users: PlatformAdminUser[];
  subscriptions: any[];
  orders: any[];
  payments: any[];
  trialVerifications: any[];
  webhookEvents: Array<{
    event_id: string;
    event_type: string;
    workspace_id?: string | null;
    idempotency_key: string;
    processed_at: string;
    status: string;
  }>;
}

export async function fetchAdminOverview(): Promise<AdminOverviewResponse> {
  const res = await apiFetch('/api/admin/overview', {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load admin overview');
}

export async function addAdminWorkspaceMember(
  email: string,
  role: 'admin' | 'member'
): Promise<{ success: boolean; member: AdminMemberRecord }> {
  const res = await apiFetch('/api/admin/members', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ email, role })
  });
  return parseJsonResponse(res, 'Failed to add workspace member');
}

export async function updateAdminMemberRole(
  userId: string,
  role: 'admin' | 'member'
): Promise<{ success: boolean; userId: string; role: 'admin' | 'member' }> {
  const res = await apiFetch(`/api/admin/members/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ role })
  });
  return parseJsonResponse(res, 'Failed to update workspace member role');
}

export async function removeAdminWorkspaceMember(
  userId: string
): Promise<{ success: boolean; userId: string }> {
  const res = await apiFetch(`/api/admin/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to remove workspace member');
}

export async function fetchWorkspaceStorageFiles(bucket?: AdminStorageFile['bucketId']): Promise<{
  success: boolean;
  storageBackend: 'firebase' | 'local-fallback';
  files: AdminStorageFile[];
}> {
  const qs = bucket ? `?bucket=${encodeURIComponent(bucket)}` : '';
  const res = await apiFetch(`/api/storage/files${qs}`, {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load workspace storage files');
}

export async function uploadWorkspaceStorageFile(payload: {
  bucket: AdminStorageFile['bucketId'];
  fileName: string;
  mimeType: string;
  contentBase64?: string;
  contentText?: string;
}): Promise<{
  success: boolean;
  storageBackend: string;
  bucket: string;
  path: string;
  sizeBytes: number;
}> {
  const res = await apiFetch('/api/storage/upload', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to upload file to workspace storage');
}

export async function getWorkspaceStorageSignedUrl(
  bucket: AdminStorageFile['bucketId'],
  filePath: string
): Promise<{ success: boolean; signedUrl: string; storageBackend: string; expiresInSeconds: number }> {
  const res = await apiFetch(
    `/api/storage/signed-url?bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(filePath)}`,
    { headers: getAuthHeaders() }
  );
  return parseJsonResponse(res, 'Failed to create signed download link');
}

export async function deleteAdminStorageFile(
  bucket: AdminStorageFile['bucketId'],
  filePath: string
): Promise<{ success: boolean; bucket: string; path: string }> {
  const res = await apiFetch('/api/admin/storage/file', {
    method: 'DELETE',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ bucket, path: filePath })
  });
  return parseJsonResponse(res, 'Failed to delete storage file');
}

export async function fetchPlatformAdminOverview(): Promise<PlatformAdminOverviewResponse> {
  const res = await apiFetch('/api/admin/platform/overview', {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to load platform directory');
}

export async function updatePlatformWorkspaceSubscription(
  workspaceId: string,
  payload: {
    tier: 'starter' | 'growth' | 'pro';
    billingCycle: 'monthly' | 'annual';
    status: 'active' | 'trialing' | 'pending' | 'cancelled' | 'halted' | 'past_due' | 'trial_expired';
  }
): Promise<{ success: boolean; subscription: any }> {
  const res = await apiFetch(`/api/admin/platform/workspaces/${encodeURIComponent(workspaceId)}/subscription`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return parseJsonResponse(res, 'Failed to update workspace subscription');
}

export async function updatePlatformUserRole(
  userId: string,
  role: 'Admin' | 'Analyst' | 'Viewer'
): Promise<{ success: boolean; user: PlatformAdminUser }> {
  const res = await apiFetch(`/api/admin/platform/users/${encodeURIComponent(userId)}/role`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ role })
  });
  return parseJsonResponse(res, 'Failed to update user role');
}

// Data Portability & GDPR Export (Area 2, 5, 9)
export async function exportCustomers(format: 'csv' | 'json' = 'json'): Promise<Blob> {
  const res = await apiFetch(`/api/export?format=${format}`, {
    headers: getAuthHeaders()
  });
  if (!res.ok) {
    throw new Error('Failed to export customer dataset');
  }
  return res.blob();
}

export async function submitContactForm(payload: {
  name: string;
  email: string;
  company?: string;
  message: string;
  consent: boolean;
}): Promise<{ success: boolean; ticketId?: string; emailDispatched?: boolean; message?: string; error?: string }> {
  const res = await apiFetch('/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(payload)
  });
  return await parseJsonResponse(res, 'Failed to submit support message');
}

export interface ServerSessionInfo {
  id: string;
  isCurrent: boolean;
  authProvider: 'session' | 'firebase';
  createdAt: string;
  expiresAt: string;
  workspaceId: string;
}

export async function fetchActiveSessions(): Promise<{
  success: boolean;
  sessions: ServerSessionInfo[];
  trackingCapabilities?: {
    deviceMetadataTracked: boolean;
    ipAddressTracked: boolean;
    geolocationTracked: boolean;
  };
}> {
  const res = await apiFetch('/api/auth/sessions', {
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to retrieve active sessions');
}

export async function revokeServerSession(sessionId: string): Promise<{
  success: boolean;
  loggedOutCurrent?: boolean;
  message: string;
}> {
  const res = await apiFetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return parseJsonResponse(res, 'Failed to revoke session');
}

export async function revokeOtherServerSessions(): Promise<{
  success: boolean;
  revokedCount: number;
  message: string;
}> {
  const res = await apiFetch('/api/auth/sessions/revoke-others', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' })
  });
  return parseJsonResponse(res, 'Failed to revoke other sessions');
}

export const apiService = {
  fetchHealth,
  fetchCustomers,
  fetchCustomerById,
  updateCustomerStatus,

  async predictChurn(customerId: string): Promise<Customer> {
    const res = await predictCustomerChurn(customerId);
    if (res.analysis?.customer) {
      return res.analysis.customer;
    }
    return fetchCustomerById(customerId);
  },

  async recommendRetention(customerId: string): Promise<Customer> {
    const res = await recommendCustomerRetention(customerId);
    return fetchCustomerById(customerId);
  },

  async markCustomerSaved(customerId: string, notes?: string): Promise<Customer> {
    const updated = await updateCustomerStatus(customerId, {
      status: 'saved',
      savedNotes: notes || 'Retained via Churnveda intervention'
    });
    return updated;
  },

  async batchAnalyze(customerIds?: string[]) {
    return batchPredictChurn(customerIds);
  },

  async fetchIntegrations(): Promise<{ integrations: IntegrationStatus[] }> {
    try {
      const integrations = await fetchIntegrations();
      return { integrations: Array.isArray(integrations) ? integrations : DEFAULT_INTEGRATIONS };
    } catch {
      return { integrations: DEFAULT_INTEGRATIONS };
    }
  },

  async syncAllIntegrations(): Promise<{ integrations: IntegrationStatus[]; syncedCount?: number; errors?: string[] }> {
    return syncIntegration();
  },

  async syncIntegration(id: string): Promise<{ integration: IntegrationStatus; message?: string }> {
    const res = await syncIntegration(id);
    const found = res.integrations.find((item) => item.id === id) || res.integrations[0];
    return { integration: found, message: res.message };
  },

  async toggleIntegration(id: string, isConnected: boolean): Promise<{ integration: IntegrationStatus }> {
    const res = await toggleIntegration(id, isConnected);
    const found = res.integrations.find((item) => item.id === id) || res.integrations[0];
    return { integration: found };
  },

  startStripeConnect,
  disconnectStripeIntegration,
  connectWhatsAppIntegration,
  connectResendIntegration,
  connectIntercomIntegration,
  connectMixpanelIntegration,
  fetchPostHogProjects,
  connectPostHogIntegration,
  connectAmplitudeIntegration,
  fetchGa4Properties,
  connectGa4Integration,
  connectClarityIntegration,
  fetchUsageIntelligence,
  syncUsageIntelligence,
  disconnectWorkspaceIntegration,

  async importCustomers(customers: any[]) {
    return importCustomers(customers);
  },

  async fetchAlerts(): Promise<{ alerts: DailyAlert[] }> {
    try {
      const alerts = await fetchAlerts();
      return { alerts: Array.isArray(alerts) ? alerts : [] };
    } catch {
      return { alerts: [] };
    }
  },

  async sendTestAlert(email: string, slackWebhook?: string) {
    return testSlackAlert('#retention-alerts', slackWebhook, email);
  },

  fetchRoiMetrics,
  requestAccountDeletion,
  signupUser,
  cancelTrial,
  upgradePlan,
  upgradePlanEdition,
  addPaymentMethod,
  fetchPaymentMethods,
  deletePaymentMethod,
  setDefaultPaymentMethod,
  loginUser,
  fetchCurrentUser,
  logoutUser,
  forgotPassword,
  resetPassword,
  fetchExchangeRate,
  createTrialVerificationOrder,
  verifyTrialPayment,
  retryMandateAuthorization,
  activateSubscription,
  fetchSubscriptionDetails,
  getCashfreeStatus,
  createCashfreeOrder,
  verifyCashfreeOrder,
  fetchImportHistory,
  clearImportHistory,
  deleteCustomer,
  deleteCustomers,
  clearDemoData,
  loadDemoData,
  restoreDeletedCustomers,
  importCustomersCsv,
  importCustomersData,
  addCustomerManual,
  getAuthConfig,
  setPendingPlan,
  resolvePostLoginRedirect,
  fetchOutboundStatus,
  testOutboundConfig,
  fetchRetentionMessages,
  editRetentionMessageOnServer,
  regenerateRetentionMessageOnServer,
  rejectRetentionMessageOnServer,
  markRetentionMessageCopiedOnServer,
  approveRetentionMessageOnServer,
  revokeRetentionMessageApprovalOnServer,
  sendRetentionMessage,
  enqueueRetentionMessages,
  fetchQueueStatus,
  processQueueNow,
  fetchQueueItems,
  fetchSchedulerStatus,
  updateSchedulerSettings,
  triggerDailyCronScan,
  fetchRetentionBriefs,
  fetchWeeklyBrief,
  generateWeeklyBrief,
  fetchAdminAuditLogs,
  fetchAdminOverview,
  addAdminWorkspaceMember,
  updateAdminMemberRole,
  removeAdminWorkspaceMember,
  fetchWorkspaceStorageFiles,
  uploadWorkspaceStorageFile,
  getWorkspaceStorageSignedUrl,
  deleteAdminStorageFile,
  fetchPlatformAdminOverview,
  updatePlatformWorkspaceSubscription,
  updatePlatformUserRole,
  exportCustomers,
  exportAccountData,
  fetchBillingTransactions,
  submitContactForm,
  fetchEarlyAccessProfile,
  saveEarlyAccessProfile,
  fetchCustomerFeedback,
  createCustomerFeedback,
  updateCustomerFeedback,
  deleteCustomerFeedback,
  exportCustomerFeedbackCsv
};

export interface EarlyAccessProfile {
  id: string;
  workspace_id: string;
  cohort_label: string;
  team_name: string;
  primary_contact_name: string;
  primary_contact_email: string;
  onboarding_stage: 'invited' | 'onboarding' | 'data_connected' | 'first_insight' | 'active_collaboration' | 'graduated';
  retention_workflow_notes: string;
  primary_churn_pain: string;
  data_sources_used: string;
  success_definition: string;
  check_in_cadence: 'weekly' | 'biweekly' | 'async';
  next_check_in_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomerFeedbackItem {
  id: string;
  workspace_id: string;
  submitted_by_user_id: string;
  submitted_by_name: string;
  submitted_by_email: string;
  source: 'in_app' | 'linkedin_comment' | 'prospect_call' | 'onboarding_call' | 'email' | 'support';
  exact_statement: string;
  underlying_problem: string;
  current_limitation: string;
  expected_outcome: string;
  proposed_improvement: string;
  evidence_strength: 'strong' | 'moderate' | 'weak' | 'single_mention';
  is_validated_customer_request: boolean;
  product_area:
    | 'onboarding'
    | 'data_import'
    | 'integrations'
    | 'risk_scoring'
    | 'ai_employee'
    | 'messages'
    | 'reports'
    | 'billing'
    | 'settings'
    | 'mobile'
    | 'other';
  priority: 'P0' | 'P1' | 'P2';
  status:
    | 'captured'
    | 'validated'
    | 'prioritized'
    | 'planned'
    | 'in_progress'
    | 'testing'
    | 'released'
    | 'follow_up_sent'
    | 'resolved'
    | 'declined';
  decision_rationale: string;
  implementation_notes: string;
  release_status: 'unreleased' | 'beta' | 'released';
  released_at: string | null;
  customer_notified_at: string | null;
  follow_up_feedback: string;
  problem_solved: 'pending' | 'yes' | 'partial' | 'no';
  created_at: string;
  updated_at: string;
}

export async function fetchEarlyAccessProfile(): Promise<{ success: boolean; profile?: EarlyAccessProfile; error?: string }> {
  const res = await apiFetch('/api/early-access/profile', { headers: getAuthHeaders() });
  return res.json();
}

export async function saveEarlyAccessProfile(
  payload: Partial<EarlyAccessProfile>
): Promise<{ success: boolean; profile?: EarlyAccessProfile; error?: string }> {
  const res = await apiFetch('/api/early-access/profile', {
    method: 'PUT',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function fetchCustomerFeedback(filters?: {
  status?: string;
  priority?: string;
  product_area?: string;
  source?: string;
  validated?: string;
}): Promise<{ success: boolean; items: CustomerFeedbackItem[]; total: number; error?: string }> {
  const qs = new URLSearchParams();
  if (filters?.status) qs.set('status', filters.status);
  if (filters?.priority) qs.set('priority', filters.priority);
  if (filters?.product_area) qs.set('product_area', filters.product_area);
  if (filters?.source) qs.set('source', filters.source);
  if (filters?.validated) qs.set('validated', filters.validated);
  const query = qs.toString();
  const res = await apiFetch(`/api/feedback${query ? `?${query}` : ''}`, { headers: getAuthHeaders() });
  return res.json();
}

export async function createCustomerFeedback(
  payload: Partial<CustomerFeedbackItem> & { exact_statement: string }
): Promise<{ success: boolean; item?: CustomerFeedbackItem; error?: string }> {
  const res = await apiFetch('/api/feedback', {
    method: 'POST',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function updateCustomerFeedback(
  id: string,
  payload: Partial<CustomerFeedbackItem> & { mark_customer_notified?: boolean }
): Promise<{ success: boolean; item?: CustomerFeedbackItem; error?: string }> {
  const res = await apiFetch(`/api/feedback/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function deleteCustomerFeedback(id: string): Promise<{ success: boolean; error?: string }> {
  const res = await apiFetch(`/api/feedback/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: getAuthHeaders()
  });
  return res.json();
}

export async function exportCustomerFeedbackCsv(): Promise<string> {
  const res = await apiFetch('/api/feedback/export', { headers: getAuthHeaders() });
  if (!res.ok) throw new Error('Failed to export feedback register.');
  return res.text();
}
