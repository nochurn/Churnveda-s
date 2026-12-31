import crypto from 'node:crypto';
import net from 'node:net';
import {
  db,
  type DbAnalyticsCustomerMetric,
  type DbAnalyticsFeatureUsage,
  type DbAnalyticsSiteInsight
} from './db.ts';
import { computeAnalyticsAwareRiskScore } from './analyticsScoring.ts';
import type {
  AnalyticsSiteInsight,
  Customer,
  CustomerEngagementMetric,
  CustomerUsageIntelligenceResponse,
  FeatureAdoptionStatus,
  FeatureAdoptionSummaryItem,
  FeatureUsageRow,
  Ga4PropertyOption,
  IntegrationStatus,
  PostHogProjectOption
} from '../src/types.ts';

export class AnalyticsApiError extends Error {
  status: number;
  code: 'AUTH_EXPIRED' | 'RATE_LIMITED' | 'INVALID_CONFIG' | 'UPSTREAM_ERROR';
  constructor(
    message: string,
    status: number,
    code: 'AUTH_EXPIRED' | 'RATE_LIMITED' | 'INVALID_CONFIG' | 'UPSTREAM_ERROR'
  ) {
    super(message);
    this.name = 'AnalyticsApiError';
    this.status = status;
    this.code = code;
  }
}

export interface NormalizedAnalyticsEvent {
  eventName: string;
  timestamp: string;
  userId: string;
  email?: string;
  customerIdProp?: string;
  companyDomain?: string;
  accountName?: string;
}

export interface Ga4ServiceAccountCredentials {
  type: 'service_account';
  project_id?: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  token_uri?: string;
}

export type Ga4AuthConfig =
  | { mode: 'service_account'; serviceAccount: Ga4ServiceAccountCredentials }
  | { mode: 'oauth_token'; accessToken: string };

const FREEMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'live.com',
  'me.com',
  'msn.com',
  'zoho.com',
  'yandex.com'
]);

const DEFAULT_IGNORED_EVENTS = new Set([
  '$feature_flag_called',
  '$identify',
  '$set',
  '$groupidentify',
  '$autocapture',
  '$pageleave',
  'mp_page_view'
]);

// ---------------------------------------------------------------------------
// SSRF & URL Safety
// ---------------------------------------------------------------------------

function isPrivateOrDisallowedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80')) return true;
    if (normalized.startsWith('::ffff:')) {
      return isPrivateOrDisallowedIp(normalized.slice('::ffff:'.length));
    }
    return false;
  }
  return false;
}

export function validatePostHogHost(rawHost: string): string {
  const trimmed = String(rawHost || '').trim();
  const lowered = trimmed.toLowerCase();
  if (!trimmed || lowered === 'us' || lowered === 'us_cloud' || lowered === 'app.posthog.com' || lowered === 'https://app.posthog.com') {
    return 'https://us.posthog.com';
  }
  if (lowered === 'eu' || lowered === 'eu_cloud' || lowered === 'eu.posthog.com') {
    return 'https://eu.posthog.com';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    throw new AnalyticsApiError('Invalid PostHog host URL.', 400, 'INVALID_CONFIG');
  }

  if (parsed.protocol !== 'https:') {
    throw new AnalyticsApiError('PostHog host must use HTTPS.', 400, 'INVALID_CONFIG');
  }
  if (parsed.username || parsed.password) {
    throw new AnalyticsApiError('PostHog host URL must not include credentials.', 400, 'INVALID_CONFIG');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost') ||
    isPrivateOrDisallowedIp(hostname)
  ) {
    throw new AnalyticsApiError('Disallowed PostHog host address.', 400, 'INVALID_CONFIG');
  }

  if (hostname === 'app.posthog.com') {
    return 'https://us.posthog.com';
  }
  return `${parsed.protocol}//${parsed.host}`;
}

export function getMixpanelEndpoints(region?: string): { queryBase: string; exportBase: string; region: 'us' | 'eu' } {
  const isEu = String(region || '').trim().toLowerCase() === 'eu';
  return isEu
    ? { queryBase: 'https://eu.mixpanel.com', exportBase: 'https://data-eu.mixpanel.com', region: 'eu' }
    : { queryBase: 'https://mixpanel.com', exportBase: 'https://data.mixpanel.com', region: 'us' };
}

export function getAmplitudeBaseUrl(region?: string): { baseUrl: string; region: 'us' | 'eu' } {
  const isEu = String(region || '').trim().toLowerCase() === 'eu';
  return isEu
    ? { baseUrl: 'https://analytics.eu.amplitude.com', region: 'eu' }
    : { baseUrl: 'https://amplitude.com', region: 'us' };
}

// ---------------------------------------------------------------------------
// Resilient HTTP Fetcher (Pagination, Rate-Limit Retry, Token Expiration)
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  fetchFn: typeof fetch = fetch,
  maxRetries = 2
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const response = await fetchFn(url, {
      ...init,
      signal: init.signal || AbortSignal.timeout(15000)
    });

    if (response.status === 401 || response.status === 403) {
      const text = await response.text().catch(() => '');
      let detail = text;
      try {
        const parsed = JSON.parse(text);
        detail = parsed?.detail || parsed?.error?.message || parsed?.error_description || parsed?.error || text;
      } catch {}
      throw new AnalyticsApiError(
        `Authentication token expired or insufficient permissions (${response.status})${detail ? `: ${String(detail).slice(0, 180)}` : ''}`,
        response.status,
        'AUTH_EXPIRED'
      );
    }

    if ((response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxRetries) {
      const retryAfterRaw = response.headers.get('retry-after');
      const retrySeconds = retryAfterRaw ? Number(retryAfterRaw) : NaN;
      const delayMs = Number.isFinite(retrySeconds) && retrySeconds >= 0
        ? Math.min(5000, Math.max(200, retrySeconds * 1000))
        : 350 * (attempt + 1);
      attempt += 1;
      await sleep(delayMs);
      continue;
    }

    if (response.status === 429) {
      throw new AnalyticsApiError('Provider API rate limit exceeded (429). Please retry sync shortly.', 429, 'RATE_LIMITED');
    }

    return response;
  }
}

// ---------------------------------------------------------------------------
// Identity Mapping & Feature Name Normalization
// ---------------------------------------------------------------------------

export function formatFeatureLabel(rawEventKey: string): string {
  const cleaned = String(rawEventKey || '').trim();
  if (!cleaned) return 'Unnamed Event';
  if (cleaned === '$pageview') return 'Page View';
  const stripped = cleaned.replace(/^\$/, '').replace(/[_-]+/g, ' ').trim();
  if (!stripped) return cleaned;
  return stripped.replace(/\b\w/g, (m) => m.toUpperCase());
}

export interface CustomerIdentityLookup {
  byEmail: Map<string, Customer>;
  byId: Map<string, Customer>;
  byDomain: Map<string, Customer>;
  byName: Map<string, Customer>;
}

export function buildCustomerIdentityLookup(customers: Customer[]): CustomerIdentityLookup {
  const byEmail = new Map<string, Customer>();
  const byId = new Map<string, Customer>();
  const byDomain = new Map<string, Customer>();
  const domainCustomerIds = new Map<string, Set<string>>();
  const byName = new Map<string, Customer>();

  const registerDomain = (dom: string, customerId: string) => {
    if (!dom || FREEMAIL_DOMAINS.has(dom) || dom.endsWith('.local')) return;
    let set = domainCustomerIds.get(dom);
    if (!set) {
      set = new Set<string>();
      domainCustomerIds.set(dom, set);
    }
    set.add(customerId);
  };

  for (const c of customers) {
    const email = String(c.email || '').trim().toLowerCase();
    if (email && email.includes('@')) {
      byEmail.set(email, c);
      const emailDomain = email.split('@')[1];
      registerDomain(emailDomain, c.id);
    }

    for (const idCandidate of [c.id, c.customerId, c.customer_id]) {
      const key = String(idCandidate || '').trim().toLowerCase();
      if (key) byId.set(key, c);
    }

    const dom = String(c.companyDomain || '').trim().toLowerCase();
    registerDomain(dom, c.id);

    const nameKey = String(c.name || '').trim().toLowerCase();
    if (nameKey) byName.set(nameKey, c);
  }

  for (const c of customers) {
    const emailDom = c.email && c.email.includes('@') ? c.email.split('@')[1].trim().toLowerCase() : '';
    const dom = String(c.companyDomain || emailDom || '').trim().toLowerCase();
    // Only map by corporate domain if unique to a single account in the workspace
    if (dom && !FREEMAIL_DOMAINS.has(dom) && (domainCustomerIds.get(dom)?.size || 0) === 1) {
      byDomain.set(dom, c);
    }
  }

  return { byEmail, byId, byDomain, byName };
}

export function mapEventIdentityToCustomer(
  event: Pick<NormalizedAnalyticsEvent, 'userId' | 'email' | 'customerIdProp' | 'companyDomain' | 'accountName'>,
  lookup: CustomerIdentityLookup
): {
  customerId: string | null;
  customerName: string;
  externalIdentity: string;
  matchMethod: 'email' | 'customer_id' | 'domain' | 'unmatched';
} {
  const userIdClean = String(event.userId || '').trim();
  const emailCandidates = [event.email, userIdClean.includes('@') ? userIdClean : '']
    .map((e) => String(e || '').trim().toLowerCase())
    .filter((e) => e.includes('@'));

  for (const email of emailCandidates) {
    const matched = lookup.byEmail.get(email);
    if (matched) {
      return {
        customerId: matched.id,
        customerName: matched.name,
        externalIdentity: email,
        matchMethod: 'email'
      };
    }
  }

  const idCandidates = [event.customerIdProp, userIdClean]
    .map((v) => String(v || '').trim().toLowerCase())
    .filter(Boolean);

  for (const idKey of idCandidates) {
    const matched = lookup.byId.get(idKey);
    if (matched) {
      return {
        customerId: matched.id,
        customerName: matched.name,
        externalIdentity: userIdClean || idKey,
        matchMethod: 'customer_id'
      };
    }
  }

  const domainFromEmail = emailCandidates[0]?.split('@')[1] || '';
  const domCandidate = String(event.companyDomain || domainFromEmail || '').trim().toLowerCase();
  if (domCandidate && !FREEMAIL_DOMAINS.has(domCandidate)) {
    const matched = lookup.byDomain.get(domCandidate);
    if (matched) {
      return {
        customerId: matched.id,
        customerName: matched.name,
        externalIdentity: emailCandidates[0] || domCandidate,
        matchMethod: 'domain'
      };
    }
  }

  const fallbackIdentity = emailCandidates[0] || userIdClean || event.accountName || 'anonymous';
  const unmatchedLabel =
    event.accountName?.trim() ||
    (emailCandidates[0] ? emailCandidates[0] : `Unmatched (${fallbackIdentity.slice(0, 28)})`);

  return {
    customerId: null,
    customerName: unmatchedLabel,
    externalIdentity: fallbackIdentity,
    matchMethod: 'unmatched'
  };
}

// ---------------------------------------------------------------------------
// Core Event Aggregation Engine
// ---------------------------------------------------------------------------

export function computeAdoptionStatus(current: number, previous: number): FeatureAdoptionStatus {
  if (previous >= 2 && current === 0) return 'Abandoned';
  if (previous >= 3 && current < previous) {
    const pct = ((current - previous) / previous) * 100;
    if (pct <= -30) return 'Declining';
  }
  if (previous >= 1 && current > previous) {
    const pct = ((current - previous) / previous) * 100;
    if (pct >= 20) return 'Expanding';
  }
  if (previous === 0 && current >= 5) return 'Expanding';
  if (current > 0) return 'Adopted';
  return 'Unused';
}

export function computePercentChange(current: number, previous: number): number | null {
  if (previous <= 0) {
    return current > 0 ? 100 : null;
  }
  return Math.round(((current - previous) / previous) * 100);
}

export function aggregateUsageEvents(params: {
  workspaceId: string;
  providerId: string;
  periodDays: number;
  syncedAt: string;
  events: NormalizedAnalyticsEvent[];
  customers: Customer[];
  nowMs?: number;
}): {
  customerMetrics: DbAnalyticsCustomerMetric[];
  featureRows: DbAnalyticsFeatureUsage[];
} {
  const { workspaceId, providerId, periodDays, syncedAt, events, customers } = params;
  const nowMs = params.nowMs ?? Date.now();
  const currentStartMs = nowMs - periodDays * 86400000;
  const previousStartMs = nowMs - periodDays * 2 * 86400000;
  const weekStartMs = nowMs - 7 * 86400000;
  const prevWeekStartMs = nowMs - 14 * 86400000;
  const monthStartMs = nowMs - 30 * 86400000;

  const lookup = buildCustomerIdentityLookup(customers);

  interface CustomerAccumulator {
    customerId: string | null;
    customerName: string;
    externalIdentity: string;
    matchMethod: 'email' | 'customer_id' | 'domain' | 'unmatched';
    eventsCurrent: number;
    eventsPrevious: number;
    wauCurrentUsers: Set<string>;
    wauPreviousUsers: Set<string>;
    lastActiveMs: number | null;
    features: Map<
      string,
      {
        featureName: string;
        eventKey: string;
        current: number;
        previous: number;
        weekly: number;
        monthly: number;
        usersCurrent: Set<string>;
        usersPrevious: Set<string>;
        lastUsedMs: number | null;
      }
    >;
  }

  const customerMap = new Map<string, CustomerAccumulator>();

  for (const ev of events) {
    const eventKey = String(ev.eventName || '').trim();
    if (!eventKey || DEFAULT_IGNORED_EVENTS.has(eventKey)) continue;

    const tsMs = new Date(ev.timestamp).getTime();
    if (!Number.isFinite(tsMs) || tsMs > nowMs + 3600_000) continue;

    const mapped = mapEventIdentityToCustomer(ev, lookup);
    const groupKey = mapped.customerId
      ? `cust:${mapped.customerId}`
      : `ext:${mapped.externalIdentity.toLowerCase()}`;

    let acc = customerMap.get(groupKey);
    if (!acc) {
      acc = {
        customerId: mapped.customerId,
        customerName: mapped.customerName,
        externalIdentity: mapped.externalIdentity,
        matchMethod: mapped.matchMethod,
        eventsCurrent: 0,
        eventsPrevious: 0,
        wauCurrentUsers: new Set<string>(),
        wauPreviousUsers: new Set<string>(),
        lastActiveMs: null,
        features: new Map()
      };
      customerMap.set(groupKey, acc);
    }

    const userToken = String(ev.email || ev.userId || mapped.externalIdentity || 'anon').trim().toLowerCase();

    if (acc.lastActiveMs === null || tsMs > acc.lastActiveMs) {
      acc.lastActiveMs = tsMs;
    }

    if (tsMs >= currentStartMs) {
      acc.eventsCurrent += 1;
    } else if (tsMs >= previousStartMs) {
      acc.eventsPrevious += 1;
    }

    if (tsMs >= weekStartMs) {
      acc.wauCurrentUsers.add(userToken);
    } else if (tsMs >= prevWeekStartMs) {
      acc.wauPreviousUsers.add(userToken);
    }

    let feat = acc.features.get(eventKey);
    if (!feat) {
      feat = {
        featureName: formatFeatureLabel(eventKey),
        eventKey,
        current: 0,
        previous: 0,
        weekly: 0,
        monthly: 0,
        usersCurrent: new Set<string>(),
        usersPrevious: new Set<string>(),
        lastUsedMs: null
      };
      acc.features.set(eventKey, feat);
    }

    if (feat.lastUsedMs === null || tsMs > feat.lastUsedMs) {
      feat.lastUsedMs = tsMs;
    }

    if (tsMs >= currentStartMs) {
      feat.current += 1;
      feat.usersCurrent.add(userToken);
    } else if (tsMs >= previousStartMs) {
      feat.previous += 1;
      feat.usersPrevious.add(userToken);
    }

    if (tsMs >= weekStartMs) feat.weekly += 1;
    if (tsMs >= monthStartMs) feat.monthly += 1;
  }

  const customerMetrics: DbAnalyticsCustomerMetric[] = [];
  const featureRows: DbAnalyticsFeatureUsage[] = [];

  for (const [groupKey, acc] of customerMap.entries()) {
    const decliningFeatures: string[] = [];
    const missedWorkflows: string[] = [];
    let activeFeaturesCurr = 0;
    let activeFeaturesPrev = 0;

    for (const feat of acc.features.values()) {
      if (feat.current > 0) activeFeaturesCurr += 1;
      if (feat.previous > 0) activeFeaturesPrev += 1;

      const changePct = computePercentChange(feat.current, feat.previous);
      const adoptionStatus = computeAdoptionStatus(feat.current, feat.previous);

      if (feat.previous >= 2 && feat.current === 0) {
        missedWorkflows.push(feat.featureName);
      } else if (feat.previous >= 3 && changePct !== null && changePct <= -40) {
        decliningFeatures.push(feat.featureName);
      }

      const rowIdSeed = `${workspaceId}:${providerId}:${groupKey}:${feat.eventKey}`;
      featureRows.push({
        id: crypto.createHash('sha1').update(rowIdSeed).digest('hex').slice(0, 28),
        workspace_id: workspaceId,
        provider_id: providerId,
        customer_id: acc.customerId,
        customer_name: acc.customerName,
        feature_name: feat.featureName,
        event_key: feat.eventKey,
        current_period_usage: feat.current,
        previous_period_usage: feat.previous,
        usage_change_percent: changePct,
        unique_users_current: feat.usersCurrent.size,
        unique_users_previous: feat.usersPrevious.size,
        weekly_usage: feat.weekly,
        monthly_usage: feat.monthly,
        last_used_at: feat.lastUsedMs ? new Date(feat.lastUsedMs).toISOString() : null,
        adoption_status: adoptionStatus,
        period_days: periodDays,
        synced_at: syncedAt
      });
    }

    const metricIdSeed = `${workspaceId}:${providerId}:${groupKey}`;
    customerMetrics.push({
      id: crypto.createHash('sha1').update(metricIdSeed).digest('hex').slice(0, 28),
      workspace_id: workspaceId,
      provider_id: providerId,
      customer_id: acc.customerId,
      customer_name: acc.customerName,
      external_identity: acc.externalIdentity,
      identity_match_method: acc.matchMethod,
      period_days: periodDays,
      events_current: acc.eventsCurrent,
      events_previous: acc.eventsPrevious,
      usage_change_percent: computePercentChange(acc.eventsCurrent, acc.eventsPrevious),
      wau_current: acc.wauCurrentUsers.size,
      wau_previous: acc.wauPreviousUsers.size,
      active_features_count: activeFeaturesCurr,
      previous_active_features_count: activeFeaturesPrev,
      last_active_at: acc.lastActiveMs ? new Date(acc.lastActiveMs).toISOString() : null,
      declining_features_json: decliningFeatures.slice(0, 6),
      missed_workflows_json: missedWorkflows.slice(0, 6),
      synced_at: syncedAt
    });
  }

  return { customerMetrics, featureRows };
}

// ---------------------------------------------------------------------------
// 1. POSTHOG CONNECTOR (First Priority)
// ---------------------------------------------------------------------------

export async function listPostHogProjects(
  rawHost: string,
  personalApiKey: string,
  fetchFn: typeof fetch = fetch
): Promise<{ host: string; projects: PostHogProjectOption[] }> {
  const host = validatePostHogHost(rawHost);
  const apiKey = String(personalApiKey || '').trim();
  if (apiKey.length < 10) {
    throw new AnalyticsApiError('PostHog Personal API Key is required.', 400, 'INVALID_CONFIG');
  }

  const projects: PostHogProjectOption[] = [];
  let nextUrl: string | null = `${host}/api/projects/?limit=100`;
  let pages = 0;

  while (nextUrl && pages < 5) {
    pages += 1;
    const res = await fetchWithRetry(
      nextUrl,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json'
        }
      },
      fetchFn
    );
    const data = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      throw new AnalyticsApiError(
        data?.detail || `PostHog projects request failed (${res.status}).`,
        res.status,
        'UPSTREAM_ERROR'
      );
    }

    const items: any[] = Array.isArray(data?.results) ? data.results : Array.isArray(data) ? data : [];
    for (const p of items) {
      if (p?.id === undefined || p?.id === null) continue;
      projects.push({
        id: String(p.id),
        name: String(p.name || `Project ${p.id}`),
        organizationName: p.organization_name || p.organization || undefined
      });
    }

    const rawNext = typeof data?.next === 'string' && data.next.trim() ? data.next.trim() : null;
    if (rawNext) {
      const nextParsed = rawNext.startsWith('http') ? new URL(rawNext) : new URL(rawNext, host);
      if (nextParsed.origin === host) {
        nextUrl = nextParsed.toString();
      } else {
        nextUrl = null;
      }
    } else {
      nextUrl = null;
    }
  }

  return { host, projects };
}

export async function verifyPostHogCredentials(
  rawHost: string,
  personalApiKey: string,
  projectId?: string,
  fetchFn: typeof fetch = fetch
): Promise<{ host: string; accountLabel: string; projectId: string; projects: PostHogProjectOption[] }> {
  const { host, projects } = await listPostHogProjects(rawHost, personalApiKey, fetchFn);
  if (projects.length === 0) {
    throw new AnalyticsApiError('No PostHog projects found for this Personal API Key.', 404, 'INVALID_CONFIG');
  }
  const selected = projectId
    ? projects.find((p) => p.id === String(projectId).trim())
    : projects[0];
  if (!selected) {
    throw new AnalyticsApiError(`PostHog project "${projectId}" not accessible with this API key.`, 404, 'INVALID_CONFIG');
  }
  return {
    host,
    projectId: selected.id,
    accountLabel: `${selected.name} (${host.replace('https://', '')})`,
    projects
  };
}

export async function syncPostHogAnalytics(params: {
  workspaceId: string;
  host: string;
  apiKey: string;
  projectId: string;
  periodDays?: number;
  afterCursor?: string | null;
  existingCustomers: Customer[];
  fetchFn?: typeof fetch;
}): Promise<{
  syncedCount: number;
  updatedCustomers: Customer[];
  customerMetrics: DbAnalyticsCustomerMetric[];
  featureRows: DbAnalyticsFeatureUsage[];
  nextCursor: string | null;
}> {
  const fetchFn = params.fetchFn || fetch;
  const host = validatePostHogHost(params.host);
  const apiKey = String(params.apiKey || '').trim();
  const projectId = encodeURIComponent(String(params.projectId || '').trim());
  const periodDays = Math.min(90, Math.max(7, Number(params.periodDays || 30)));
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json'
  };

  // 1. Fetch persons to resolve distinct_id -> email / company properties
  const personByDistinctId = new Map<string, { email?: string; domain?: string; name?: string }>();
  let personsNext: string | null = `${host}/api/projects/${projectId}/persons/?limit=100`;
  let personPages = 0;

  while (personsNext && personPages < 5) {
    personPages += 1;
    const pRes = await fetchWithRetry(personsNext, { headers }, fetchFn);
    if (!pRes.ok) break;
    const pData = await pRes.json().catch(() => ({} as any));
    const list: any[] = Array.isArray(pData?.results) ? pData.results : [];
    for (const person of list) {
      const props = person?.properties || {};
      const email = String(props.$email || props.email || '').trim().toLowerCase() || undefined;
      const domain = String(props.company_domain || props.domain || '').trim().toLowerCase() || undefined;
      const name = String(props.company_name || props.name || '').trim() || undefined;
      const distinctIds: string[] = Array.isArray(person?.distinct_ids) ? person.distinct_ids : [];
      for (const did of distinctIds) {
        if (did) personByDistinctId.set(String(did), { email, domain, name });
      }
    }
    const rawNext = typeof pData?.next === 'string' && pData.next.trim() ? pData.next.trim() : null;
    if (rawNext) {
      const parsed = rawNext.startsWith('http') ? new URL(rawNext) : new URL(rawNext, host);
      personsNext = parsed.origin === host ? parsed.toString() : null;
    } else {
      personsNext = null;
    }
  }

  // 2. Fetch product events covering 2 * periodDays for current vs prior period baseline
  const lookbackStartIso = params.afterCursor
    ? new Date(params.afterCursor).toISOString()
    : new Date(Date.now() - periodDays * 2 * 86400000).toISOString();

  const normalizedEvents: NormalizedAnalyticsEvent[] = [];
  let usedHogql = false;

  try {
    const hogqlStart = lookbackStartIso.replace('T', ' ').slice(0, 19);
    const queryRes = await fetchWithRetry(
      `${host}/api/projects/${projectId}/query/`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: {
            kind: 'HogQLQuery',
            query: `SELECT event, distinct_id, timestamp, properties.$email, person.properties.email, properties.customer_id, properties.company_domain, properties.$host FROM events WHERE timestamp >= toDateTime('${hogqlStart}') ORDER BY timestamp DESC LIMIT 2500`
          }
        })
      },
      fetchFn
    );

    if (queryRes.ok) {
      const qData = await queryRes.json().catch(() => ({} as any));
      const rows: any[][] = Array.isArray(qData?.results) ? qData.results : [];
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 3) continue;
        const eventName = String(row[0] || '').trim();
        const distinctId = String(row[1] || '').trim();
        const timestamp = String(row[2] || '').trim();
        if (!eventName || !timestamp) continue;

        const personHint = personByDistinctId.get(distinctId);
        const email = String(row[3] || row[4] || personHint?.email || '').trim().toLowerCase() || undefined;
        const customerIdProp = row[5] ? String(row[5]).trim() : undefined;
        const companyDomain = row[6] ? String(row[6]).trim().toLowerCase() : personHint?.domain;

        normalizedEvents.push({
          eventName,
          timestamp,
          userId: distinctId || email || 'unknown',
          email,
          customerIdProp,
          companyDomain,
          accountName: personHint?.name
        });
      }
      usedHogql = true;
    }
  } catch (err) {
    if (err instanceof AnalyticsApiError && (err.code === 'AUTH_EXPIRED' || err.code === 'RATE_LIMITED')) {
      throw err;
    }
  }

  // Fallback to paginated /events REST endpoint if HogQL query endpoint isn't enabled
  if (!usedHogql) {
    let evNext: string | null = `${host}/api/projects/${projectId}/events/?after=${encodeURIComponent(lookbackStartIso)}&limit=100`;
    let evPages = 0;

    while (evNext && evPages < 25) {
      evPages += 1;
      const evRes = await fetchWithRetry(evNext, { headers }, fetchFn);
      if (!evRes.ok) {
        const errData = await evRes.json().catch(() => ({} as any));
        throw new AnalyticsApiError(
          errData?.detail || `PostHog events request failed (${evRes.status}).`,
          evRes.status,
          'UPSTREAM_ERROR'
        );
      }
      const evData = await evRes.json().catch(() => ({} as any));
      const results: any[] = Array.isArray(evData?.results) ? evData.results : [];
      for (const item of results) {
        const eventName = String(item?.event || '').trim();
        const distinctId = String(item?.distinct_id || '').trim();
        const timestamp = String(item?.timestamp || '').trim();
        if (!eventName || !timestamp) continue;
        const props = item?.properties || {};
        const personHint = personByDistinctId.get(distinctId);
        const email = String(props.$email || props.email || personHint?.email || '').trim().toLowerCase() || undefined;
        normalizedEvents.push({
          eventName,
          timestamp,
          userId: distinctId || email || 'unknown',
          email,
          customerIdProp: props.customer_id ? String(props.customer_id).trim() : undefined,
          companyDomain: props.company_domain ? String(props.company_domain).trim().toLowerCase() : personHint?.domain,
          accountName: personHint?.name
        });
      }
      const rawNext = typeof evData?.next === 'string' && evData.next.trim() ? evData.next.trim() : null;
      if (rawNext) {
        const parsed = rawNext.startsWith('http') ? new URL(rawNext) : new URL(rawNext, host);
        evNext = parsed.origin === host ? parsed.toString() : null;
      } else {
        evNext = null;
      }
    }
  }

  const syncedAt = new Date().toISOString();
  const { customerMetrics, featureRows } = aggregateUsageEvents({
    workspaceId: params.workspaceId,
    providerId: 'posthog',
    periodDays,
    syncedAt,
    events: normalizedEvents,
    customers: params.existingCustomers
  });

  await db.analytics.replaceProviderUsageData(params.workspaceId, 'posthog', customerMetrics, featureRows);
  const updatedCustomers = applyAnalyticsMetricsToCustomers(
    params.workspaceId,
    customerMetrics,
    params.existingCustomers
  );

  const latestEventTs = normalizedEvents.reduce<string | null>((latest, ev) => {
    if (!latest) return ev.timestamp;
    return ev.timestamp > latest ? ev.timestamp : latest;
  }, null);

  return {
    syncedCount: normalizedEvents.length,
    updatedCustomers,
    customerMetrics,
    featureRows,
    nextCursor: latestEventTs
  };
}

// ---------------------------------------------------------------------------
// 2. MIXPANEL CONNECTOR (US / EU + Engage + Export)
// ---------------------------------------------------------------------------

export async function verifyMixpanelAnalyticsCredentials(
  params: {
    projectId: string;
    region?: 'us' | 'eu';
    serviceAccountUser: string;
    serviceAccountSecret: string;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ accountLabel: string; region: 'us' | 'eu' }> {
  const pid = String(params.projectId || '').trim();
  const user = String(params.serviceAccountUser || '').trim();
  const sec = String(params.serviceAccountSecret || '').trim();
  if (!pid || !user || !sec) {
    throw new AnalyticsApiError(
      'Mixpanel Project ID, Service Account Username, and Service Account Secret are required.',
      400,
      'INVALID_CONFIG'
    );
  }
  const { queryBase, region } = getMixpanelEndpoints(params.region);
  const basic = Buffer.from(`${user}:${sec}`).toString('base64');

  const res = await fetchWithRetry(
    `${queryBase}/api/query/engage?project_id=${encodeURIComponent(pid)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({ limit: '1' }).toString()
    },
    fetchFn
  );
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || data?.error) {
    throw new AnalyticsApiError(
      data?.error || `Mixpanel authentication failed (${res.status}).`,
      res.status || 400,
      res.status === 401 || res.status === 403 ? 'AUTH_EXPIRED' : 'UPSTREAM_ERROR'
    );
  }

  return { accountLabel: `Project ${pid} (${region.toUpperCase()})`, region };
}

export async function syncMixpanelAnalytics(params: {
  workspaceId: string;
  projectId: string;
  region?: 'us' | 'eu';
  serviceAccountUser: string;
  serviceAccountSecret: string;
  periodDays?: number;
  existingCustomers: Customer[];
  fetchFn?: typeof fetch;
}): Promise<{
  syncedCount: number;
  updatedCustomers: Customer[];
  customerMetrics: DbAnalyticsCustomerMetric[];
  featureRows: DbAnalyticsFeatureUsage[];
}> {
  const fetchFn = params.fetchFn || fetch;
  const pid = String(params.projectId || '').trim();
  const periodDays = Math.min(90, Math.max(7, Number(params.periodDays || 30)));
  const { queryBase, exportBase } = getMixpanelEndpoints(params.region);
  const basic = Buffer.from(
    `${params.serviceAccountUser.trim()}:${params.serviceAccountSecret.trim()}`
  ).toString('base64');

  // 1. Engage profiles for distinct_id -> $email & $last_seen
  const distinctIdHints = new Map<string, { email?: string; name?: string; lastSeen?: string }>();
  let page = 0;
  let sessionId: string | undefined;

  while (page < 5) {
    const bodyParams = new URLSearchParams({ page: String(page) });
    if (sessionId) bodyParams.set('session_id', sessionId);
    const engageRes = await fetchWithRetry(
      `${queryBase}/api/query/engage?project_id=${encodeURIComponent(pid)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: bodyParams.toString()
      },
      fetchFn
    );
    const engageData = await engageRes.json().catch(() => ({} as any));
    if (!engageRes.ok || engageData?.error) {
      throw new AnalyticsApiError(
        engageData?.error || `Mixpanel engage query failed (${engageRes.status}).`,
        engageRes.status,
        'UPSTREAM_ERROR'
      );
    }
    const results: any[] = Array.isArray(engageData?.results) ? engageData.results : [];
    for (const r of results) {
      const props = r?.$properties || {};
      const email = String(props.$email || props.email || '').trim().toLowerCase() || undefined;
      const name = String(props.$name || props.name || '').trim() || undefined;
      const lastSeen = props.$last_seen ? String(props.$last_seen) : undefined;
      if (r?.$distinct_id) {
        distinctIdHints.set(String(r.$distinct_id), { email, name, lastSeen });
      }
    }
    sessionId = engageData?.session_id;
    const pageSize = Number(engageData?.page_size || results.length || 0);
    if (!sessionId || results.length === 0 || (pageSize > 0 && results.length < pageSize)) {
      break;
    }
    page += 1;
  }

  // 2. Raw event export covering 2 * periodDays (NDJSON)
  const fromDate = new Date(Date.now() - periodDays * 2 * 86400000).toISOString().split('T')[0];
  const toDate = new Date().toISOString().split('T')[0];
  const normalizedEvents: NormalizedAnalyticsEvent[] = [];

  try {
    const exportRes = await fetchWithRetry(
      `${exportBase}/api/2.0/export?project_id=${encodeURIComponent(pid)}&from_date=${fromDate}&to_date=${toDate}&limit=2500`,
      {
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'text/plain, application/json'
        }
      },
      fetchFn
    );
    if (exportRes.ok) {
      const text = await exportRes.text();
      const lines = text.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          const eventName = String(parsed?.event || '').trim();
          const props = parsed?.properties || {};
          const rawTime = Number(props.time);
          if (!eventName || !Number.isFinite(rawTime)) continue;
          const tsMs = rawTime > 1e12 ? rawTime : rawTime * 1000;
          const distinctId = String(props.distinct_id || '').trim();
          const hint = distinctIdHints.get(distinctId);
          normalizedEvents.push({
            eventName,
            timestamp: new Date(tsMs).toISOString(),
            userId: distinctId || hint?.email || 'unknown',
            email: String(props.$email || props.email || hint?.email || '').trim().toLowerCase() || undefined,
            customerIdProp: props.customer_id ? String(props.customer_id).trim() : undefined,
            companyDomain: props.company_domain ? String(props.company_domain).trim().toLowerCase() : undefined,
            accountName: hint?.name
          });
        } catch {
          // Skip malformed NDJSON lines safely
        }
      }
    }
  } catch (err) {
    if (err instanceof AnalyticsApiError && (err.code === 'AUTH_EXPIRED' || err.code === 'RATE_LIMITED')) {
      throw err;
    }
  }

  // Fallback: if export returned zero events but profiles exist with $last_seen, record profile activity
  if (normalizedEvents.length === 0 && distinctIdHints.size > 0) {
    for (const [did, hint] of distinctIdHints.entries()) {
      if (!hint.lastSeen) continue;
      const ms = new Date(hint.lastSeen).getTime();
      if (!Number.isFinite(ms)) continue;
      normalizedEvents.push({
        eventName: 'session_activity',
        timestamp: new Date(ms).toISOString(),
        userId: did,
        email: hint.email,
        accountName: hint.name
      });
    }
  }

  const syncedAt = new Date().toISOString();
  const { customerMetrics, featureRows } = aggregateUsageEvents({
    workspaceId: params.workspaceId,
    providerId: 'mixpanel',
    periodDays,
    syncedAt,
    events: normalizedEvents,
    customers: params.existingCustomers
  });

  await db.analytics.replaceProviderUsageData(params.workspaceId, 'mixpanel', customerMetrics, featureRows);
  const updatedCustomers = applyAnalyticsMetricsToCustomers(
    params.workspaceId,
    customerMetrics,
    params.existingCustomers
  );

  return {
    syncedCount: normalizedEvents.length || distinctIdHints.size,
    updatedCustomers,
    customerMetrics,
    featureRows
  };
}

// ---------------------------------------------------------------------------
// 3. AMPLITUDE CONNECTOR (API Key + Secret Key Basic Auth)
// ---------------------------------------------------------------------------

function formatAmplitudeDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export async function verifyAmplitudeCredentials(
  params: {
    apiKey: string;
    secretKey: string;
    region?: 'us' | 'eu';
  },
  fetchFn: typeof fetch = fetch
): Promise<{ accountLabel: string; region: 'us' | 'eu'; eventsFound: number }> {
  const apiKey = String(params.apiKey || '').trim();
  const secretKey = String(params.secretKey || '').trim();
  if (apiKey.length < 8 || secretKey.length < 8) {
    throw new AnalyticsApiError('Amplitude API Key and Secret Key are required.', 400, 'INVALID_CONFIG');
  }

  const { baseUrl, region } = getAmplitudeBaseUrl(params.region);
  const basic = Buffer.from(`${apiKey}:${secretKey}`).toString('base64');

  const res = await fetchWithRetry(
    `${baseUrl}/api/2/events/list`,
    {
      headers: {
        Authorization: `Basic ${basic}`,
        Accept: 'application/json'
      }
    },
    fetchFn
  );

  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new AnalyticsApiError(
      data?.error || `Amplitude verification failed (${res.status}).`,
      res.status,
      'UPSTREAM_ERROR'
    );
  }

  const list: any[] = Array.isArray(data?.data) ? data.data : [];
  return {
    accountLabel: `Amplitude (${region.toUpperCase()} • ${apiKey.slice(0, 6)}...)`,
    region,
    eventsFound: list.length
  };
}

export async function syncAmplitudeAnalytics(params: {
  workspaceId: string;
  apiKey: string;
  secretKey: string;
  region?: 'us' | 'eu';
  periodDays?: number;
  existingCustomers: Customer[];
  fetchFn?: typeof fetch;
}): Promise<{
  syncedCount: number;
  updatedCustomers: Customer[];
  customerMetrics: DbAnalyticsCustomerMetric[];
  featureRows: DbAnalyticsFeatureUsage[];
}> {
  const fetchFn = params.fetchFn || fetch;
  const periodDays = Math.min(90, Math.max(7, Number(params.periodDays || 30)));
  const { baseUrl } = getAmplitudeBaseUrl(params.region);
  const basic = Buffer.from(`${params.apiKey.trim()}:${params.secretKey.trim()}`).toString('base64');
  const headers = {
    Authorization: `Basic ${basic}`,
    Accept: 'application/json'
  };

  // 1. Fetch active event types
  const listRes = await fetchWithRetry(`${baseUrl}/api/2/events/list`, { headers }, fetchFn);
  const listData = await listRes.json().catch(() => ({} as any));
  if (!listRes.ok) {
    throw new AnalyticsApiError(listData?.error || `Amplitude events/list failed (${listRes.status}).`, listRes.status, 'UPSTREAM_ERROR');
  }
  const eventTypes: any[] = (Array.isArray(listData?.data) ? listData.data : [])
    .filter((ev) => ev?.value && !ev?.hidden && !ev?.deleted)
    .sort((a, b) => Number(b?.totals || 0) - Number(a?.totals || 0))
    .slice(0, 12);

  const now = new Date();
  const prevStart = new Date(now.getTime() - periodDays * 2 * 86400000);
  const startStr = formatAmplitudeDate(prevStart);
  const endStr = formatAmplitudeDate(now);
  const currentSplitStr = new Date(now.getTime() - periodDays * 86400000).toISOString().split('T')[0];
  const weekSplitStr = new Date(now.getTime() - 7 * 86400000).toISOString().split('T')[0];

  const syncedAt = new Date().toISOString();
  const normalizedEvents: NormalizedAnalyticsEvent[] = [];

  // 2. Fetch customer-level user activity when matched users exist in Amplitude (bounded to max 12 customers)
  const matchedAmpCustomers = params.existingCustomers
    .filter((c) => (c.workspaceId || 'ws-default') === params.workspaceId && c.email && !c.isDemo)
    .slice(0, 12);

  for (const cust of matchedAmpCustomers) {
    try {
      const searchRes = await fetchWithRetry(
        `${baseUrl}/api/2/usersearch?user=${encodeURIComponent(cust.email)}`,
        { headers },
        fetchFn
      );
      if (!searchRes.ok) continue;
      const searchData = await searchRes.json().catch(() => ({} as any));
      const ampId = searchData?.matches?.[0]?.amplitude_id;
      if (!ampId) continue;

      const actRes = await fetchWithRetry(
        `${baseUrl}/api/2/useractivity?user=${encodeURIComponent(String(ampId))}&limit=250`,
        { headers },
        fetchFn
      );
      if (!actRes.ok) continue;
      const actData = await actRes.json().catch(() => ({} as any));
      const userEvents: any[] = Array.isArray(actData?.events) ? actData.events : [];
      for (const ue of userEvents) {
        const eventName = String(ue?.event_type || '').trim();
        const tsRaw = ue?.event_time || ue?.server_upload_time || ue?.client_event_time;
        if (!eventName || !tsRaw) continue;
        const iso = new Date(String(tsRaw).includes('T') ? tsRaw : `${tsRaw}Z`).toISOString();
        normalizedEvents.push({
          eventName,
          timestamp: iso,
          userId: String(ue.user_id || cust.email),
          email: cust.email,
          customerIdProp: cust.id,
          companyDomain: cust.companyDomain,
          accountName: cust.name
        });
      }
    } catch (err) {
      if (err instanceof AnalyticsApiError && err.code === 'AUTH_EXPIRED') throw err;
    }
  }

  // 3. Query /api/2/events/segmentation for workspace-wide feature adoption stats
  const workspaceFeatureRows: DbAnalyticsFeatureUsage[] = [];
  for (const evType of eventTypes) {
    const eventKey = String(evType.value).trim();
    const eParam = JSON.stringify({ event_type: eventKey });

    const [totalsRes, uniquesRes] = await Promise.all([
      fetchWithRetry(
        `${baseUrl}/api/2/events/segmentation?e=${encodeURIComponent(eParam)}&start=${startStr}&end=${endStr}&m=totals`,
        { headers },
        fetchFn
      ),
      fetchWithRetry(
        `${baseUrl}/api/2/events/segmentation?e=${encodeURIComponent(eParam)}&start=${startStr}&end=${endStr}&m=uniques`,
        { headers },
        fetchFn
      )
    ]);

    const totalsJson = totalsRes.ok ? await totalsRes.json().catch(() => ({} as any)) : null;
    const uniquesJson = uniquesRes.ok ? await uniquesRes.json().catch(() => ({} as any)) : null;

    const xValues: string[] = Array.isArray(totalsJson?.data?.xValues) ? totalsJson.data.xValues : [];
    const tSeries: number[] = Array.isArray(totalsJson?.data?.series?.[0]) ? totalsJson.data.series[0] : [];
    const uSeries: number[] = Array.isArray(uniquesJson?.data?.series?.[0]) ? uniquesJson.data.series[0] : [];

    let currentSum = 0;
    let prevSum = 0;
    let weeklySum = 0;
    let uniqueCurrMax = 0;
    let uniquePrevMax = 0;
    let lastUsedDate: string | null = null;

    xValues.forEach((dayStr, idx) => {
      const count = Number(tSeries[idx] || 0);
      const uniq = Number(uSeries[idx] || 0);
      if (count > 0 && (!lastUsedDate || dayStr > lastUsedDate)) {
        lastUsedDate = dayStr;
      }
      if (dayStr >= currentSplitStr) {
        currentSum += count;
        if (uniq > uniqueCurrMax) uniqueCurrMax = uniq;
      } else {
        prevSum += count;
        if (uniq > uniquePrevMax) uniquePrevMax = uniq;
      }
      if (dayStr >= weekSplitStr) {
        weeklySum += count;
      }
    });

    if (currentSum === 0 && prevSum === 0) continue;

    workspaceFeatureRows.push({
      id: crypto.createHash('sha1').update(`${params.workspaceId}:amplitude:project:${eventKey}`).digest('hex').slice(0, 28),
      workspace_id: params.workspaceId,
      provider_id: 'amplitude',
      customer_id: null,
      customer_name: 'Amplitude Project Cohort',
      feature_name: formatFeatureLabel(eventKey),
      event_key: eventKey,
      current_period_usage: currentSum,
      previous_period_usage: prevSum,
      usage_change_percent: computePercentChange(currentSum, prevSum),
      unique_users_current: uniqueCurrMax,
      unique_users_previous: uniquePrevMax,
      weekly_usage: weeklySum,
      monthly_usage: currentSum,
      last_used_at: lastUsedDate ? `${lastUsedDate}T00:00:00.000Z` : null,
      adoption_status: computeAdoptionStatus(currentSum, prevSum),
      period_days: periodDays,
      synced_at: syncedAt
    });
  }

  const aggregated = aggregateUsageEvents({
    workspaceId: params.workspaceId,
    providerId: 'amplitude',
    periodDays,
    syncedAt,
    events: normalizedEvents,
    customers: params.existingCustomers
  });

  // Prefer matched customer-level rows where available, plus project-level segmentation rows for events without user-level hits
  const coveredKeys = new Set(aggregated.featureRows.map((r) => r.event_key));
  const combinedFeatureRows = [
    ...aggregated.featureRows,
    ...workspaceFeatureRows.filter((row) => !coveredKeys.has(row.event_key))
  ];

  await db.analytics.replaceProviderUsageData(
    params.workspaceId,
    'amplitude',
    aggregated.customerMetrics,
    combinedFeatureRows
  );

  const updatedCustomers = applyAnalyticsMetricsToCustomers(
    params.workspaceId,
    aggregated.customerMetrics,
    params.existingCustomers
  );

  const totalEventsObserved =
    normalizedEvents.length > 0
      ? normalizedEvents.length
      : combinedFeatureRows.reduce((s, r) => s + r.current_period_usage + r.previous_period_usage, 0);

  return {
    syncedCount: totalEventsObserved,
    updatedCustomers,
    customerMetrics: aggregated.customerMetrics,
    featureRows: combinedFeatureRows
  };
}

// ---------------------------------------------------------------------------
// 4. GOOGLE ANALYTICS 4 (GA4) CONNECTOR
// ---------------------------------------------------------------------------

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function parseAndValidateGa4ServiceAccount(rawJson: string): Ga4ServiceAccountCredentials {
  let parsed: any;
  try {
    parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  } catch {
    throw new AnalyticsApiError('Invalid JSON format for Google Service Account.', 400, 'INVALID_CONFIG');
  }
  if (
    !parsed ||
    parsed.type !== 'service_account' ||
    typeof parsed.client_email !== 'string' ||
    !parsed.client_email.includes('@') ||
    typeof parsed.private_key !== 'string' ||
    !parsed.private_key.includes('BEGIN PRIVATE KEY')
  ) {
    throw new AnalyticsApiError(
      'Service Account JSON must contain valid type="service_account", client_email, and PEM private_key.',
      400,
      'INVALID_CONFIG'
    );
  }
  return {
    type: 'service_account',
    project_id: parsed.project_id,
    private_key_id: parsed.private_key_id,
    private_key: parsed.private_key,
    client_email: parsed.client_email,
    token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token'
  };
}

export async function exchangeGoogleServiceAccountJwt(
  serviceAccount: Ga4ServiceAccountCredentials,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const tokenUri = serviceAccount.token_uri || 'https://oauth2.googleapis.com/token';

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/analytics.readonly',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600
    })
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(serviceAccount.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetchWithRetry(
    tokenUri,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      }).toString()
    },
    fetchFn
  );

  const data = await res.json().catch(() => ({} as any));
  if (!res.ok || !data?.access_token) {
    throw new AnalyticsApiError(
      data?.error_description || data?.error || `Google OAuth token exchange failed (${res.status}).`,
      res.status || 401,
      'AUTH_EXPIRED'
    );
  }
  return String(data.access_token);
}

async function resolveGa4AccessToken(authConfig: Ga4AuthConfig, fetchFn: typeof fetch): Promise<string> {
  if (authConfig.mode === 'service_account') {
    return exchangeGoogleServiceAccountJwt(authConfig.serviceAccount, fetchFn);
  }
  const token = String(authConfig.accessToken || '').trim();
  if (token.length < 15) {
    throw new AnalyticsApiError('Valid Google OAuth access token is required.', 400, 'INVALID_CONFIG');
  }
  return token;
}

export async function listGa4Properties(
  authConfig: Ga4AuthConfig,
  fetchFn: typeof fetch = fetch
): Promise<Ga4PropertyOption[]> {
  const token = await resolveGa4AccessToken(authConfig, fetchFn);
  const res = await fetchWithRetry(
    'https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=50',
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      }
    },
    fetchFn
  );
  const data = await res.json().catch(() => ({} as any));
  if (!res.ok) {
    throw new AnalyticsApiError(
      data?.error?.message || `GA4 accountSummaries API failed (${res.status}).`,
      res.status,
      'UPSTREAM_ERROR'
    );
  }

  const summaries: any[] = Array.isArray(data?.accountSummaries) ? data.accountSummaries : [];
  const options: Ga4PropertyOption[] = [];

  for (const acc of summaries) {
    const accountName = String(acc?.displayName || acc?.account || 'Google Analytics Account');
    const propList: any[] = Array.isArray(acc?.propertySummaries) ? acc.propertySummaries : [];
    for (const prop of propList) {
      const rawProp = String(prop?.property || '');
      const propertyId = rawProp.replace(/^properties\//, '');
      if (!propertyId) continue;
      options.push({
        propertyId,
        displayName: String(prop?.displayName || `Property ${propertyId}`),
        accountName
      });
    }
  }
  return options;
}

export async function verifyGa4Credentials(
  authConfig: Ga4AuthConfig,
  propertyId?: string,
  fetchFn: typeof fetch = fetch
): Promise<{ propertyId: string; accountLabel: string; properties: Ga4PropertyOption[] }> {
  const properties = await listGa4Properties(authConfig, fetchFn);
  const cleanPropId = propertyId ? String(propertyId).trim().replace(/^properties\//, '') : '';

  if (cleanPropId) {
    const match = properties.find((p) => p.propertyId === cleanPropId);
    return {
      propertyId: cleanPropId,
      accountLabel: match ? `${match.displayName} (${cleanPropId})` : `GA4 Property ${cleanPropId}`,
      properties
    };
  }

  if (properties.length === 0) {
    throw new AnalyticsApiError(
      'No accessible GA4 properties found. Grant Viewer access to the Service Account email in Google Analytics Admin.',
      404,
      'INVALID_CONFIG'
    );
  }

  return {
    propertyId: properties[0].propertyId,
    accountLabel: `${properties[0].displayName} (${properties[0].propertyId})`,
    properties
  };
}

export async function syncGa4SiteInsights(params: {
  workspaceId: string;
  propertyId: string;
  periodDays?: number;
  authConfig: Ga4AuthConfig;
  fetchFn?: typeof fetch;
}): Promise<AnalyticsSiteInsight> {
  const fetchFn = params.fetchFn || fetch;
  const cleanId = String(params.propertyId || '').trim().replace(/^properties\//, '');
  if (!/^\d+$/.test(cleanId)) {
    throw new AnalyticsApiError('GA4 Property ID must be numeric (e.g. 381920415).', 400, 'INVALID_CONFIG');
  }
  const periodDays = Math.min(90, Math.max(7, Number(params.periodDays || 30)));
  const token = await resolveGa4AccessToken(params.authConfig, fetchFn);
  const endpoint = `https://analyticsdata.googleapis.com/v1beta/properties/${cleanId}:runReport`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };
  const dateRanges = [{ startDate: `${periodDays}daysAgo`, endDate: 'today' }];

  const [overviewRes, pagesRes, eventsRes, devicesRes] = await Promise.all([
    fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dateRanges,
          metrics: [
            { name: 'sessions' },
            { name: 'activeUsers' },
            { name: 'screenPageViews' },
            { name: 'engagedSessions' },
            { name: 'engagementRate' },
            { name: 'averageSessionDuration' },
            { name: 'bounceRate' },
            { name: 'conversions' }
          ]
        })
      },
      fetchFn
    ),
    fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dateRanges,
          dimensions: [{ name: 'pagePath' }],
          metrics: [{ name: 'screenPageViews' }, { name: 'sessions' }, { name: 'engagementRate' }],
          limit: 8
        })
      },
      fetchFn
    ),
    fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dateRanges,
          dimensions: [{ name: 'eventName' }],
          metrics: [{ name: 'eventCount' }],
          limit: 8
        })
      },
      fetchFn
    ),
    fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dateRanges,
          dimensions: [{ name: 'deviceCategory' }],
          metrics: [{ name: 'sessions' }],
          limit: 5
        })
      },
      fetchFn
    )
  ]);

  const overviewJson = await overviewRes.json().catch(() => ({} as any));
  if (!overviewRes.ok) {
    throw new AnalyticsApiError(
      overviewJson?.error?.message || `GA4 Data API failed (${overviewRes.status}).`,
      overviewRes.status,
      'UPSTREAM_ERROR'
    );
  }
  const pagesJson = pagesRes.ok ? await pagesRes.json().catch(() => ({} as any)) : {};
  const eventsJson = eventsRes.ok ? await eventsRes.json().catch(() => ({} as any)) : {};
  const devicesJson = devicesRes.ok ? await devicesRes.json().catch(() => ({} as any)) : {};

  const mVals: any[] = overviewJson?.rows?.[0]?.metricValues || [];
  const valNum = (idx: number) => Number(mVals[idx]?.value || 0);

  const sessions = Math.round(valNum(0));
  const activeUsers = Math.round(valNum(1));
  const pageViews = Math.round(valNum(2));
  const engagedSessions = Math.round(valNum(3));
  const engagementRatePercent = Math.round(valNum(4) * 1000) / 10;
  const avgSessionDurationSec = Math.round(valNum(5));
  const bounceRatePercent = Math.round(valNum(6) * 1000) / 10;
  const conversions = Math.round(valNum(7));

  const topPages = (Array.isArray(pagesJson?.rows) ? pagesJson.rows : []).map((r: any) => ({
    path: String(r?.dimensionValues?.[0]?.value || '/'),
    views: Math.round(Number(r?.metricValues?.[0]?.value || 0)),
    sessions: Math.round(Number(r?.metricValues?.[1]?.value || 0)),
    engagementRatePercent: Math.round(Number(r?.metricValues?.[2]?.value || 0) * 1000) / 10
  }));

  const topEvents = (Array.isArray(eventsJson?.rows) ? eventsJson.rows : []).map((r: any) => ({
    name: String(r?.dimensionValues?.[0]?.value || 'event'),
    count: Math.round(Number(r?.metricValues?.[0]?.value || 0))
  }));

  const rawDevices = (Array.isArray(devicesJson?.rows) ? devicesJson.rows : []).map((r: any) => ({
    device: String(r?.dimensionValues?.[0]?.value || 'unknown'),
    sessions: Math.round(Number(r?.metricValues?.[0]?.value || 0))
  }));
  const devTotal = rawDevices.reduce((s: number, d: any) => s + d.sessions, 0) || 1;
  const devices = rawDevices.map((d: any) => ({
    ...d,
    sharePercent: Math.round((d.sessions / devTotal) * 100)
  }));

  const syncedAt = new Date().toISOString();
  const record: DbAnalyticsSiteInsight = {
    id: crypto.createHash('sha1').update(`${params.workspaceId}:ga4`).digest('hex').slice(0, 28),
    workspace_id: params.workspaceId,
    provider_id: 'ga4',
    property_or_project_id: cleanId,
    period_days: periodDays,
    summary_json: {
      sessions,
      activeUsers,
      pageViews,
      engagedSessions,
      engagementRatePercent,
      avgSessionDurationSec,
      bounceRatePercent,
      conversions,
      topPages,
      topEvents,
      devices,
      caveat:
        'Google Analytics 4 supplies aggregate site traffic, conversions, and engagement rates. It does not automatically attribute individual B2B customer identities unless User-ID or CRM matching is configured.'
    },
    synced_at: syncedAt
  };

  await db.analytics.upsertSiteInsight(record);

  return {
    id: record.id,
    providerId: 'ga4',
    propertyOrProjectId: record.property_or_project_id,
    periodDays: record.period_days,
    syncedAt: record.synced_at,
    summary: record.summary_json
  };
}

// ---------------------------------------------------------------------------
// 5. MICROSOFT CLARITY CONNECTOR (Data Export API v1)
// ---------------------------------------------------------------------------

export async function verifyClarityCredentials(
  projectApiToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ accountLabel: string; metricsCount: number }> {
  const token = String(projectApiToken || '').trim();
  if (token.length < 16) {
    throw new AnalyticsApiError('Microsoft Clarity Project API token is required.', 400, 'INVALID_CONFIG');
  }

  const res = await fetchWithRetry(
    'https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1',
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      }
    },
    fetchFn
  );
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new AnalyticsApiError(
      (data as any)?.message || `Microsoft Clarity API authentication failed (${res.status}).`,
      res.status,
      'UPSTREAM_ERROR'
    );
  }
  const metricsArray = Array.isArray(data) ? data : [];
  return {
    accountLabel: `Clarity Project (Token ...${token.slice(-4)})`,
    metricsCount: metricsArray.length
  };
}

export async function syncClaritySiteInsights(params: {
  workspaceId: string;
  projectApiToken: string;
  periodDays?: number;
  fetchFn?: typeof fetch;
}): Promise<AnalyticsSiteInsight> {
  const fetchFn = params.fetchFn || fetch;
  const token = String(params.projectApiToken || '').trim();
  // Microsoft Clarity Data Export API only supports numOfDays in {1, 2, 3}
  const numOfDays = Math.min(3, Math.max(1, Math.round(Number(params.periodDays || 3))));

  const res = await fetchWithRetry(
    `https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=${numOfDays}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      }
    },
    fetchFn
  );

  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data)) {
    throw new AnalyticsApiError(
      (data as any)?.message || `Microsoft Clarity export API failed (${res.status}).`,
      res.status || 500,
      'UPSTREAM_ERROR'
    );
  }

  const blocks = new Map<string, any[]>();
  for (const item of data) {
    if (item?.metricName && Array.isArray(item?.information)) {
      blocks.set(String(item.metricName), item.information);
    }
  }

  const sumMetricInfo = (name: string, fieldCandidates: string[]): number => {
    const infoList = blocks.get(name) || [];
    let total = 0;
    for (const row of infoList) {
      for (const f of fieldCandidates) {
        if (row?.[f] !== undefined && Number.isFinite(Number(row[f]))) {
          total += Number(row[f]);
          break;
        }
      }
    }
    return Math.round(total);
  };

  const trafficInfo = blocks.get('Traffic') || [];
  let sessions = 0;
  let activeUsers = 0;
  for (const row of trafficInfo) {
    sessions += Number(row?.totalSessionCount || row?.sessionsCount || 0);
    activeUsers += Number(row?.distinctUserCount || 0);
  }

  const scrollInfo = blocks.get('ScrollDepth') || [];
  const scrollDepthPercent =
    scrollInfo.length > 0
      ? Math.round(
          (scrollInfo.reduce((s, r) => s + Number(r?.averageScrollDepth || 0), 0) / scrollInfo.length) * 10
        ) / 10
      : undefined;

  const engageInfo = blocks.get('EngagementTime') || [];
  const avgSessionDurationSec =
    engageInfo.length > 0
      ? Math.round(
          engageInfo.reduce((s, r) => s + Number(r?.activeTime || r?.totalTime || 0), 0) / engageInfo.length
        )
      : undefined;

  const rageClicksCount = sumMetricInfo('RageClickCount', ['sessionsCount', 'subTotal', 'count']);
  const deadClicksCount = sumMetricInfo('DeadClickCount', ['sessionsCount', 'subTotal', 'count']);
  const quickbacksCount = sumMetricInfo('QuickbackClick', ['sessionsCount', 'subTotal', 'count']);
  const excessiveScrollsCount = sumMetricInfo('ExcessiveScroll', ['sessionsCount', 'subTotal', 'count']);
  const scriptErrorsCount = sumMetricInfo('ScriptErrorCount', ['sessionsCount', 'subTotal', 'count']);

  const urlInfo = blocks.get('Url') || [];
  const topPages = urlInfo.slice(0, 8).map((u: any) => ({
    path: String(u?.Url || u?.url || '/'),
    views: Math.round(Number(u?.sessionsCount || u?.totalSessionCount || 0)),
    sessions: Math.round(Number(u?.sessionsCount || u?.totalSessionCount || 0))
  }));

  const deviceInfo = blocks.get('Device') || [];
  const rawDevices = deviceInfo.slice(0, 5).map((d: any) => ({
    device: String(d?.Device || d?.device || 'Unknown'),
    sessions: Math.round(Number(d?.sessionsCount || d?.totalSessionCount || 0))
  }));
  const devTotal = rawDevices.reduce((s, d) => s + d.sessions, 0) || 1;
  const devices = rawDevices.map((d) => ({
    ...d,
    sharePercent: Math.round((d.sessions / devTotal) * 100)
  }));

  const syncedAt = new Date().toISOString();
  const record: DbAnalyticsSiteInsight = {
    id: crypto.createHash('sha1').update(`${params.workspaceId}:clarity`).digest('hex').slice(0, 28),
    workspace_id: params.workspaceId,
    provider_id: 'clarity',
    property_or_project_id: `Token ...${token.slice(-4)}`,
    period_days: numOfDays,
    summary_json: {
      sessions: Math.round(sessions),
      activeUsers: Math.round(activeUsers),
      avgSessionDurationSec,
      scrollDepthPercent,
      rageClicksCount,
      deadClicksCount,
      quickbacksCount,
      excessiveScrollsCount,
      scriptErrorsCount,
      topPages,
      devices,
      caveat:
        'Microsoft Clarity Data Export API returns aggregate UX friction and traffic summaries for the last 1–3 days (max 10 requests/project/day). Individual customer identities and raw session recordings are not exposed.'
    },
    synced_at: syncedAt
  };

  await db.analytics.upsertSiteInsight(record);

  return {
    id: record.id,
    providerId: 'clarity',
    propertyOrProjectId: record.property_or_project_id,
    periodDays: record.period_days,
    syncedAt: record.synced_at,
    summary: record.summary_json
  };
}

// ---------------------------------------------------------------------------
// Customer Enrichment & Risk Score Recalculation
// ---------------------------------------------------------------------------

export function applyAnalyticsMetricsToCustomers(
  workspaceId: string,
  customerMetrics: DbAnalyticsCustomerMetric[],
  existingCustomers: Customer[]
): Customer[] {
  const byCustomerId = new Map<string, DbAnalyticsCustomerMetric>();
  for (const m of customerMetrics) {
    if (m.customer_id) {
      byCustomerId.set(m.customer_id, m);
    }
  }

  const updatedCustomers: Customer[] = [];
  for (const c of existingCustomers) {
    if ((c.workspaceId || 'ws-default') !== workspaceId) continue;
    const metric = byCustomerId.get(c.id);
    if (!metric) continue;

    if (metric.last_active_at) {
      const ms = new Date(metric.last_active_at).getTime();
      if (Number.isFinite(ms)) {
        c.lastLoginDays = Math.max(0, Math.floor((Date.now() - ms) / 86400000));
        c.lastLoginDate = metric.last_active_at;
        c.last_activity_date = metric.last_active_at;
      }
    }

    if (metric.usage_change_percent !== null) {
      c.usageTrendPercentage = metric.usage_change_percent;
    }

    c.analyticsSummary = {
      providerId: metric.provider_id,
      totalEventsCurrent: metric.events_current,
      totalEventsPrevious: metric.events_previous,
      usageChangePercent: metric.usage_change_percent,
      wauCurrent: metric.wau_current,
      wauPrevious: metric.wau_previous,
      activeFeaturesCount: metric.active_features_count,
      previousActiveFeaturesCount: metric.previous_active_features_count,
      lastActiveAt: metric.last_active_at,
      decliningFeatures: metric.declining_features_json,
      missedWorkflows: metric.missed_workflows_json,
      identityMatchMethod: metric.identity_match_method,
      syncedAt: metric.synced_at
    };

    const rescored = computeAnalyticsAwareRiskScore(c, metric);
    c.previousRiskScore = rescored.previousRiskScore;
    c.riskScore = rescored.riskScore;
    c.riskScoreDelta = rescored.riskScoreDelta;
    c.riskCategory = rescored.riskCategory;
    c.riskConfidence = rescored.riskConfidence;
    c.scoringSource = rescored.scoringSource;
    c.analysisOrigin = rescored.analysisOrigin;
    c.riskDataSource = rescored.riskDataSource;
    c.urgencyLevel = rescored.urgencyLevel;
    c.urgencyLabel = rescored.urgencyLabel;
    c.actionWindow = rescored.actionWindow;
    c.urgencyReason = rescored.urgencyReason;
    c.topFactors = rescored.topFactors;
    c.churnProbability = rescored.churnProbability;
    c.recommendedAction = rescored.recommendedAction;
    c.lastAnalyzedAt = new Date().toISOString();

    updatedCustomers.push(c);
  }

  return updatedCustomers;
}

// ---------------------------------------------------------------------------
// Dashboard Aggregation Builder (GET /api/analytics/usage-intelligence)
// ---------------------------------------------------------------------------

export async function buildCustomerUsageIntelligence(params: {
  workspaceId: string;
  customers: Customer[];
  integrations: IntegrationStatus[];
  periodDays?: number;
  providerFilter?: string;
}): Promise<CustomerUsageIntelligenceResponse> {
  const periodDays = Math.min(90, Math.max(7, Number(params.periodDays || 30)));
  const providerFilter =
    params.providerFilter && params.providerFilter !== 'all' ? params.providerFilter.trim().toLowerCase() : undefined;

  const [customerMetricsDb, featureUsageDb, siteInsightsDb] = await Promise.all([
    db.analytics.listCustomerMetrics(params.workspaceId, providerFilter),
    db.analytics.listFeatureUsage(params.workspaceId, providerFilter),
    db.analytics.listSiteInsights(params.workspaceId)
  ]);

  const workspaceCustomers = params.customers.filter((c) => (c.workspaceId || 'ws-default') === params.workspaceId);
  const customerById = new Map(workspaceCustomers.map((c) => [c.id, c]));
  const denominatorCustomers = Math.max(1, workspaceCustomers.length);

  // Aggregate across featureUsageDb by (providerId + eventKey) for Feature Adoption rankings
  const featureAggMap = new Map<
    string,
    {
      featureName: string;
      eventKey: string;
      providerId: string;
      totalCurrent: number;
      totalPrevious: number;
      uniqueUsersCurr: number;
      weeklyUsage: number;
      monthlyUsage: number;
      customerIds: Set<string>;
      lastUsedAt: string | null;
    }
  >();

  for (const row of featureUsageDb) {
    const key = `${row.provider_id}::${row.event_key}`;
    let agg = featureAggMap.get(key);
    if (!agg) {
      agg = {
        featureName: row.feature_name,
        eventKey: row.event_key,
        providerId: row.provider_id,
        totalCurrent: 0,
        totalPrevious: 0,
        uniqueUsersCurr: 0,
        weeklyUsage: 0,
        monthlyUsage: 0,
        customerIds: new Set<string>(),
        lastUsedAt: row.last_used_at
      };
      featureAggMap.set(key, agg);
    }

    agg.totalCurrent += row.current_period_usage;
    agg.totalPrevious += row.previous_period_usage;
    agg.uniqueUsersCurr += row.unique_users_current;
    agg.weeklyUsage += row.weekly_usage;
    agg.monthlyUsage += row.monthly_usage;
    if (row.current_period_usage > 0) {
      agg.customerIds.add(row.customer_id || row.customer_name);
    }
    if (row.last_used_at && (!agg.lastUsedAt || row.last_used_at > agg.lastUsedAt)) {
      agg.lastUsedAt = row.last_used_at;
    }
  }

  const allFeaturesSummary: FeatureAdoptionSummaryItem[] = Array.from(featureAggMap.values())
    .map((agg) => ({
      featureName: agg.featureName,
      eventKey: agg.eventKey,
      providerId: agg.providerId,
      totalCurrentUsage: agg.totalCurrent,
      totalPreviousUsage: agg.totalPrevious,
      usageChangePercent: computePercentChange(agg.totalCurrent, agg.totalPrevious),
      uniqueUsersCurrent: agg.uniqueUsersCurr,
      weeklyUsage: agg.weeklyUsage,
      monthlyUsage: agg.monthlyUsage,
      customersUsingCount: agg.customerIds.size,
      totalCustomersCount: workspaceCustomers.length,
      adoptionRatePercent: Math.min(100, Math.round((agg.customerIds.size / denominatorCustomers) * 100)),
      lastUsedAt: agg.lastUsedAt,
      adoptionStatus: computeAdoptionStatus(agg.totalCurrent, agg.totalPrevious)
    }))
    .sort((a, b) => b.totalCurrentUsage - a.totalCurrentUsage);

  const mostUsedFeatures = allFeaturesSummary.slice(0, 6);
  const leastUsedFeatures = [...allFeaturesSummary]
    .sort((a, b) => a.totalCurrentUsage - b.totalCurrentUsage)
    .slice(0, 6);

  const customerEngagement: CustomerEngagementMetric[] = customerMetricsDb.map((m) => {
    const cust = m.customer_id ? customerById.get(m.customer_id) : undefined;
    return {
      id: m.id,
      providerId: m.provider_id,
      customerId: m.customer_id,
      customerName: m.customer_name,
      externalIdentity: m.external_identity,
      identityMatchMethod: m.identity_match_method,
      periodDays: m.period_days,
      eventsCurrent: m.events_current,
      eventsPrevious: m.events_previous,
      usageChangePercent: m.usage_change_percent,
      wauCurrent: m.wau_current,
      wauPrevious: m.wau_previous,
      activeFeaturesCount: m.active_features_count,
      previousActiveFeaturesCount: m.previous_active_features_count,
      lastActiveAt: m.last_active_at,
      decliningFeatures: m.declining_features_json,
      missedWorkflows: m.missed_workflows_json,
      riskScore: cust ? cust.riskScore : null,
      previousRiskScore: cust?.previousRiskScore ?? null,
      riskConfidence: cust?.riskConfidence,
      syncedAt: m.synced_at
    };
  });

  const featureUsageRows: FeatureUsageRow[] = featureUsageDb.map((r) => ({
    id: r.id,
    providerId: r.provider_id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    featureName: r.feature_name,
    eventKey: r.event_key,
    currentPeriodUsage: r.current_period_usage,
    previousPeriodUsage: r.previous_period_usage,
    usageChangePercent: r.usage_change_percent,
    uniqueUsersCurrent: r.unique_users_current,
    uniqueUsersPrevious: r.unique_users_previous,
    weeklyUsage: r.weekly_usage,
    monthlyUsage: r.monthly_usage,
    lastUsedAt: r.last_used_at,
    adoptionStatus: r.adoption_status,
    periodDays: r.period_days,
    syncedAt: r.synced_at
  }));

  const siteInsights: AnalyticsSiteInsight[] = siteInsightsDb
    .filter((s) => !providerFilter || s.provider_id === providerFilter)
    .map((s) => ({
      id: s.id,
      providerId: s.provider_id,
      propertyOrProjectId: s.property_or_project_id,
      periodDays: s.period_days,
      syncedAt: s.synced_at,
      summary: s.summary_json
    }));

  const analyticsIds = new Set(['posthog', 'mixpanel', 'amplitude', 'ga4', 'clarity']);
  const connectedAnalyticsProviders = params.integrations
    .filter((i) => analyticsIds.has(i.id))
    .map((i) => ({
      id: i.id,
      name: i.name,
      status: (i.status || (i.isConnected ? 'connected' : 'not_connected')) as IntegrationStatus['status'] & string,
      accountLabel: i.accountLabel ?? null,
      lastSyncAt: i.lastSyncAt,
      lastError: i.lastError ?? null,
      syncedRecordsCount: i.syncedRecordsCount
    }));

  const totalEventsCurrent = customerEngagement.reduce((s, c) => s + c.eventsCurrent, 0) ||
    allFeaturesSummary.reduce((s, f) => s + f.totalCurrentUsage, 0);
  const totalEventsPrevious = customerEngagement.reduce((s, c) => s + c.eventsPrevious, 0) ||
    allFeaturesSummary.reduce((s, f) => s + f.totalPreviousUsage, 0);

  const matchedCustomerIds = new Set(customerEngagement.filter((c) => c.customerId).map((c) => c.customerId!));
  const decliningCustomersCount = customerEngagement.filter(
    (c) => (c.usageChangePercent !== null && c.usageChangePercent <= -25) || c.missedWorkflows.length > 0 || c.decliningFeatures.length > 0
  ).length;

  return {
    success: true,
    periodDays,
    connectedAnalyticsProviders: connectedAnalyticsProviders.map((p) => ({
      ...p,
      status: p.status || 'not_connected'
    })),
    summary: {
      totalEventsCurrent,
      totalEventsPrevious,
      overallUsageChangePercent: computePercentChange(totalEventsCurrent, totalEventsPrevious),
      totalWau: customerEngagement.reduce((s, c) => s + c.wauCurrent, 0),
      activeFeaturesCount: allFeaturesSummary.filter((f) => f.totalCurrentUsage > 0).length,
      trackedCustomersCount: customerEngagement.length,
      matchedCustomersCount: matchedCustomerIds.size,
      decliningCustomersCount,
      abandonedFeaturesCount: allFeaturesSummary.filter((f) => f.adoptionStatus === 'Abandoned').length
    },
    mostUsedFeatures,
    leastUsedFeatures,
    allFeaturesSummary,
    customerEngagement,
    featureUsageRows,
    siteInsights
  };
}
