import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

let testPort = 0;
let baseUrl = '';
let tempDataDir = '';
let serverProc: ChildProcess | null = null;
const serverLogs: string[] = [];

const TEST_CRON_SECRET = 'staging_preflight_cron_secret_123';
const TEST_WA_VERIFY = 'staging_wa_verify_123';
const TEST_WA_SECRET = 'staging_wa_app_secret_123';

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
        const cfgRes = await fetch(`${baseUrl}/api/auth/config`);
        if (cfgRes.ok) return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Staging preflight server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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

function build30SyntheticCustomersCsv(): { csv: string; expectedPlans: Map<string, string> } {
  const headers = 'customer_id,customer_name,email,plan,mrr,signup_date,last_login,health_score,support_tickets_30d,nps_score,payment_status';
  const rows: string[] = [headers];
  const expectedPlans = new Map<string, string>();
  const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().split('T')[0];

  for (let i = 1; i <= 30; i++) {
    const id = `syn_${String(i).padStart(2, '0')}`;
    const email = `ops${i}@syn${i}.test`;
    let rawPlan = 'Starter';
    let expectedPlan = 'Starter';

    if (i <= 6) {
      // Missing / blank / invalid plans must NEVER default to Growth
      rawPlan = i % 3 === 0 ? 'PlatinumVIP' : i % 2 === 0 ? 'TBD' : '';
      expectedPlan = 'Unassigned';
    } else if (i <= 14) {
      rawPlan = 'Starter';
      expectedPlan = 'Starter';
    } else if (i <= 22) {
      rawPlan = 'Growth';
      expectedPlan = 'Growth';
    } else if (i <= 28) {
      rawPlan = 'Enterprise';
      expectedPlan = 'Enterprise';
    } else {
      rawPlan = 'Pro';
      expectedPlan = 'Pro';
    }
    expectedPlans.set(id, expectedPlan);

    // Telemetry mix:
    // - 1..4: Missing telemetry -> Insufficient Data
    // - 5..12: Active healthy -> Low
    // - 13..22: Declining / inactive -> Medium/High
    // - 23..30: Failed payments & tickets -> Critical
    let mrr = 29 + i * 50;
    let lastLogin = dayAgo(1);
    let health = '88';
    let tickets = '0';
    let nps = '9';
    let paymentStatus = 'Current';

    if (i <= 4) {
      lastLogin = '';
      health = '';
      tickets = '';
      nps = '';
      paymentStatus = 'Current';
    } else if (i <= 12) {
      lastLogin = dayAgo(1);
      health = '90';
      tickets = '0';
      nps = '9';
      paymentStatus = 'Current';
    } else if (i <= 22) {
      lastLogin = dayAgo(22);
      health = '48';
      tickets = '2';
      nps = '5';
      paymentStatus = 'Current';
    } else {
      mrr = 1500 + i * 100;
      lastLogin = dayAgo(35);
      health = '20';
      tickets = '6';
      nps = '2';
      paymentStatus = 'Failed';
    }

    rows.push(`${id},Synthetic Co ${i},${email},${rawPlan},${mrr},2025-05-01,${lastLogin},${health},${tickets},${nps},${paymentStatus}`);
  }

  return { csv: rows.join('\n'), expectedPlans };
}

describe('Stage 1 Readiness E2E: 30-Customer Synthetic Dataset, AI Employee, Sandbox Webhooks & Cross-Workspace Isolation', () => {
  let tokenA = '';
  let workspaceA = '';
  let tokenB = '';
  let workspaceB = '';

  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-stage1-'));

    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(testPort),
        NODE_ENV: 'development',
        CHURNVEDA_DATA_DIR: tempDataDir,
        DATABASE_URL: '',
        POSTGRES_URL: '',
        DATABASE_URL_UNPOOLED: '',
        CRON_SECRET: TEST_CRON_SECRET,
        WHATSAPP_VERIFY_TOKEN: TEST_WA_VERIFY,
        WHATSAPP_APP_SECRET: TEST_WA_SECRET,
        RESEND_API_KEY: '',
        WHATSAPP_ACCESS_TOKEN: '',
        WHATSAPP_PHONE_NUMBER_ID: '',
        WHATSAPP_BUSINESS_ACCOUNT_ID: '',
        GEMINI_API_KEY: '',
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

    const regA = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.40.0.1' },
      body: {
        fullName: 'Staging Owner A',
        companyName: 'Staging Co A',
        email: 'staging-a@stage1.test',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(regA.status, 201);
    tokenA = regA.data.token;
    workspaceA = regA.data.user.workspaceId;

    const regB = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.40.0.2' },
      body: {
        fullName: 'Staging Owner B',
        companyName: 'Staging Co B',
        email: 'staging-b@stage1.test',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(regB.status, 201);
    tokenB = regB.data.token;
    workspaceB = regB.data.user.workspaceId;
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
      await new Promise((r) => setTimeout(r, 400));
      try {
        process.kill(-serverProc.pid, 'SIGKILL');
      } catch {}
      serverProc.stdout?.destroy();
      serverProc.stderr?.destroy();
    }
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. 30-customer synthetic dataset: import, scoring, Unassigned reporting, AI Employee scan, recommendation & approval workflow', async () => {
    const { csv, expectedPlans } = build30SyntheticCustomersCsv();

    // Dry-run validation preview first
    const dryRun = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenA,
      body: { rawCsv: csv, fileName: 'synthetic-30.csv', validateOnly: true }
    });
    assert.equal(dryRun.status, 200);
    assert.equal(dryRun.data.validRowsCount, 30);
    assert.equal(dryRun.data.failedRowsCount, 0);

    // Commit 30 customers
    const commitRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenA,
      body: { rawCsv: csv, fileName: 'synthetic-30.csv', deduplicationMode: 'overwrite' }
    });
    assert.equal(commitRes.status, 200);
    assert.equal(commitRes.data.importedCount, 30);

    // Mark syn_29 as 'saved' (resolved) to verify resolved status preservation in reporting
    const resolveRes = await apiJson('/api/customers/syn_29', {
      method: 'PATCH',
      token: tokenA,
      body: { status: 'saved', outcomeStatus: 'recovered', savedNotes: 'Billing updated' }
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.status, 'saved');

    // Verify all 30 accounts, plans, scoring, and monotonic probabilities
    const listRes = await apiJson('/api/customers?limit=100', { token: tokenA });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.total, 30);
    const customers = listRes.data.customers as any[];

    for (const c of customers) {
      assert.equal(c.plan, expectedPlans.get(c.id), `Unexpected plan for ${c.id}`);
      assert.ok(c.churnProbability.day30 <= c.churnProbability.day60);
      assert.ok(c.churnProbability.day60 <= c.churnProbability.day90);
      const idx = Number(c.id.replace('syn_', ''));
      if (idx <= 4) {
        assert.equal(c.riskCategory, 'Insufficient Data');
        assert.equal(c.riskScore, 0);
      } else if (idx >= 23 && c.id !== 'syn_29') {
        assert.equal(c.riskCategory, 'Critical');
      }
    }

    // Reporting & Exports check
    const unassignedFilter = await apiJson('/api/customers?plan=Unassigned', { token: tokenA });
    assert.equal(unassignedFilter.status, 200);
    assert.equal(unassignedFilter.data.total, 6);

    const csvExport = await fetch(`${baseUrl}/api/export?format=csv`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(csvExport.status, 200);
    const csvText = await csvExport.text();
    assert.ok(csvText.includes('"syn_01","Synthetic Co 1","ops1@syn1.test","Unassigned",'));
    assert.ok(!csvText.includes('"syn_01","Synthetic Co 1","ops1@syn1.test","Growth",'));

    // AI Employee: unauthorized cron rejected; valid CRON_SECRET triggers scan for Workspace A
    const unauthCron = await apiJson('/api/cron/daily-scan', { method: 'POST', body: { workspaceId: workspaceA } });
    assert.equal(unauthCron.status, 401);

    const cronRes = await apiJson('/api/cron/daily-scan', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}`, 'x-workspace-id': workspaceA },
      body: { workspaceId: workspaceA }
    });
    assert.equal(cronRes.status, 200);
    assert.equal(cronRes.data.success, true);

    const briefsRes = await apiJson('/api/scheduler/briefs', { token: tokenA });
    assert.equal(briefsRes.status, 200);
    assert.ok((briefsRes.data.briefs || []).length >= 1);

    // AI Recommendation + Human Approval gate for top at-risk customer syn_30
    const recRes = await apiJson('/api/churn/recommend', {
      method: 'POST',
      token: tokenA,
      body: { customerId: 'syn_30' }
    });
    assert.equal(recRes.status, 200);
    assert.ok(recRes.data.recommendation?.emailScript);

    const msgId = 'stage1_syn30_email_1';
    const msgPayload = {
      channel: 'email' as const,
      customerId: 'syn_30',
      customerName: 'Synthetic Co 30',
      recipientEmail: 'ops30@syn30.test',
      subject: 'Urgent Account Review',
      content: recRes.data.recommendation.emailScript
    };

    // Unapproved send with forged flag must fail 403
    const forgedSend = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenA,
      body: { messageId: msgId, ...msgPayload, isApproved: true }
    });
    assert.equal(forgedSend.status, 403);

    // Human approval by Workspace A owner
    const approveRes = await apiJson(`/api/messages/${msgId}/approve`, {
      method: 'POST',
      token: tokenA,
      body: msgPayload
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.approval.status, 'approved');

    // Enqueue approved message & verify duplicate suppression
    const enq1 = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenA,
      body: { messages: [{ messageId: msgId, ...msgPayload }] }
    });
    assert.equal(enq1.status, 200);
    assert.equal(enq1.data.enqueuedCount, 1);

    const enq2 = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenA,
      body: { messages: [{ messageId: msgId, ...msgPayload }] }
    });
    assert.equal(enq2.status, 200);
    assert.equal(enq2.data.duplicatesBlocked, 1);
  });

  test('2. WhatsApp webhook signature + STOP opt-out and email unsubscribe enforcement', async () => {
    // Webhook GET verification
    const goodVerify = await fetch(
      `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(TEST_WA_VERIFY)}&hub.challenge=chal_ok`
    );
    assert.equal(goodVerify.status, 200);
    assert.equal(await goodVerify.text(), 'chal_ok');

    const badVerify = await fetch(
      `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal_no`
    );
    assert.equal(badVerify.status, 403);

    // Webhook POST with forged HMAC fails 403; valid HMAC with STOP records opt-out
    const stopPayload = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{ from: '14155550199', text: { body: 'STOP' } }] } }] }]
    });
    const forgedHook = await apiJson('/api/whatsapp/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=invalid' },
      body: JSON.parse(stopPayload)
    });
    assert.equal(forgedHook.status, 403);

    const validSig = 'sha256=' + crypto.createHmac('sha256', TEST_WA_SECRET).update(stopPayload).digest('hex');
    const validHookRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': validSig },
      body: stopPayload
    });
    assert.equal(validHookRes.status, 200);

    // Email one-click unsubscribe check
    const unsubRes = await fetch(`${baseUrl}/api/communications/unsubscribe?email=${encodeURIComponent('optedout@stage1.test')}`);
    assert.equal(unsubRes.status, 200);
  });

  test('3. Cross-workspace isolation across customers, imports, exports, scheduler briefs, billing, and approvals', async () => {
    // Workspace B sees 0 customers, 0 alerts, 0 briefs
    const listB = await apiJson('/api/customers', { token: tokenB });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.total, 0);

    const briefsB = await apiJson('/api/scheduler/briefs', { token: tokenB });
    assert.equal(briefsB.status, 200);
    assert.equal((briefsB.data.briefs || []).length, 0);

    // Workspace B targeting Workspace A via header or query receives 403
    const crossCust = await apiJson('/api/customers', {
      token: tokenB,
      headers: { 'x-workspace-id': workspaceA }
    });
    assert.equal(crossCust.status, 403);

    const crossExport = await apiJson(`/api/export?format=json&workspaceId=${encodeURIComponent(workspaceA)}`, {
      token: tokenB
    });
    assert.equal(crossExport.status, 403);

    const crossBilling = await apiJson(`/api/billing/subscription-details?workspaceId=${encodeURIComponent(workspaceA)}`, {
      token: tokenB
    });
    assert.equal(crossBilling.status, 403);

    const crossApprove = await apiJson('/api/messages/stage1_cross_msg/approve', {
      method: 'POST',
      token: tokenB,
      headers: { 'x-workspace-id': workspaceA },
      body: {
        channel: 'email',
        customerId: 'syn_30',
        recipientEmail: 'ops30@syn30.test',
        subject: 'Cross-tenant attempt',
        content: 'Should be blocked 403'
      }
    });
    assert.equal(crossApprove.status, 403);

    const crossApprovalRead = await apiJson('/api/messages/stage1_syn30_email_1/approval', {
      token: tokenB
    });
    assert.equal(crossApprovalRead.status, 404);
  });
});
