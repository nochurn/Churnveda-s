import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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
        if (data?.status === 'ok') {
          const cfgRes = await fetch(`${baseUrl}/api/razorpay/config`);
          if (cfgRes.ok) return;
        }
      }
    } catch {
      // retry until server boots
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Readiness test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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

describe('Customer Launch Readiness: CSV Mapping, Telemetry Honesty, Sandbox Isolation & Multi-Tenant Guarantees', () => {
  let tokenFounderA = '';
  let workspaceA = '';
  let tokenFounderB = '';
  let workspaceB = '';

  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-readiness-'));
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
      RAZORPAY_KEY_ID: 'rzp_test_readiness_only',
      RAZORPAY_KEY_SECRET: 'readiness_secret_not_real',
      RAZORPAY_WEBHOOK_SECRET: 'readiness_webhook_not_real',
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

    const signupA = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.20.0.1' },
      body: {
        fullName: 'Maya Founder',
        companyName: 'Maya SaaS',
        email: 'maya.readiness@example.com',
        password: 'StrongPassword!10',
        confirmPassword: 'StrongPassword!10',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupA.status, 201);
    tokenFounderA = signupA.data.token;
    workspaceA = signupA.data.user.workspaceId;

    const signupB = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.20.0.2' },
      body: {
        fullName: 'Liam Founder',
        companyName: 'Liam Labs',
        email: 'liam.readiness@example.com',
        password: 'StrongPassword!20',
        confirmPassword: 'StrongPassword!20',
        agreedToTerms: true,
        selectedPlan: 'growth',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signupB.status, 201);
    tokenFounderB = signupB.data.token;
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
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. CSV column mapping utility, custom-header import, dry-run validation preview & zero fabricated defaults', async () => {
    const { inspectCsvText } = await import('../src/utils/csvMapper.ts');

    const customCsv = [
      'Org Title;Work Email;Recurring;Joined At;Tickets Unresolved;Invoice Status;Next Renewal;Custom Score',
      'Northwind Co;ops@northwind.io;1450;2025-11-01;3;Failed;2026-12-20;84',
      'Bad Email Co;not_valid_email;500;2025-11-01;0;Current;2027-01-15;15'
    ].join('\n');

    const inspected = inspectCsvText(customCsv);
    assert.equal(inspected.delimiter, ';');
    assert.equal(inspected.totalRows, 2);
    assert.equal(inspected.initialMapping.email, 'Work Email');
    assert.equal(inspected.initialMapping.signup_date, 'Joined At');

    const explicitMapping = {
      company_name: 'Org Title',
      email: 'Work Email',
      mrr: 'Recurring',
      signup_date: 'Joined At',
      open_support_tickets: 'Tickets Unresolved',
      payment_status: 'Invoice Status',
      renewal_date: 'Next Renewal',
      risk_score: 'Custom Score'
    };

    // Dry-run validation preview MUST report valid/error counts without inserting customers
    const dryRunRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenFounderA,
      body: {
        rawCsv: customCsv,
        fileName: 'northwind-custom.csv',
        columnMapping: explicitMapping,
        validateOnly: true
      }
    });
    assert.equal(dryRunRes.status, 200);
    assert.equal(dryRunRes.data.success, true);
    assert.equal(dryRunRes.data.validRowsCount, 1);
    assert.equal(dryRunRes.data.failedRowsCount, 1);
    assert.ok(Array.isArray(dryRunRes.data.previewRows) && dryRunRes.data.previewRows.length === 1);

    const listAfterDryRun = await apiJson('/api/customers', { token: tokenFounderA });
    assert.equal(listAfterDryRun.status, 200);
    assert.equal(listAfterDryRun.data.total, 0);

    // Import valid row only with mapped columns
    const importRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenFounderA,
      body: {
        rawCsv: customCsv,
        fileName: 'northwind-custom.csv',
        columnMapping: explicitMapping,
        importValidOnly: true,
        deduplicationMode: 'skip'
      }
    });
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.importedCount, 1);

    const listAfterImport = await apiJson('/api/customers', { token: tokenFounderA });
    assert.equal(listAfterImport.status, 200);
    assert.equal(listAfterImport.data.total, 1);
    const northwind = listAfterImport.data.customers[0];
    assert.equal(northwind.name, 'Northwind Co');
    assert.equal(northwind.email, 'ops@northwind.io');
    assert.equal(northwind.mrr, 1450);
    assert.equal(northwind.openTicketsCount, 3);
    assert.equal(northwind.paymentStatus, 'Failed');
    assert.ok(northwind.riskScore >= 84 && northwind.riskScore <= 99);
    assert.equal(northwind.riskCategory, 'Critical');
    assert.ok(Array.isArray(northwind.topFactors) && northwind.topFactors.some((f: any) => /Failed|tickets|Renewal/i.test(f.factor)));
    assert.equal(northwind.isDemo, false);
    // Must not inject fabricated phone numbers, cities, or fake AI-analyzed badges
    assert.ok(!northwind.phone);
    assert.ok(!northwind.city);
    assert.equal(Boolean(northwind.isAiAnalyzed), false);

    // Re-importing same email in 'skip' mode must block duplicate; 'overwrite' updates MRR
    const dupSkip = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenFounderA,
      body: {
        rawCsv: 'Work Email;Recurring;Joined At\nops@northwind.io;1999;2025-11-01',
        fileName: 'dup.csv',
        columnMapping: { email: 'Work Email', mrr: 'Recurring', signup_date: 'Joined At' },
        deduplicationMode: 'skip'
      }
    });
    assert.equal(dupSkip.status, 200);
    assert.equal(dupSkip.data.skippedCount, 1);

    const dupOverwrite = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenFounderA,
      body: {
        rawCsv: 'Work Email;Recurring;Joined At\nops@northwind.io;1999;2025-11-01',
        fileName: 'dup-overwrite.csv',
        columnMapping: { email: 'Work Email', mrr: 'Recurring', signup_date: 'Joined At' },
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(dupOverwrite.status, 200);
    assert.equal(dupOverwrite.data.overwrittenCount, 1);

    const afterOverwrite = await apiJson('/api/customers', { token: tokenFounderA });
    assert.equal(afterOverwrite.data.customers[0].mrr, 1999);
  });

  test('2. Telemetry completeness distinguishes missing telemetry from healthy low-risk accounts & applies renewal proximity', async () => {
    const { assessCustomerTelemetry, summarizePortfolioTelemetry } = await import('../src/utils/telemetryCompleteness.ts');
    const {
      generateWhyAtRisk,
      generatePlainEnglishRiskExplanation,
      calculatePriorityComponents
    } = await import('../src/utils/aiEmployeeEngine.ts');

    const minimalImportedCustomer: any = {
      id: 'cust-min-1',
      name: 'Minimal Co',
      email: 'team@minimal.io',
      mrr: 0,
      riskScore: 20,
      lastLoginDays: 0,
      openTicketsCount: 0,
      paymentStatus: 'Current'
    };

    const minimalTelemetry = assessCustomerTelemetry(minimalImportedCustomer);
    assert.equal(minimalTelemetry.hasBillingData, false);
    assert.equal(minimalTelemetry.hasUsageTelemetry, false);
    assert.equal(minimalTelemetry.hasSupportTelemetry, false);
    assert.equal(minimalTelemetry.isInsufficientData, true);
    assert.equal(minimalTelemetry.completenessPercent, 0);

    const minimalWhy = generateWhyAtRisk(minimalImportedCustomer);
    assert.match(minimalWhy, /Limited telemetry connected/i);
    assert.doesNotMatch(minimalWhy, /\$0\/mo revenue at risk/i);

    const minimalPlain = generatePlainEnglishRiskExplanation(minimalImportedCustomer);
    assert.match(minimalPlain, /Limited behavioral telemetry recorded/i);

    const portfolioSummary = summarizePortfolioTelemetry([minimalImportedCustomer]);
    assert.equal(portfolioSummary.hasMrrValues, false);
    assert.equal(portfolioSummary.hasBillingData, false);
    assert.equal(portfolioSummary.insufficientDataCount, 1);

    // Account with rich telemetry and upcoming renewal
    const instrumentedAtRisk: any = {
      id: 'cust-rich-1',
      name: 'Rich SaaS',
      email: 'cfo@richsaas.io',
      mrr: 2200,
      riskScore: 76,
      lastLoginDays: 19,
      usageTrendPercentage: -35,
      openTicketsCount: 3,
      paymentStatus: 'Failed',
      renewalDaysLeft: 7,
      last_login_date: '2026-11-20',
      npsScore: 4
    };

    const richTelemetry = assessCustomerTelemetry(instrumentedAtRisk);
    assert.equal(richTelemetry.hasBillingData, true);
    assert.equal(richTelemetry.hasUsageTelemetry, true);
    assert.equal(richTelemetry.hasSupportTelemetry, true);
    assert.equal(richTelemetry.hasEngagementTelemetry, true);
    assert.equal(richTelemetry.completenessPercent, 100);
    assert.equal(richTelemetry.isInsufficientData, false);

    const richWhy = generateWhyAtRisk(instrumentedAtRisk);
    assert.match(richWhy, /\$2,200\/mo revenue at risk/);

    const withoutRenewalPriority = calculatePriorityComponents({ ...instrumentedAtRisk, renewalDaysLeft: 90 }, 2500);
    const urgentRenewalPriority = calculatePriorityComponents(instrumentedAtRisk, 2500);
    assert.ok(
      urgentRenewalPriority.priorityScore > withoutRenewalPriority.priorityScore,
      `Expected renewal <= 14d boost to increase priority score (${urgentRenewalPriority.priorityScore} > ${withoutRenewalPriority.priorityScore})`
    );
  });

  test('3. Multi-tenant isolation: Sample Sandbox cleanup, empty workspace alerts & honest Slack digest preview', async () => {
    // 1. Fresh Workspace B must start with zero customers and zero seeded alerts (no ws-default bleed)
    const alertsB = await apiJson('/api/alerts', { token: tokenFounderB });
    assert.equal(alertsB.status, 200);
    assert.equal(Array.isArray(alertsB.data), true);
    assert.equal(alertsB.data.length, 0);

    // 2. Onboarding workspace setup updates Founder B's company name cleanly and preserves Workspace A
    const setupB = await apiJson('/api/auth/setup-workspace', {
      method: 'POST',
      token: tokenFounderB,
      body: { companyName: 'Liam Labs Onboarding Co', selectedPlan: 'growth', billingCycle: 'monthly' }
    });
    assert.equal(setupB.status, 200);
    assert.equal(setupB.data.workspaceId, workspaceB);

    // 3. Load Sample Sandbox into Workspace A (which already has 1 real imported customer Northwind Co)
    const loadDemoA = await apiJson('/api/customers/load-demo', {
      method: 'POST',
      token: tokenFounderA
    });
    assert.equal(loadDemoA.status, 200);
    assert.ok(loadDemoA.data.count > 0);

    // Also load Sample Sandbox into Workspace B so we verify cross-tenant clear-demo safety
    const loadDemoB = await apiJson('/api/customers/load-demo', {
      method: 'POST',
      token: tokenFounderB
    });
    assert.equal(loadDemoB.status, 200);
    assert.ok(loadDemoB.data.count > 0);

    // Clear Sample Sandbox in Workspace A ONLY
    const clearDemoA = await apiJson('/api/customers/clear-demo', {
      method: 'POST',
      token: tokenFounderA
    });
    assert.equal(clearDemoA.status, 200);
    assert.equal(clearDemoA.data.removedCount, loadDemoA.data.count);

    // Workspace A retains real imported Northwind Co and has zero demo accounts left
    const listA = await apiJson('/api/customers', { token: tokenFounderA });
    assert.equal(listA.status, 200);
    assert.equal(listA.data.total, 1);
    assert.equal(listA.data.customers[0].email, 'ops@northwind.io');
    assert.equal(
      listA.data.customers.some((c: any) => c.isDemo === true || c.is_demo_data === true),
      false
    );

    // Workspace B demo accounts were NOT touched by Workspace A's clear-demo
    const listB = await apiJson('/api/customers', { token: tokenFounderB });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.total, loadDemoB.data.count);

    // 4. Add a high-risk account in Workspace A and verify test-slack preview summarizes it honestly without leaking Workspace B
    const manualRiskA = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenFounderA,
      body: {
        customerId: 'northwind-urgent-1',
        customerName: 'Critical Client Alpha',
        email: 'cfo@critical-alpha.io',
        plan: 'Growth',
        mrr: 2800,
        paymentStatus: 'Failed',
        failedPaymentsCount: 2,
        ticketsLast30Days: 4
      }
    });
    assert.equal(manualRiskA.status, 200);

    const slackPreview = await apiJson('/api/alerts/test-slack', {
      method: 'POST',
      token: tokenFounderA,
      body: { email: 'maya.readiness@example.com', channel: '#retention' }
    });
    assert.equal(slackPreview.status, 200);
    assert.equal(slackPreview.data.delivered, false);
    assert.equal(slackPreview.data.simulated, true);
    assert.match(String(slackPreview.data.payload?.text || ''), /Critical Client Alpha/);
    // Never leaks Founder B's accounts into Founder A's digest preview
    assert.doesNotMatch(String(slackPreview.data.payload?.text || ''), /Liam/);
  });
});
