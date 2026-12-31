import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { buildCanonicalMessageId } from '../src/utils/messageIdentity.ts';
import { buildWeeklyAttentionBrief } from '../src/utils/weeklyAttentionEngine.ts';
import { sendGmailRetentionEmail } from '../src/services/gmailService.ts';

let serverProc: ChildProcess | null = null;
let port = 0;
let baseUrl = '';
let tempDataDir = '';

async function waitForHealth(url: string, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function startServer(dataDir: string): Promise<void> {
  if (serverProc) {
    await stopServer();
  }
  port = 4100 + Math.floor(Math.random() * 800);
  baseUrl = `http://127.0.0.1:${port}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  serverProc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      CHURNVEDA_DATA_DIR: dataDir,
      NODE_ENV: 'development',
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      PGHOST: '',
      RESEND_API_KEY: '',
      WHATSAPP_ACCESS_TOKEN: '',
      WHATSAPP_PHONE_NUMBER_ID: '',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '',
      GEMINI_API_KEY: '',
      CASHFREE_APP_ID: '',
      CASHFREE_SECRET_KEY: '',
      ALLOW_IN_MEMORY_BILLING_TEST: 'false',
      TURNSTILE_SECRET_KEY: '',
      RECAPTCHA_SECRET_KEY: '',
      HCAPTCHA_SECRET_KEY: ''
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderrBuf = '';
  serverProc.stderr?.on('data', (chunk) => {
    stderrBuf += String(chunk);
  });
  try {
    await waitForHealth(baseUrl);
  } catch (err) {
    throw new Error(`${(err as Error).message}\nSTDERR:\n${stderrBuf.slice(-1500)}`);
  }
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
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      if (proc.pid) {
        try {
          process.kill(-proc.pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
      resolve();
    }, 1500);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function apiJson(
  route: string,
  options: { method?: string; token?: string; body?: any } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function signupWorkspace(email: string, companyName: string) {
  const res = await apiJson('/api/auth/signup', {
    method: 'POST',
    body: {
      fullName: `${companyName} Owner`,
      companyName,
      email,
      password: 'StrongTestPassword!123',
      confirmPassword: 'StrongTestPassword!123',
      agreedToTerms: true
    }
  });
  assert.ok(res.status === 200 || res.status === 201, `Signup failed: ${JSON.stringify(res.data)}`);
  return {
    token: res.data.token as string,
    workspaceId: res.data.user.workspaceId as string,
    userId: res.data.user.id as string,
    email
  };
}

describe('Phase 5.1 — Outbound Reconciliation, Gmail Persistence & Canonical ID Isolation', () => {
  let wsA: { token: string; workspaceId: string; userId: string; email: string };
  let wsB: { token: string; workspaceId: string; userId: string; email: string };
  let customerAId = '';
  let briefEmailMsgId = '';
  let briefWaMsgId = '';

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-phase51-'));
    await startServer(tempDataDir);

    wsA = await signupWorkspace('owner-a-p51@example.com', 'Alpha P51');
    wsB = await signupWorkspace('owner-b-p51@example.com', 'Beta P51');

    const todayIso = new Date().toISOString().split('T')[0];

    // Import one high-risk customer into Workspace A
    const csv = [
      'name,email,plan,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status,usage_trend,renewal_date,status',
      `Alice Critical,alice@alphap51.test,Growth,4500,2025-01-10,18,4,Failed,-55,${todayIso},active`
    ].join('\n');
    const imp = await apiJson('/api/customers/import', {
      method: 'POST',
      token: wsA.token,
      body: { rawCsv: csv }
    });
    assert.ok(imp.status === 200 || imp.status === 201, `CSV import failed (${imp.status}): ${JSON.stringify(imp.data)}`);

    const listRes = await apiJson('/api/customers', { token: wsA.token });
    assert.equal(listRes.status, 200);
    const alice = listRes.data.customers[0];
    assert.ok(alice?.id, 'Expected imported customer ID');
    customerAId = alice.id;

    // Generate weekly brief to seed canonical brief drafts
    const briefRes = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Empathetic' }
    });
    assert.equal(briefRes.status, 200);
    briefEmailMsgId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email');
    briefWaMsgId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'whatsapp');
  });

  after(async () => {
    await stopServer();
    try {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('1 & 2. Expired SENDING lease produces DELIVERY_UNKNOWN (not FAILED) and cannot be auto-retried', async () => {
    await stopServer();
    process.env.CHURNVEDA_DATA_DIR = tempDataDir;
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';
    const { db, initDatabase } = await import('../server/db.ts');
    const { processOutboundQueue, enqueueApprovedMessageDurable } = await import('../server/outboundQueue.ts');
    await initDatabase();

    const nowMs = Date.now();
    const expiredId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'lease_expiry_test');
    const contentText = 'Hi Alice — lease expiry test body';
    const subjectText = 'Lease Expiry Test';

    await db.retentionMessages.upsertGenerated({
      id: expiredId,
      workspaceId: wsA.workspaceId,
      customerId: customerAId,
      customerName: 'Alice Critical',
      customerEmail: 'alice@alphap51.test',
      channel: 'email',
      subject: subjectText,
      content: contentText,
      purpose: 'Lease test',
      lifecycleKey: 'lease_expiry_test',
      reason: 'Unit test'
    });

    await db.messageApprovals.approve({
      workspaceId: wsA.workspaceId,
      messageId: expiredId,
      customerId: customerAId,
      channel: 'email',
      recipient: 'alice@alphap51.test',
      subject: subjectText,
      content: contentText,
      approvedByUserId: wsA.userId,
      approvedByEmail: wsA.email
    });

    const oldMs = nowMs - 600_000;
    const oldIso = new Date(oldMs).toISOString();
    await db.outboundQueue.upsert({
      id: `q-expired-${nowMs}`,
      workspace_id: wsA.workspaceId,
      message_id: expiredId,
      customer_id: customerAId,
      customer_name: 'Alice Critical',
      channel: 'email',
      recipient_email: 'alice@alphap51.test',
      subject: subjectText,
      content: contentText,
      status: 'SENDING',
      attempts: 1,
      max_attempts: 3,
      idempotency_key: `idem-${expiredId}`,
      queued_at: oldIso,
      next_attempt_at: oldMs,
      claim_token: 'expired-lease-token',
      worker_id: 'crashed-worker-1',
      locked_at: oldMs,
      lease_expires_at: nowMs - 10_000,
      created_at: oldIso,
      updated_at: oldIso
    });

    let dispatchCalls = 0;
    const qRes = await processOutboundQueue({
      workerId: 'recovery-worker-2',
      maxItems: 10,
      dispatcher: async () => {
        dispatchCalls += 1;
        return { success: true, providerMessageId: 'should-never-run' };
      }
    });

    assert.equal(dispatchCalls, 0, 'Expired SENDING lease must NOT be auto-retried');
    assert.ok((qRes.recoveredInterrupted || 0) >= 1);

    const qRow = await db.outboundQueue.get(wsA.workspaceId, expiredId);
    assert.equal(qRow?.status, 'DELIVERY_UNKNOWN', 'Queue row must transition to DELIVERY_UNKNOWN, not FAILED');

    const msgRow = await db.retentionMessages.get(wsA.workspaceId, expiredId);
    assert.equal(msgRow?.status, 'delivery_unknown');
    assert.equal(msgRow?.delivery_status, 'unknown');

    // Attempt history must record the interrupted lease
    const attempts = await db.outboundAttempts.listByMessage(wsA.workspaceId, expiredId);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].outcome, 'interrupted_unknown');
    assert.equal(attempts[0].worker_id, 'crashed-worker-1');

    // Attempting to re-enqueue DELIVERY_UNKNOWN must be blocked
    const reEnqueue = await enqueueApprovedMessageDurable({
      messageId: expiredId,
      workspaceId: wsA.workspaceId,
      channel: 'email',
      customerId: customerAId,
      customerName: 'Alice Critical',
      recipientEmail: 'alice@alphap51.test',
      subject: subjectText,
      content: contentText,
      isApproved: true
    });
    assert.equal(reEnqueue.isDuplicate, true);
    assert.equal(reEnqueue.queueItem.status, 'DELIVERY_UNKNOWN');

    // Also verify ambiguous dispatcher error (network drop / no providerMessageId) enters DELIVERY_UNKNOWN and never auto-retries
    const ambigId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'ambiguous_dispatch_test');
    await db.retentionMessages.upsertGenerated({
      id: ambigId,
      workspaceId: wsA.workspaceId,
      customerId: customerAId,
      customerName: 'Alice Critical',
      customerEmail: 'alice@alphap51.test',
      channel: 'email',
      subject: 'Ambiguous Dispatch',
      content: 'Body for ambiguous dispatch',
      purpose: 'Ambiguous test',
      lifecycleKey: 'ambiguous_dispatch_test',
      reason: 'Unit test'
    });
    await db.messageApprovals.approve({
      workspaceId: wsA.workspaceId,
      messageId: ambigId,
      customerId: customerAId,
      channel: 'email',
      recipient: 'alice@alphap51.test',
      subject: 'Ambiguous Dispatch',
      content: 'Body for ambiguous dispatch',
      approvedByUserId: wsA.userId,
      approvedByEmail: wsA.email
    });
    await enqueueApprovedMessageDurable({
      messageId: ambigId,
      workspaceId: wsA.workspaceId,
      channel: 'email',
      customerId: customerAId,
      customerName: 'Alice Critical',
      recipientEmail: 'alice@alphap51.test',
      subject: 'Ambiguous Dispatch',
      content: 'Body for ambiguous dispatch',
      isApproved: true
    });
    let ambigCalls = 0;
    await processOutboundQueue({
      workerId: 'ambig-worker',
      maxItems: 10,
      dispatcher: async () => {
        ambigCalls += 1;
        // Simulate provider HTTP 200 without message ID (must NOT fabricate receipt or auto-retry)
        return { success: true, providerMessageId: '' };
      }
    });
    assert.equal(ambigCalls, 1);
    const ambigRow = await db.outboundQueue.get(wsA.workspaceId, ambigId);
    assert.equal(ambigRow?.status, 'DELIVERY_UNKNOWN');
    assert.ok(!ambigRow?.provider_message_id, 'Must never fabricate provider_message_id');

    // Second queue pass must NOT retry it
    await processOutboundQueue({
      workerId: 'ambig-worker-2',
      maxItems: 10,
      dispatcher: async () => {
        ambigCalls += 1;
        return { success: true, providerMessageId: 'should-never-run-2' };
      }
    });
    assert.equal(ambigCalls, 1, 'Ambiguous send must not be auto-retried on subsequent queue passes');

    // Restart server for HTTP reconciliation & Gmail tests
    await startServer(tempDataDir);
  });

  test('3. Authorized manual reconciliation preserves attempt history and makes retry idempotent', async () => {
    const expiredId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'lease_expiry_test');
    const ambigId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'ambiguous_dispatch_test');

    // Cross-workspace reconciliation must be rejected
    const crossWs = await apiJson(`/api/messages/${encodeURIComponent(expiredId)}/reconcile`, {
      method: 'POST',
      token: wsB.token,
      body: { decision: 'confirm_not_sent', note: 'Cross workspace attempt' }
    });
    assert.equal(crossWs.status, 404);

    // confirm_sent WITHOUT providerMessageId must be rejected (never fabricate receipts)
    const noReceipt = await apiJson(`/api/messages/${encodeURIComponent(ambigId)}/reconcile`, {
      method: 'POST',
      token: wsA.token,
      body: { decision: 'confirm_sent', note: 'Trying without receipt ID' }
    });
    assert.equal(noReceipt.status, 400);
    assert.equal(noReceipt.data.code, 'PROVIDER_ID_REQUIRED');

    // confirm_sent WITH verified provider receipt marks message sent and preserves prior attempt
    const confirmSent = await apiJson(`/api/messages/${encodeURIComponent(ambigId)}/reconcile`, {
      method: 'POST',
      token: wsA.token,
      body: {
        decision: 'confirm_sent',
        providerMessageId: 'resend_verified_12345',
        note: 'Verified in Resend dashboard logs'
      }
    });
    assert.equal(confirmSent.status, 200, JSON.stringify(confirmSent.data));
    assert.equal(confirmSent.data.message.status, 'sent');
    assert.equal(confirmSent.data.message.providerMessageId, 'resend_verified_12345');

    const ambigAttempts = await apiJson(`/api/messages/${encodeURIComponent(ambigId)}/attempts`, { token: wsA.token });
    assert.equal(ambigAttempts.status, 200);
    assert.equal(ambigAttempts.data.attempts.length, 2);
    assert.equal(ambigAttempts.data.attempts[0].outcome, 'ambiguous_unknown');
    assert.equal(ambigAttempts.data.attempts[1].outcome, 'reconciled_sent');

    // confirm_not_sent revokes approval and returns draft to 'ready' while preserving attempt history
    const confirmNotSent = await apiJson(`/api/messages/${encodeURIComponent(expiredId)}/reconcile`, {
      method: 'POST',
      token: wsA.token,
      body: {
        decision: 'confirm_not_sent',
        note: 'Checked provider logs — request never arrived'
      }
    });
    assert.equal(confirmNotSent.status, 200);
    assert.equal(confirmNotSent.data.requiresReapproval, true);
    assert.equal(confirmNotSent.data.message.status, 'ready');

    // Direct send before re-approving must be blocked with 403 APPROVAL_REVOKED
    const blockedSend = await apiJson('/api/messages/send', {
      method: 'POST',
      token: wsA.token,
      body: {
        messageId: expiredId,
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@alphap51.test',
        subject: 'Lease Expiry Test',
        content: 'Hi Alice — lease expiry test body'
      }
    });
    assert.equal(blockedSend.status, 403);
    assert.equal(blockedSend.data.code, 'APPROVAL_REVOKED');

    // Explicit re-approval succeeds and enqueueing preserves attempt history
    const reApprove = await apiJson(`/api/messages/${encodeURIComponent(expiredId)}/approve`, {
      method: 'POST',
      token: wsA.token,
      body: {
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@alphap51.test',
        subject: 'Lease Expiry Test',
        content: 'Hi Alice — lease expiry test body'
      }
    });
    assert.equal(reApprove.status, 200);

    const attemptsRes = await apiJson(`/api/messages/${encodeURIComponent(expiredId)}/attempts`, { token: wsA.token });
    assert.equal(attemptsRes.status, 200);
    assert.equal(attemptsRes.data.attempts.length, 2);
    assert.equal(attemptsRes.data.attempts[0].outcome, 'interrupted_unknown');
    assert.equal(attemptsRes.data.attempts[1].outcome, 'reconciled_not_sent');
  });

  test('4. Confirmed Gmail sends persist server-side with canonical IDs and accepted (not delivered) status', async () => {
    const gmailScope = 'quick_email:action-1';
    const gmailMsgId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', gmailScope);

    // Missing gmailMessageId on 'confirmed' must be rejected
    const missingId = await apiJson(`/api/messages/${encodeURIComponent(gmailMsgId)}/record-gmail-sent`, {
      method: 'POST',
      token: wsA.token,
      body: {
        outcome: 'confirmed',
        customerId: customerAId,
        customerEmail: 'alice@alphap51.test',
        subject: 'Quick Check-in',
        content: 'Checking in via Gmail!',
        lifecycleKey: gmailScope
      }
    });
    assert.equal(missingId.status, 400);
    assert.equal(missingId.data.code, 'GMAIL_MESSAGE_ID_REQUIRED');

    // Cross-workspace customer must be rejected
    const crossCust = await apiJson(`/api/messages/${encodeURIComponent(gmailMsgId)}/record-gmail-sent`, {
      method: 'POST',
      token: wsB.token,
      body: {
        outcome: 'confirmed',
        gmailMessageId: '18f1234567890abc',
        customerId: customerAId,
        customerEmail: 'alice@alphap51.test',
        subject: 'Quick Check-in',
        content: 'Spoofed cross-workspace Gmail send',
        lifecycleKey: gmailScope
      }
    });
    assert.equal(crossCust.status, 404);

    // Valid confirmed Gmail send persists server-side
    const recRes = await apiJson(`/api/messages/${encodeURIComponent(gmailMsgId)}/record-gmail-sent`, {
      method: 'POST',
      token: wsA.token,
      body: {
        outcome: 'confirmed',
        gmailMessageId: '18f1234567890abc',
        gmailThreadId: '18f1234567890thr',
        customerId: customerAId,
        customerName: 'Alice Critical',
        customerEmail: 'alice@alphap51.test',
        subject: 'Quick Check-in',
        content: 'Checking in via Gmail!',
        lifecycleKey: gmailScope,
        purpose: 'Quick email outreach'
      }
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.data.message.status, 'sent');
    assert.equal(recRes.data.message.sentVia, 'gmail');
    assert.equal(recRes.data.message.providerMessageId, 'gmail:18f1234567890abc');
    assert.equal(recRes.data.message.deliveryStatus, 'accepted', 'Gmail API acceptance must not overclaim recipient delivery');

    // Must NOT be forced into outbound_queue_items
    const queueList = await apiJson('/api/queue/items', { token: wsA.token });
    assert.equal(
      (queueList.data.items || []).some((i: any) => i.messageId === gmailMsgId),
      false,
      'Gmail sends must not be forced into outbound_queue_items'
    );

    // Survives cold server restart
    await startServer(tempDataDir);
    const msgsAfterRestart = await apiJson('/api/messages', { token: wsA.token });
    const persisted = msgsAfterRestart.data.messages.find((m: any) => m.id === gmailMsgId);
    assert.ok(persisted, 'Confirmed Gmail message must persist across server restart');
    assert.equal(persisted.sentVia, 'gmail');
    assert.equal(persisted.deliveryStatus, 'accepted');
  });

  test('5. Failed or uncertain Gmail sends never show false success', async () => {
    const origFetch = globalThis.fetch;
    try {
      // Case A: Network drop during Gmail POST -> uncertain
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as any;
      const netRes = await sendGmailRetentionEmail({
        to: 'alice@alphap51.test',
        subject: 'Test',
        body: 'Body'
      });
      // Without a connected OAuth token, sendGmailRetentionEmail fails safely (never returns false success).
      assert.equal(netRes.success, false);
    } finally {
      globalThis.fetch = origFetch;
    }

    // Server-side: uncertain Gmail outcome records delivery_unknown with no fabricated providerMessageId
    const uncertainScope = 'quick_email:uncertain-1';
    const uncertainId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', uncertainScope);
    const uRes = await apiJson(`/api/messages/${encodeURIComponent(uncertainId)}/record-gmail-sent`, {
      method: 'POST',
      token: wsA.token,
      body: {
        outcome: 'uncertain',
        customerId: customerAId,
        customerName: 'Alice Critical',
        customerEmail: 'alice@alphap51.test',
        subject: 'Uncertain Gmail Send',
        content: 'Might have been sent',
        error: 'Network timeout waiting for Gmail response',
        lifecycleKey: uncertainScope
      }
    });
    assert.equal(uRes.status, 200);
    assert.equal(uRes.data.message.status, 'delivery_unknown');
    assert.equal(uRes.data.message.deliveryStatus, 'unknown');
    assert.equal(uRes.data.message.providerMessageId, undefined);
    assert.equal(uRes.data.message.sentAt, undefined);

    // Server-side: failed Gmail outcome preserves draft status without fabricating sent
    const failedScope = 'quick_email:failed-1';
    const failedId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', failedScope);
    const fRes = await apiJson(`/api/messages/${encodeURIComponent(failedId)}/record-gmail-sent`, {
      method: 'POST',
      token: wsA.token,
      body: {
        outcome: 'failed',
        customerId: customerAId,
        customerName: 'Alice Critical',
        customerEmail: 'alice@alphap51.test',
        subject: 'Failed Gmail Send',
        content: 'Rejected by Gmail',
        error: 'Invalid recipient',
        lifecycleKey: failedScope
      }
    });
    assert.equal(fRes.status, 200);
    assert.equal(fRes.data.outcome, 'failed');
    const attRes = await apiJson(`/api/messages/${encodeURIComponent(failedId)}/attempts`, { token: wsA.token });
    assert.equal(attRes.status, 200);
    assert.equal(attRes.data.attempts[0].outcome, 'gmail_failed');
  });

  test('6. Multiple legitimate messages for one (customerId, channel) do not collide', async () => {
    const idBrief = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email');
    const idBriefExplicit = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'weekly_brief');
    const idQuick = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'quick_email:action-1');
    const idFollowUp = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'follow_up:week2');

    // Backward compatibility: omitted and 'weekly_brief' match identically
    assert.equal(idBrief, idBriefExplicit);
    // Distinct legitimate messages get distinct stable IDs
    assert.notEqual(idBrief, idQuick);
    assert.notEqual(idBrief, idFollowUp);
    assert.notEqual(idQuick, idFollowUp);
    // Deterministic across calls
    assert.equal(idFollowUp, buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'follow_up:week2'));

    // Verify in server DB: both weekly brief email AND quick_email co-exist without overwriting each other
    const msgsRes = await apiJson('/api/messages', { token: wsA.token });
    assert.equal(msgsRes.status, 200);
    const aliceEmails = msgsRes.data.messages.filter((m: any) => m.customerId === customerAId && m.channel === 'email');
    const ids = new Set(aliceEmails.map((m: any) => m.id));
    assert.ok(ids.has(briefEmailMsgId), 'Weekly brief email must remain intact');
    assert.ok(ids.has(idQuick), 'Confirmed QuickEmailModal message must co-exist without colliding with weekly brief email');
    const briefRow = aliceEmails.find((m: any) => m.id === briefEmailMsgId);
    assert.notEqual(briefRow.status, 'sent', 'Ad-hoc Gmail send must NOT overwrite weekly brief draft status');
  });

  test('7. Repeated weekly brief generation stays idempotent and creates no duplicates', async () => {
    const beforeMsgs = await apiJson('/api/messages', { token: wsA.token });
    const countBefore = beforeMsgs.data.messages.length;

    const gen1 = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Empathetic' }
    });
    assert.equal(gen1.status, 200);

    const gen2 = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Professional' }
    });
    assert.equal(gen2.status, 200);

    const afterMsgs = await apiJson('/api/messages', { token: wsA.token });
    assert.equal(afterMsgs.data.messages.length, countBefore, 'Repeated brief generation must not create duplicate rows');

    const top1 = gen2.data.brief.top5.find((t: any) => t.customer.id === customerAId);
    assert.equal(top1.emailMessageId, briefEmailMsgId);
    assert.equal(top1.whatsappMessageId, briefWaMsgId);

    // Pure engine sanity check: distinct lifecycleKey email must not hijack weekly brief slot
    const engineBrief = buildWeeklyAttentionBrief({
      customers: [top1.customer],
      workspaceId: wsA.workspaceId,
      existingMessages: [
        {
          id: buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email', 'quick_email:other'),
          customerId: customerAId,
          customerName: 'Alice Critical',
          customerEmail: 'alice@alphap51.test',
          channel: 'email',
          content: 'Ad-hoc sent email',
          reason: 'Quick email',
          status: 'sent',
          lifecycleKey: 'quick_email:other',
          createdAt: new Date().toISOString()
        }
      ]
    });
    assert.equal(engineBrief.top5[0].emailMessageId, briefEmailMsgId);
    assert.equal(engineBrief.top5[0].emailDraftStatus, 'ready');
  });

  test('8. PostgreSQL worker contention & RLS verification', {
    skip: 'PostgreSQL server binaries (psql/postgres/initdb) and DATABASE_URL/POSTGRES_URL are unavailable in this container; only SQLite runtime tests ran.'
  }, async () => {
    assert.fail('Unreachable when skipped');
  });
});
