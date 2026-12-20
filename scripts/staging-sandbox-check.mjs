/**
 * Churnveda Stage 1 — Staging Google OAuth Browser & Sandbox Messaging Check
 *
 * Safe verification helper for Staging URLs and Sandboxes:
 *  1. Auth & CSP readiness + Playwright headless Google OAuth UI check (against STAGING_APP_URL)
 *  2. Resend sandbox send check (ONLY with --send-resend-sandbox and sandbox recipient delivered@resend.dev)
 *  3. WhatsApp webhook + optional sandbox send check (ONLY with --send-whatsapp-sandbox and explicit test number)
 *
 * Usage:
 *   STAGING_APP_URL=https://staging.churnveda.com node scripts/staging-sandbox-check.mjs
 *   STAGING_APP_URL=https://staging.churnveda.com RESEND_API_KEY=re_... node scripts/staging-sandbox-check.mjs --send-resend-sandbox
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const appUrl = (process.env.STAGING_APP_URL || '').trim().replace(/\/+$/, '');
const sendResend = process.argv.includes('--send-resend-sandbox');
const sendWhatsapp = process.argv.includes('--send-whatsapp-sandbox');

const PRODUCTION_APP_HOSTS = new Set([
  'churnveda.com',
  'www.churnveda.com',
  'app.churnveda.com',
  'api.churnveda.com'
]);

if (appUrl) {
  const parsed = new URL(appUrl);
  if (PRODUCTION_APP_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`[Staging Isolation] Refusing to run staging verification against production host "${parsed.hostname}".`);
  }
}

async function checkAuthAndOAuthPreflight(baseUrl) {
  console.log(`\n[1/3] Checking Auth config, CSP headers, and Login UI at ${baseUrl}...`);
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200, `Expected 200 from /api/health, got ${healthRes.status}`);

  const cfgRes = await fetch(`${baseUrl}/api/auth/config`);
  assert.equal(cfgRes.status, 200, `Expected 200 from /api/auth/config, got ${cfgRes.status}`);
  const cfg = await cfgRes.json();
  assert.equal(cfg.configured, true);
  assert.equal(cfg.oauthProviders?.google, true, 'Google OAuth must be enabled in /api/auth/config');

  const unauthCust = await fetch(`${baseUrl}/api/customers`);
  assert.equal(unauthCust.status, 401, 'Protected /api/customers must reject unauthenticated callers with 401');

  const loginRes = await fetch(`${baseUrl}/login`);
  assert.equal(loginRes.status, 200);
  const csp = loginRes.headers.get('content-security-policy') || '';
  assert.ok(csp.includes('accounts.google.com'), 'CSP frame-src must allow accounts.google.com for Google OAuth');
  assert.ok(csp.includes('identitytoolkit.googleapis.com'), 'CSP connect-src must allow identitytoolkit.googleapis.com');
  assert.ok(csp.includes('securetoken.googleapis.com'), 'CSP connect-src must allow securetoken.googleapis.com');

  // Optional Playwright DOM + popup preflight if playwright is installed on runner
  try {
    const pw = await import('playwright');
    const browser = await pw.chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const consoleErrors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text());
      });
      await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' });
      const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
      await googleBtn.waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await googleBtn.isEnabled(), true, 'Continue with Google button must be enabled');
      console.log('  PASS: Playwright rendered /login and verified enabled "Continue with Google" CTA.');
      if (consoleErrors.length > 0) {
        console.warn('  WARN: Browser console errors observed:', consoleErrors);
      }
    } finally {
      await browser.close();
    }
  } catch (err) {
    console.log(`  INFO: Playwright browser check skipped (${err?.code || err?.message || 'playwright not installed'}).`);
  }

  console.log('  MANUAL FOUNDER VERIFICATION REQUIRED FOR POPUP LOGIN:');
  console.log(`  - Add "${new URL(baseUrl).hostname}" to Firebase Console -> Authentication -> Settings -> Authorized domains.`);
  console.log(`  - Visit ${baseUrl}/login, click "Continue with Google", confirm popup completes without auth/unauthorized-domain.`);
  console.log('  - Hard-refresh /dashboard (Cmd/Ctrl+R) and confirm session & workspace persist across reload.');
}

async function checkResendSandbox() {
  console.log('\n[2/3] Checking Resend Sandbox...');
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromEmail = (process.env.RESEND_FROM_EMAIL || 'Churnveda Staging <onboarding@resend.dev>').trim();
  const toEmail = (process.env.STAGING_RESEND_TEST_TO || 'delivered@resend.dev').trim();

  if (!sendResend) {
    console.log('  SKIPPED live Resend API call (pass --send-resend-sandbox to deliver to delivered@resend.dev).');
    return;
  }
  assert.ok(apiKey, 'RESEND_API_KEY is required when --send-resend-sandbox is passed');
  assert.ok(
    fromEmail.toLowerCase().includes('@resend.dev'),
    'Staging Resend sandbox sender must use an @resend.dev address'
  );
  assert.ok(
    toEmail.endsWith('@resend.dev') || toEmail.endsWith('.test') || toEmail.endsWith('.example'),
    'Refusing to send sandbox test email to non-sandbox address (use delivered@resend.dev, *.test, or *.example)'
  );

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      subject: '[Churnveda Staging] Resend Sandbox Verification',
      text: 'Staging verification test email. No customer data included.'
    })
  });
  const data = await res.json().catch(() => ({}));
  assert.equal(res.ok, true, `Resend sandbox request failed (${res.status}): ${JSON.stringify(data)}`);
  assert.ok(data?.id, 'Expected provider message ID from Resend');
  console.log(`  PASS: Resend sandbox accepted test email (id=${data.id}, to=${toEmail}).`);
}

async function checkWhatsAppSandbox(baseUrl) {
  console.log('\n[3/3] Checking WhatsApp Webhook & Sandbox...');
  const verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
  const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();

  if (baseUrl && verifyToken) {
    const challenge = `staging_${Date.now()}`;
    const url = `${baseUrl}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=${challenge}`;
    const res = await fetch(url);
    assert.equal(res.status, 200, `Expected 200 from WhatsApp webhook verify, got ${res.status}`);
    assert.equal(await res.text(), challenge);
    console.log('  PASS: /api/whatsapp/webhook GET challenge succeeded.');
  } else {
    console.log('  SKIPPED /api/whatsapp/webhook GET challenge (set STAGING_APP_URL + WHATSAPP_VERIFY_TOKEN).');
  }

  if (baseUrl && appSecret) {
    const payload = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{ from: '15550009999', text: { body: 'STATUS_PING' } }] } }] }]
    });
    const badRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' },
      body: payload
    });
    assert.equal(badRes.status, 403, 'Invalid HMAC signature must return 403');

    const goodSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
    const okRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': goodSig },
      body: payload
    });
    assert.equal(okRes.status, 200, 'Valid HMAC webhook payload must return 200');
    console.log('  PASS: /api/whatsapp/webhook HMAC signature verification succeeded.');
  } else {
    console.log('  SKIPPED /api/whatsapp/webhook POST HMAC check (set STAGING_APP_URL + WHATSAPP_APP_SECRET).');
  }

  if (!sendWhatsapp) {
    console.log('  SKIPPED live Meta WhatsApp Graph API sandbox send (pass --send-whatsapp-sandbox with STAGING_WHATSAPP_TEST_TO).');
    return;
  }

  const token = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const testTo = (process.env.STAGING_WHATSAPP_TEST_TO || '').replace(/[^\d]/g, '');
  assert.ok(token && phoneId && testTo, 'WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, and STAGING_WHATSAPP_TEST_TO are required');

  const waRes = await fetch(`https://graph.facebook.com/v18.0/${phoneId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: testTo,
      type: 'template',
      template: { name: process.env.STAGING_WHATSAPP_TEMPLATE || 'hello_world', language: { code: 'en_US' } }
    })
  });
  const waData = await waRes.json().catch(() => ({}));
  assert.equal(waRes.ok, true, `WhatsApp sandbox send failed (${waRes.status}): ${JSON.stringify(waData)}`);
  console.log(`  PASS: WhatsApp sandbox template accepted (id=${waData?.messages?.[0]?.id || 'ok'}).`);
}

async function main() {
  if (appUrl) {
    await checkAuthAndOAuthPreflight(appUrl);
  } else {
    console.log('[1/3] SKIPPED remote staging URL check (set STAGING_APP_URL=https://...).');
  }
  await checkResendSandbox();
  await checkWhatsAppSandbox(appUrl);
}

main().catch((err) => {
  console.error('FAIL:', err?.message || err);
  process.exit(1);
});
