import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Customer, WeeklyAttentionBrief } from '../src/types';
import {
  buildWeeklyAttentionBrief,
  resolveRenewalDaysLeft
} from '../src/utils/weeklyAttentionEngine';
import {
  buildActionQueueSortItem,
  compareActionQueueItems,
  isBriefResponseAllowed,
  matchesRenewalWithin30Days,
  resolveAuthoritativeHomeBriefState,
  selectDashboardUrgentAccount
} from '../src/utils/weeklyBriefViewHelpers';

let testPort = 0;
let baseUrl = '';
let tempDataDir = '';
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
        if (data?.status === 'ok' && data?.dbReady === true) {
          return;
        }
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
}

async function stopServer(): Promise<void> {
  if (!serverProc) return;
  const proc = serverProc;
  serverProc = null;
  if (proc.pid) {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
  await new Promise((r) => setTimeout(r, 350));
}

function writePostHogStubPreload(dir: string): string {
  const stubFile = path.join(dir, 'posthog-stub-preload.mjs');
  const scenarioFile = path.join(dir, 'posthog-scenario.json');
  fs.writeFileSync(
    scenarioFile,
    JSON.stringify({ mode: 'healthy' }),
    'utf8'
  );
  const code = `
import fs from 'node:fs';
const origFetch = globalThis.fetch.bind(globalThis);
const scenarioPath = ${JSON.stringify(scenarioFile)};
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
  if (url.startsWith('https://us.posthog.com/')) {
    const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
    if (url.includes('/api/projects/?') || url.endsWith('/api/projects/')) {
      return new Response(JSON.stringify({ results: [{ id: 101, name: 'Test PostHog Project' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (url.includes('/api/projects/101/?') || url.endsWith('/api/projects/101/')) {
      return new Response(JSON.stringify({ id: 101, name: 'Test PostHog Project' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (url.includes('/persons/')) {
      return new Response(JSON.stringify({
        results: [
          { distinct_ids: ['u-sync-1'], properties: { email: 'sync.target@alpha.test', company_domain: 'synctarget.test', name: 'Sync Target Co' } }
        ]
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (url.includes('/query/')) {
      const now = Date.now();
      const rows = [];
      const mode = scenario.mode || 'healthy';
      const email = scenario.email || 'sync.target@alpha.test';
      if (mode === 'severe_drop') {
        // 12 prior events (35-50d ago), 1 current event (2d ago) => severe usage contraction > -90%
        for (let i = 0; i < 12; i++) {
          rows.push(['core_workflow_completed', 'u-sync-1', new Date(now - (35 + i) * 86400000).toISOString(), email, email, 'sync-target-1', 'synctarget.test', 'app.synctarget.test']);
        }
        rows.push(['login', 'u-sync-1', new Date(now - 2 * 86400000).toISOString(), email, email, 'sync-target-1', 'synctarget.test', 'app.synctarget.test']);
      } else if (mode === 'usage_sync_drop') {
        for (let i = 0; i < 15; i++) {
          rows.push(['export_report', 'u-sync-2', new Date(now - (34 + i) * 86400000).toISOString(), email, email, 'usage-target-1', 'usagetarget.test', 'app.usagetarget.test']);
        }
        rows.push(['login', 'u-sync-2', new Date(now - 22 * 86400000).toISOString(), email, email, 'usage-target-1', 'usagetarget.test', 'app.usagetarget.test']);
      } else {
        for (let i = 0; i < 6; i++) {
          rows.push(['login', 'u-sync-1', new Date(now - (i + 1) * 86400000).toISOString(), email, email, 'sync-target-1', 'synctarget.test', 'app.synctarget.test']);
        }
        for (let i = 0; i < 6; i++) {
          rows.push(['login', 'u-sync-1', new Date(now - (35 + i) * 86400000).toISOString(), email, email, 'sync-target-1', 'synctarget.test', 'app.synctarget.test']);
        }
      }
      return new Response(JSON.stringify({ results: rows }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  return origFetch(input, init);
};
`;
  fs.writeFileSync(stubFile, code, 'utf8');
  return scenarioFile;
}

async function startServer(dataDir: string, preloadFile?: string): Promise<void> {
  testPort = await getFreePort();
  baseUrl = `http://127.0.0.1:${testPort}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  const nodeArgs = preloadFile ? ['--import', preloadFile] : [];
  serverProc = spawn(tsxBin, [...nodeArgs, 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: dataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      RESEND_API_KEY: '',
      WHATSAPP_ACCESS_TOKEN: '',
      WHATSAPP_PHONE_NUMBER_ID: '',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '',
      GEMINI_API_KEY: '',
      ALLOW_IN_MEMORY_BILLING_TEST: 'false',
      TURNSTILE_SECRET_KEY: '',
      RECAPTCHA_SECRET_KEY: '',
      HCAPTCHA_SECRET_KEY: ''
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  serverProc.stdout?.on('data', (d) => serverLogs.push(d.toString()));
  serverProc.stderr?.on('data', (d) => serverLogs.push(d.toString()));
  await waitForServerReady();
}

async function apiJson(
  endpoint: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: any;
  } = {}
): Promise<{ status: number; data: any }> {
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
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function makeCustomer(overrides: Partial<Customer>): Customer {
  return {
    id: overrides.id || `cust-${Math.random().toString(36).slice(2, 8)}`,
    name: overrides.name || 'Account Name',
    email: overrides.email || 'founder@example.com',
    companyDomain: overrides.companyDomain || 'example.com',
    plan: overrides.plan || 'Growth',
    mrr: overrides.mrr ?? 500,
    ltv: overrides.ltv ?? 3000,
    customerSince: overrides.customerSince || '2025-01-01',
    lastLoginDays: overrides.lastLoginDays ?? 2,
    openTicketsCount: overrides.openTicketsCount ?? 0,
    paymentStatus: overrides.paymentStatus || 'Current',
    usageTrendPercentage: overrides.usageTrendPercentage ?? 0,
    emailOpenRate: overrides.emailOpenRate ?? 40,
    riskScore: overrides.riskScore ?? 15,
    riskCategory: overrides.riskCategory || 'Low',
    topFactors: overrides.topFactors || [],
    churnProbability: overrides.churnProbability || { day30: 10, day60: 15, day90: 20 },
    recommendedAction: overrides.recommendedAction || 'Check in on usage',
    lastAnalyzedAt: overrides.lastAnalyzedAt || new Date().toISOString(),
    isAiAnalyzed: overrides.isAiAnalyzed ?? false,
    supportTickets: overrides.supportTickets || [],
    paymentHistory: overrides.paymentHistory || [],
    loginHistory: overrides.loginHistory || [],
    riskTrend: overrides.riskTrend || [],
    status: overrides.status || 'active',
    ...overrides
  };
}

describe('Phase 1-4 Frontend Synchronization & Pure View Helper Regression Tests', () => {
  test('1. Stale async brief responses and cross-workspace briefs cannot overwrite authoritative server brief', () => {
    // Newer request already completed (latestSeq = 3), old request (seq = 2) arrives late -> rejected
    assert.equal(
      isBriefResponseAllowed({
        requestSeq: 2,
        latestSeq: 3,
        expectedWorkspaceId: 'ws-alpha',
        activeWorkspaceId: 'ws-alpha',
        responseWorkspaceId: 'ws-alpha'
      }),
      false
    );

    // Response arrives for previous workspace after workspace switch -> rejected
    assert.equal(
      isBriefResponseAllowed({
        requestSeq: 3,
        latestSeq: 3,
        expectedWorkspaceId: 'ws-alpha',
        activeWorkspaceId: 'ws-beta',
        responseWorkspaceId: 'ws-alpha'
      }),
      false
    );

    // Server unexpectedly returns another workspace's payload -> rejected
    assert.equal(
      isBriefResponseAllowed({
        requestSeq: 4,
        latestSeq: 4,
        expectedWorkspaceId: 'ws-alpha',
        activeWorkspaceId: 'ws-alpha',
        responseWorkspaceId: 'ws-beta'
      }),
      false
    );

    // Matching latest sequence and active workspace -> accepted
    assert.equal(
      isBriefResponseAllowed({
        requestSeq: 4,
        latestSeq: 4,
        expectedWorkspaceId: 'ws-alpha',
        activeWorkspaceId: 'ws-alpha',
        responseWorkspaceId: 'ws-alpha'
      }),
      true
    );
  });

  test('2. Home Dashboard strictly honors authoritative brief transitions 5 -> 3 -> 0 -> 2 without restoring stale accounts', () => {
    const makePool = (count: number) =>
      Array.from({ length: count }).map((_, i) =>
        makeCustomer({
          id: `acct-${i + 1}`,
          name: `Account ${i + 1}`,
          riskScore: 70 + i,
          riskCategory: 'High',
          paymentStatus: 'Failed'
        })
      );

    const brief5 = buildWeeklyAttentionBrief({ customers: makePool(5), workspaceId: 'ws-a' });
    const state5 = resolveAuthoritativeHomeBriefState({ weeklyBrief: brief5, activeWorkspaceId: 'ws-a' });
    assert.equal(state5.hasAuthoritativeBrief, true);
    assert.equal(state5.prioritizedAccounts.length, 5);
    assert.equal(state5.qualifyingCount, 5);

    const brief3 = buildWeeklyAttentionBrief({ customers: makePool(3), workspaceId: 'ws-a' });
    const state3 = resolveAuthoritativeHomeBriefState({ weeklyBrief: brief3, activeWorkspaceId: 'ws-a' });
    assert.equal(state3.prioritizedAccounts.length, 3);
    assert.equal(state3.qualifyingCount, 3);

    // Transition 3 -> 0: authoritative empty brief MUST render 0 accounts (never stale 3 or 5)
    const brief0 = buildWeeklyAttentionBrief({
      customers: [makeCustomer({ id: 'healthy-only', riskScore: 10, riskCategory: 'Low', paymentStatus: 'Current' })],
      workspaceId: 'ws-a'
    });
    assert.equal(brief0.top5.length, 0);
    const state0 = resolveAuthoritativeHomeBriefState({ weeklyBrief: brief0, activeWorkspaceId: 'ws-a' });
    assert.equal(state0.hasAuthoritativeBrief, true);
    assert.equal(state0.prioritizedAccounts.length, 0);
    assert.equal(state0.qualifyingCount, 0);
    assert.match(state0.subtitle, /0 qualifying accounts/i);

    // Transition 0 -> 2
    const brief2 = buildWeeklyAttentionBrief({ customers: makePool(2), workspaceId: 'ws-a' });
    const state2 = resolveAuthoritativeHomeBriefState({ weeklyBrief: brief2, activeWorkspaceId: 'ws-a' });
    assert.equal(state2.prioritizedAccounts.length, 2);
    assert.equal(state2.qualifyingCount, 2);

    // Wrong workspace brief MUST be rejected instead of displayed
    const wrongWs = resolveAuthoritativeHomeBriefState({ weeklyBrief: brief5, activeWorkspaceId: 'ws-b' });
    assert.equal(wrongWs.hasAuthoritativeBrief, false);
    assert.equal(wrongWs.prioritizedAccounts.length, 0);
  });

  test('3 & 4. Action Queue renewal filter includes renewalDaysLeft === 0 and excludes missing null/undefined without turning missing into 0', () => {
    const dueToday = makeCustomer({ id: 'due-0', renewalDaysLeft: 0, renewal_date: undefined });
    const dueIn15 = makeCustomer({ id: 'due-15', renewalDaysLeft: 15, renewal_date: undefined });
    const dueIn45 = makeCustomer({ id: 'due-45', renewalDaysLeft: 45, renewal_date: undefined });
    const missingNull = makeCustomer({ id: 'due-null', renewalDaysLeft: null as any, renewal_date: undefined });
    const missingUndef = makeCustomer({ id: 'due-undef', renewalDaysLeft: undefined, renewal_date: undefined });

    assert.equal(resolveRenewalDaysLeft(dueToday), 0);
    assert.equal(resolveRenewalDaysLeft(missingNull), null);
    assert.equal(resolveRenewalDaysLeft(missingUndef), null);

    assert.equal(matchesRenewalWithin30Days(dueToday), true, 'renewalDaysLeft === 0 must appear in renewal < 30 days filter');
    assert.equal(matchesRenewalWithin30Days(dueIn15), true);
    assert.equal(matchesRenewalWithin30Days(dueIn45), false);
    assert.equal(matchesRenewalWithin30Days(missingNull), false, 'null renewal date must not coerce to 0');
    assert.equal(matchesRenewalWithin30Days(missingUndef), false, 'undefined renewal date must not coerce to 0');
  });

  test('5. Action Queue ordering matches Weekly Attention Engine including deterministic tie-breakers', () => {
    const tiedCustomers: Customer[] = [
      makeCustomer({ id: 'z-acct', name: 'Zed', mrr: 1000, riskScore: 80, riskCategory: 'High', paymentStatus: 'Current', openTicketsCount: 2, lastLoginDays: 14 }),
      makeCustomer({ id: 'a-acct', name: 'Alpha', mrr: 1000, riskScore: 80, riskCategory: 'High', paymentStatus: 'Current', openTicketsCount: 2, lastLoginDays: 14 }),
      makeCustomer({ id: 'higher-mrr', name: 'Higher MRR', mrr: 2500, riskScore: 80, riskCategory: 'High', paymentStatus: 'Current', openTicketsCount: 2, lastLoginDays: 14 }),
      makeCustomer({ id: 'critical-acute', name: 'Critical Acute', mrr: 250, riskScore: 90, riskCategory: 'Critical', paymentStatus: 'Failed', openTicketsCount: 3, lastLoginDays: 25 })
    ];

    const brief = buildWeeklyAttentionBrief({ customers: tiedCustomers, workspaceId: 'ws-sort' });
    const queueSorted = tiedCustomers.map(buildActionQueueSortItem).sort(compareActionQueueItems);

    assert.deepEqual(
      queueSorted.map((q) => q.customer.id),
      brief.top5.map((p) => p.customer.id)
    );
    assert.equal(queueSorted[0].customer.id, 'critical-acute');
    assert.equal(queueSorted[1].customer.id, 'higher-mrr');
    assert.equal(queueSorted[2].customer.id, 'a-acct');
    assert.equal(queueSorted[3].customer.id, 'z-acct');
  });

  test('7. Dashboard urgent banner uses authoritative ranking and disappears when zero qualifying accounts exist', () => {
    const churnedCritical = makeCustomer({
      id: 'churned-crit',
      riskScore: 99,
      riskCategory: 'Critical',
      paymentStatus: 'Failed',
      status: 'churned'
    });
    const healthyWhale = makeCustomer({
      id: 'healthy-whale',
      mrr: 50000,
      riskScore: 10,
      riskCategory: 'Low',
      paymentStatus: 'Current',
      status: 'active'
    });
    const insufficient = makeCustomer({
      id: 'insufficient-1',
      mrr: 10000,
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      riskConfidence: 'Insufficient Data',
      scoringSource: 'insufficient-data',
      status: 'active'
    });
    const activeAtRisk = makeCustomer({
      id: 'active-risk',
      mrr: 300,
      riskScore: 82,
      riskCategory: 'High',
      paymentStatus: 'Failed',
      openTicketsCount: 3,
      status: 'active'
    });

    // When raw array puts churned/healthy/insufficient first, urgent banner MUST pick activeAtRisk
    const selected = selectDashboardUrgentAccount([churnedCritical, healthyWhale, insufficient, activeAtRisk], null, 'ws-dash');
    assert.equal(selected?.id, 'active-risk');

    // When no qualifying accounts exist, urgent banner MUST be null (hidden)
    const emptySelected = selectDashboardUrgentAccount([churnedCritical, healthyWhale, insufficient], null, 'ws-dash');
    assert.equal(emptySelected, null);

    // When authoritative server brief is empty, urgent banner MUST be null even if stale customer array has critical rows
    const emptyBrief: WeeklyAttentionBrief = buildWeeklyAttentionBrief({
      customers: [healthyWhale],
      workspaceId: 'ws-dash'
    });
    const fromEmptyBrief = selectDashboardUrgentAccount([activeAtRisk], emptyBrief, 'ws-dash');
    assert.equal(fromEmptyBrief, null);
  });
});

describe('Phase 3 & 5 Backend Persistence, Brief Refresh on Mutations & Workspace Isolation', () => {
  let tokenA = '';
  let workspaceA = '';
  let tokenB = '';
  let workspaceB = '';
  let scenarioPath = '';

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-weekly-fixes-'));
    scenarioPath = writePostHogStubPreload(tempDataDir);
    const preloadPath = path.join(tempDataDir, 'posthog-stub-preload.mjs');
    await startServer(tempDataDir, preloadPath);

    const signupA = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.88.0.1' },
      body: {
        fullName: 'Phase Owner A',
        companyName: 'Alpha Phase SaaS',
        email: 'phase.owner.a@example.com',
        password: 'StrongPhasePass!1',
        confirmPassword: 'StrongPhasePass!1',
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
      headers: { 'x-forwarded-for': '10.88.0.2' },
      body: {
        fullName: 'Phase Owner B',
        companyName: 'Beta Phase SaaS',
        email: 'phase.owner.b@example.com',
        password: 'StrongPhasePass!2',
        confirmPassword: 'StrongPhasePass!2',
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
    await stopServer();
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('6. False-alert action persists through PATCH /api/customers/:id, survives reload, and removes account from weekly brief', async () => {
    const createRes = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'False Alert Candidate',
        customerId: 'false-alert-1',
        email: 'falsealert@alpha.test',
        mrr: 900,
        paymentStatus: 'Failed',
        ticketsLast30Days: 4,
        lastLoginDate: new Date(Date.now() - 25 * 86400000).toISOString()
      }
    });
    assert.equal(createRes.status, 200);
    const custId = createRes.data.customer.id;

    // Generate brief -> should contain False Alert Candidate
    const genBefore = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: tokenA,
      body: { tone: 'Empathetic' }
    });
    assert.equal(genBefore.status, 200);
    assert.ok(genBefore.data.brief.top5.some((p: any) => p.customer.id === custId));

    // Persist false alert via existing authorized PATCH endpoint (same call ActionQueueView uses)
    const patchRes = await apiJson(`/api/customers/${encodeURIComponent(custId)}`, {
      method: 'PATCH',
      token: tokenA,
      body: {
        status: 'saved',
        savedNotes: 'Flagged as false alert from Action Queue'
      }
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.status, 'saved');
    assert.equal(patchRes.data.savedNotes, 'Flagged as false alert from Action Queue');

    // Weekly brief MUST immediately drop False Alert Candidate
    const briefAfter = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefAfter.status, 200);
    assert.ok(!briefAfter.data.brief.top5.some((p: any) => p.customer.id === custId));
    assert.equal(briefAfter.data.brief.top5.length, 0);

    // Cross-workspace tenant cannot patch Workspace A customer
    const crossPatch = await apiJson(`/api/customers/${encodeURIComponent(custId)}`, {
      method: 'PATCH',
      token: tokenB,
      body: { status: 'active' }
    });
    assert.equal(crossPatch.status, 404);
  });

  test('8 & 9. POST /api/churn/predict and POST /api/churn/recommend refresh persisted workspace weekly brief', async () => {
    const createRes = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Predict Recommend Co',
        customerId: 'pred-rec-1',
        email: 'predrec@alpha.test',
        mrr: 1200,
        paymentStatus: 'Failed',
        ticketsLast30Days: 3,
        lastLoginDate: new Date(Date.now() - 20 * 86400000).toISOString()
      }
    });
    assert.equal(createRes.status, 200);
    const custId = createRes.data.customer.id;

    // Predict churn
    const predictRes = await apiJson('/api/churn/predict', {
      method: 'POST',
      token: tokenA,
      body: { customerId: custId }
    });
    assert.equal(predictRes.status, 200);
    assert.equal(predictRes.data.success, true);

    const briefAfterPredict = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefAfterPredict.status, 200);
    const entryAfterPredict = briefAfterPredict.data.brief.top5.find((p: any) => p.customer.id === custId);
    assert.ok(entryAfterPredict, 'Brief must include account after /api/churn/predict');
    assert.equal(entryAfterPredict.riskScore, predictRes.data.analysis.riskScore);
    assert.equal(entryAfterPredict.customer.lastAnalyzedAt !== undefined, true);

    // Recommend retention
    const recommendRes = await apiJson('/api/churn/recommend', {
      method: 'POST',
      token: tokenA,
      body: { customerId: custId }
    });
    assert.equal(recommendRes.status, 200);
    assert.equal(recommendRes.data.success, true);

    const briefAfterRec = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefAfterRec.status, 200);
    const entryAfterRec = briefAfterRec.data.brief.top5.find((p: any) => p.customer.id === custId);
    assert.ok(entryAfterRec, 'Brief must include account after /api/churn/recommend');
    assert.equal(
      entryAfterRec.customer.recommendedAction,
      recommendRes.data.recommendation.action,
      'Brief must reflect updated recommendedAction persisted by /api/churn/recommend'
    );
  });

  test('10, 11, 12. Integration sync and usage-intelligence sync refresh persisted weekly brief with strict workspace isolation', async () => {
    // Seed a healthy Workspace A account that will match PostHog events
    const syncCust = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Sync Target Co',
        customerId: 'sync-target-1',
        email: 'sync.target@alpha.test',
        mrr: 1500,
        paymentStatus: 'Current',
        lastLoginDate: new Date(Date.now() - 1 * 86400000).toISOString(),
        ticketsLast30Days: 0
      }
    });
    assert.equal(syncCust.status, 200);

    // Seed Workspace B private account to verify isolation throughout sync refreshes
    const betaCust = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenB,
      body: {
        name: 'Beta Isolated Co',
        customerId: 'beta-iso-1',
        email: 'private@beta.test',
        mrr: 2000,
        paymentStatus: 'Failed',
        ticketsLast30Days: 4,
        lastLoginDate: new Date(Date.now() - 28 * 86400000).toISOString()
      }
    });
    assert.equal(betaCust.status, 200);

    // Connect PostHog in Workspace A (initially healthy events)
    fs.writeFileSync(scenarioPath, JSON.stringify({ mode: 'healthy', email: 'sync.target@alpha.test' }), 'utf8');
    const connectRes = await apiJson('/api/integrations/posthog/connect', {
      method: 'POST',
      token: tokenA,
      body: {
        host: 'us',
        apiKey: 'phx_test_personal_key_123456',
        projectId: '101',
        periodDays: 30
      }
    });
    assert.equal(connectRes.status, 200);
    assert.equal(connectRes.data.success, true);

    // Confirm Sync Target Co is NOT yet flagged as severe contraction before sync
    const briefBeforeSync = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefBeforeSync.status, 200);
    const beforeSyncEntry = briefBeforeSync.data.brief.top5.find((p: any) => p.customer.email === 'sync.target@alpha.test');
    assert.equal(beforeSyncEntry, undefined, 'Healthy PostHog account should not be in weekly brief before contraction sync');

    // Test 10: POST /api/integrations/sync with severe usage contraction
    fs.writeFileSync(scenarioPath, JSON.stringify({ mode: 'severe_drop', email: 'sync.target@alpha.test' }), 'utf8');
    const intSyncRes = await apiJson('/api/integrations/sync', {
      method: 'POST',
      token: tokenA,
      body: { integrationId: 'posthog' }
    });
    assert.equal(intSyncRes.status, 200);
    assert.equal(intSyncRes.data.success, true);

    const briefAfterIntSync = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefAfterIntSync.status, 200);
    const afterIntSyncEntry = briefAfterIntSync.data.brief.top5.find((p: any) => p.customer.email === 'sync.target@alpha.test');
    assert.ok(afterIntSyncEntry, 'Weekly brief MUST refresh and include account after POST /api/integrations/sync');
    assert.equal(afterIntSyncEntry.customer.analyticsSummary?.providerId, 'posthog');

    // Test 11: POST /api/analytics/usage-intelligence/sync with second account contraction
    const usageCust = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Usage Target Co',
        customerId: 'usage-target-1',
        email: 'usage.target@alpha.test',
        mrr: 1800,
        paymentStatus: 'Current',
        lastLoginDate: new Date(Date.now() - 1 * 86400000).toISOString(),
        ticketsLast30Days: 0
      }
    });
    assert.equal(usageCust.status, 200);

    fs.writeFileSync(scenarioPath, JSON.stringify({ mode: 'usage_sync_drop', email: 'usage.target@alpha.test' }), 'utf8');
    const usageSyncRes = await apiJson('/api/analytics/usage-intelligence/sync', {
      method: 'POST',
      token: tokenA,
      body: { periodDays: 30, providerId: 'posthog' }
    });
    assert.equal(usageSyncRes.status, 200);
    assert.ok(usageSyncRes.data.syncedCount > 0);

    const briefAfterUsageSync = await apiJson('/api/briefs/weekly', { token: tokenA });
    assert.equal(briefAfterUsageSync.status, 200);
    const afterUsageEntry = briefAfterUsageSync.data.brief.top5.find((p: any) => p.customer.email === 'usage.target@alpha.test');
    assert.ok(afterUsageEntry, 'Weekly brief MUST refresh and include account after POST /api/analytics/usage-intelligence/sync');
    assert.equal(afterUsageEntry.customer.analyticsSummary?.providerId, 'posthog');

    // Test 12: Workspace isolation remains strictly intact
    const briefB = await apiJson('/api/briefs/weekly', { token: tokenB });
    assert.equal(briefB.status, 200);
    assert.equal(briefB.data.brief.workspaceId, workspaceB);
    assert.equal(briefB.data.brief.top5.length, 1);
    assert.equal(briefB.data.brief.top5[0].customer.email, 'private@beta.test');
    assert.ok(!JSON.stringify(briefB.data.brief).includes('alpha.test'));
    assert.ok(!JSON.stringify(briefAfterUsageSync.data.brief).includes('private@beta.test'));
  });
});
