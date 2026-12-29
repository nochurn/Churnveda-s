import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Customer } from '../src/types.ts';
import { computeAnalyticsAwareRiskScore } from '../server/analyticsScoring.ts';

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
  throw new Error(`Feedback test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
}

async function apiRequest(
  endpoint: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: any; rawText: string; headers: Headers }> {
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
  return { status: res.status, data, rawText, headers: res.headers };
}

function makeCustomer(overrides: Partial<Customer>): Customer {
  return {
    id: 'cust-fb-1',
    name: 'Cadence SaaS',
    email: 'ops@cadence.example',
    companyDomain: 'cadence.example',
    plan: 'Growth',
    mrr: 400,
    ltv: 4800,
    customerSince: '2025-01-10',
    lastLoginDays: 2,
    openTicketsCount: 0,
    paymentStatus: 'Current',
    usageTrendPercentage: 0,
    emailOpenRate: 40,
    riskScore: 20,
    riskCategory: 'Low',
    topFactors: [],
    churnProbability: { day30: 14, day60: 17, day90: 20 },
    recommendedAction: 'Monitor baseline',
    lastAnalyzedAt: new Date().toISOString(),
    isAiAnalyzed: false,
    supportTickets: [],
    paymentHistory: [],
    loginHistory: [],
    riskTrend: [],
    status: 'active',
    workspaceId: 'ws-test',
    ...overrides
  };
}

describe('Customer Feedback Loop, Early-Access Onboarding & Honest Risk Scoring', () => {
  let tokenA = '';
  let tokenB = '';
  let workspaceA = '';
  let workspaceB = '';
  let createdFeedbackId = '';
  let assumptionFeedbackId = '';

  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempServerDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-feedback-srv-'));

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: tempServerDataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      RAZORPAY_KEY_ID: 'rzp_test_feedback_only',
      RAZORPAY_KEY_SECRET: 'feedback_secret_not_real',
      RAZORPAY_WEBHOOK_SECRET: 'feedback_webhook_not_real',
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

    const signupA = await apiRequest('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.55.0.1' },
      body: {
        fullName: 'Maya Founder',
        companyName: 'Founding Team Alpha',
        email: 'maya.alpha@example.com',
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

    const signupB = await apiRequest('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.55.0.2' },
      body: {
        fullName: 'Ravi Peer',
        companyName: 'Founding Team Beta',
        email: 'ravi.beta@example.com',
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
    if (tempServerDataDir && fs.existsSync(tempServerDataDir)) {
      fs.rmSync(tempServerDataDir, { recursive: true, force: true });
    }
  });

  test('1. Insufficient Data never leaks stale CSV riskScore and labels probability basis honestly', () => {
    const staleCustomer = makeCustomer({
      id: 'cust-stale',
      mrr: 0,
      riskScore: 78,
      lastLoginDays: 0,
      usageTrendPercentage: 0,
      openTicketsCount: 0,
      paymentStatus: 'Current',
      paymentHistory: [],
      loginHistory: [],
      supportTickets: []
    });
    const result = computeAnalyticsAwareRiskScore(staleCustomer, null);
    assert.equal(result.riskCategory, 'Insufficient Data');
    assert.equal(result.riskConfidence, 'Insufficient Data');
    assert.equal(result.riskScore, 0);
    assert.equal(result.riskScoreDelta, -78);
    assert.equal(result.probabilityBasis, 'heuristic_rule_based_not_calibrated');
    assert.deepEqual(result.churnProbability, { day30: 0, day60: 0, day90: 0 });
  });

  test('2. Onboarding account (<=30d) is differentiated from established-customer churn', () => {
    const signup10DaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
    const newAccount = makeCustomer({
      id: 'cust-new',
      signup_date: signup10DaysAgo,
      customerSince: signup10DaysAgo,
      last_login_days_ago: 16,
      lastLoginDays: 16,
      usageTrendPercentage: -40,
      paymentStatus: 'Current',
      mrr: 299
    });
    const result = computeAnalyticsAwareRiskScore(newAccount, null);
    assert.equal(result.lifecycleStage, 'onboarding_activation');
    assert.equal(result.probabilityBasis, 'heuristic_rule_based_not_calibrated');
    assert.match(result.usageBaselineNote, /onboarding\/activation/i);
    assert.equal(result.recommendedAction, 'Offer guided onboarding session to help the team reach first value');
    assert.ok(result.topFactors.some((f) => /onboarding/i.test(f.factor)));
  });

  test('3. Steady low-volume monthly-cadence customer is not falsely penalized for 20-day inactivity', () => {
    const establishedStart = new Date(Date.now() - 180 * 86400000).toISOString();
    const monthlyAccount = makeCustomer({
      id: 'cust-monthly',
      signup_date: establishedStart,
      customerSince: establishedStart,
      lastLoginDays: 20,
      paymentStatus: 'Current',
      mrr: 199,
      riskScore: 18
    });
    const result = computeAnalyticsAwareRiskScore(monthlyAccount, {
      id: 'm-monthly',
      workspace_id: 'ws-test',
      provider_id: 'posthog',
      customer_id: 'cust-monthly',
      customer_name: 'Monthly Co',
      external_identity: 'ops@monthly.example',
      identity_match_method: 'email',
      period_days: 30,
      events_current: 4,
      events_previous: 4,
      usage_change_percent: 0,
      wau_current: 1,
      wau_previous: 1,
      active_features_count: 2,
      previous_active_features_count: 2,
      last_active_at: new Date(Date.now() - 20 * 86400000).toISOString(),
      declining_features_json: [],
      missed_workflows_json: [],
      synced_at: new Date().toISOString()
    });
    assert.equal(result.lifecycleStage, 'established');
    assert.equal(result.probabilityBasis, 'heuristic_rule_based_not_calibrated');
    assert.equal(result.riskCategory, 'Low');
    assert.ok(result.riskScore <= 25, `Expected Low risk without inactivity false positive, got ${result.riskScore}`);
    assert.ok(!result.topFactors.some((f) => /quiet for 20|no product activity/i.test(f.factor)));
  });

  test('4. Early-access onboarding profile requires auth and persists per workspace', async () => {
    const guest = await apiRequest('/api/early-access/profile');
    assert.equal(guest.status, 401);

    const saveA = await apiRequest('/api/early-access/profile', {
      method: 'PUT',
      token: tokenA,
      body: {
        onboarding_stage: 'active_collaboration',
        retention_workflow_notes: 'Weekly founder review of inactive annual accounts',
        primary_churn_pain: 'Late discovery of silent disengagement',
        data_sources_used: 'CSV, PostHog',
        success_definition: 'Spot dropping accounts 3 weeks earlier',
        check_in_cadence: 'weekly'
      }
    });
    assert.equal(saveA.status, 200);
    assert.equal(saveA.data.profile.onboarding_stage, 'active_collaboration');
    assert.equal(saveA.data.profile.retention_workflow_notes, 'Weekly founder review of inactive annual accounts');

    const getA = await apiRequest('/api/early-access/profile', { token: tokenA });
    assert.equal(getA.status, 200);
    assert.equal(getA.data.profile.primary_churn_pain, 'Late discovery of silent disengagement');

    const getB = await apiRequest('/api/early-access/profile', { token: tokenB });
    assert.equal(getB.status, 200);
    assert.equal(getB.data.profile.retention_workflow_notes, '');
    assert.equal(getB.data.profile.onboarding_stage, 'onboarding');
  });

  test('5. Feedback register enforces auth, validates inputs, separates assumptions, isolates workspaces, tracks release loop & exports safe CSV', async () => {
    const unauth = await apiRequest('/api/feedback');
    assert.equal(unauth.status, 401);

    const emptyErr = await apiRequest('/api/feedback', {
      method: 'POST',
      token: tokenA,
      body: { exact_statement: '   ' }
    });
    assert.equal(emptyErr.status, 400);

    // Validated customer statement with formula-injection attempt to verify CSV export neutralization
    const createValidated = await apiRequest('/api/feedback', {
      method: 'POST',
      token: tokenA,
      body: {
        source: 'onboarding_call',
        is_validated_customer_request: true,
        exact_statement: '=CMD("calc") Monthly teams should not be flagged as quiet after 20 days.',
        underlying_problem: 'False positives for low-cadence billing/reporting accounts.',
        current_limitation: 'Inactivity penalty fired regardless of stable baseline.',
        expected_outcome: 'Quiet monthly customers stay Low risk unless cadence drops.',
        evidence_strength: 'repeated_pattern',
        product_area: 'risk_scoring',
        priority: 'P0'
      }
    });
    assert.equal(createValidated.status, 201);
    createdFeedbackId = createValidated.data.item.id;
    assert.equal(createValidated.data.item.is_validated_customer_request, true);
    assert.equal(createValidated.data.item.released_at, null);
    assert.equal(createValidated.data.item.customer_notified_at, null);

    // Internal assumption item
    const createAssumption = await apiRequest('/api/feedback', {
      method: 'POST',
      token: tokenA,
      body: {
        source: 'internal_assumption',
        is_validated_customer_request: false,
        exact_statement: 'Teams might want a Slack digest before weekly reviews.',
        evidence_strength: 'unvalidated_assumption',
        product_area: 'integrations',
        priority: 'P2'
      }
    });
    assert.equal(createAssumption.status, 201);
    assumptionFeedbackId = createAssumption.data.item.id;
    assert.equal(createAssumption.data.item.is_validated_customer_request, false);

    // Filtering separates customer requests from internal assumptions
    const onlyValidated = await apiRequest('/api/feedback?validated=true', { token: tokenA });
    assert.equal(onlyValidated.status, 200);
    assert.equal(onlyValidated.data.items.length, 1);
    assert.equal(onlyValidated.data.items[0].id, createdFeedbackId);

    const onlyAssumptions = await apiRequest('/api/feedback?validated=false', { token: tokenA });
    assert.equal(onlyAssumptions.status, 200);
    assert.equal(onlyAssumptions.data.items.length, 1);
    assert.equal(onlyAssumptions.data.items[0].id, assumptionFeedbackId);

    // Workspace B cannot see, modify, or delete Workspace A items (even with forged x-workspace-id header)
    const listB = await apiRequest('/api/feedback', {
      token: tokenB,
      headers: { 'x-workspace-id': workspaceA }
    });
    assert.ok(listB.status === 403 || (listB.status === 200 && listB.data.items.length === 0));

    const patchB = await apiRequest(`/api/feedback/${createdFeedbackId}`, {
      method: 'PATCH',
      token: tokenB,
      body: { status: 'released' }
    });
    assert.equal(patchB.status, 404);

    const delB = await apiRequest(`/api/feedback/${createdFeedbackId}`, {
      method: 'DELETE',
      token: tokenB
    });
    assert.equal(delB.status, 404);

    // Release loop stamps released_at & customer_notified_at and tracks problem_solved
    const patchRelease = await apiRequest(`/api/feedback/${createdFeedbackId}`, {
      method: 'PATCH',
      token: tokenA,
      body: {
        status: 'released',
        release_status: 'released',
        mark_customer_notified: true,
        follow_up_feedback: 'Confirmed false positives stopped on monthly accounts.',
        problem_solved: 'yes'
      }
    });
    assert.equal(patchRelease.status, 200);
    assert.ok(patchRelease.data.item.released_at, 'Expected released_at timestamp');
    assert.ok(patchRelease.data.item.customer_notified_at, 'Expected customer_notified_at timestamp');
    assert.equal(patchRelease.data.item.problem_solved, 'yes');

    // CSV export neutralizes leading formula characters with single quote
    const exportCsv = await apiRequest('/api/feedback/export', { token: tokenA });
    assert.equal(exportCsv.status, 200);
    assert.match(exportCsv.headers.get('content-type') || '', /text\/csv/);
    assert.match(exportCsv.rawText, /'=CMD/);

    // Delete works once and returns 404 on repeat
    const delA = await apiRequest(`/api/feedback/${assumptionFeedbackId}`, {
      method: 'DELETE',
      token: tokenA
    });
    assert.equal(delA.status, 200);
    const delAgain = await apiRequest(`/api/feedback/${assumptionFeedbackId}`, {
      method: 'DELETE',
      token: tokenA
    });
    assert.equal(delAgain.status, 404);
  });
});
