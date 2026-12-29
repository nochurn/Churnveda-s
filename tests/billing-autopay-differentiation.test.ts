import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  CENTRAL_PRICING,
  FOUNDING_OFFER_CONFIG,
  EDITION_PRICING,
  EDITION_PLAN_LIMITS,
  getPlanLimits,
  TRIAL_CONFIG
} from '../src/config/pricing.ts';
import { buildAuthoritativeBillingPlans } from '../server/billingPlans.ts';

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
  throw new Error(`Billing security test server failed to start.\nLogs:\n${serverLogs.join('')}`);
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
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

describe('Churnveda Provider-Neutral Pricing, Edition Differentiation & Billing Entitlement Security Suite', () => {
  let userToken = '';

  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-billing-sec-'));

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: tempDataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: ''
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

    const signup = await apiJson('/api/auth/signup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '10.40.0.1' },
      body: {
        fullName: 'Billing Security User',
        companyName: 'Billing QA Inc',
        email: 'billing.security@example.com',
        password: 'StrongPassword!40',
        confirmPassword: 'StrongPassword!40',
        agreedToTerms: true,
        selectedPlan: 'starter',
        billingCycle: 'monthly'
      }
    });
    assert.equal(signup.status, 201);
    userToken = signup.data.token;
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
      await new Promise((r) => setTimeout(r, 300));
    }
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. Approved Standard USD/INR pricing is locked and Founding eligibility is disabled everywhere', () => {
    assert.equal(CENTRAL_PRICING.starter.monthly.amountUsd, 99);
    assert.equal(CENTRAL_PRICING.starter.annual.totalAmountUsd, 999);
    assert.equal(CENTRAL_PRICING.starter.monthly.amountInr, 9409);
    assert.equal(CENTRAL_PRICING.starter.annual.totalAmountInr, 94945);

    assert.equal(CENTRAL_PRICING.growth.monthly.amountUsd, 199);
    assert.equal(CENTRAL_PRICING.growth.annual.totalAmountUsd, 1999);
    assert.equal(CENTRAL_PRICING.growth.monthly.amountInr, 18913);
    assert.equal(CENTRAL_PRICING.growth.annual.totalAmountInr, 189985);

    assert.equal(CENTRAL_PRICING.pro.monthly.amountUsd, 349);
    assert.equal(CENTRAL_PRICING.pro.annual.totalAmountUsd, 3490);
    assert.equal(CENTRAL_PRICING.pro.monthly.amountInr, 33169);
    assert.equal(CENTRAL_PRICING.pro.annual.totalAmountInr, 331690);

    assert.equal(FOUNDING_OFFER_CONFIG.starter.eligible, false);
    assert.equal(FOUNDING_OFFER_CONFIG.growth.eligible, false);
    assert.equal(FOUNDING_OFFER_CONFIG.pro.eligible, false);
    assert.equal(TRIAL_CONFIG.creditCardRequiredAtSignup, false);
    assert.equal(TRIAL_CONFIG.upfrontVerificationRequiredAtSignup, false);
    assert.doesNotMatch(TRIAL_CONFIG.paidActivationDisclosure, /\$1\.00\s*USD/i);
  });

  test('2. Authoritative billing plan records keep Standard active, Founding inactive, and gateway IDs cleared', () => {
    const plans = buildAuthoritativeBillingPlans();
    const activeStandard = plans.filter((p) => p.plan_edition === 'standard' && p.is_active);
    const activeFounding = plans.filter((p) => p.plan_edition === 'founding' && p.is_active);
    const historicalFounding = plans.filter((p) => p.plan_edition === 'founding' && !p.is_active);

    assert.equal(activeStandard.length, 6, 'All 6 Standard monthly/annual plans must be active');
    assert.equal(activeFounding.length, 0, 'No Founding plan may be active for new purchases');
    assert.ok(historicalFounding.length >= 4, 'Historical Founding records remain preserved inactive for lookup');
    assert.ok(plans.every((p) => p.razorpay_plan_id === ''), 'All removed Razorpay plan IDs must stay empty');
    assert.ok(EDITION_PRICING.founding.starter.monthly.amountUsd > 0, 'Historical pricing lookup preserved');

    const stdStarterLimits = getPlanLimits('starter', 'standard');
    assert.ok(stdStarterLimits.customers > EDITION_PLAN_LIMITS.founding.starter.customers);
  });

  test('3. Unconfigured payment infrastructure returns 503 PAYMENT_GATEWAY_NOT_CONFIGURED and cannot activate paid access', async () => {
    const disabledRoutes = [
      '/api/create-order',
      '/api/verify-payment',
      '/api/create-subscription',
      '/api/create-checkout-session',
      '/api/billing/trial-verification-order',
      '/api/billing/verify-trial-payment',
      '/api/billing/retry-mandate',
      '/api/billing/activate-subscription',
      '/api/billing/upgrade'
    ];

    for (const route of disabledRoutes) {
      const res = await apiJson(route, {
        method: 'POST',
        token: userToken,
        body: { plan: 'enterprise', tier: 'pro', billingCycle: 'annual', amount: 0 }
      });
      assert.equal(res.status, 503, `${route} must return 503 PAYMENT_GATEWAY_NOT_CONFIGURED`);
      assert.equal(res.data?.code, 'PAYMENT_GATEWAY_NOT_CONFIGURED');
      assert.equal(res.data?.success, false);
    }

    // Confirm removed Razorpay routes return 404 (no fake compatibility routes)
    for (const route of ['/api/razorpay/config', '/api/razorpay/status']) {
      const res = await apiJson(route);
      assert.equal(res.status, 404, `${route} must stay removed (404)`);
    }
  });

  test('4. Frontend requests cannot purchase Founding edition, self-upgrade plans, or mark payment verified', async () => {
    const foundingBlock = await apiJson('/api/billing/upgrade-edition', {
      method: 'POST',
      token: userToken,
      body: { planEdition: 'founding' }
    });
    assert.equal(foundingBlock.status, 403);
    assert.equal(foundingBlock.data?.code, 'FOUNDING_ELIGIBILITY_UNAVAILABLE');

    const selfUpgradeBlock = await apiJson('/api/billing/upgrade-edition', {
      method: 'POST',
      token: userToken,
      body: { planEdition: 'standard' }
    });
    assert.equal(selfUpgradeBlock.status, 402);
    assert.equal(selfUpgradeBlock.data?.requiresPayment, true);

    const rawCardBlock = await apiJson('/api/billing/payment-method', {
      method: 'POST',
      token: userToken,
      body: { cardNumber: '4111111111111111', cvc: '424' }
    });
    assert.equal(rawCardBlock.status, 400);

    const maskedSave = await apiJson('/api/billing/payment-method', {
      method: 'POST',
      token: userToken,
      body: { cardNumber: '4111', cardholderName: 'QA User', expMonth: 12, expYear: 2029 }
    });
    assert.equal(maskedSave.status, 200);
    assert.notEqual(maskedSave.data?.user?.billingStatus, 'active');
    assert.notEqual(maskedSave.data?.user?.paymentStatus, 'paid');

    const me = await apiJson('/api/auth/me', { token: userToken });
    assert.equal(me.status, 200);
    assert.equal(me.data?.user?.billingStatus, 'trialing');
    assert.equal(me.data?.user?.planEdition, 'standard');
    assert.notEqual(me.data?.user?.paymentStatus, 'paid');
  });

  test('5. Subscription details expose honest unverified state without claiming live billing', async () => {
    const details = await apiJson('/api/billing/subscription-details', { token: userToken });
    assert.equal(details.status, 200);
    assert.equal(details.data?.success, true);
    assert.equal(details.data?.planEdition, 'standard');
    assert.equal(details.data?.subscription?.amount_usd, 99);
    assert.equal(details.data?.subscription?.billing_plan_id, 'plan_tier_starter_monthly');
    assert.equal(details.data?.subscription?.autopay_status, 'not_established');
    assert.notEqual(details.data?.subscription?.status, 'active');
    assert.notEqual(details.data?.subscription?.payment_verification_status, 'verified');
    assert.equal(details.data?.autopay?.status, 'not_established');
    assert.equal(details.data?.foundingEligibility?.eligible, false);
  });
});
