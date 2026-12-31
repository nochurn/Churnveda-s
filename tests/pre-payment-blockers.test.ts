import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { computeAnalyticsAwareRiskScore } from '../server/analyticsScoring.ts';
import {
  getRiskDistribution,
  getLowRiskCustomers,
  getAverageRiskScore,
  getInsufficientDataCustomers
} from '../src/utils/customerSelectors.ts';
import {
  EDITION_PLAN_LIMITS,
  EDITION_PRICING,
  getEditionPlanFeatures,
  getFoundationVsStandardComparison
} from '../src/config/pricing.ts';

let testPort = 0;
let baseUrl = '';
let tempDataDir = '';
let serverProc: ChildProcess | null = null;
const serverLogs: string[] = [];
const TEST_CRON_SECRET = 'prepay-blocker-test-cron-secret-only';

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
  throw new Error(`Pre-payment blocker test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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

async function signupWorkspace(email: string, plan: 'starter' | 'growth' | 'pro', ip: string) {
  const res = await apiJson('/api/auth/signup', {
    method: 'POST',
    headers: { 'x-forwarded-for': ip },
    body: {
      fullName: `QA ${plan}`,
      companyName: `QA ${plan} Corp`,
      email,
      password: 'StrongPassword!99',
      confirmPassword: 'StrongPassword!99',
      agreedToTerms: true,
      selectedPlan: plan,
      billingCycle: 'monthly'
    }
  });
  assert.equal(res.status, 201, `Signup failed for ${email}: ${res.rawText}`);
  return {
    token: res.data.token as string,
    workspaceId: res.data.user.workspaceId as string
  };
}

describe('Pre-Payment Production Blocker Fixes', () => {
  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-prepay-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: tempDataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      RESEND_API_KEY: '',
      WHATSAPP_ACCESS_TOKEN: '',
      WHATSAPP_PHONE_NUMBER_ID: '',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '',
      GEMINI_API_KEY: '',
      CASHFREE_APP_ID: '',
      CASHFREE_SECRET_KEY: '',
      CRON_SECRET: TEST_CRON_SECRET,
      ALLOW_IN_MEMORY_BILLING_TEST: 'false',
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
  });

  after(async () => {
    if (serverProc && serverProc.pid) {
      try {
        process.kill(-serverProc.pid, 'SIGTERM');
      } catch {
        // ignore if already exited
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (tempDataDir) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. Centralized AI scan quota across batch-predict, trigger-daily, cron/daily-scan & concurrency (Starter=2, Growth=5, Enterprise=Unlimited)', async () => {
    const starter = await signupWorkspace('quota-starter@example.com', 'starter', '10.40.0.1');
    const growth = await signupWorkspace('quota-growth@example.com', 'growth', '10.40.0.2');
    const enterprise = await signupWorkspace('quota-ent@example.com', 'pro', '10.40.0.3');

    // Seed 1 customer in each workspace
    for (const ws of [starter, growth, enterprise]) {
      const imp = await apiJson('/api/customers/import', {
        method: 'POST',
        token: ws.token,
        body: {
          rawCsv: [
            'customer_name,email,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status',
            'Seed Account,seed@example.com,500,2025-05-01,25,2,Failed'
          ].join('\n'),
          fileName: 'seed-quota.csv'
        }
      });
      assert.equal(imp.status, 200);
    }

    // Starter (2/day): 1 via batch-predict, 1 via trigger-daily, 3rd via cron/daily-scan (manual) & cron secret -> 403 SCAN_LIMIT_REACHED
    const s1 = await apiJson('/api/churn/batch-predict', { method: 'POST', token: starter.token, body: {} });
    assert.equal(s1.status, 200);
    assert.equal(s1.data.quota.used, 1);
    assert.equal(s1.data.quota.limit, 2);
    assert.ok(s1.data.quota.resetsAt);

    const s2 = await apiJson('/api/alerts/trigger-daily', { method: 'POST', token: starter.token, body: {} });
    assert.equal(s2.status, 200);
    assert.equal(s2.data.quota.used, 2);
    assert.equal(s2.data.quota.remaining, 0);

    const s3 = await apiJson('/api/alerts/trigger-daily', { method: 'POST', token: starter.token, body: {} });
    assert.equal(s3.status, 403);
    assert.equal(s3.data.code, 'SCAN_LIMIT_REACHED');
    assert.equal(s3.data.limit, 2);
    assert.equal(s3.data.current, 2);
    assert.ok(s3.data.resetsAt);

    const s4 = await apiJson('/api/churn/batch-predict', { method: 'POST', token: starter.token, body: {} });
    assert.equal(s4.status, 403);
    assert.equal(s4.data.code, 'SCAN_LIMIT_REACHED');

    const s5 = await apiJson('/api/cron/daily-scan', { method: 'POST', token: starter.token, body: {} });
    assert.equal(s5.status, 403);
    assert.equal(s5.data.code, 'SCAN_LIMIT_REACHED');

    const sCron = await apiJson('/api/cron/daily-scan', {
      method: 'POST',
      headers: { 'x-cron-secret': TEST_CRON_SECRET, 'x-workspace-id': starter.workspaceId },
      body: { workspaceId: starter.workspaceId }
    });
    assert.equal(sCron.status, 403);
    assert.equal(sCron.data.code, 'SCAN_LIMIT_REACHED');

    // Growth (5/day): 10 concurrent requests across all 3 endpoints -> EXACTLY 5 allowed, 5 blocked
    const concurrentCalls = [
      apiJson('/api/churn/batch-predict', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/alerts/trigger-daily', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/alerts/trigger-daily', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/churn/batch-predict', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/alerts/trigger-daily', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/churn/batch-predict', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/alerts/trigger-daily', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/churn/batch-predict', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/alerts/trigger-daily', { method: 'POST', token: growth.token, body: {} }),
      apiJson('/api/cron/daily-scan', { method: 'POST', token: growth.token, body: {} })
    ];
    const results = await Promise.all(concurrentCalls);
    const okCount = results.filter((r) => r.status === 200).length;
    const blockedCount = results.filter((r) => r.status === 403 && r.data.code === 'SCAN_LIMIT_REACHED').length;
    assert.equal(okCount, 5, `Expected exactly 5 concurrent Growth scans allowed, got ${okCount}`);
    assert.equal(blockedCount, 5, `Expected exactly 5 concurrent Growth scans blocked, got ${blockedCount}`);

    // Enterprise (Unlimited): 7 consecutive scans across all entry points succeed
    for (let i = 0; i < 3; i++) {
      const eBatch = await apiJson('/api/churn/batch-predict', { method: 'POST', token: enterprise.token, body: {} });
      assert.equal(eBatch.status, 200);
      const eAlert = await apiJson('/api/alerts/trigger-daily', { method: 'POST', token: enterprise.token, body: {} });
      assert.equal(eAlert.status, 200);
    }
    const eCron = await apiJson('/api/cron/daily-scan', { method: 'POST', token: enterprise.token, body: {} });
    assert.equal(eCron.status, 200);

    // Billing limits endpoint matches UTC quota state
    const limitsRes = await apiJson('/api/billing/limits', { token: starter.token });
    assert.equal(limitsRes.status, 200);
    assert.equal(limitsRes.data.usage.scansToday, 2);
    assert.equal(limitsRes.data.usage.scansDailyLimit, 2);
    assert.ok(limitsRes.data.usage.scansResetsAt);
  });

  test('2. Insufficient Data detection across scoring, CSV import & selectors (never misclassified as Low Risk / Healthy)', async () => {
    const ws = await signupWorkspace('insufficient@example.com', 'growth', '10.40.0.4');
    const futureRenewal = new Date(Date.now() + 20 * 86400000).toISOString().split('T')[0];
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString().split('T')[0];

    // Import 3 cohorts:
    // - bare-renewal: MRR + signup_date + renewal_date ONLY (no logins, usage, tickets, NPS, payment trouble)
    // - healthy: recent login + high NPS + 0 tickets
    // - overdue: failed payment + 3 tickets + inactive
    const csv = [
      'customer_name,email,mrr,signup_date,renewal_date,last_login_days_ago,open_support_tickets,nps_score,payment_status',
      `New Sparse Co,sparse@insuff.io,1000,${twoDaysAgo},${futureRenewal},,,,Current`,
      `Engaged Co,engaged@insuff.io,1200,2025-01-10,${futureRenewal},1,0,9,Current`,
      `Overdue Co,overdue@insuff.io,2000,2025-01-10,${futureRenewal},30,3,3,Failed`
    ].join('\n');

    const imp = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: csv, fileName: 'cohorts.csv' }
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.data.importedCount, 3);

    const listRes = await apiJson('/api/customers', { token: ws.token });
    const byEmail = new Map<string, any>(listRes.data.customers.map((c: any) => [c.email, c]));

    // Bare renewal_date + MRR + 2-day-old signup MUST be Insufficient Data
    const sparse = byEmail.get('sparse@insuff.io');
    assert.equal(sparse.riskCategory, 'Insufficient Data');
    assert.equal(sparse.riskConfidence, 'Insufficient Data');
    assert.equal(sparse.scoringSource, 'insufficient-data');
    assert.equal(sparse.riskScore, 0);

    // Engaged customer is genuinely Low Risk
    const engaged = byEmail.get('engaged@insuff.io');
    assert.equal(engaged.riskCategory, 'Low');
    assert.equal(engaged.riskConfidence, 'High');
    assert.ok(engaged.riskScore <= 30);

    // Overdue customer is High/Critical
    const overdue = byEmail.get('overdue@insuff.io');
    assert.ok(overdue.riskCategory === 'High' || overdue.riskCategory === 'Critical');
    assert.ok(overdue.riskScore >= 61);

    // Backend filter supports Insufficient Data cleanly
    const insuffFilter = await apiJson('/api/customers?riskLevel=Insufficient%20Data', { token: ws.token });
    assert.equal(insuffFilter.status, 200);
    assert.equal(insuffFilter.data.customers.length, 1);
    assert.equal(insuffFilter.data.customers[0].email, 'sparse@insuff.io');

    // Re-running batch-predict keeps sparse customer as Insufficient Data
    const bp = await apiJson('/api/churn/batch-predict', { method: 'POST', token: ws.token, body: {} });
    assert.equal(bp.status, 200);
    const afterBp = await apiJson('/api/customers', { token: ws.token });
    const sparseAfter = afterBp.data.customers.find((c: any) => c.email === 'sparse@insuff.io');
    assert.equal(sparseAfter.riskCategory, 'Insufficient Data');
    assert.equal(sparseAfter.riskConfidence, 'Insufficient Data');

    // Direct analyticsScoring unit check: MRR + renewalDaysLeft alone MUST report Insufficient Data
    const directRes = computeAnalyticsAwareRiskScore({
      id: 'u-sparse',
      name: 'Direct Sparse',
      email: 'direct@insuff.io',
      companyDomain: 'insuff.io',
      plan: 'Starter',
      mrr: 99,
      ltv: 1188,
      customerSince: twoDaysAgo,
      renewalDaysLeft: 20,
      lastLoginDays: 0,
      openTicketsCount: 0,
      paymentStatus: 'Current',
      usageTrendPercentage: 0,
      emailOpenRate: 40,
      riskScore: 0,
      riskCategory: 'Insufficient Data',
      topFactors: [],
      churnProbability: { day30: 0, day60: 0, day90: 0 },
      recommendedAction: '',
      paymentHistory: [],
      supportTickets: [],
      loginHistory: [],
      riskTrend: [],
      status: 'active',
      lastAnalyzedAt: new Date().toISOString(),
      isAiAnalyzed: false
    });
    assert.equal(directRes.riskCategory, 'Insufficient Data');
    assert.equal(directRes.riskConfidence, 'Insufficient Data');

    // Selectors strictly exclude Insufficient Data from Low Risk & Average Score
    const allCusts = afterBp.data.customers;
    const dist = getRiskDistribution(allCusts);
    assert.equal(dist.insufficientData.count, 1);
    assert.equal(dist.low.count, 1);
    assert.equal(dist.high.count, 1);
    assert.equal(dist.high.count + dist.medium.count + dist.low.count + dist.insufficientData.count, 3);
    assert.equal(getLowRiskCustomers(allCusts).length, 1);
    assert.equal(getInsufficientDataCustomers(allCusts).length, 1);
    const avg = getAverageRiskScore(allCusts);
    assert.equal(avg, Math.round((engaged.riskScore + overdue.riskScore) / 2));
  });

  test('3. CSV invalid date warnings: valid ISO, empty, malformed, impossible calendar, and ambiguous dates preserve valid existing dates', async () => {
    const ws = await signupWorkspace('csvdates@example.com', 'growth', '10.40.0.5');

    // Seed valid customer with known valid renewal_date
    const seedCsv = [
      'customer_name,email,mrr,signup_date,renewal_date',
      'Date Guard Co,guard@dates.io,500,2025-02-01,2027-06-15'
    ].join('\n');
    const seedRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: seedCsv, fileName: 'seed-dates.csv' }
    });
    assert.equal(seedRes.status, 200);
    assert.equal(seedRes.data.warningsCount, 0);

    // Import mixed valid, empty, malformed, impossible Feb 30, month 13, and ambiguous 03/04/2026 renewal_date values
    const mixedCsv = [
      'email,mrr,signup_date,renewal_date',
      'guard@dates.io,500,2025-02-01,not-a-date',
      'impossible@dates.io,400,2025-03-01,2026-02-30',
      'month13@dates.io,450,2025-03-01,2026-13-45',
      'ambig@dates.io,600,2025-03-01,03/04/2026',
      'emptydate@dates.io,300,2025-03-01,',
      'validdate@dates.io,700,2025-03-01,2027-09-20'
    ].join('\n');
    const mixedRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: mixedCsv, fileName: 'mixed-dates.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(mixedRes.status, 200);
    assert.equal(mixedRes.data.importedCount, 6); // All 6 rows preserved!
    assert.equal(mixedRes.data.warningsCount, 4); // Rows 1, 2, 3, 4 flagged; empty & valid produce 0 warnings

    const warnings = mixedRes.data.warnings;
    assert.ok(warnings.some((w: any) => w.rowNumber === 1 && w.field === 'renewal_date' && /not-a-date/i.test(w.value)));
    assert.ok(warnings.some((w: any) => w.rowNumber === 2 && w.field === 'renewal_date' && /Non-existent calendar date/i.test(w.reason)));
    assert.ok(warnings.some((w: any) => w.rowNumber === 3 && w.field === 'renewal_date' && /Invalid month/i.test(w.reason)));
    assert.ok(warnings.some((w: any) => w.rowNumber === 4 && w.field === 'renewal_date' && /Ambiguous/i.test(w.reason)));

    const listRes = await apiJson('/api/customers', { token: ws.token });
    const byEmail = new Map<string, any>(listRes.data.customers.map((c: any) => [c.email, c]));

    // Existing valid renewal_date MUST be preserved on malformed input
    assert.equal(byEmail.get('guard@dates.io').renewal_date, '2027-06-15');
    // Valid ISO date imported cleanly
    assert.equal(byEmail.get('validdate@dates.io').renewal_date, '2027-09-20');
    // Ambiguous / malformed / impossible dates ignored safely on new rows
    assert.equal(byEmail.get('ambig@dates.io').renewal_date, undefined);
    assert.equal(byEmail.get('impossible@dates.io').renewal_date, undefined);
    assert.equal(byEmail.get('emptydate@dates.io').renewal_date, undefined);
  });

  test('4. Partial CSV overwrite: update existing without signup_date/mrr, preserve omitted fields, handle explicit blanks, missing cols on new rows & duplicates', async () => {
    const ws = await signupWorkspace('partial@example.com', 'starter', '10.40.0.6');

    const seedCsv = [
      'customer_id,customer_name,email,plan,mrr,signup_date,open_support_tickets,payment_status,renewal_date,nps_score',
      'cust_p1,Alpha Partial,alpha@partial.io,Pro,2400,2025-01-15,1,Current,2027-08-01,8',
      'cust_p2,Beta Partial,beta@partial.io,Growth,1100,2025-02-20,2,Retried,2027-07-01,6'
    ].join('\n');
    const seedRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: seedCsv, fileName: 'seed-partial.csv' }
    });
    assert.equal(seedRes.status, 200);
    assert.equal(seedRes.data.importedCount, 2);

    // 4a. Partial update using ONLY email + open_support_tickets (NO signup_date, NO mrr!)
    const partialTicketsCsv = [
      'email,open_support_tickets',
      'alpha@partial.io,5'
    ].join('\n');
    const p1 = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: partialTicketsCsv, fileName: 'partial-tickets.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.data.overwrittenCount, 1);
    assert.equal(p1.data.failedRowsCount, 0);

    let byEmail = new Map<string, any>(
      (await apiJson('/api/customers', { token: ws.token })).data.customers.map((c: any) => [c.email, c])
    );
    const alpha1 = byEmail.get('alpha@partial.io');
    assert.equal(alpha1.openTicketsCount, 5); // updated
    assert.equal(alpha1.mrr, 2400); // preserved
    assert.equal(alpha1.customerSince, '2025-01-15'); // preserved
    assert.equal(alpha1.plan, 'Pro'); // preserved
    assert.equal(alpha1.renewal_date, '2027-08-01'); // preserved
    assert.equal(alpha1.npsScore, 8); // preserved

    // 4b. Partial update using ONLY customer_id + payment_status (NO email, NO mrr, NO signup_date!)
    const partialByIdCsv = [
      'customer_id,payment_status',
      'cust_p2,Failed'
    ].join('\n');
    const p2 = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: partialByIdCsv, fileName: 'partial-by-id.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.data.overwrittenCount, 1);

    byEmail = new Map<string, any>(
      (await apiJson('/api/customers', { token: ws.token })).data.customers.map((c: any) => [c.email, c])
    );
    const beta2 = byEmail.get('beta@partial.io');
    assert.equal(beta2.paymentStatus, 'Failed'); // updated
    assert.equal(beta2.mrr, 1100); // preserved
    assert.equal(beta2.customerSince, '2025-02-20'); // preserved

    // 4c. Mixed partial CSV: 1 valid existing update + 1 NEW customer missing mrr/signup_date + 1 intra-CSV duplicate
    const mixedOverwriteCsv = [
      'email,open_support_tickets',
      'alpha@partial.io,3',
      'alpha@partial.io,4',
      'brandnew@partial.io,1'
    ].join('\n');
    const p3 = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: mixedOverwriteCsv, fileName: 'mixed-partial.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(p3.status, 200);
    assert.equal(p3.data.validRowsCount, 1); // deduplicated into 1 record for alpha
    assert.equal(p3.data.failedRowsCount, 1); // brandnew missing mrr & signup_date rejected
    assert.match(p3.data.errors[0].reason, /mrr|signup_date/i);

    byEmail = new Map<string, any>(
      (await apiJson('/api/customers', { token: ws.token })).data.customers.map((c: any) => [c.email, c])
    );
    assert.equal(byEmail.size, 2); // No duplicate alpha, no invalid brandnew
    assert.equal(byEmail.get('alpha@partial.io').openTicketsCount, 4); // latest duplicate row applied

    // 4d. Explicit blank optional telemetry clears; explicit blank core fields (email/mrr/signup_date/plan) preserve
    const explicitBlankCsv = [
      'email,mrr,signup_date,plan,open_support_tickets,payment_status,nps_score,renewal_date',
      'alpha@partial.io,,,,,,,,'
    ].join('\n');
    const p4 = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: { rawCsv: explicitBlankCsv, fileName: 'explicit-blank.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(p4.status, 200);
    byEmail = new Map<string, any>(
      (await apiJson('/api/customers', { token: ws.token })).data.customers.map((c: any) => [c.email, c])
    );
    const alphaCleared = byEmail.get('alpha@partial.io');
    assert.equal(alphaCleared.mrr, 2400); // core preserved
    assert.equal(alphaCleared.customerSince, '2025-01-15'); // core preserved
    assert.equal(alphaCleared.plan, 'Pro'); // core preserved
    assert.equal(alphaCleared.openTicketsCount, 0); // cleared
    assert.equal(alphaCleared.paymentStatus, 'Current'); // cleared
    assert.equal(alphaCleared.renewal_date, undefined); // cleared
    assert.equal(alphaCleared.riskCategory, 'Insufficient Data'); // recalculated honestly

    // 4e. Non-overwrite ('skip') mode still requires email, mrr, signup_date headers upfront
    const missingHdrRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: ws.token,
      body: {
        rawCsv: 'email,open_support_tickets\nnew@partial.io,1',
        fileName: 'missing-hdr.csv',
        deduplicationMode: 'skip'
      }
    });
    assert.equal(missingHdrRes.status, 400);
    assert.ok(missingHdrRes.data.missingHeaders.includes('mrr'));
    assert.ok(missingHdrRes.data.missingHeaders.includes('signup_date'));
  });

  test('5. API Access & Webhook entitlement honesty and locked approved pricing', async () => {
    const ws = await signupWorkspace('entitle@example.com', 'pro', '10.40.0.7');
    const limitsRes = await apiJson('/api/billing/limits', { token: ws.token });
    assert.equal(limitsRes.status, 200);
    assert.equal(limitsRes.data.limits.apiAccess, false);
    assert.equal(limitsRes.data.limits.webhooks, false);
    assert.equal(limitsRes.data.usage.apiAccess, false);
    assert.equal(limitsRes.data.usage.webhooks, false);

    for (const edition of ['founding', 'standard'] as const) {
      for (const tier of ['starter', 'growth', 'pro'] as const) {
        const l = EDITION_PLAN_LIMITS[edition][tier];
        assert.equal(l.apiAccess, false, `${edition}.${tier}.apiAccess must be false`);
        assert.equal(l.webhooks, false, `${edition}.${tier}.webhooks must be false`);
        const feats = getEditionPlanFeatures(tier, edition).join(' | ');
        assert.doesNotMatch(feats, /Inbound API|API access|webhooks/i, `${edition}.${tier} must not advertise unavailable API/webhooks`);
      }
    }

    for (const tier of ['starter', 'growth', 'pro'] as const) {
      const rows = getFoundationVsStandardComparison(tier);
      const apiRow = rows.find((r) => /API/i.test(r.label));
      assert.ok(apiRow);
      assert.match(apiRow.foundation, /Not yet available/i);
      assert.match(apiRow.standard, /Not yet available/i);
    }

    // Approved pricing remains strictly locked
    assert.equal(EDITION_PRICING.standard.starter.monthly.amountUsd, 99);
    assert.equal(EDITION_PRICING.standard.starter.annual.totalAmountUsd, 999);
    assert.equal(EDITION_PRICING.standard.growth.monthly.amountUsd, 199);
    assert.equal(EDITION_PRICING.standard.growth.annual.totalAmountUsd, 1999);
    assert.equal(EDITION_PRICING.standard.pro.monthly.amountUsd, 349);
    assert.equal(EDITION_PRICING.standard.pro.annual.totalAmountUsd, 3490);
  });
});
