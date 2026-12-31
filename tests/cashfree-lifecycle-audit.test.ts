/**
 * CHURNVEDA — CASHFREE LIFECYCLE, WEBHOOK SECURITY & DB PERSISTENCE AUDIT TEST SUITE
 *
 * IMPORTANT: All webhook tests in this file are SIMULATED HMAC-SHA256-signed webhook calls
 * against a local isolated Churnveda server + SQLite database.
 * They do NOT contact live Cashfree sandbox APIs (https://sandbox.cashfree.com/pg)
 * because CASHFREE_APP_ID and CASHFREE_SECRET_KEY are absent in this environment.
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
  buildCashfreeOrderId,
  parseCashfreeOrderCurrency,
  verifyCashfreeOrderWorkspaceHash,
  CASHFREE_SANDBOX_PLAN_IDS,
  resolveCashfreePlanId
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
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Cashfree lifecycle audit server did not boot.\nLogs:\n${logs.join('')}`);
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
      fullName: `Audit ${plan} ${cycle}`,
      companyName: `Audit ${plan} ${cycle} Co`,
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

function openSqlite(dir: string): DatabaseSync {
  const candidates = fs.readdirSync(dir).filter((f) => f.endsWith('.db') || f.endsWith('.sqlite'));
  assert.ok(candidates.length > 0, `No SQLite database found in ${dir}`);
  return new DatabaseSync(path.join(dir, candidates[0]), { readOnly: true });
}

describe('Cashfree Lifecycle Audit (SIMULATED Signed Webhooks & Local DB)', () => {
  let port = 0;
  let baseUrl = '';
  let dir = '';
  let proc: ChildProcess | null = null;
  const logs: string[] = [];
  const webhookSecret = 'cf_audit_sim_secret_20261229';

  before(async () => {
    port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-lifecycle-audit-'));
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
        CASHFREE_APP_ID: 'TEST_audit_sim_id',
        CASHFREE_SECRET_KEY: webhookSecret
      },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    proc.stdout?.on('data', (d) => logs.push(d.toString()));
    proc.stderr?.on('data', (d) => logs.push(d.toString()));
    await waitForServer(baseUrl, logs);
  });

  after(async () => {
    await stopServer(proc, dir);
  });

  test('1. Helpers: strict currency parsing, workspace hash binding, and all 6 plan catalog checks', () => {
    assert.equal(parseCashfreeOrderCurrency('INR'), 'INR');
    assert.equal(parseCashfreeOrderCurrency('usd'), 'USD');
    assert.equal(parseCashfreeOrderCurrency('EUR'), null);
    assert.equal(parseCashfreeOrderCurrency('GBP'), null);
    assert.equal(parseCashfreeOrderCurrency(''), null);

    const oidA = buildCashfreeOrderId('ws-alpha-1', 'pro', 'annual');
    assert.equal(verifyCashfreeOrderWorkspaceHash(oidA, 'ws-alpha-1'), true);
    assert.equal(verifyCashfreeOrderWorkspaceHash(oidA, 'ws-beta-2'), false);
    assert.equal(verifyCashfreeOrderWorkspaceHash('custom_order_1234', 'ws-alpha-1'), false);

    const plans = buildAuthoritativeBillingPlans().filter((p) => p.is_active);
    assert.equal(plans.length, 6);
    const expected: Record<string, { usd: number; inr: number; cfId: string }> = {
      plan_tier_starter_monthly: { usd: 99, inr: 9409, cfId: CASHFREE_SANDBOX_PLAN_IDS.starter_monthly },
      plan_tier_starter_annual: { usd: 999, inr: 94945, cfId: CASHFREE_SANDBOX_PLAN_IDS.starter_annual },
      plan_tier_growth_monthly: { usd: 199, inr: 18913, cfId: CASHFREE_SANDBOX_PLAN_IDS.growth_monthly },
      plan_tier_growth_annual: { usd: 1999, inr: 189985, cfId: CASHFREE_SANDBOX_PLAN_IDS.growth_annual },
      plan_tier_pro_monthly: { usd: 349, inr: 33169, cfId: CASHFREE_SANDBOX_PLAN_IDS.pro_monthly },
      plan_tier_pro_annual: { usd: 3490, inr: 331690, cfId: CASHFREE_SANDBOX_PLAN_IDS.pro_annual }
    };
    for (const p of plans) {
      const exp = expected[p.id];
      assert.ok(exp, `Unexpected active plan ${p.id}`);
      assert.equal(p.amount_usd, exp.usd);
      assert.equal(p.amount_inr, exp.inr);
      assert.equal(p.cashfree_plan_id, exp.cfId);
      assert.equal(p.cashfree_plan_id_env, 'sandbox');
      assert.equal(resolveCashfreePlanId(p.tier, p.billing_cycle, 'production'), null);
    }
  });

  test('2. All 6 plans activate via simulated signed webhook with exact DB state, period end, and entitlements', async () => {
    const cases: Array<{
      tier: 'starter' | 'growth' | 'pro';
      cycle: 'monthly' | 'annual';
      currency: 'USD' | 'INR';
      amount: number;
      expectedDays: number;
      expectedCustomerLimit: number | null;
      expectedScanLimit: number | null;
      ip: string;
    }> = [
      { tier: 'starter', cycle: 'monthly', currency: 'USD', amount: 99, expectedDays: 30, expectedCustomerLimit: 250, expectedScanLimit: 2, ip: '10.71.0.1' },
      { tier: 'starter', cycle: 'annual', currency: 'INR', amount: 94945, expectedDays: 365, expectedCustomerLimit: 250, expectedScanLimit: 2, ip: '10.71.0.2' },
      { tier: 'growth', cycle: 'monthly', currency: 'INR', amount: 18913, expectedDays: 30, expectedCustomerLimit: 2500, expectedScanLimit: 5, ip: '10.71.0.3' },
      { tier: 'growth', cycle: 'annual', currency: 'USD', amount: 1999, expectedDays: 365, expectedCustomerLimit: 2500, expectedScanLimit: 5, ip: '10.71.0.4' },
      { tier: 'pro', cycle: 'monthly', currency: 'USD', amount: 349, expectedDays: 30, expectedCustomerLimit: null, expectedScanLimit: null, ip: '10.71.0.5' },
      { tier: 'pro', cycle: 'annual', currency: 'INR', amount: 331690, expectedDays: 365, expectedCustomerLimit: null, expectedScanLimit: null, ip: '10.71.0.6' }
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const ws = await signupWorkspace(baseUrl, `sim.${c.tier}.${c.cycle}@example.com`, c.ip, c.tier, c.cycle);
      const orderId = buildCashfreeOrderId(ws.workspaceId, c.tier, c.cycle);
      const cfPayId = `70010${i}`;

      const res = await sendSignedWebhook(
        baseUrl,
        {
          type: 'PAYMENT_SUCCESS_WEBHOOK',
          data: {
            order: {
              order_id: orderId,
              order_amount: c.amount,
              order_currency: c.currency,
              order_tags: { workspace_id: ws.workspaceId, user_id: ws.userId, tier: c.tier, billing_cycle: c.cycle }
            },
            payment: {
              cf_payment_id: cfPayId,
              payment_amount: c.amount,
              payment_currency: c.currency,
              payment_group: c.currency === 'USD' ? 'credit_card' : 'upi'
            }
          }
        },
        webhookSecret
      );
      assert.equal(res.status, 200, `Webhook failed for ${c.tier}_${c.cycle}`);
      const body = await res.json();
      assert.equal(body.alreadyProcessed, false);

      const me = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
      assert.equal(me.user.billingStatus, 'active');
      assert.equal(me.user.paymentStatus, 'paid');
      assert.ok(me.user.currentPeriodEnd, `Missing currentPeriodEnd for ${c.tier}_${c.cycle}`);

      const periodDiffDays = (new Date(me.user.currentPeriodEnd).getTime() - Date.now()) / 86400000;
      assert.ok(
        periodDiffDays > c.expectedDays - 1 && periodDiffDays < c.expectedDays + 1,
        `Expected ~${c.expectedDays}d period end for ${c.tier}_${c.cycle}, got ${periodDiffDays.toFixed(1)}d`
      );

      const limits = await (await fetch(`${baseUrl}/api/billing/limits`, { headers: { Authorization: `Bearer ${ws.token}` } })).json();
      assert.equal(limits.tier, c.tier);
      assert.equal(limits.limits.customers, c.expectedCustomerLimit);
      assert.equal(limits.limits.aiScansPerDay, c.expectedScanLimit);
      assert.equal(limits.limits.apiAccess, false);
      assert.equal(limits.limits.webhooks, false);

      // Direct SQLite verification
      const db = openSqlite(dir);
      try {
        const subRow = db.prepare('SELECT * FROM subscriptions WHERE workspace_id = ?').get(ws.workspaceId) as any;
        assert.ok(subRow, `Missing subscription row for ${ws.workspaceId}`);
        assert.equal(subRow.status, 'active');
        assert.equal(subRow.tier, c.tier);
        assert.equal(subRow.billing_cycle, c.cycle);
        assert.equal(subRow.billing_plan_id, `plan_tier_${c.tier}_${c.cycle}`);
        assert.equal(subRow.payment_verification_status, 'verified');
        assert.equal(subRow.razorpay_verification_order_id, orderId);

        const payRows = db.prepare('SELECT * FROM subscription_payments WHERE workspace_id = ?').all(ws.workspaceId) as any[];
        assert.equal(payRows.length, 1);
        assert.equal(payRows[0].razorpay_payment_id, `cf_pay_${cfPayId}`);
        assert.equal(payRows[0].currency, c.currency);
        assert.equal(payRows[0].settlement_status, 'settled');
        assert.equal(Number(payRows[0].amount_usd), c.currency === 'USD' ? c.amount : payRows[0].amount_usd);
        if (c.currency === 'INR') {
          assert.equal(Number(payRows[0].converted_inr_amount), c.amount);
        }

        const userRow = db.prepare('SELECT billing_status, selected_plan, billing_plan_id FROM users WHERE id = ?').get(ws.userId) as any;
        assert.equal(userRow.billing_status, 'active');
        assert.equal(userRow.selected_plan, c.tier);
        assert.equal(userRow.billing_plan_id, `plan_tier_${c.tier}_${c.cycle}`);
      } finally {
        db.close();
      }
    }
  });

  test('3. Webhook security: invalid sig, missing headers, stale replay, currency/cycle/amount tamper, cross-tenant spoof, duplicate different cf_payment_id', async () => {
    const wsA = await signupWorkspace(baseUrl, 'sec.a@example.com', '10.72.0.1', 'growth', 'monthly');
    const wsB = await signupWorkspace(baseUrl, 'sec.b@example.com', '10.72.0.2', 'starter', 'monthly');
    const orderA = buildCashfreeOrderId(wsA.workspaceId, 'growth', 'monthly');

    // Missing headers -> 401
    const missingRes = await fetch(`${baseUrl}/api/billing/cashfree/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'PAYMENT_FAILED_WEBHOOK' })
    });
    assert.equal(missingRes.status, 401);

    // Invalid signature -> 401
    const badSigRes = await sendSignedWebhook(
      baseUrl,
      { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: orderA } } },
      webhookSecret,
      String(Date.now()),
      'tampered-signature'
    );
    assert.equal(badSigRes.status, 401);

    // Delayed / stale webhook (>24h old) -> 401
    const staleTs = String(Date.now() - 25 * 60 * 60 * 1000);
    const staleRes = await sendSignedWebhook(
      baseUrl,
      { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: orderA } } },
      webhookSecret,
      staleTs
    );
    assert.equal(staleRes.status, 401);
    assert.match((await staleRes.json()).error, /timestamp_out_of_tolerance/);

    // Future-dated webhook (+10m ahead) -> 401
    const futureTs = String(Date.now() + 10 * 60 * 1000);
    const futureRes = await sendSignedWebhook(
      baseUrl,
      { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: orderA } } },
      webhookSecret,
      futureTs
    );
    assert.equal(futureRes.status, 401);
    assert.match((await futureRes.json()).error, /timestamp_out_of_tolerance/);

    // Cross-tenant spoof: orderA hash belongs to wsA, tag claims wsB -> 403 WORKSPACE_MISMATCH
    const spoofRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'USD',
            order_tags: { workspace_id: wsB.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '88801', payment_amount: 199, payment_currency: 'USD' }
        }
      },
      webhookSecret
    );
    assert.equal(spoofRes.status, 403);
    assert.equal((await spoofRes.json()).code, 'WORKSPACE_MISMATCH');

    // Unsupported currency EUR -> 400 INVALID_CURRENCY
    const eurRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'EUR',
            order_tags: { workspace_id: wsA.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '88802', payment_amount: 199, payment_currency: 'EUR' }
        }
      },
      webhookSecret
    );
    assert.equal(eurRes.status, 400);
    assert.equal((await eurRes.json()).code, 'INVALID_CURRENCY');

    // Currency mismatch (order USD vs payment INR) -> 400 CURRENCY_MISMATCH
    const currMismatchRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'USD',
            order_tags: { workspace_id: wsA.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '88803', payment_amount: 199, payment_currency: 'INR' }
        }
      },
      webhookSecret
    );
    assert.equal(currMismatchRes.status, 400);
    assert.equal((await currMismatchRes.json()).code, 'CURRENCY_MISMATCH');

    // Invalid billing cycle -> 400 INVALID_BILLING_CYCLE
    const badCycleRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'USD',
            order_tags: { workspace_id: wsA.workspaceId, tier: 'growth', billing_cycle: 'quarterly' }
          },
          payment: { cf_payment_id: '88804', payment_amount: 199, payment_currency: 'USD' }
        }
      },
      webhookSecret
    );
    assert.equal(badCycleRes.status, 400);
    assert.equal((await badCycleRes.json()).code, 'INVALID_BILLING_CYCLE');

    // Pending / Failed / Dropped events stay unpaid and record persistently in webhook_events
    for (const evt of ['PAYMENT_PENDING_WEBHOOK', 'PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK']) {
      const r1 = await sendSignedWebhook(
        baseUrl,
        {
          type: evt,
          data: {
            order: { order_id: orderA, order_tags: { workspace_id: wsA.workspaceId } },
            payment: { cf_payment_id: `pend_${evt}`, payment_message: evt }
          }
        },
        webhookSecret
      );
      assert.equal(r1.status, 200);
      assert.equal((await r1.json()).duplicate, false);
      const r2 = await sendSignedWebhook(
        baseUrl,
        {
          type: evt,
          data: {
            order: { order_id: orderA, order_tags: { workspace_id: wsA.workspaceId } },
            payment: { cf_payment_id: `pend_${evt}`, payment_message: evt }
          }
        },
        webhookSecret
      );
      assert.equal(r2.status, 200);
      assert.equal((await r2.json()).duplicate, true);
    }
    const meBefore = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${wsA.token}` } })).json();
    assert.equal(meBefore.user.billingStatus, 'trialing');

    // Valid payment activates wsA
    const okRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'USD',
            order_tags: { workspace_id: wsA.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '88890', payment_amount: 199, payment_currency: 'USD', payment_group: 'credit_card' }
        }
      },
      webhookSecret
    );
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).alreadyProcessed, false);

    // Duplicate webhook with a DIFFERENT cf_payment_id for same order_id -> MUST remain idempotent!
    const dupDiffRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderA,
            order_amount: 199,
            order_currency: 'USD',
            order_tags: { workspace_id: wsA.workspaceId, tier: 'growth', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '88899', payment_amount: 199, payment_currency: 'USD', payment_group: 'credit_card' }
        }
      },
      webhookSecret
    );
    assert.equal(dupDiffRes.status, 200);
    assert.equal((await dupDiffRes.json()).alreadyProcessed, true);

    const db = openSqlite(dir);
    try {
      const payRows = db.prepare('SELECT * FROM subscription_payments WHERE workspace_id = ?').all(wsA.workspaceId) as any[];
      assert.equal(payRows.length, 1, 'Duplicate webhook with different cf_payment_id created a second payment row!');
      assert.equal(payRows[0].razorpay_payment_id, 'cf_pay_88890');
      const whRows = db.prepare('SELECT * FROM webhook_events WHERE workspace_id = ?').all(wsA.workspaceId) as any[];
      assert.ok(whRows.length >= 4, 'Expected pending/failed/dropped/success events persisted in webhook_events');
    } finally {
      db.close();
    }

    // Frontend-only activation routes stay blocked (503)
    for (const route of ['/api/billing/activate-subscription', '/api/create-subscription', '/api/billing/upgrade']) {
      const r = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wsB.token}` },
        body: JSON.stringify({ tier: 'pro', billingCycle: 'annual' })
      });
      assert.equal(r.status, 503, `Expected 503 fail-closed on ${route}`);
    }

    // SUBSCRIPTION_* webhook is acknowledged without falsely activating access
    const subEvtRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'SUBSCRIPTION_STATUS_CHANGED',
        data: { subscription_details: { subscription_id: 'sub_sim_001', subscription_status: 'ACTIVE' } }
      },
      webhookSecret
    );
    assert.equal(subEvtRes.status, 200);
    const subEvtBody = await subEvtRes.json();
    assert.equal(subEvtBody.handled, 'SUBSCRIPTION_STATUS_CHANGED');
    assert.equal(subEvtBody.status, 'ACTIVE');
    const meB = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${wsB.token}` } })).json();
    assert.equal(meB.user.billingStatus, 'trialing');
  });

  test('4. Refund webhook and manual cancellation revoke access immediately and block paid AI endpoints', async () => {
    const wsRef = await signupWorkspace(baseUrl, 'refund@example.com', '10.73.0.1', 'starter', 'monthly');
    const orderRef = buildCashfreeOrderId(wsRef.workspaceId, 'starter', 'monthly');

    const payRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: {
            order_id: orderRef,
            order_amount: 99,
            order_currency: 'USD',
            order_tags: { workspace_id: wsRef.workspaceId, tier: 'starter', billing_cycle: 'monthly' }
          },
          payment: { cf_payment_id: '99100', payment_amount: 99, payment_currency: 'USD', payment_group: 'credit_card' }
        }
      },
      webhookSecret
    );
    assert.equal(payRes.status, 200);

    // Refund succeeds -> payment refunded, subscription cancelled, paid endpoint blocked
    const refRes = await sendSignedWebhook(
      baseUrl,
      {
        type: 'REFUND_STATUS_WEBHOOK',
        data: {
          order: { order_id: orderRef, order_tags: { workspace_id: wsRef.workspaceId } },
          refund: { cf_refund_id: 'ref_99100', refund_status: 'SUCCESS', refund_amount: 99, cf_payment_id: '99100' }
        }
      },
      webhookSecret
    );
    assert.equal(refRes.status, 200);
    const refBody = await refRes.json();
    assert.equal(refBody.accessRevoked, true);
    assert.equal(refBody.duplicate, false);

    // Replayed refund webhook is idempotent
    const refDup = await sendSignedWebhook(
      baseUrl,
      {
        type: 'REFUND_STATUS_WEBHOOK',
        data: {
          order: { order_id: orderRef, order_tags: { workspace_id: wsRef.workspaceId } },
          refund: { cf_refund_id: 'ref_99100', refund_status: 'SUCCESS', refund_amount: 99, cf_payment_id: '99100' }
        }
      },
      webhookSecret
    );
    assert.equal(refDup.status, 200);
    assert.equal((await refDup.json()).duplicate, true);

    const meRef = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${wsRef.token}` } })).json();
    assert.equal(meRef.user.billingStatus, 'cancelled');

    const blockedAi = await fetch(`${baseUrl}/api/churn/batch-predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wsRef.token}` }
    });
    assert.ok([402, 403].includes(blockedAi.status), `Expected 402/403 after refund, got ${blockedAi.status}`);

    const db = openSqlite(dir);
    try {
      const payRow = db.prepare('SELECT settlement_status FROM subscription_payments WHERE workspace_id = ?').get(wsRef.workspaceId) as any;
      assert.equal(payRow.settlement_status, 'refunded');
      const subRow = db.prepare('SELECT status, autopay_status FROM subscriptions WHERE workspace_id = ?').get(wsRef.workspaceId) as any;
      assert.equal(subRow.status, 'cancelled');
      assert.equal(subRow.autopay_status, 'cancelled');
    } finally {
      db.close();
    }

    // Cancellation flow revokes access and blocks paid AI endpoint
    const wsCan = await signupWorkspace(baseUrl, 'cancel@example.com', '10.73.0.2', 'starter', 'monthly');
    const canRes = await fetch(`${baseUrl}/api/cancel-subscription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wsCan.token}` }
    });
    assert.equal(canRes.status, 200);
    const blockedAfterCancel = await fetch(`${baseUrl}/api/churn/batch-predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${wsCan.token}` }
    });
    assert.ok([402, 403].includes(blockedAfterCancel.status), `Expected 402/403 after cancel, got ${blockedAfterCancel.status}`);
  });
});
