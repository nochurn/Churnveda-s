import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Customer } from '../src/types.ts';

let tempUnitDataDir = '';
let tempServerDataDir = '';
let testPort = 0;
let baseUrl = '';
let serverProc: ChildProcess | null = null;
const serverLogs: string[] = [];

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServerReady(timeoutMs = 25000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const data = await res.json();
        if (data?.status === 'ok') return;
      }
    } catch {
      // retry until server boots
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Analytics test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
}

async function apiJson(
  endpoint: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: any;
  } = {}
): Promise<{ status: number; data: any; rawText: string }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const rawText = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    data = rawText;
  }
  return { status: res.status, data, rawText };
}

function makeCustomer(overrides: Partial<Customer>): Customer {
  return {
    id: 'cust-1',
    name: 'Acme Analytics',
    email: 'ops@acme.io',
    companyDomain: 'acme.io',
    plan: 'Growth',
    mrr: 1200,
    ltv: 14400,
    customerSince: '2025-06-01',
    lastLoginDays: 3,
    openTicketsCount: 0,
    paymentStatus: 'Current',
    usageTrendPercentage: 0,
    emailOpenRate: 40,
    riskScore: 22,
    riskCategory: 'Low',
    topFactors: [],
    churnProbability: { day30: 15, day60: 18, day90: 22 },
    recommendedAction: 'Maintain baseline',
    lastAnalyzedAt: new Date().toISOString(),
    isAiAnalyzed: false,
    supportTickets: [],
    paymentHistory: [],
    loginHistory: [],
    riskTrend: [],
    status: 'active',
    workspaceId: 'ws-alpha',
    ...overrides
  };
}

describe('Analytics Integrations, Identity Mapping, Risk Scoring & Multi-Tenant Guarantees', () => {
  let analyticsSvc: typeof import('../server/analyticsService.ts');
  let scoringSvc: typeof import('../server/analyticsScoring.ts');
  let dbMod: typeof import('../server/db.ts');

  let tokenA = '';
  let workspaceA = '';
  let tokenB = '';
  let workspaceB = '';

  before(async () => {
    tempUnitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-analytics-unit-'));
    process.env.CHURNVEDA_DATA_DIR = tempUnitDataDir;
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';

    dbMod = await import('../server/db.ts');
    await dbMod.initDatabase();
    analyticsSvc = await import('../server/analyticsService.ts');
    scoringSvc = await import('../server/analyticsScoring.ts');

    // Also boot HTTP server for route & multi-tenant integration tests
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempServerDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-analytics-srv-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: tempServerDataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      RAZORPAY_KEY_ID: 'rzp_test_analytics_only',
      RAZORPAY_KEY_SECRET: 'analytics_secret_not_real',
      RAZORPAY_WEBHOOK_SECRET: 'analytics_webhook_not_real',
      TURNSTILE_SECRET_KEY: '',
      RECAPTCHA_SECRET_KEY: '',
      HCAPTCHA_SECRET_KEY: ''
    };

    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    serverProc.stdout?.on('data', (d) => serverLogs.push(d.toString()));
    serverProc.stderr?.on('data', (d) => serverLogs.push(d.toString()));
    await waitForServerReady();

    const signupA = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.44.0.1' },
      body: {
        fullName: 'Alice Analytics',
        companyName: 'Alpha Cloud',
        email: 'alice.analytics@example.com',
        password: 'StrongPassword!11',
        confirmPassword: 'StrongPassword!11',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupA.status, 201);
    tokenA = signupA.data.token;
    workspaceA = signupA.data.user.workspaceId;

    const signupB = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.44.0.2' },
      body: {
        fullName: 'Bob Analytics',
        companyName: 'Beta Cloud',
        email: 'bob.analytics@example.com',
        password: 'StrongPassword!22',
        confirmPassword: 'StrongPassword!22',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupB.status, 201);
    tokenB = signupB.data.token;
    workspaceB = signupB.data.user.workspaceId;
    assert.notEqual(workspaceA, workspaceB);
  });

  after(async () => {
    if (serverProc && serverProc.pid) {
      try {
        process.kill(-serverProc.pid, 'SIGTERM');
      } catch {
        try {
          serverProc.kill('SIGTERM');
        } catch {}
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      try {
        process.kill(-serverProc.pid, 'SIGKILL');
      } catch {}
      serverProc.stdout?.destroy();
      serverProc.stderr?.destroy();
    }
    if (tempUnitDataDir && fs.existsSync(tempUnitDataDir)) {
      fs.rmSync(tempUnitDataDir, { recursive: true, force: true });
    }
    if (tempServerDataDir && fs.existsSync(tempServerDataDir)) {
      fs.rmSync(tempServerDataDir, { recursive: true, force: true });
    }
  });

  test('1. SSRF validation blocks private/loopback/insecure hosts and allows official PostHog / HTTPS hosts', () => {
    assert.equal(analyticsSvc.validatePostHogHost('us'), 'https://us.posthog.com');
    assert.equal(analyticsSvc.validatePostHogHost('eu'), 'https://eu.posthog.com');
    assert.equal(analyticsSvc.validatePostHogHost('https://app.posthog.com'), 'https://us.posthog.com');
    assert.equal(analyticsSvc.validatePostHogHost('https://posthog.acme.io/'), 'https://posthog.acme.io');

    for (const badHost of [
      'http://us.posthog.com',
      'https://localhost:8000',
      'https://127.0.0.1',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5',
      'https://192.168.1.10',
      'https://service.internal',
      'https://user:pass@us.posthog.com'
    ]) {
      assert.throws(() => analyticsSvc.validatePostHogHost(badHost), analyticsSvc.AnalyticsApiError);
    }
  });

  test('2. PostHog connector handles project pagination, HogQL + REST /events fallback, 429 Retry-After, and 401 token expiry', async () => {
    // A. Project discovery pagination + 429 retry
    let projectAttempts = 0;
    const mockProjectsFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/projects/?limit=100')) {
        projectAttempts += 1;
        if (projectAttempts === 1) {
          return new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
            status: 429,
            headers: { 'Retry-After': '0' }
          });
        }
        return new Response(
          JSON.stringify({
            results: [{ id: 101, name: 'Primary App', organization_name: 'Acme Org' }],
            next: 'https://us.posthog.com/api/projects/?offset=100'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('offset=100')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 102, name: 'Secondary App' }],
            next: null
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const projRes = await analyticsSvc.listPostHogProjects('us', 'phx_test_personal_key_12345', mockProjectsFetch);
    assert.equal(projRes.host, 'https://us.posthog.com');
    assert.equal(projRes.projects.length, 2);
    assert.equal(projRes.projects[0].name, 'Primary App');
    assert.equal(projectAttempts, 2);

    // B. Expired token raises AUTH_EXPIRED
    const mockExpiredFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ detail: 'Invalid personal API key' }), { status: 401 });
    await assert.rejects(
      () => analyticsSvc.listPostHogProjects('us', 'phx_expired_key_12345', mockExpiredFetch),
      (err: any) => err?.code === 'AUTH_EXPIRED' && err?.status === 401
    );

    // C. Sync via REST /events pagination fallback when HogQL returns 403/disabled or 404
    const now = Date.now();
    const recentIso = new Date(now - 2 * 86400000).toISOString();
    const prevIso = new Date(now - 40 * 86400000).toISOString();
    const customerAcme = makeCustomer({ id: 'cust-acme', name: 'Acme Inc', email: 'ops@acme.io', companyDomain: 'acme.io' });

    const mockSyncFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/persons/')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                distinct_ids: ['ph-user-1'],
                properties: { $email: 'ops@acme.io', company_name: 'Acme Inc' }
              }
            ],
            next: null
          }),
          { status: 200 }
        );
      }
      if (url.includes('/query/')) {
        return new Response(JSON.stringify({ detail: 'HogQL unavailable' }), { status: 404 });
      }
      if (url.includes('/events/') && !url.includes('cursor=p2')) {
        return new Response(
          JSON.stringify({
            results: [
              { event: 'export_csv', distinct_id: 'ph-user-1', timestamp: prevIso, properties: {} },
              { event: 'export_csv', distinct_id: 'ph-user-1', timestamp: prevIso, properties: {} },
              { event: 'export_csv', distinct_id: 'ph-user-1', timestamp: prevIso, properties: {} },
              { event: 'dashboard_viewed', distinct_id: 'ph-user-1', timestamp: recentIso, properties: {} }
            ],
            next: 'https://us.posthog.com/api/projects/101/events/?cursor=p2'
          }),
          { status: 200 }
        );
      }
      if (url.includes('cursor=p2')) {
        return new Response(
          JSON.stringify({
            results: [
              { event: 'dashboard_viewed', distinct_id: 'ph-user-1', timestamp: recentIso, properties: {} },
              { event: 'dashboard_viewed', distinct_id: 'unmatched-anon-9', timestamp: recentIso, properties: {} }
            ],
            next: null
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const syncRes = await analyticsSvc.syncPostHogAnalytics({
      workspaceId: 'ws-ph-test',
      host: 'us',
      apiKey: 'phx_test_personal_key_12345',
      projectId: '101',
      periodDays: 30,
      existingCustomers: [customerAcme],
      fetchFn: mockSyncFetch
    });

    assert.equal(syncRes.syncedCount, 6);
    const acmeMetric = syncRes.customerMetrics.find((m) => m.customer_id === 'cust-acme');
    assert.ok(acmeMetric, 'Expected Acme customer metric');
    assert.equal(acmeMetric.events_current, 2);
    assert.equal(acmeMetric.events_previous, 3);
    assert.ok(acmeMetric.missed_workflows_json.includes('Export Csv'));
    const unmatchedMetric = syncRes.customerMetrics.find((m) => m.identity_match_method === 'unmatched');
    assert.ok(unmatchedMetric, 'Unmatched event identity must be preserved cleanly as unmatched');
    assert.equal(unmatchedMetric.customer_id, null);
  });

  test('3. Mixpanel and Amplitude connectors handle EU/US endpoints, NDJSON export, and segmentation metrics', async () => {
    const now = Date.now();
    const currSec = Math.floor((now - 3 * 86400000) / 1000);
    const prevSec = Math.floor((now - 42 * 86400000) / 1000);
    const cust = makeCustomer({ id: 'cust-mp', name: 'Northstar', email: 'team@northstar.dev', companyDomain: 'northstar.dev' });

    const mockMixpanelFetch: typeof fetch = async (input) => {
      const url = String(input);
      assert.ok(url.includes('eu.mixpanel.com') || url.includes('data-eu.mixpanel.com'), 'Must route to EU endpoints');
      if (url.includes('/api/query/engage')) {
        return new Response(
          JSON.stringify({
            results: [{ $distinct_id: 'mp-1', $properties: { $email: 'team@northstar.dev' } }],
            page_size: 1000
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/2.0/export')) {
        const ndjson = [
          JSON.stringify({ event: 'report_generated', properties: { time: prevSec, distinct_id: 'mp-1' } }),
          JSON.stringify({ event: 'report_generated', properties: { time: prevSec, distinct_id: 'mp-1' } }),
          JSON.stringify({ event: 'report_generated', properties: { time: currSec, distinct_id: 'mp-1' } })
        ].join('\n');
        return new Response(ndjson, { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const mpSync = await analyticsSvc.syncMixpanelAnalytics({
      workspaceId: 'ws-mp-test',
      projectId: '9988',
      region: 'eu',
      serviceAccountUser: 'sa_user',
      serviceAccountSecret: 'sa_secret',
      periodDays: 30,
      existingCustomers: [cust],
      fetchFn: mockMixpanelFetch
    });
    assert.equal(mpSync.syncedCount, 3);
    assert.equal(mpSync.customerMetrics[0].customer_id, 'cust-mp');
    assert.equal(mpSync.customerMetrics[0].events_current, 1);
    assert.equal(mpSync.customerMetrics[0].events_previous, 2);

    // Amplitude connector check
    const todayStr = new Date(now - 86400000).toISOString().split('T')[0];
    const priorStr = new Date(now - 45 * 86400000).toISOString().split('T')[0];
    const mockAmpFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      assert.ok(String(headers.Authorization || '').startsWith('Basic '));
      if (url.includes('/api/2/events/list')) {
        return new Response(JSON.stringify({ data: [{ value: 'billing_checked', totals: 25 }] }), { status: 200 });
      }
      if (url.includes('/api/2/usersearch')) {
        return new Response(JSON.stringify({ matches: [{ amplitude_id: 555 }] }), { status: 200 });
      }
      if (url.includes('/api/2/useractivity')) {
        return new Response(
          JSON.stringify({
            events: [
              { event_type: 'billing_checked', event_time: new Date(now - 2 * 86400000).toISOString(), user_id: cust.email }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/2/events/segmentation')) {
        return new Response(
          JSON.stringify({
            data: {
              xValues: [priorStr, todayStr],
              series: [[10, 15]]
            }
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const custAmp = makeCustomer({
      id: 'cust-mp',
      name: 'Northstar',
      email: 'team@northstar.dev',
      companyDomain: 'northstar.dev',
      workspaceId: 'ws-amp-test'
    });
    const ampSync = await analyticsSvc.syncAmplitudeAnalytics({
      workspaceId: 'ws-amp-test',
      apiKey: 'amp_api_key_123456',
      secretKey: 'amp_sec_key_123456',
      region: 'us',
      periodDays: 30,
      existingCustomers: [custAmp],
      fetchFn: mockAmpFetch
    });
    assert.ok(ampSync.featureRows.length >= 1);
    assert.equal(ampSync.customerMetrics[0].customer_id, 'cust-mp');
  });

  test('4. GA4 RS256 Service Account JWT + Clarity Data Export API preserve aggregate caveats cleanly', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });

    assert.throws(() => analyticsSvc.parseAndValidateGa4ServiceAccount('{bad json'), analyticsSvc.AnalyticsApiError);

    const sa = analyticsSvc.parseAndValidateGa4ServiceAccount(
      JSON.stringify({
        type: 'service_account',
        client_email: 'churnveda-reader@demo.iam.gserviceaccount.com',
        private_key: privateKey
      })
    );

    const mockGa4Fetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'ya29.mock_ga4_token_abc' }), { status: 200 });
      }
      if (url.includes('accountSummaries')) {
        return new Response(
          JSON.stringify({
            accountSummaries: [
              {
                displayName: 'Alpha Analytics',
                propertySummaries: [{ property: 'properties/381920415', displayName: 'Alpha Web' }]
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes(':runReport')) {
        return new Response(
          JSON.stringify({
            rows: [
              {
                dimensionValues: [{ value: '/pricing' }],
                metricValues: [
                  { value: '420' },
                  { value: '180' },
                  { value: '950' },
                  { value: '290' },
                  { value: '0.68' },
                  { value: '142' },
                  { value: '0.32' },
                  { value: '19' }
                ]
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const props = await analyticsSvc.listGa4Properties({ mode: 'service_account', serviceAccount: sa }, mockGa4Fetch);
    assert.equal(props.length, 1);
    assert.equal(props[0].propertyId, '381920415');

    const ga4Insight = await analyticsSvc.syncGa4SiteInsights({
      workspaceId: 'ws-ga4-test',
      propertyId: '381920415',
      periodDays: 30,
      authConfig: { mode: 'service_account', serviceAccount: sa },
      fetchFn: mockGa4Fetch
    });
    assert.equal(ga4Insight.providerId, 'ga4');
    assert.equal(ga4Insight.summary.sessions, 420);
    assert.match(ga4Insight.summary.caveat || '', /aggregate/i);

    // Microsoft Clarity clamps numOfDays <= 3 and extracts UX friction counts
    let requestedClarityUrl = '';
    const mockClarityFetch: typeof fetch = async (input) => {
      requestedClarityUrl = String(input);
      return new Response(
        JSON.stringify([
          { metricName: 'Traffic', information: [{ totalSessionCount: 310, distinctUserCount: 195 }] },
          { metricName: 'ScrollDepth', information: [{ averageScrollDepth: 71.4 }] },
          { metricName: 'EngagementTime', information: [{ activeTime: 98 }] },
          { metricName: 'RageClickCount', information: [{ sessionsCount: 14 }] },
          { metricName: 'DeadClickCount', information: [{ sessionsCount: 22 }] },
          { metricName: 'QuickbackClick', information: [{ sessionsCount: 9 }] },
          { metricName: 'Url', information: [{ Url: '/onboarding', sessionsCount: 120 }] },
          { metricName: 'Device', information: [{ Device: 'Desktop', sessionsCount: 260 }] }
        ]),
        { status: 200 }
      );
    };

    const clarityInsight = await analyticsSvc.syncClaritySiteInsights({
      workspaceId: 'ws-clarity-test',
      projectApiToken: 'clarity_token_1234567890abcd',
      periodDays: 30, // must clamp to 3 for Clarity export API
      fetchFn: mockClarityFetch
    });
    assert.match(requestedClarityUrl, /numOfDays=3$/);
    assert.equal(clarityInsight.periodDays, 3);
    assert.equal(clarityInsight.summary.sessions, 310);
    assert.equal(clarityInsight.summary.rageClicksCount, 14);
    assert.equal(clarityInsight.summary.deadClicksCount, 22);
    assert.match(clarityInsight.summary.caveat || '', /1–3 days|aggregate/i);
  });

  test('5. Identity matching avoids freemail domain collisions & scoring never falsely penalizes low-volume steady accounts', () => {
    const customers = [
      makeCustomer({ id: 'c1', name: 'Corp One', email: 'founder@corpone.io', companyDomain: 'corpone.io' }),
      makeCustomer({ id: 'c2', name: 'Indie One', email: 'indie1@gmail.com', companyDomain: 'gmail.com' }),
      makeCustomer({ id: 'c3', name: 'Indie Two', email: 'indie2@gmail.com', companyDomain: 'gmail.com' })
    ];
    const lookup = analyticsSvc.buildCustomerIdentityLookup(customers);

    const exactEmail = analyticsSvc.mapEventIdentityToCustomer({ userId: 'u1', email: 'founder@corpone.io' }, lookup);
    assert.equal(exactEmail.customerId, 'c1');
    assert.equal(exactEmail.matchMethod, 'email');

    const corpDomainMatch = analyticsSvc.mapEventIdentityToCustomer({ userId: 'u2', email: 'teammate@corpone.io' }, lookup);
    assert.equal(corpDomainMatch.customerId, 'c1');
    assert.equal(corpDomainMatch.matchMethod, 'domain');

    const freemailNoCollision = analyticsSvc.mapEventIdentityToCustomer({ userId: 'u3', email: 'stranger@gmail.com' }, lookup);
    assert.equal(freemailNoCollision.customerId, null);
    assert.equal(freemailNoCollision.matchMethod, 'unmatched');

    // Steady low-volume customer (4 -> 4 events) must stay Low risk, NOT inflated
    const steadyCust = makeCustomer({
      id: 'c-steady',
      mrr: 199,
      lastLoginDays: 2,
      paymentStatus: 'Current',
      riskScore: 18
    });
    const steadyResult = scoringSvc.computeAnalyticsAwareRiskScore(steadyCust, {
      id: 'm-steady',
      workspace_id: 'ws-a',
      provider_id: 'posthog',
      customer_id: 'c-steady',
      customer_name: 'Steady Co',
      external_identity: 'ops@steady.io',
      identity_match_method: 'email',
      period_days: 30,
      events_current: 4,
      events_previous: 4,
      usage_change_percent: 0,
      wau_current: 1,
      wau_previous: 1,
      active_features_count: 2,
      previous_active_features_count: 2,
      last_active_at: new Date().toISOString(),
      declining_features_json: [],
      missed_workflows_json: [],
      synced_at: new Date().toISOString()
    });
    assert.ok(steadyResult.riskScore <= 30, `Steady low-volume usage should remain Low risk, got ${steadyResult.riskScore}`);
    assert.equal(steadyResult.riskCategory, 'Low');

    // Sharp drop + missed recurring workflow raises risk and computes delta from previousRiskScore
    const decliningCust = makeCustomer({ id: 'c-drop', mrr: 1200, lastLoginDays: 18, riskScore: 22 });
    const dropResult = scoringSvc.computeAnalyticsAwareRiskScore(decliningCust, {
      id: 'm-drop',
      workspace_id: 'ws-a',
      provider_id: 'posthog',
      customer_id: 'c-drop',
      customer_name: 'Drop Co',
      external_identity: 'ops@drop.io',
      identity_match_method: 'email',
      period_days: 30,
      events_current: 4,
      events_previous: 40,
      usage_change_percent: -90,
      wau_current: 1,
      wau_previous: 5,
      active_features_count: 1,
      previous_active_features_count: 4,
      last_active_at: new Date(Date.now() - 18 * 86400000).toISOString(),
      declining_features_json: ['API Sync'],
      missed_workflows_json: ['Automated Reports'],
      synced_at: new Date().toISOString()
    });
    assert.ok(dropResult.riskScore >= 60, `Sharp contraction + missed workflows must flag High risk, got ${dropResult.riskScore}`);
    assert.equal(dropResult.previousRiskScore, 22);
    assert.equal(dropResult.riskScoreDelta, dropResult.riskScore - 22);

    // Profile-only customer without billing or analytics reports Insufficient Data
    const sparseCust = makeCustomer({
      id: 'c-sparse',
      mrr: 0,
      riskScore: 0,
      lastLoginDays: 0,
      usageTrendPercentage: 0,
      openTicketsCount: 0,
      paymentStatus: 'Current',
      paymentHistory: [],
      loginHistory: [],
      supportTickets: []
    });
    const sparseResult = scoringSvc.computeAnalyticsAwareRiskScore(sparseCust, null);
    assert.equal(sparseResult.riskConfidence, 'Insufficient Data');
    assert.equal(sparseResult.scoringSource, 'insufficient-data');
  });

  test('6. Multi-tenant isolation, disconnect cleanup, SSRF API route guard, and zero leaked secrets', async () => {
    // Seed analytics metrics directly into workspaceA ONLY inside unit DB and verify workspaceB sees none
    await dbMod.db.analytics.replaceProviderUsageData(
      'ws-tenant-alpha',
      'posthog',
      [
        {
          id: 'm-alpha-1',
          workspace_id: 'ws-tenant-alpha',
          provider_id: 'posthog',
          customer_id: 'c-alpha',
          customer_name: 'Alpha Secret Account',
          external_identity: 'secret@alpha.io',
          identity_match_method: 'email',
          period_days: 30,
          events_current: 12,
          events_previous: 10,
          usage_change_percent: 20,
          wau_current: 3,
          wau_previous: 2,
          active_features_count: 2,
          previous_active_features_count: 2,
          last_active_at: new Date().toISOString(),
          declining_features_json: [],
          missed_workflows_json: [],
          synced_at: new Date().toISOString()
        }
      ],
      []
    );
    const betaMetrics = await dbMod.db.analytics.listCustomerMetrics('ws-tenant-beta');
    assert.equal(betaMetrics.length, 0);
    await dbMod.db.analytics.deleteProviderData('ws-tenant-alpha', 'posthog');
    assert.equal((await dbMod.db.analytics.listCustomerMetrics('ws-tenant-alpha')).length, 0);

    // HTTP route SSRF protection on PostHog project discovery
    const ssrfRes = await apiJson('/api/integrations/posthog/projects', {
      method: 'POST',
      token: tokenA,
      body: { host: 'http://169.254.169.254', apiKey: 'phx_test_personal_key_12345' }
    });
    assert.equal(ssrfRes.status, 400);

    // HTTP route rejects malformed GA4 service account JSON
    const badGa4Res = await apiJson('/api/integrations/ga4/properties', {
      method: 'POST',
      token: tokenA,
      body: { authMode: 'service_account', serviceAccountJson: '{invalid_json' }
    });
    assert.equal(badGa4Res.status, 400);

    // Usage intelligence endpoint requires auth and stays strictly scoped to Workspace B without leaking Workspace A
    const unauthRes = await apiJson('/api/analytics/usage-intelligence');
    assert.equal(unauthRes.status, 401);

    const uiResB = await apiJson('/api/analytics/usage-intelligence', { token: tokenB });
    assert.equal(uiResB.status, 200);
    assert.equal(uiResB.data.success, true);
    assert.equal(uiResB.data.summary.trackedCustomersCount, 0);
    assert.equal(uiResB.data.connectedAnalyticsProviders.length, 5);
    assert.doesNotMatch(uiResB.rawText, /serviceAccountJson|private_key|apiKey|secretKey|projectApiToken/);
  });
});
