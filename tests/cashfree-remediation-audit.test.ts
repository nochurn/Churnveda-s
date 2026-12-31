/**
 * CHURNVEDA — CASHFREE REMEDIATION AUDIT TEST SUITE
 *
 * IMPORTANT:
 * - All Cashfree API client tests in this file mock `globalThis.fetch`.
 * - All webhook lifecycle tests send SIMULATED HMAC-SHA256-signed webhooks to a local
 *   isolated Churnveda Express server backed by SQLite WAL.
 * - NO live Cashfree Sandbox or Production API calls are made (no credentials in env).
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CASHFREE_PLAN_AUDIT_METADATA,
  CASHFREE_SANDBOX_PLAN_IDS,
  buildCashfreeOrderId,
  buildCashfreeSubscriptionId,
  cancelCashfreeSubscription,
  createCashfreeRefund,
  createCashfreeSubscription,
  fetchCashfreePlan,
  fetchCashfreeRefund,
  fetchCashfreeSubscription,
  fetchCashfreeSubscriptionPayments,
  getCashfreeConfig,
  getCashfreePublicStatus,
  isValidCashfreeSubscriptionId,
  resolveCashfreePlanId,
  resolveTierCycleByCashfreePlanId,
  verifyCashfreeSubscriptionWorkspaceHash,
  verifyCashfreeWebhookSignature
} from '../server/cashfree.ts';
import { assertStagingCashfreeSafe } from '../server/stagingGuard.ts';
import { buildAuthoritativeBillingPlans } from '../server/billingPlans.ts';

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

async function waitForServer(baseUrl: string, logs: string[], timeoutMs = 25000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const data = await res.json();
        if (data?.status === 'ok' && data?.dbReady === true) return;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Remediation audit server did not boot.\nLogs:\n${logs.join('')}`);
}

async function stopProcessOnly(proc: ChildProcess | null): Promise<void> {
  if (proc && proc.pid) {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

function spawnServer(port: number, dir: string, secret: string, logs: string[]): ChildProcess {
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  const proc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: dir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      CASHFREE_APP_ID: 'TEST_remediation_sim_id',
      CASHFREE_SECRET_KEY: secret
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  proc.stdout?.on('data', (d) => logs.push(d.toString()));
  proc.stderr?.on('data', (d) => logs.push(d.toString()));
  return proc;
}

function signWebhook(rawBody: string, timestamp: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}${rawBody}`, 'utf8').digest('base64');
}

async function sendSignedWebhook(
  baseUrl: string,
  payload: unknown,
  secret: string,
  timestamp = String(Date.now()),
  overrideSig?: string
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const sig = overrideSig ?? signWebhook(rawBody, timestamp, secret);
  return await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-webhook-timestamp': timestamp,
      'x-webhook-signature': sig
    },
    body: rawBody
  });
}

async function signupWorkspace(baseUrl: string, email: string, ip: string, plan: string, cycle: string) {
  const res = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({
      fullName: `Rem ${plan} ${cycle}`,
      companyName: `Rem ${plan} ${cycle} Co`,
      email,
      password: 'StrongPassword!99',
      confirmPassword: 'StrongPassword!99',
      agreedToTerms: true,
      selectedPlan: plan,
      billingCycle: cycle
    })
  });
  assert.equal(res.status, 201, `Signup failed for ${email}`);
  const data = await res.json();
  return { token: data.token as string, workspaceId: data.user.workspaceId as string, userId: data.user.id as string };
}

function openSqlite(dir: string, readOnly = true): DatabaseSync {
  const candidates = fs.readdirSync(dir).filter((f) => f.endsWith('.db') || f.endsWith('.sqlite'));
  assert.ok(candidates.length > 0, `No SQLite database found in ${dir}`);
  return new DatabaseSync(path.join(dir, candidates[0]), { readOnly });
}

describe('Cashfree Remediation Audit — Config, Mocked API Client, Migrations & Lifecycle', () => {
  test('1. Key prefix fail-closed & staging safety guard (UNIT)', () => {
    const prevAppId = process.env.CASHFREE_APP_ID;
    const prevSecret = process.env.CASHFREE_SECRET_KEY;
    try {
      // Unknown key prefix -> invalid, configured=false (never silently defaults to sandbox)
      process.env.CASHFREE_APP_ID = 'MYSTERY_KEY_123';
      process.env.CASHFREE_SECRET_KEY = 'opaque_secret_456';
      const unknownCfg = getCashfreeConfig();
      assert.equal(unknownCfg.configured, false);
      assert.equal(unknownCfg.mode, 'invalid');
      assert.equal(unknownCfg.configError, 'UNKNOWN_KEY_PREFIX');

      // Mismatched TEST app id + production secret -> invalid, configured=false
      process.env.CASHFREE_APP_ID = 'TEST123456789';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_prod_abcdef123456';
      const mismatchCfg = getCashfreeConfig();
      assert.equal(mismatchCfg.configured, false);
      assert.equal(mismatchCfg.mode, 'invalid');
      assert.equal(mismatchCfg.configError, 'MISMATCHED_KEY_ENV');

      // Reverse mismatch: non-TEST app id + test secret -> invalid, configured=false
      process.env.CASHFREE_APP_ID = 'PROD123456789';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_test_abcdef123456';
      const reverseMismatchCfg = getCashfreeConfig();
      assert.equal(reverseMismatchCfg.configured, false);
      assert.equal(reverseMismatchCfg.mode, 'invalid');
      assert.equal(reverseMismatchCfg.configError, 'MISMATCHED_KEY_ENV');

      // Production mode blocks hardcoded sandbox plan ID pasted into env override
      process.env.CASHFREE_PLAN_ID_STARTER_MONTHLY = CASHFREE_SANDBOX_PLAN_IDS.starter_monthly;
      assert.equal(resolveCashfreePlanId('starter', 'monthly', 'production'), null);
      delete process.env.CASHFREE_PLAN_ID_STARTER_MONTHLY;

      // Reverse lookup maps sandbox plan ID back to tier/cycle
      assert.deepEqual(resolveTierCycleByCashfreePlanId(CASHFREE_SANDBOX_PLAN_IDS.growth_annual, 'sandbox'), {
        tier: 'growth',
        billingCycle: 'annual'
      });

      // Webhook timestamp tolerance matches Cashfree retry behavior (10m & 30m retries accepted, >24h past & +10m future rejected)
      const now = Date.now();
      const body = '{"type":"PAYMENT_SUCCESS_WEBHOOK"}';
      const secret = 'cf_ts_test_secret';
      const mkSig = (ts: string) => crypto.createHmac('sha256', secret).update(`${ts}${body}`).digest('base64');
      const ts10m = String(now - 10 * 60 * 1000);
      assert.equal(verifyCashfreeWebhookSignature({ rawBody: body, timestamp: ts10m, signature: mkSig(ts10m), secret, nowMs: now }).valid, true);
      const ts30m = String(now - 30 * 60 * 1000);
      assert.equal(verifyCashfreeWebhookSignature({ rawBody: body, timestamp: ts30m, signature: mkSig(ts30m), secret, nowMs: now }).valid, true);
      const ts25h = String(now - 25 * 60 * 60 * 1000);
      assert.equal(verifyCashfreeWebhookSignature({ rawBody: body, timestamp: ts25h, signature: mkSig(ts25h), secret, nowMs: now }).reason, 'timestamp_out_of_tolerance');
      const tsFuture10m = String(now + 10 * 60 * 1000);
      assert.equal(verifyCashfreeWebhookSignature({ rawBody: body, timestamp: tsFuture10m, signature: mkSig(tsFuture10m), secret, nowMs: now }).reason, 'timestamp_out_of_tolerance');

      // Valid sandbox keys -> configured=true, mode=sandbox
      process.env.CASHFREE_APP_ID = 'TEST123456789';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_test_abcdef123456';
      const sbCfg = getCashfreeConfig();
      assert.equal(sbCfg.configured, true);
      assert.equal(sbCfg.mode, 'sandbox');
      assert.equal(sbCfg.configError, undefined);

      // Missing keys -> configured=false, mode=sandbox, MISSING_CREDENTIALS
      delete process.env.CASHFREE_APP_ID;
      delete process.env.CASHFREE_SECRET_KEY;
      const missingCfg = getCashfreeConfig();
      assert.equal(missingCfg.configured, false);
      assert.equal(missingCfg.mode, 'sandbox');
      assert.equal(missingCfg.configError, 'MISSING_CREDENTIALS');

      // Staging guard rejects live secret, unknown secret prefix, non-TEST app id
      assert.throws(() =>
        assertStagingCashfreeSafe({
          CHURNVEDA_RUNTIME_ENV: 'staging',
          CASHFREE_APP_ID: 'TEST123',
          CASHFREE_SECRET_KEY: 'cfsk_ma_prod_livekey'
        })
      );
      assert.throws(() =>
        assertStagingCashfreeSafe({
          CHURNVEDA_RUNTIME_ENV: 'staging',
          CASHFREE_APP_ID: 'TEST123',
          CASHFREE_SECRET_KEY: 'unknown_secret_format'
        })
      );
      assert.throws(() =>
        assertStagingCashfreeSafe({
          CHURNVEDA_RUNTIME_ENV: 'staging',
          CASHFREE_APP_ID: 'PROD123456',
          CASHFREE_SECRET_KEY: 'cfsk_ma_test_sandboxkey'
        })
      );
      assert.doesNotThrow(() =>
        assertStagingCashfreeSafe({
          CHURNVEDA_RUNTIME_ENV: 'staging',
          CASHFREE_APP_ID: 'TEST123456',
          CASHFREE_SECRET_KEY: 'cfsk_ma_test_sandboxkey'
        })
      );
    } finally {
      if (prevAppId === undefined) delete process.env.CASHFREE_APP_ID;
      else process.env.CASHFREE_APP_ID = prevAppId;
      if (prevSecret === undefined) delete process.env.CASHFREE_SECRET_KEY;
      else process.env.CASHFREE_SECRET_KEY = prevSecret;
    }
  });

  test('2. Approved pricing preserved & Enterprise Annual 1-debit limit flagged (UNIT)', () => {
    const plans = buildAuthoritativeBillingPlans().filter((p) => p.is_active);
    assert.equal(plans.length, 6);
    const byKey = Object.fromEntries(plans.map((p) => [`${p.tier}_${p.billing_cycle}`, p]));
    assert.equal(byKey.starter_monthly.amount_usd, 99);
    assert.equal(byKey.starter_annual.amount_usd, 999);
    assert.equal(byKey.growth_monthly.amount_usd, 199);
    assert.equal(byKey.growth_annual.amount_usd, 1999);
    assert.equal(byKey.pro_monthly.amount_usd, 349);
    assert.equal(byKey.pro_annual.amount_usd, 3490);

    // Every plan maps to its sandbox plan ID, never production
    for (const key of Object.keys(CASHFREE_SANDBOX_PLAN_IDS) as Array<keyof typeof CASHFREE_SANDBOX_PLAN_IDS>) {
      const [tier, cycle] = key.split('_') as ['starter' | 'growth' | 'pro', 'monthly' | 'annual'];
      assert.equal(resolveCashfreePlanId(tier, cycle, 'sandbox'), CASHFREE_SANDBOX_PLAN_IDS[key]);
      assert.equal(resolveCashfreePlanId(tier, cycle, 'production'), null);
    }

    // Enterprise Annual 1-debit limitation explicitly flagged
    assert.equal(CASHFREE_PLAN_AUDIT_METADATA.pro_annual.documentedMaxCycles, 1);
    assert.equal(CASHFREE_PLAN_AUDIT_METADATA.pro_annual.autoRenewalSupported, false);
    assert.match(CASHFREE_PLAN_AUDIT_METADATA.pro_annual.warning || '', /^ENTERPRISE_ANNUAL_ONE_DEBIT_LIMIT/);

    const status = getCashfreePublicStatus();
    assert.ok(status.planWarnings?.pro_annual, 'Expected pro_annual warning in public status');
    assert.match(status.planWarnings?.pro_annual || '', /ENTERPRISE_ANNUAL_ONE_DEBIT_LIMIT/);

    // Subscription ID helper validation & workspace hash binding
    const subId = buildCashfreeSubscriptionId('ws-alpha-9', 'growth', 'monthly');
    assert.equal(isValidCashfreeSubscriptionId(subId), true);
    assert.equal(verifyCashfreeSubscriptionWorkspaceHash(subId, 'ws-alpha-9'), true);
    assert.equal(verifyCashfreeSubscriptionWorkspaceHash(subId, 'ws-beta-2'), false);
    assert.equal(isValidCashfreeSubscriptionId('bad id with spaces'), false);
  });

  test('3. Official Cashfree Subscriptions & Refunds API client contracts (MOCKED FETCH)', async () => {
    const prevFetch = globalThis.fetch;
    const prevAppId = process.env.CASHFREE_APP_ID;
    const prevSecret = process.env.CASHFREE_SECRET_KEY;
    const calls: Array<{ url: string; method: string; apiVersion: string | null; body?: any }> = [];

    process.env.CASHFREE_APP_ID = 'TEST_mock_client_id';
    process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_test_mock_secret_12345';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers || {});
      calls.push({
        url,
        method: init?.method || 'GET',
        apiVersion: headers.get('x-api-version'),
        body: init?.body ? JSON.parse(String(init.body)) : undefined
      });
      if (url.includes('/pg/plans/')) {
        return new Response(JSON.stringify({ plan_id: 'plan_test', plan_max_cycles: 12, plan_currency: 'INR' }), { status: 200 });
      }
      if (url.endsWith('/pg/subscriptions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ subscription_id: 'cvsub_grwm_test', cf_subscription_id: '12345', subscription_session_id: 'sess_1', subscription_status: 'INITIALIZED' }), { status: 200 });
      }
      if (url.includes('/pg/subscriptions/') && url.endsWith('/manage')) {
        return new Response(JSON.stringify({ subscription_id: 'cvsub_grwm_test', subscription_status: 'CANCELLED' }), { status: 200 });
      }
      if (url.includes('/pg/subscriptions/') && url.endsWith('/payments')) {
        return new Response(JSON.stringify([{ cf_payment_id: 'pay_1', payment_status: 'SUCCESS' }]), { status: 200 });
      }
      if (url.includes('/pg/subscriptions/')) {
        return new Response(JSON.stringify({ subscription_id: 'cvsub_grwm_test', subscription_status: 'ACTIVE' }), { status: 200 });
      }
      if (url.endsWith('/refunds') && init?.method === 'POST') {
        return new Response(JSON.stringify({ cf_refund_id: 'cf_ref_1', refund_id: 'ref_1', refund_status: 'PENDING', refund_amount: 20 }), { status: 200 });
      }
      if (url.includes('/refunds/')) {
        return new Response(JSON.stringify({ cf_refund_id: 'cf_ref_1', refund_id: 'ref_1', refund_status: 'SUCCESS', refund_amount: 20 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      await fetchCashfreePlan('plan_test');
      await createCashfreeSubscription({
        subscriptionId: 'cvsub_grwm_test',
        planId: 'plan_test',
        customerEmail: 'a@example.com',
        customerName: 'Alice',
        customerPhone: '9876543210',
        returnUrl: 'https://example.com/return',
        subscriptionTags: { workspace_id: 'ws_1' }
      });
      await fetchCashfreeSubscription('cvsub_grwm_test');
      await fetchCashfreeSubscriptionPayments('cvsub_grwm_test');
      await cancelCashfreeSubscription('cvsub_grwm_test');
      await createCashfreeRefund({ orderId: 'cv_ord_test_12345', refundId: 'ref_1', refundAmount: 20, refundNote: 'Partial refund' });
      await fetchCashfreeRefund('cv_ord_test_12345', 'ref_1');

      assert.equal(calls.length, 7);
      for (const c of calls) {
        assert.equal(c.apiVersion, '2025-01-01');
        assert.ok(c.url.startsWith('https://sandbox.cashfree.com/pg/'), `Expected sandbox PG URL, got ${c.url}`);
      }
      assert.equal(calls[0].method, 'GET');
      assert.ok(calls[0].url.endsWith('/pg/plans/plan_test'));
      assert.equal(calls[1].method, 'POST');
      assert.ok(calls[1].url.endsWith('/pg/subscriptions'));
      assert.equal(calls[1].body.plan_details.plan_id, 'plan_test');
      assert.equal(calls[1].body.subscription_meta.return_url, 'https://example.com/return');
      assert.equal(calls[2].method, 'GET');
      assert.ok(calls[2].url.endsWith('/pg/subscriptions/cvsub_grwm_test'));
      assert.equal(calls[3].method, 'GET');
      assert.ok(calls[3].url.endsWith('/pg/subscriptions/cvsub_grwm_test/payments'));
      assert.equal(calls[4].method, 'POST');
      assert.ok(calls[4].url.endsWith('/pg/subscriptions/cvsub_grwm_test/manage'));
      assert.deepEqual(calls[4].body, { subscription_id: 'cvsub_grwm_test', action: 'CANCEL' });
      assert.equal(calls[5].method, 'POST');
      assert.ok(calls[5].url.endsWith('/pg/orders/cv_ord_test_12345/refunds'));
      assert.equal(calls[5].body.refund_amount, 20);
      assert.equal(calls[6].method, 'GET');
      assert.ok(calls[6].url.endsWith('/pg/orders/cv_ord_test_12345/refunds/ref_1'));
    } finally {
      globalThis.fetch = prevFetch;
      if (prevAppId === undefined) delete process.env.CASHFREE_APP_ID;
      else process.env.CASHFREE_APP_ID = prevAppId;
      if (prevSecret === undefined) delete process.env.CASHFREE_SECRET_KEY;
      else process.env.CASHFREE_SECRET_KEY = prevSecret;
    }
  });
});

describe('Cashfree Remediation Audit — DB Migration, Restart Persistence, Recurring Lifecycle & Partial/Full Refunds (SIMULATED)', () => {
  const webhookSecret = 'cf_remediation_sim_secret_20261229';
  let port = 0;
  let baseUrl = '';
  let dir = '';
  let proc: ChildProcess | null = null;
  let logs: string[] = [];

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-remediation-audit-'));
    // Seed a legacy pre-v2 SQLite schema with legacy razorpay_* columns & rows to verify additive migration + backfill
    const legacyDbPath = path.join(dir, 'nochurn.db');
    const legacyDb = new DatabaseSync(legacyDbPath);
    legacyDb.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        company_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        phone TEXT,
        email_verified INTEGER DEFAULT 0,
        selected_plan TEXT DEFAULT 'starter',
        plan_edition TEXT DEFAULT 'standard',
        billing_status TEXT DEFAULT 'trialing',
        workspace_id TEXT NOT NULL,
        role TEXT DEFAULT 'Admin',
        razorpay_subscription_id TEXT,
        razorpay_plan_id TEXT,
        billing_plan_id TEXT,
        trial_ends_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT UNIQUE NOT NULL,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        tier TEXT NOT NULL,
        plan_edition TEXT DEFAULT 'standard',
        billing_cycle TEXT NOT NULL,
        billing_plan_id TEXT NOT NULL,
        razorpay_plan_id TEXT NOT NULL,
        razorpay_subscription_id TEXT,
        razorpay_mandate_id TEXT,
        razorpay_token_id TEXT,
        status TEXT NOT NULL,
        autopay_status TEXT DEFAULT 'not_established',
        payment_method_type TEXT,
        billing_frequency TEXT,
        next_billing_at TEXT,
        mandate_authorized_at TEXT,
        mandate_failure_reason TEXT,
        verification_amount_cents INTEGER,
        verification_currency TEXT,
        consent_accepted_at TEXT,
        trial_started_at TEXT,
        trial_ends_at TEXT,
        payment_verification_status TEXT NOT NULL,
        razorpay_verification_order_id TEXT,
        razorpay_verification_payment_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE subscription_payments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT,
        subscription_id TEXT NOT NULL,
        razorpay_payment_id TEXT UNIQUE NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        amount_usd REAL NOT NULL,
        amount_cents INTEGER NOT NULL,
        converted_inr_amount REAL,
        fee REAL,
        tax REAL,
        settlement_status TEXT NOT NULL DEFAULT 'pending',
        raw_event TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO workspaces (id, name, owner_id, created_at, updated_at)
      VALUES ('ws_legacy_rzp', 'Legacy Rzp Co', 'usr_legacy_rzp', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO users (id, full_name, company_name, email, password_hash, email_verified, selected_plan, billing_status, workspace_id, razorpay_subscription_id, razorpay_plan_id, billing_plan_id, created_at, updated_at)
      VALUES ('usr_legacy_rzp', 'Legacy Owner', 'Legacy Rzp Co', 'legacy@example.com', 'hash_legacy', 1, 'growth', 'active', 'ws_legacy_rzp', 'sub_rzp_legacy_1', 'plan_rzp_legacy_1', 'plan_tier_growth_monthly', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO subscriptions (id, workspace_id, user_id, email, tier, billing_cycle, billing_plan_id, razorpay_plan_id, razorpay_subscription_id, status, payment_verification_status, razorpay_verification_order_id, razorpay_verification_payment_id, created_at, updated_at)
      VALUES ('sub_row_legacy', 'ws_legacy_rzp', 'usr_legacy_rzp', 'legacy@example.com', 'growth', 'monthly', 'plan_tier_growth_monthly', 'plan_rzp_legacy_1', 'sub_rzp_legacy_1', 'active', 'verified', 'order_rzp_legacy_1', 'pay_rzp_legacy_1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      INSERT INTO subscription_payments (id, workspace_id, user_id, subscription_id, razorpay_payment_id, currency, amount_usd, amount_cents, settlement_status, created_at, updated_at)
      VALUES ('sp_legacy_1', 'ws_legacy_rzp', 'usr_legacy_rzp', 'sub_row_legacy', 'pay_rzp_legacy_1', 'USD', 199, 19900, 'settled', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    legacyDb.close();

    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    proc = spawnServer(port, dir, webhookSecret, logs);
    await waitForServer(baseUrl, logs);
  });

  after(async () => {
    await stopProcessOnly(proc);
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('1. Pre-v2 legacy Razorpay rows migrate cleanly and backfill provider-neutral columns without data loss', () => {
    const db = openSqlite(dir, true);
    try {
      const legacyUser = db.prepare('SELECT * FROM users WHERE id = ?').get('usr_legacy_rzp') as any;
      assert.ok(legacyUser);
      assert.equal(legacyUser.razorpay_subscription_id, 'sub_rzp_legacy_1');
      assert.equal(legacyUser.provider_subscription_id, 'sub_rzp_legacy_1');
      assert.equal(legacyUser.provider_plan_id, 'plan_rzp_legacy_1');

      const legacySub = db.prepare('SELECT * FROM subscriptions WHERE workspace_id = ?').get('ws_legacy_rzp') as any;
      assert.ok(legacySub);
      assert.equal(legacySub.razorpay_subscription_id, 'sub_rzp_legacy_1');
      assert.equal(legacySub.provider_subscription_id, 'sub_rzp_legacy_1');
      assert.equal(legacySub.provider_plan_id, 'plan_rzp_legacy_1');
      assert.equal(legacySub.provider_order_id, 'order_rzp_legacy_1');
      assert.equal(legacySub.provider_payment_id, 'pay_rzp_legacy_1');

      const legacyPay = db.prepare('SELECT * FROM subscription_payments WHERE id = ?').get('sp_legacy_1') as any;
      assert.ok(legacyPay);
      assert.equal(legacyPay.razorpay_payment_id, 'pay_rzp_legacy_1');
      assert.equal(legacyPay.provider_payment_id, 'pay_rzp_legacy_1');
    } finally {
      db.close();
    }
  });

  test('2. Recurring subscription lifecycle: initial payment, idempotent replay, renewal extension, failed payment, recovery, out-of-order ignore, and SERVER RESTART persistence', async () => {
    const ws = await signupWorkspace(baseUrl, 'recurring@example.com', '10.90.0.1', 'growth', 'monthly');
    const wsOther = await signupWorkspace(baseUrl, 'other@example.com', '10.90.0.2', 'starter', 'monthly');
    const subId = buildCashfreeSubscriptionId(ws.workspaceId, 'growth', 'monthly');
    const t0 = new Date('2026-12-29T10:00:00.000Z').toISOString();

    // Cross-tenant spoof on subscription ID hash -> 403 WORKSPACE_MISMATCH
    const spoofRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t0,
        data: {
          subscription_details: {
            subscription_id: subId,
            subscription_tags: { workspace_id: wsOther.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: { cf_payment_id: 'sub_spoof_1', payment_amount: 199, currency: 'USD' }
        }
      },
      webhookSecret
    );
    assert.equal(spoofRes.status, 403);
    assert.equal((await spoofRes.json()).code, 'WORKSPACE_MISMATCH');

    // Currency & amount mismatch -> 400
    const badCurrRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t0,
        data: {
          subscription_details: { subscription_id: subId, subscription_tags: { workspace_id: ws.workspaceId, tier: 'growth', billing_cycle: 'monthly' } },
          payment_details: { cf_payment_id: 'sub_bad_curr', payment_amount: 199, currency: 'EUR' }
        }
      },
      webhookSecret
    );
    assert.equal(badCurrRes.status, 400);

    const badAmtRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t0,
        data: {
          subscription_details: { subscription_id: subId, subscription_tags: { workspace_id: ws.workspaceId, tier: 'growth', billing_cycle: 'monthly' } },
          payment_details: { cf_payment_id: 'sub_bad_amt', payment_amount: 1, currency: 'USD' }
        }
      },
      webhookSecret
    );
    assert.equal(badAmtRes.status, 400);

    // Invalid signature, >24h stale timestamp, and +10m future timestamp -> 401
    const badSig = await sendSignedWebhook(baseUrl, { type: 'SUBSCRIPTION_STATUS_CHANGED' }, webhookSecret, String(Date.now()), 'bad-sig');
    assert.equal(badSig.status, 401);
    const staleTs = await sendSignedWebhook(baseUrl, { type: 'SUBSCRIPTION_STATUS_CHANGED' }, webhookSecret, String(Date.now() - 25 * 60 * 60 * 1000));
    assert.equal(staleTs.status, 401);
    const futureTs = await sendSignedWebhook(baseUrl, { type: 'SUBSCRIPTION_STATUS_CHANGED' }, webhookSecret, String(Date.now() + 10 * 60 * 1000));
    assert.equal(futureTs.status, 401);

    // Unsupported currency on create-order fails closed (400 INVALID_CURRENCY, never coerces EUR to INR)
    const badCreateCurr = await fetch(`${baseUrl}/api/billing/cashfree/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ws.token}` },
      body: JSON.stringify({ tier: 'growth', billingCycle: 'monthly', currency: 'EUR', customerPhone: '9876543210' })
    });
    assert.equal(badCreateCurr.status, 400);
    assert.equal((await badCreateCurr.json()).code, 'INVALID_CURRENCY');

    // Non-Admin (Analyst) attempting refund is strictly blocked (403)
    const unknownRefund = await fetch(`${baseUrl}/api/billing/cashfree/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ws.token}` },
      body: JSON.stringify({ orderId: buildCashfreeOrderId(ws.workspaceId, 'growth', 'monthly'), refundAmount: 10 })
    });
    assert.equal(unknownRefund.status, 403);

    // Initial recurring payment succeeds
    const pay1Res = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t0,
        data: {
          subscription_details: {
            subscription_id: subId,
            cf_subscription_id: 'cfsub_num_101',
            plan_id: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly,
            subscription_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: {
            cf_payment_id: 'cfsub_pay_101',
            order_id: 'cfsub_ord_101',
            payment_amount: 199,
            currency: 'USD',
            payment_group: 'credit_card'
          }
        }
      },
      webhookSecret
    );
    assert.equal(pay1Res.status, 200);
    const pay1Body = await pay1Res.json();
    assert.equal(pay1Body.alreadyProcessed, false);
    assert.equal(pay1Body.isRenewal, false);
    const period1EndMs = new Date(pay1Body.nextBillingAt).getTime();

    // Duplicate replay -> idempotent, NO double extension
    const pay1DupRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t0,
        data: {
          subscription_details: {
            subscription_id: subId,
            cf_subscription_id: 'cfsub_num_101',
            plan_id: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly,
            subscription_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: {
            cf_payment_id: 'cfsub_pay_101',
            order_id: 'cfsub_ord_101',
            payment_amount: 199,
            currency: 'USD',
            payment_group: 'credit_card'
          }
        }
      },
      webhookSecret
    );
    assert.equal(pay1DupRes.status, 200);
    const pay1DupBody = await pay1DupRes.json();
    assert.equal(pay1DupBody.alreadyProcessed, true);
    assert.equal(new Date(pay1DupBody.nextBillingAt).getTime(), period1EndMs);

    // Renewal payment extends period end by +30 days from prior period end
    const t1 = new Date('2027-01-28T10:00:00.000Z').toISOString();
    const renewRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t1,
        data: {
          subscription_details: {
            subscription_id: subId,
            cf_subscription_id: 'cfsub_num_101',
            plan_id: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly,
            subscription_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: {
            cf_payment_id: 'cfsub_pay_102',
            order_id: 'cfsub_ord_102',
            payment_amount: 199,
            currency: 'USD',
            payment_group: 'credit_card'
          }
        }
      },
      webhookSecret
    );
    assert.equal(renewRes.status, 200);
    const renewBody = await renewRes.json();
    assert.equal(renewBody.isRenewal, true);
    const period2EndMs = new Date(renewBody.nextBillingAt).getTime();
    const extendedDays = Math.round((period2EndMs - period1EndMs) / 86400000);
    assert.equal(extendedDays, 30, `Expected renewal to extend period by 30d, got ${extendedDays}d`);

    // Out-of-order stale status event (event_time < t1) must be ignored
    const staleStatusRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_STATUS_CHANGED',
        event_time: '2026-12-20T00:00:00.000Z',
        data: { subscription_details: { subscription_id: subId, subscription_status: 'CANCELLED' } }
      },
      webhookSecret
    );
    assert.equal(staleStatusRes.status, 200);
    assert.equal((await staleStatusRes.json()).staleIgnored, true);
    const meStillActive = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(meStillActive.user.billingStatus, 'active');

    // Failed recurring payment -> past_due + autopay_status=failed + blocks paid AI endpoint
    const t2 = new Date('2027-02-28T10:00:00.000Z').toISOString();
    const failRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_FAILED',
        event_time: t2,
        data: {
          subscription_details: { subscription_id: subId },
          payment_details: { cf_payment_id: 'cfsub_pay_fail_103', payment_message: 'Insufficient funds' }
        }
      },
      webhookSecret
    );
    assert.equal(failRes.status, 200);
    const blockedAfterFail = await fetch(`${baseUrl}/api/churn/batch-predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ws.token}` }
    });
    assert.ok([402, 403].includes(blockedAfterFail.status), `Expected 402/403 after failed recurring payment, got ${blockedAfterFail.status}`);

    // Recovery payment restores active access!
    const t3 = new Date('2027-03-01T10:00:00.000Z').toISOString();
    const recoverRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: t3,
        data: {
          subscription_details: {
            subscription_id: subId,
            cf_subscription_id: 'cfsub_num_101',
            plan_id: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly,
            subscription_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: {
            cf_payment_id: 'cfsub_pay_103_ok',
            order_id: 'cfsub_ord_103_ok',
            payment_amount: 199,
            currency: 'USD',
            payment_group: 'credit_card'
          }
        }
      },
      webhookSecret
    );
    assert.equal(recoverRes.status, 200);
    const meRecovered = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(meRecovered.user.billingStatus, 'active');
    assert.equal(meRecovered.user.paymentStatus, 'paid');

    // Delayed out-of-order SUBSCRIPTION_PAYMENT_FAILED (< t3) must NOT lock out the recovered subscriber
    const staleFailRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_FAILED',
        event_time: '2027-02-28T11:00:00.000Z',
        data: {
          subscription_details: { subscription_id: subId },
          payment_details: { cf_payment_id: 'cfsub_pay_fail_stale', payment_message: 'Delayed retry failure' }
        }
      },
      webhookSecret
    );
    assert.equal(staleFailRes.status, 200);
    assert.equal((await staleFailRes.json()).staleIgnored, true);
    const meStillRecovered = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(meStillRecovered.user.billingStatus, 'active');

    // Refunding OLD renewal #1 (cfsub_ord_101 / cfsub_pay_101) marks renewal #1 refunded WITHOUT cancelling active renewal #3
    const oldRenewalRefund = await sendSignedWebhook(
      baseUrl,
      {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2027-03-01T12:00:00.000Z',
        data: {
          order: { order_id: 'cfsub_ord_101', order_tags: { workspace_id: ws.workspaceId } },
          refund: { cf_refund_id: 'cf_ref_old_r1', refund_status: 'SUCCESS', refund_amount: 199, cf_payment_id: 'cfsub_pay_101' }
        }
      },
      webhookSecret
    );
    assert.equal(oldRenewalRefund.status, 200);
    const oldRefundBody = await oldRenewalRefund.json();
    assert.equal(oldRefundBody.accessRevoked, false);
    const meAfterOldRefund = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(meAfterOldRefund.user.billingStatus, 'active');

    // === SERVER RESTART PERSISTENCE TEST ===
    await stopProcessOnly(proc);
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    logs = [];
    proc = spawnServer(port, dir, webhookSecret, logs);
    await waitForServer(baseUrl, logs);

    // Re-login after restart to verify full hydration from SQLite
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.90.0.99' },
      body: JSON.stringify({ email: 'recurring@example.com', password: 'StrongPassword!99' })
    });
    assert.equal(loginRes.status, 200);
    const freshToken = (await loginRes.json()).token as string;

    const meAfterRestart = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${freshToken}` } })).json();
    assert.equal(meAfterRestart.user.billingStatus, 'active');
    assert.equal(meAfterRestart.user.paymentStatus, 'paid');
    assert.ok(meAfterRestart.user.currentPeriodEnd, 'currentPeriodEnd lost after server restart!');

    const subDetails = await (await fetch(`${baseUrl}/api/billing/subscription-details`, { headers: { Authorization: `Bearer ${freshToken}` } })).json();
    assert.equal(subDetails.subscription?.status, 'active');
    assert.equal(subDetails.subscription?.autopayStatus || subDetails.subscription?.autopay_status, 'active');

    const db = openSqlite(dir, true);
    try {
      const subRow = db.prepare('SELECT * FROM subscriptions WHERE workspace_id = ?').get(ws.workspaceId) as any;
      assert.equal(subRow.status, 'active');
      assert.equal(subRow.currency, 'USD');
      assert.equal(subRow.payment_provider, 'cashfree');
      assert.equal(subRow.cashfree_subscription_id, subId);
      assert.equal(subRow.cf_subscription_id, 'cfsub_num_101');
      assert.equal(subRow.cashfree_plan_id, CASHFREE_SANDBOX_PLAN_IDS.growth_monthly);
      assert.equal(subRow.cashfree_order_id, 'cfsub_ord_103_ok');
      assert.equal(subRow.cashfree_payment_id, 'cf_pay_cfsub_pay_103_ok');
      assert.ok(subRow.next_billing_at);
      assert.ok(subRow.current_period_end);

      const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(ws.userId) as any;
      assert.equal(userRow.payment_status, 'paid');
      assert.equal(userRow.autopay_status, 'active');
      assert.equal(userRow.payment_provider, 'cashfree');
      assert.equal(userRow.cashfree_subscription_id, subId);
      assert.ok(userRow.current_period_end);

      const payRows = db.prepare('SELECT * FROM subscription_payments WHERE workspace_id = ?').all(ws.workspaceId) as any[];
      assert.equal(payRows.length, 3, 'Expected 3 distinct recurring payments persisted across restart');
    } finally {
      db.close();
    }

    // Merchant-side cancellation webhook revokes access
    const t4 = new Date('2027-03-02T10:00:00.000Z').toISOString();
    const cancelEvt = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_STATUS_CHANGED',
        event_time: t4,
        data: { subscription_details: { subscription_id: subId, subscription_status: 'CUSTOMER_CANCELLED' } }
      },
      webhookSecret
    );
    assert.equal(cancelEvt.status, 200);
    const meCancelled = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${freshToken}` } })).json();
    assert.equal(meCancelled.user.billingStatus, 'cancelled');
    const blockedAfterCancel = await fetch(`${baseUrl}/api/churn/batch-predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freshToken}` }
    });
    assert.ok([402, 403].includes(blockedAfterCancel.status));

    // Delayed out-of-order SUBSCRIPTION_PAYMENT_SUCCESS (< t4) must NOT resurrect cancelled subscription
    const staleSuccessAfterCancel = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_PAYMENT_SUCCESS',
        event_time: '2027-03-01T15:00:00.000Z',
        data: {
          subscription_details: {
            subscription_id: subId,
            cf_subscription_id: 'cfsub_num_101',
            plan_id: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly,
            subscription_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment_details: {
            cf_payment_id: 'cfsub_pay_stale_after_cancel',
            order_id: 'cfsub_ord_stale_after_cancel',
            payment_amount: 199,
            currency: 'USD',
            payment_group: 'credit_card'
          }
        }
      },
      webhookSecret
    );
    assert.equal(staleSuccessAfterCancel.status, 200);
    const meStillCancelled = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${freshToken}` } })).json();
    assert.equal(meStillCancelled.user.billingStatus, 'cancelled');
  });

  test('3. Partial refund keeps paid access active; cumulative full refund revokes access & persists', async () => {
    const ws = await signupWorkspace(baseUrl, 'partial.refund@example.com', '10.91.0.1', 'starter', 'monthly');
    const orderId = buildCashfreeOrderId(ws.workspaceId, 'starter', 'monthly');

    const payRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderId,
            order_amount: 99,
            order_currency: 'USD',
            order_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: 'starter', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: 'part_ref_pay_1', payment_amount: 99, payment_currency: 'USD', payment_group: 'credit_card' }
        }
      },
      webhookSecret
    );
    assert.equal(payRes.status, 200);

    // Partial refund ($20 of $99) -> partially_refunded, access REMAINS ACTIVE
    const partialRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'REFUND_STATUS_WEBHOOK',
        data: {
          order: { order_id: orderId, order_tags: { workspace_id: ws.workspaceId } },
          refund: { cf_refund_id: 'cf_ref_part_1', refund_status: 'SUCCESS', refund_amount: 20, cf_payment_id: 'part_ref_pay_1' }
        }
      },
      webhookSecret
    );
    assert.equal(partialRes.status, 200);
    const partialBody = await partialRes.json();
    assert.equal(partialBody.refundType, 'partial');
    assert.equal(partialBody.accessRevoked, false);

    const mePartial = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(mePartial.user.billingStatus, 'active');

    const db1 = openSqlite(dir, true);
    try {
      const payRow = db1.prepare('SELECT settlement_status, refunded_amount, last_refund_id FROM subscription_payments WHERE workspace_id = ?').get(ws.workspaceId) as any;
      assert.equal(payRow.settlement_status, 'partially_refunded');
      assert.equal(Number(payRow.refunded_amount), 20);
      assert.equal(payRow.last_refund_id, 'cf_ref_part_1');
    } finally {
      db1.close();
    }

    // Remaining refund ($79 of $99, cumulative $99) -> full refund, access REVOKED
    const finalRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'REFUND_STATUS_WEBHOOK',
        data: {
          order: { order_id: orderId, order_tags: { workspace_id: ws.workspaceId } },
          refund: { cf_refund_id: 'cf_ref_part_2', refund_status: 'SUCCESS', refund_amount: 79, cf_payment_id: 'part_ref_pay_1' }
        }
      },
      webhookSecret
    );
    assert.equal(finalRes.status, 200);
    const finalBody = await finalRes.json();
    assert.equal(finalBody.refundType, 'full');
    assert.equal(finalBody.accessRevoked, true);

    const meFull = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
    assert.equal(meFull.user.billingStatus, 'cancelled');

    const blockedAfterFull = await fetch(`${baseUrl}/api/churn/batch-predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ws.token}` }
    });
    assert.ok([402, 403].includes(blockedAfterFull.status));

    const db2 = openSqlite(dir, true);
    try {
      const payRow = db2.prepare('SELECT settlement_status, refunded_amount, last_refund_id FROM subscription_payments WHERE workspace_id = ?').get(ws.workspaceId) as any;
      assert.equal(payRow.settlement_status, 'refunded');
      assert.equal(Number(payRow.refunded_amount), 99);
      assert.equal(payRow.last_refund_id, 'cf_ref_part_2');
      const subRow = db2.prepare('SELECT status, refunded_amount FROM subscriptions WHERE workspace_id = ?').get(ws.workspaceId) as any;
      assert.equal(subRow.status, 'cancelled');
      assert.equal(Number(subRow.refunded_amount), 99);
    } finally {
      db2.close();
    }
  });
});
