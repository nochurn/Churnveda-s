import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  buildCashfreeOrderId,
  sanitizeCashfreePhone,
  isValidCashfreeOrderId,
  verifyCashfreeWebhookSignature,
  getCashfreePublicStatus,
  CASHFREE_SANDBOX_PLAN_IDS,
  resolveCashfreePlanId,
  isCashfreeCurrencyNotEnabledError,
  markCashfreeCurrencyUnsupported,
  clearCashfreeCurrencyUnsupportedCache
} from '../server/cashfree.ts';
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
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Cashfree test server did not boot.\nLogs:\n${logs.join('')}`);
}

async function stopServer(proc: ChildProcess | null, dir: string): Promise<void> {
  if (proc && proc.pid) {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function signCashfreeWebhook(rawBody: string, timestamp: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}${rawBody}`, 'utf8').digest('base64');
}

describe('Cashfree Payment Gateway — Readiness, HMAC Webhook Security & Fail-Closed Suite', () => {
  test('1. Unit helpers: order ID format, phone normalization, and HMAC-SHA256 replay protection', () => {
    const orderId = buildCashfreeOrderId('ws-test-123', 'growth', 'annual');
    assert.equal(isValidCashfreeOrderId(orderId), true);
    assert.ok(orderId.length <= 45);
    assert.equal(isValidCashfreeOrderId('../bad'), false);
    assert.equal(isValidCashfreeOrderId('short'), false);

    assert.equal(sanitizeCashfreePhone('+91 98765-43210'), '9876543210');
    assert.equal(sanitizeCashfreePhone('9876543210'), '9876543210');
    assert.equal(sanitizeCashfreePhone('+1 415 555 2671'), '14155552671');
    assert.equal(sanitizeCashfreePhone('12345'), null);
    assert.equal(sanitizeCashfreePhone(''), null);

    const secret = 'test_cf_webhook_secret_123';
    const rawBody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: orderId } } });
    const nowMs = Date.now();
    const validTs = String(nowMs);
    const validSig = signCashfreeWebhook(rawBody, validTs, secret);

    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody, timestamp: validTs, signature: validSig, secret, nowMs }).valid,
      true
    );
    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody: rawBody + ' ', timestamp: validTs, signature: validSig, secret, nowMs }).valid,
      false
    );
    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody, timestamp: validTs, signature: validSig, secret: 'wrong', nowMs }).valid,
      false
    );
    const retry10mTs = String(nowMs - 10 * 60 * 1000);
    assert.equal(
      verifyCashfreeWebhookSignature({
        rawBody,
        timestamp: retry10mTs,
        signature: signCashfreeWebhook(rawBody, retry10mTs, secret),
        secret,
        nowMs
      }).valid,
      true
    );
    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody, timestamp: String(nowMs - 25 * 60 * 60 * 1000), signature: validSig, secret, nowMs }).reason,
      'timestamp_out_of_tolerance'
    );
    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody, timestamp: String(nowMs + 10 * 60 * 1000), signature: validSig, secret, nowMs }).reason,
      'timestamp_out_of_tolerance'
    );
    assert.equal(
      verifyCashfreeWebhookSignature({ rawBody, timestamp: undefined, signature: undefined, secret, nowMs }).reason,
      'missing_signature_headers'
    );

    const pub = getCashfreePublicStatus();
    assert.equal(pub.provider, 'cashfree');
    assert.ok(!('secretKey' in pub));
    assert.ok(!('appId' in pub));

    // Auto-detection: prod secret key -> production; test key/app id -> sandbox
    const prevEnv = {
      id: process.env.CASHFREE_APP_ID,
      sk: process.env.CASHFREE_SECRET_KEY
    };
    try {
      process.env.CASHFREE_APP_ID = '1234567890abcdef';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_prod_dummy_secret_value';
      const prodStatus = getCashfreePublicStatus();
      assert.equal(prodStatus.mode, 'production');
      assert.equal(prodStatus.webhookConfigured, true);
      assert.ok(!JSON.stringify(prodStatus).includes('cfsk_ma_prod_dummy'));

      process.env.CASHFREE_APP_ID = 'TEST12345678';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_test_dummy_secret_value';
      const testStatus = getCashfreePublicStatus();
      assert.equal(testStatus.mode, 'sandbox');
      assert.equal(testStatus.webhookConfigured, true);
      assert.ok(!JSON.stringify(testStatus).includes('cfsk_ma_test_dummy'));

      // Verify all 6 Cashfree Test Environment Plan IDs match exact tiers, cycles & USD prices
      const plans = buildAuthoritativeBillingPlans();
      const byId = new Map(plans.map((p) => [p.id, p]));
      const expected: Array<[string, 'starter' | 'growth' | 'pro', 'monthly' | 'annual', number, string]> = [
        ['plan_tier_starter_monthly', 'starter', 'monthly', 99, 'plan_1798528885329_hpaop3'],
        ['plan_tier_starter_annual', 'starter', 'annual', 999, 'plan_1798528938207_5j2adj'],
        ['plan_tier_growth_monthly', 'growth', 'monthly', 199, 'plan_1798529016068_1mjv1c'],
        ['plan_tier_growth_annual', 'growth', 'annual', 1999, 'plan_1798529072356_c7cmoo'],
        ['plan_tier_pro_monthly', 'pro', 'monthly', 349, 'plan_1798529175265_tz26b2'],
        ['plan_tier_pro_annual', 'pro', 'annual', 3490, 'plan_1798529321591_vpl8ft']
      ];
      for (const [planId, tier, cycle, usd, cfId] of expected) {
        const rec = byId.get(planId);
        assert.ok(rec, `Missing billing plan ${planId}`);
        assert.equal(rec.amount_usd, usd);
        assert.equal(rec.cashfree_plan_id, cfId);
        assert.equal(rec.cashfree_plan_id_env, 'sandbox');
        assert.equal(rec.razorpay_plan_id, '');
        assert.equal(CASHFREE_SANDBOX_PLAN_IDS[`${tier}_${cycle}`], cfId);
        assert.equal(resolveCashfreePlanId(tier, cycle, 'sandbox'), cfId);
        assert.equal(resolveCashfreePlanId(tier, cycle, 'production'), null);
      }
      // Verify currency-not-enabled detection and supportedCurrencies cache filtering
      assert.equal(
        isCashfreeCurrencyNotEnabledError(new Error('order Currency not enabled for this merchant account')),
        true
      );
      assert.equal(isCashfreeCurrencyNotEnabledError({ code: 'order_currency_not_enabled' }), true);
      assert.equal(isCashfreeCurrencyNotEnabledError(new Error('Invalid phone number')), false);

      clearCashfreeCurrencyUnsupportedCache();
      process.env.CASHFREE_APP_ID = '1234567890abcdef';
      process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_prod_dummy_secret_value';
      assert.deepEqual(getCashfreePublicStatus().supportedCurrencies, ['INR', 'USD']);
      markCashfreeCurrencyUnsupported('production', 'USD');
      assert.deepEqual(getCashfreePublicStatus().supportedCurrencies, ['INR']);
      clearCashfreeCurrencyUnsupportedCache();
    } finally {
      clearCashfreeCurrencyUnsupportedCache();
      if (prevEnv.id === undefined) delete process.env.CASHFREE_APP_ID; else process.env.CASHFREE_APP_ID = prevEnv.id;
      if (prevEnv.sk === undefined) delete process.env.CASHFREE_SECRET_KEY; else process.env.CASHFREE_SECRET_KEY = prevEnv.sk;
    }
  });

  test('2. Unconfigured environment reports configured: false and fails closed with 503', async () => {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-unconf-'));
    const logs: string[] = [];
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
        CASHFREE_APP_ID: '',
        CASHFREE_SECRET_KEY: ''
      },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    proc.stdout?.on('data', (d) => logs.push(d.toString()));
    proc.stderr?.on('data', (d) => logs.push(d.toString()));

    try {
      await waitForServer(baseUrl, logs);

      const statusRes = await fetch(`${baseUrl}/api/billing/cashfree/status`);
      assert.equal(statusRes.status, 200);
      const statusData = await statusRes.json();
      assert.equal(statusData.provider, 'cashfree');
      assert.equal(statusData.configured, false);
      assert.equal(statusData.mode, 'sandbox');
      assert.equal(statusData.webhookConfigured, false);
      assert.ok(!('secretKey' in statusData));
      assert.ok(!('appId' in statusData));

      const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.60.0.1' },
        body: JSON.stringify({
          fullName: 'CF Unconf User',
          companyName: 'CF Unconf Co',
          email: 'cf.unconf@example.com',
          password: 'StrongPassword!60',
          confirmPassword: 'StrongPassword!60',
          agreedToTerms: true,
          selectedPlan: 'starter',
          billingCycle: 'monthly'
        })
      });
      assert.equal(signupRes.status, 201);
      const { token } = await signupRes.json();

      for (const route of ['/api/billing/cashfree/create-order', '/api/billing/cashfree/verify-order']) {
        const res = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ tier: 'starter', billingCycle: 'monthly', orderId: 'cv_str_123456' })
        });
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.code, 'PAYMENT_GATEWAY_NOT_CONFIGURED');
      }

      const whRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' })
      });
      assert.equal(whRes.status, 503);
    } finally {
      await stopServer(proc, dir);
    }
  });

  describe('3. Configured sandbox guardrails & signed webhook verification', () => {
    let port = 0;
    let baseUrl = '';
    let dir = '';
    let proc: ChildProcess | null = null;
    const logs: string[] = [];
    const webhookSecret = 'cf_wh_test_secret_9876543210';
    let token = '';
    let workspaceId = '';

    before(async () => {
      port = await getFreePort();
      baseUrl = `http://127.0.0.1:${port}`;
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-conf-'));
      const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
      proc = spawn(tsxBin, ['server.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(port),
          NODE_ENV: 'development',
          CHURNVEDA_DATA_DIR: dir,
          DATABASE_URL: '',
          POSTGRES_URL: '',
          DATABASE_URL_UNPOOLED: '',
          CASHFREE_APP_ID: 'TEST_sandbox_dummy_id',
          CASHFREE_SECRET_KEY: webhookSecret
        },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      proc.stdout?.on('data', (d) => logs.push(d.toString()));
      proc.stderr?.on('data', (d) => logs.push(d.toString()));
      await waitForServer(baseUrl, logs);

      const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '10.60.0.2' },
        body: JSON.stringify({
          fullName: 'CF QA User',
          companyName: 'CF QA Co',
          email: 'cf.qa@example.com',
          password: 'StrongPassword!61',
          confirmPassword: 'StrongPassword!61',
          agreedToTerms: true,
          selectedPlan: 'starter',
          billingCycle: 'monthly'
        })
      });
      assert.equal(signupRes.status, 201);
      const signupData = await signupRes.json();
      token = signupData.token;
      workspaceId = signupData.user.workspaceId;
    });

    after(async () => {
      await stopServer(proc, dir);
    });

    test('Status exposes sandbox configured safely without secrets', async () => {
      const res = await fetch(`${baseUrl}/api/billing/cashfree/status`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.configured, true);
      assert.equal(data.mode, 'sandbox');
      assert.equal(data.webhookConfigured, true);
      assert.ok(!JSON.stringify(data).includes('cf_sandbox_dummy'));
      assert.ok(!JSON.stringify(data).includes(webhookSecret));
    });

    test('Auth, founding block, phone validation, and orderId format checks enforce fail-closed rules', async () => {
      const unauth = await fetch(`${baseUrl}/api/billing/cashfree/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier: 'starter' })
      });
      assert.equal(unauth.status, 401);

      const founding = await fetch(`${baseUrl}/api/billing/cashfree/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ tier: 'starter', planEdition: 'founding', customerPhone: '9876543210' })
      });
      assert.equal(founding.status, 403);
      assert.equal((await founding.json()).code, 'FOUNDING_ELIGIBILITY_UNAVAILABLE');

      const badPhone = await fetch(`${baseUrl}/api/billing/cashfree/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ tier: 'starter', billingCycle: 'monthly', currency: 'INR', customerPhone: '123' })
      });
      assert.equal(badPhone.status, 400);
      assert.equal((await badPhone.json()).code, 'CUSTOMER_PHONE_REQUIRED');

      const badOrder = await fetch(`${baseUrl}/api/billing/cashfree/verify-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orderId: '../bad' })
      });
      assert.equal(badOrder.status, 400);
    });

    test('Webhook enforces HMAC-SHA256 signature, amount integrity, idempotent activation, and failed-payment safety', async () => {
      const orderId = buildCashfreeOrderId(workspaceId, 'starter', 'monthly');
      const nowTs = String(Date.now());

      // Invalid signature -> 401
      const badPayload = JSON.stringify({ type: 'PAYMENT_FAILED_WEBHOOK', data: { order: { order_id: orderId } } });
      const badRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': nowTs,
          'x-webhook-signature': 'invalid-sig'
        },
        body: badPayload
      });
      assert.equal(badRes.status, 401);

      // Failed payment webhook with valid signature -> 200 but stays trialing (never paid)
      const failBody = JSON.stringify({
        type: 'PAYMENT_FAILED_WEBHOOK',
        data: { order: { order_id: orderId, order_tags: { workspace_id: workspaceId } }, payment: { payment_message: 'Declined' } }
      });
      const failRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': nowTs,
          'x-webhook-signature': signCashfreeWebhook(failBody, nowTs, webhookSecret)
        },
        body: failBody
      });
      assert.equal(failRes.status, 200);

      let me = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.equal(me.user.billingStatus, 'trialing');

      // Underpaid success webhook -> 400 AMOUNT_MISMATCH
      const underpaidBody = JSON.stringify({
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderId,
            order_amount: 1,
            order_currency: 'INR',
            order_tags: { workspace_id: workspaceId, tier: 'starter', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '90001', payment_amount: 1, payment_currency: 'INR' }
        }
      });
      const underpaidRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': nowTs,
          'x-webhook-signature': signCashfreeWebhook(underpaidBody, nowTs, webhookSecret)
        },
        body: underpaidBody
      });
      assert.equal(underpaidRes.status, 400);
      assert.equal((await underpaidRes.json()).code, 'AMOUNT_MISMATCH');

      // Validly signed exact authoritative amount (₹9,409 INR Starter Monthly) -> activates workspace
      const successBody = JSON.stringify({
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderId,
            order_amount: 9409,
            order_currency: 'INR',
            order_tags: { workspace_id: workspaceId, tier: 'starter', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '90002', payment_amount: 9409, payment_currency: 'INR', payment_group: 'upi' }
        }
      });
      const okRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': nowTs,
          'x-webhook-signature': signCashfreeWebhook(successBody, nowTs, webhookSecret)
        },
        body: successBody
      });
      assert.equal(okRes.status, 200);

      // Replay exact same webhook -> idempotent 200
      const replayRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': nowTs,
          'x-webhook-signature': signCashfreeWebhook(successBody, nowTs, webhookSecret)
        },
        body: successBody
      });
      assert.equal(replayRes.status, 200);

      me = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.equal(me.user.billingStatus, 'active');
      assert.equal(me.user.paymentStatus, 'paid');

      const txRes = await (await fetch(`${baseUrl}/api/billing/transactions`, { headers: { Authorization: `Bearer ${token}` } })).json();
      assert.equal(txRes.count, 1);
      assert.equal(txRes.transactions[0].razorpay_payment_id, 'cf_pay_90002');
      assert.equal(txRes.transactions[0].settlement_status, 'settled');
    });
  });
});
