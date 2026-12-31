import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Customer, RetentionMessage } from '../src/types';
import {
  WEEKLY_TOP_LIMIT,
  assessUrgency,
  buildWeeklyAttentionBrief,
  computeUnifiedPriorityScore,
  evaluatesCustomerForWeeklyAttention,
  resolveAnalysisOrigin
} from '../src/utils/weeklyAttentionEngine';
import { identifyTop5Priorities } from '../src/utils/aiEmployeeEngine';
import { calculateHealthPillars, calculatePriorityScore } from '../src/utils/retentionEngine';
import { computeAnalyticsAwareRiskScore } from '../server/analyticsScoring';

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
      // retry until server boots
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Weekly Top 5 test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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

async function startServer(dataDir: string): Promise<void> {
  testPort = await getFreePort();
  baseUrl = `http://127.0.0.1:${testPort}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  serverProc = spawn(tsxBin, ['server.ts'], {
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

describe('Improvement #1: Weekly Top 5 Attention Engine (Unit Guarantees)', () => {
  test('1-5. Excludes healthy high-MRR, Insufficient Data, saved, and churned accounts while prioritizing critical low-MRR accounts', () => {
    const customers: Customer[] = [
      makeCustomer({
        id: 'healthy-whale',
        name: 'Healthy Enterprise Whale',
        mrr: 50000,
        riskScore: 12,
        riskCategory: 'Low',
        paymentStatus: 'Current',
        lastLoginDays: 1,
        openTicketsCount: 0,
        usageTrendPercentage: 18,
        status: 'active'
      }),
      makeCustomer({
        id: 'insufficient-whale',
        name: 'Untracked Corp',
        mrr: 25000,
        riskScore: 0,
        riskCategory: 'Insufficient Data',
        riskConfidence: 'Insufficient Data',
        scoringSource: 'insufficient-data',
        status: 'active'
      }),
      makeCustomer({
        id: 'saved-acct',
        name: 'Saved Startup',
        mrr: 4000,
        riskScore: 92,
        riskCategory: 'Critical',
        paymentStatus: 'Failed',
        status: 'saved'
      }),
      makeCustomer({
        id: 'churned-acct',
        name: 'Already Churned',
        mrr: 4500,
        riskScore: 95,
        riskCategory: 'Critical',
        paymentStatus: 'Failed',
        status: 'churned'
      }),
      makeCustomer({
        id: 'critical-smb',
        name: 'Critical SMB',
        mrr: 199,
        riskScore: 89,
        riskCategory: 'Critical',
        paymentStatus: 'Failed',
        lastLoginDays: 24,
        openTicketsCount: 3,
        usageTrendPercentage: -62,
        status: 'active'
      })
    ];

    const brief = buildWeeklyAttentionBrief({ customers, workspaceId: 'ws-unit' });

    assert.equal(brief.top5.length, 1);
    assert.equal(brief.top5[0].customer.id, 'critical-smb');
    assert.equal(brief.qualifyingCount, 1);
    assert.equal(brief.excludedCounts.healthyLowRisk, 1);
    assert.equal(brief.excludedCounts.insufficientData, 1);
    assert.equal(brief.excludedCounts.saved, 1);
    assert.equal(brief.excludedCounts.churned, 1);
    assert.match(brief.subtitle, /only 1 account/i);
    assert.match(brief.insufficientDataNotice || '', /1 account was excluded due to Insufficient Data/i);
  });

  test('6. renewalDaysLeft === 0 triggers Immediate (Act today) urgency without falsy zero bug', () => {
    const renewingToday = makeCustomer({
      id: 'renew-zero',
      name: 'Zero-Day Renewal Account',
      mrr: 600,
      riskScore: 68,
      riskCategory: 'High',
      renewalDaysLeft: 0,
      usageTrendPercentage: -25,
      lastLoginDays: 10
    });

    const urgency = assessUrgency(renewingToday);
    assert.equal(urgency.level, 'immediate');
    assert.equal(urgency.label, 'Immediate');
    assert.equal(urgency.actionWindow, 'Act today');
    assert.match(urgency.primaryReason, /today|overdue/i);

    const qual = evaluatesCustomerForWeeklyAttention(renewingToday);
    assert.equal(qual.qualifies, true);
  });

  test('7. Renewal proximity alone never inflates churn risk score or churn probability', () => {
    const baseMetrics = {
      id: 'renewal-invariance',
      name: 'Baseline Customer',
      mrr: 1200,
      paymentStatus: 'Current' as const,
      lastLoginDays: 14,
      openTicketsCount: 2,
      usageTrendPercentage: -30,
      emailOpenRate: 25
    };

    const dueTomorrow = computeAnalyticsAwareRiskScore(
      makeCustomer({ ...baseMetrics, renewalDaysLeft: 1 })
    );
    const dueIn90Days = computeAnalyticsAwareRiskScore(
      makeCustomer({ ...baseMetrics, renewalDaysLeft: 90 })
    );

    assert.equal(dueTomorrow.riskScore, dueIn90Days.riskScore);
    assert.deepEqual(dueTomorrow.churnProbability, dueIn90Days.churnProbability);
    assert.equal(dueTomorrow.urgencyLabel, 'Immediate');
    assert.equal(dueTomorrow.actionWindow, 'Act today');
    assert.notEqual(dueIn90Days.urgencyLabel, 'Immediate');
  });

  test('8 & 9. Cross-view consistency, hard max-5 cap, and exact <5 count with no padding', () => {
    const candidates: Customer[] = Array.from({ length: 8 }).map((_, idx) =>
      makeCustomer({
        id: `risk-${idx + 1}`,
        name: `At Risk Co ${idx + 1}`,
        mrr: 500 + idx * 100,
        riskScore: 65 + idx * 3,
        riskCategory: 65 + idx * 3 >= 86 ? 'Critical' : 'High',
        lastLoginDays: 18 + idx,
        openTicketsCount: idx >= 6 ? 3 : 1,
        paymentStatus: idx === 7 ? 'Failed' : 'Current'
      })
    );

    const brief = buildWeeklyAttentionBrief({ customers: candidates, workspaceId: 'ws-cap' });
    const legacyTop = identifyTop5Priorities(candidates, 'Empathetic', [], 50); // even if passed 50!
    const queueRanked = [...candidates]
      .filter((c) => evaluatesCustomerForWeeklyAttention(c).qualifies)
      .sort((a, b) => calculatePriorityScore(b) - calculatePriorityScore(a))
      .slice(0, WEEKLY_TOP_LIMIT);

    assert.equal(brief.top5.length, 5);
    assert.equal(legacyTop.length, 5);
    assert.deepEqual(
      brief.top5.map((p) => p.customer.id),
      legacyTop.map((p) => p.customer.id)
    );
    assert.deepEqual(
      brief.top5.map((p) => p.customer.id),
      queueRanked.map((c) => c.id)
    );

    // Check MRR tie-breaker stays bounded and never overrides real severity difference
    const highRiskLowerMrr = candidates.find((c) => c.id === 'risk-8')!;
    const mediumRiskWhale = makeCustomer({
      id: 'medium-whale',
      name: 'Medium Whale',
      mrr: 99000,
      riskScore: 45,
      riskCategory: 'Medium',
      paymentStatus: 'Current',
      lastLoginDays: 8,
      openTicketsCount: 0,
      usageTrendPercentage: -12
    });
    const scoreHighRisk = computeUnifiedPriorityScore(
      highRiskLowerMrr,
      assessUrgency(highRiskLowerMrr),
      evaluatesCustomerForWeeklyAttention(highRiskLowerMrr).acuteOverride
    );
    const scoreMediumWhale = computeUnifiedPriorityScore(
      mediumRiskWhale,
      assessUrgency(mediumRiskWhale),
      evaluatesCustomerForWeeklyAttention(mediumRiskWhale).acuteOverride
    );
    assert.ok(scoreHighRisk > scoreMediumWhale);

    // Less than 5 qualifying accounts -> never padded
    const smallBrief = buildWeeklyAttentionBrief({
      customers: [
        candidates[0],
        candidates[1],
        makeCustomer({ id: 'healthy-pad-candidate', riskScore: 10, riskCategory: 'Low', mrr: 9000 })
      ],
      workspaceId: 'ws-small'
    });
    assert.equal(smallBrief.top5.length, 2);
    assert.match(smallBrief.subtitle, /Showing 2 of 5 max weekly slots/i);
  });

  test('10. Missing telemetry metrics are never fabricated and analysisOrigin distinguishes rule engine from Gemini AI', () => {
    const bareCustomer = makeCustomer({
      id: 'bare-1',
      name: 'Bare Account',
      mrr: 0,
      lastLoginDays: undefined as any,
      openTicketsCount: undefined as any,
      usageTrendPercentage: undefined as any,
      emailOpenRate: undefined as any,
      paymentStatus: 'Current',
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      riskConfidence: 'Insufficient Data',
      scoringSource: 'insufficient-data',
      isAiAnalyzed: false,
      analyticsSummary: undefined
    });

    const pillars = calculateHealthPillars(bareCustomer);
    assert.equal(pillars.productScore, null);
    assert.equal(pillars.supportScore, null);
    assert.equal(pillars.engagementScore, null);
    assert.equal(pillars.relationshipScore, null);

    const originRule = resolveAnalysisOrigin(
      makeCustomer({
        scoringSource: 'rule-based-fallback',
        isAiAnalyzed: true // even if an old record had isAiAnalyzed true alongside rule-based-fallback!
      })
    );
    assert.equal(originRule.origin, 'deterministic_rules');
    assert.equal(originRule.label, 'Deterministic Rule Engine');

    const originGemini = resolveAnalysisOrigin(
      makeCustomer({
        scoringSource: 'gemini-3.1-flash-lite',
        isAiAnalyzed: true
      })
    );
    assert.equal(originGemini.origin, 'gemini_ai');
  });
});

describe('Improvement #1: Weekly Top 5 Server Persistence, Restart Survival, Multi-Tenant Isolation & Draft Preservation', () => {
  let tokenOwnerA = '';
  let workspaceA = '';
  const emailOwnerA = 'weekly.owner.a@example.com';
  const passwordOwnerA = 'StrongWeeklyPass!1';

  let tokenOwnerB = '';
  let workspaceB = '';

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-weekly-top5-'));
    await startServer(tempDataDir);

    const signupA = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.77.0.1' },
      body: {
        fullName: 'Owner Alpha',
        companyName: 'Alpha SaaS',
        email: emailOwnerA,
        password: passwordOwnerA,
        confirmPassword: passwordOwnerA,
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupA.status, 201);
    tokenOwnerA = signupA.data.token;
    workspaceA = signupA.data.user.workspaceId;

    const signupB = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.77.0.2' },
      body: {
        fullName: 'Owner Beta',
        companyName: 'Beta SaaS',
        email: 'weekly.owner.b@example.com',
        password: 'StrongWeeklyPass!2',
        confirmPassword: 'StrongWeeklyPass!2',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupB.status, 201);
    tokenOwnerB = signupB.data.token;
    workspaceB = signupB.data.user.workspaceId;
    assert.notEqual(workspaceA, workspaceB);
  });

  after(async () => {
    await stopServer();
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('10B. Manual minimal customer does not fabricate fake defaults & CSV renewal date does not inflate riskScore', async () => {
    const manualMinimal = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        name: 'Minimal Untracked Account',
        customerId: 'min-untracked-1',
        email: 'min.untracked@example.com',
        mrr: 500
      }
    });
    assert.equal(manualMinimal.status, 200);
    assert.equal(manualMinimal.data.customer.riskCategory, 'Insufficient Data');
    assert.equal(manualMinimal.data.customer.riskConfidence, 'Insufficient Data');
    assert.equal(manualMinimal.data.customer.analysisOrigin, 'insufficient_data');
    assert.notEqual(manualMinimal.data.customer.scoringSource, 'gemini-3.1-flash-lite');

    // CSV import with identical behavioral risk signals but 1d renewal vs 90d renewal
    const tomorrow = new Date(Date.now() + 1 * 86400000).toISOString().split('T')[0];
    const farFuture = new Date(Date.now() + 90 * 86400000).toISOString().split('T')[0];
    const csvPayload = [
      'name,email,plan,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status,renewal_date',
      `Renewal Urgent Co,renew.urgent@example.com,Growth,450,2025-02-01,15,2,Current,${tomorrow}`,
      `Renewal Calm Co,renew.calm@example.com,Growth,450,2025-02-01,15,2,Current,${farFuture}`
    ].join('\n');

    const importRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: csvPayload,
        fileType: 'csv',
        fileName: 'renewal-check.csv',
        importValidOnly: true,
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.importedCount, 2);

    const listRes = await apiJson('/api/customers?limit=50', { token: tokenOwnerA });
    assert.equal(listRes.status, 200);
    const urgentCust = listRes.data.customers.find((c: any) => c.email === 'renew.urgent@example.com');
    const calmCust = listRes.data.customers.find((c: any) => c.email === 'renew.calm@example.com');
    assert.ok(urgentCust && calmCust);
    assert.equal(urgentCust.riskScore, calmCust.riskScore, 'Renewal proximity must not inflate CSV riskScore');
    assert.equal(urgentCust.urgencyLabel, 'Immediate');
    assert.notEqual(calmCust.urgencyLabel, 'Immediate');
  });

  test('11, 12, 13. Weekly brief persists across restart & sessions, enforces workspace isolation, and preserves approved/sent drafts', async () => {
    // Seed rich Workspace A portfolio (>5 candidates + healthy whale + saved + churned + insufficient data)
    const todayIso = new Date().toISOString().split('T')[0];
    const csvA = [
      'name,email,plan,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status,usage_trend,renewal_date,status',
      `Healthy Giant,giant@alpha.test,Enterprise,95000,2025-01-10,1,0,Current,20,,active`,
      `Critical Rescue Co,rescue@alpha.test,Growth,280,2025-01-10,28,4,Failed,-70,${todayIso},active`,
      `High Friction Co,friction@alpha.test,Growth,1100,2025-01-10,22,3,Current,-48,,active`,
      `Support Spike Co,support@alpha.test,Starter,350,2025-01-10,16,3,Current,-30,,active`,
      `Quiet Decline Co,quiet@alpha.test,Growth,800,2025-01-10,25,1,Retried,-40,,active`,
      `Late Warning Co,late@alpha.test,Growth,750,2025-01-10,19,2,Current,-28,,active`,
      `Saved Loyal Co,saved@alpha.test,Enterprise,4000,2025-01-10,30,5,Failed,-80,,saved`,
      `Churned Co,churned@alpha.test,Enterprise,4500,2025-01-10,30,5,Failed,-80,,churned`
    ].join('\n');

    const impA = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: csvA,
        fileType: 'csv',
        fileName: 'alpha-portfolio.csv',
        importValidOnly: true,
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(impA.status, 200);
    assert.equal(impA.data.importedCount, 8);

    // Mark Saved Loyal Co as saved and Churned Co as churned via real PATCH endpoint
    const listResA = await apiJson('/api/customers?limit=50', { token: tokenOwnerA });
    const savedRow = listResA.data.customers.find((c: any) => c.email === 'saved@alpha.test');
    const churnedRow = listResA.data.customers.find((c: any) => c.email === 'churned@alpha.test');
    assert.ok(savedRow && churnedRow);
    const patchSaved = await apiJson(`/api/customers/${encodeURIComponent(savedRow.id)}`, {
      method: 'PATCH',
      token: tokenOwnerA,
      body: { status: 'saved', savedNotes: 'Saved by CSM call' }
    });
    assert.equal(patchSaved.status, 200);
    const patchChurned = await apiJson(`/api/customers/${encodeURIComponent(churnedRow.id)}`, {
      method: 'PATCH',
      token: tokenOwnerA,
      body: { status: 'churned' }
    });
    assert.equal(patchChurned.status, 200);

    // Seed Workspace B with a different single customer
    const impB = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenOwnerB,
      body: {
        name: 'Beta Private Account',
        customerId: 'beta-private-1',
        email: 'secret@beta.test',
        mrr: 1400,
        paymentStatus: 'Failed',
        ticketsLast30Days: 4,
        lastLoginDate: new Date(Date.now() - 25 * 86400000).toISOString()
      }
    });
    assert.equal(impB.status, 200);

    // Generate Workspace A weekly brief
    const genA = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: tokenOwnerA,
      body: { tone: 'Empathetic', senderName: 'Maya' }
    });
    assert.equal(genA.status, 200);
    assert.equal(genA.data.success, true);

    const briefA = genA.data.brief;
    assert.equal(briefA.top5.length, 5);
    assert.equal(briefA.workspaceId, workspaceA);
    assert.ok(!briefA.top5.some((p: any) => p.customer.email === 'giant@alpha.test'));
    assert.ok(!briefA.top5.some((p: any) => p.customer.email === 'saved@alpha.test'));
    assert.ok(!briefA.top5.some((p: any) => p.customer.email === 'churned@alpha.test'));
    assert.ok(!briefA.top5.some((p: any) => p.customer.email === 'min.untracked@example.com'));
    assert.equal(briefA.top5[0].customer.email, 'rescue@alpha.test');
    assert.equal(briefA.top5[0].urgencyLabel, 'Immediate');
    assert.equal(briefA.top5[0].analysisOrigin, 'deterministic_rules');

    // Approve email draft for top customer on server
    const topCust = briefA.top5[0].customer;
    const msgId = `msg-em-${topCust.id}-approved`;
    const approveRes = await apiJson(`/api/messages/${encodeURIComponent(msgId)}/approve`, {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        channel: 'email',
        customerId: topCust.id,
        recipientEmail: topCust.email,
        subject: briefA.top5[0].emailSubject,
        content: briefA.top5[0].emailDraft
      }
    });
    assert.equal(approveRes.status, 200);

    // Regenerate Weekly Brief -> approved status MUST remain preserved
    const regenA = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: tokenOwnerA,
      body: { tone: 'Direct', senderName: 'Maya' }
    });
    assert.equal(regenA.status, 200);
    assert.equal(regenA.data.brief.top5[0].customer.id, topCust.id);
    assert.equal(regenA.data.brief.top5[0].emailDraftStatus, 'approved');

    // Cross-view consistency: /api/alerts/test-slack top account matches brief top #1
    const digestPreview = await apiJson('/api/alerts/test-slack', {
      method: 'POST',
      token: tokenOwnerA,
      body: { channel: '#retention' }
    });
    assert.equal(digestPreview.status, 200);
    assert.match(digestPreview.data.payload.text, /Critical Rescue Co/);

    // Workspace B isolation check
    const getB = await apiJson('/api/briefs/weekly', { token: tokenOwnerB });
    assert.equal(getB.status, 200);
    assert.equal(getB.data.brief.workspaceId, workspaceB);
    assert.equal(getB.data.brief.top5.length, 1);
    assert.equal(getB.data.brief.top5[0].customer.email, 'secret@beta.test');
    assert.ok(!JSON.stringify(getB.data.brief).includes('rescue@alpha.test'));

    // Restart server process cleanly with SAME CHURNVEDA_DATA_DIR to test persistence across cold restart & second login session
    await stopServer();
    await startServer(tempDataDir);

    const loginSession2 = await apiJson('/api/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.77.0.99' },
      body: {
        email: emailOwnerA,
        password: passwordOwnerA
      }
    });
    assert.equal(loginSession2.status, 200);
    const tokenSession2 = loginSession2.data.token;

    const getAfterRestart = await apiJson('/api/briefs/weekly', { token: tokenSession2 });
    assert.equal(getAfterRestart.status, 200);
    assert.equal(getAfterRestart.data.brief.workspaceId, workspaceA);
    assert.equal(getAfterRestart.data.brief.top5.length, 5);
    assert.equal(getAfterRestart.data.brief.top5[0].customer.email, 'rescue@alpha.test');
    assert.equal(
      getAfterRestart.data.brief.top5[0].emailDraftStatus,
      'approved',
      'Approved message state must survive weekly brief reload and server restart'
    );
  });
});
