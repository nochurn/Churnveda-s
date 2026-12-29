import test, { describe, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'http';
import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as import('net').AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

describe('Churnveda — Integrations Catalog, Tenant Crypto & Stripe Webhook Security Suite', () => {
  let serverProc: ChildProcess;
  let testPort: number;
  let testBaseUrl: string;
  let tempDataDir: string;

  const OWNER_EMAIL = 'nageshsharat@gmail.com';
  let ownerToken = '';

  before(async () => {
    testPort = await getFreePort();
    testBaseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-billing-test-'));

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: tempDataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      STRIPE_WEBHOOK_SECRET: 'whsec_test_secret_123',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_test_webhook_sec_456',
      ADMIN_EMAIL: OWNER_EMAIL,
      ADMIN_BOOTSTRAP_PASSWORD: 'TestOwnerPassword!123'
    };

    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const deadline = Date.now() + 15000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${testBaseUrl}/api/health`);
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.status === 'ok' && data?.dbReady === true) {
            ready = true;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!ready) {
      throw new Error('Test server failed to start within timeout');
    }

    const ownerLogin = await fetch(`${testBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: OWNER_EMAIL, password: 'TestOwnerPassword!123' })
    }).then(r => r.json());
    ownerToken = ownerLogin.token;
  });

  after(async () => {
    if (serverProc && serverProc.pid) {
      try { process.kill(-serverProc.pid, 'SIGTERM'); } catch { try { serverProc.kill('SIGTERM'); } catch {} }
    }
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. Integrations catalog returns all 13 active SaaS providers (Razorpay removed) with honest disconnected/coming_soon states', async () => {
    assert.ok(ownerToken, 'Owner token must be present');
    const res = await fetch(`${testBaseUrl}/api/integrations`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(res.status, 200);
    const list = await res.json();
    assert.ok(Array.isArray(list));
    assert.equal(list.length, 13);

    const stripeItem = list.find((i: any) => i.id === 'stripe');
    const rzpItem = list.find((i: any) => i.id === 'razorpay');
    const gmailItem = list.find((i: any) => i.id === 'gmail');
    const hubspotItem = list.find((i: any) => i.id === 'hubspot');
    const posthogItem = list.find((i: any) => i.id === 'posthog');

    assert.ok(stripeItem, 'Stripe integration must be present');
    assert.equal(rzpItem, undefined, 'Removed Razorpay integration must not appear in catalog');
    assert.ok(gmailItem, 'Gmail integration must be present');
    assert.ok(hubspotItem, 'HubSpot integration must be present');
    assert.ok(posthogItem, 'PostHog integration must be present');

    assert.equal(stripeItem.isConnected, false, 'Stripe must never show fake Connected status');
    assert.equal(posthogItem.isConnected, false, 'PostHog must never show fake Connected status');
    assert.equal(hubspotItem.connectionType, 'coming_soon');
    assert.equal(hubspotItem.statusText, 'Coming Soon');
  });

  test('2. Fake toggle and unconfigured sync/OAuth calls fail honestly', async () => {
    const toggleRes = await fetch(`${testBaseUrl}/api/integrations/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ integrationId: 'stripe', isConnected: true })
    });
    assert.equal(toggleRes.status, 400);
    const toggleBody = await toggleRes.json();
    assert.equal(toggleBody.code, 'REAL_AUTHORIZATION_REQUIRED');

    const syncRes = await fetch(`${testBaseUrl}/api/integrations/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ integrationId: 'stripe' })
    });
    assert.equal(syncRes.status, 400);

    const connectStripeRes = await fetch(`${testBaseUrl}/api/integrations/stripe/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(connectStripeRes.status, 400);
    const connectStripeBody = await connectStripeRes.json();
    assert.equal(connectStripeBody.code, 'STRIPE_PLATFORM_NOT_CONFIGURED');

    const connectRzpRemoved = await fetch(`${testBaseUrl}/api/integrations/razorpay/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ keyId: 'bad_format', keySecret: 'short' })
    });
    assert.equal(connectRzpRemoved.status, 404, 'Removed Razorpay connect route must return 404');
  });

  test('3. Encrypted connector storage and tenant isolation (ws-A vs ws-B)', async () => {
    process.env.CHURNVEDA_DATA_DIR = tempDataDir;
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';

    const { encryptIntegrationCredentials, decryptIntegrationCredentials } = await import('../server/integrationCrypto.ts');
    const { db } = await import('../server/db.ts');

    const rawSecret = { accessToken: 'sk_test_secret_abc', stripeUserId: 'acct_tenant_a_123' };
    const encrypted = encryptIntegrationCredentials(rawSecret);
    assert.ok(!encrypted.includes('sk_test_secret_abc'), 'Ciphertext must never expose plaintext secret');

    const decrypted = decryptIntegrationCredentials(encrypted);
    assert.deepEqual(decrypted, rawSecret);

    await db.integrationConnections.upsert({
      workspace_id: 'ws-test-a',
      provider_id: 'stripe',
      status: 'connected',
      account_label: 'Tenant A Billing',
      encrypted_credentials: encrypted,
      metadata_json: { stripeUserId: 'acct_tenant_a_123' },
      synced_records_count: 14
    });

    const foundA = await db.integrationConnections.get('ws-test-a', 'stripe');
    const foundB = await db.integrationConnections.get('ws-test-b', 'stripe');
    const byAcct = await db.integrationConnections.findByStripeAccountId('acct_tenant_a_123');

    assert.ok(foundA);
    assert.equal(foundA?.account_label, 'Tenant A Billing');
    assert.equal(foundB, null, 'Tenant B must not see Tenant A credentials');
    assert.equal(byAcct?.workspace_id, 'ws-test-a');

    await db.integrationConnections.delete('ws-test-a', 'stripe');
  });

  test('4. Stripe Webhook Signature Verification and Idempotency', async () => {
    const eventId = `evt_test_${Date.now()}`;
    const payload = JSON.stringify({
      id: eventId,
      object: 'event',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_test_failed_1',
          customer: 'cus_test_1',
          customer_email: 'customer.one@example.com',
          amount_due: 2900,
          currency: 'usd',
          status: 'open'
        }
      }
    });

    const timestamp = Math.floor(Date.now() / 1000);
    const signedPayload = `${timestamp}.${payload}`;
    const signature = crypto
      .createHmac('sha256', 'whsec_test_secret_123')
      .update(signedPayload)
      .digest('hex');
    const sigHeader = `t=${timestamp},v1=${signature}`;

    // First request (success)
    const webhookRes1 = await fetch(`${testBaseUrl}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sigHeader },
      body: payload
    });
    assert.equal(webhookRes1.status, 200);

    // Duplicate request (idempotent skip)
    const webhookRes2 = await fetch(`${testBaseUrl}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': sigHeader },
      body: payload
    });
    assert.equal(webhookRes2.status, 200);
    const body2 = await webhookRes2.json();
    assert.equal(body2.message, 'Event already processed');

    // Invalid signature rejection
    const webhookResInvalid = await fetch(`${testBaseUrl}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=123,v1=bad_sig' },
      body: payload
    });
    assert.equal(webhookResInvalid.status, 400);
  });
});
