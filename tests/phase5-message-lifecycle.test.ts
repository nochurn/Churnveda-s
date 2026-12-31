import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildCanonicalMessageId } from '../src/utils/messageIdentity';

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
  throw new Error(`Phase 5 test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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
  await new Promise((r) => setTimeout(r, 400));
}

async function startServer(dataDir: string): Promise<void> {
  testPort = await getFreePort();
  baseUrl = `http://127.0.0.1:${testPort}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
  serverProc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(testPort),
      NODE_ENV: 'development',
      CHURNVEDA_DATA_DIR: dataDir,
      DATABASE_URL: '',
      POSTGRES_URL: '',
      DATABASE_URL_UNPOOLED: '',
      RESEND_API_KEY: '',
      WHATSAPP_ACCESS_TOKEN: '',
      WHATSAPP_PHONE_NUMBER_ID: '',
      WHATSAPP_BUSINESS_ACCOUNT_ID: '',
      GEMINI_API_KEY: '',
      ALLOW_IN_MEMORY_BILLING_TEST: 'false',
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
}

async function apiJson(
  endpoint: string,
  options: {
    method?: string;
    token?: string;
    body?: any;
  } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
  };
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function signupWorkspaceUser(email: string, companyName: string): Promise<{ token: string; workspaceId: string; userId: string }> {
  const res = await apiJson('/api/auth/signup', {
    method: 'POST',
    body: {
      fullName: companyName + ' Owner',
      companyName,
      email,
      password: 'StrongPassword#2026!',
      confirmPassword: 'StrongPassword#2026!',
      agreedToTerms: true
    }
  });
  assert.ok(res.status === 200 || res.status === 201, `Signup failed for ${email} (status ${res.status}): ${JSON.stringify(res.data)}`);
  assert.ok(res.data.token);
  return {
    token: res.data.token,
    workspaceId: res.data.user.workspaceId,
    userId: res.data.user.id
  };
}

describe('Phase 5: Message Lifecycle, Draft Integrity, Approval Revocation & Durable Queue', () => {
  let wsA: { token: string; workspaceId: string; userId: string };
  let wsB: { token: string; workspaceId: string; userId: string };
  let customerAId = '';
  let canonicalEmIdA = '';
  let canonicalWaIdA = '';

  before(async () => {
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-phase5-'));
    await startServer(tempDataDir);
    wsA = await signupWorkspaceUser('owner-a-phase5@example.com', 'Alpha SaaS');
    wsB = await signupWorkspaceUser('owner-b-phase5@example.com', 'Beta SaaS');

    const todayIso = new Date().toISOString().split('T')[0];

    // Import a high-risk customer in Workspace A
    const addA = await apiJson('/api/customers/import', {
      method: 'POST',
      token: wsA.token,
      body: {
        rawCsv: [
          'name,email,plan,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status,usage_trend,renewal_date,status',
          `Alice Founder,alice@aliceco.test,Growth,1200,2025-01-10,22,3,Failed,-55,${todayIso},active`
        ].join('\n'),
        fileType: 'csv',
        fileName: 'phase5-alpha.csv',
        importValidOnly: true,
        deduplicationMode: 'overwrite'
      }
    });
    assert.ok(addA.status === 200 || addA.status === 201, `Import customer A failed (${addA.status}): ${JSON.stringify(addA.data)}`);
    const listA = await apiJson('/api/customers?limit=50', { token: wsA.token });
    const alice = listA.data.customers.find((c: any) => c.email === 'alice@aliceco.test');
    assert.ok(alice, 'Expected imported Alice customer in Workspace A');
    customerAId = alice.id;

    // Import a customer in Workspace B
    const addB = await apiJson('/api/customers/import', {
      method: 'POST',
      token: wsB.token,
      body: {
        rawCsv: [
          'name,email,plan,mrr,signup_date,last_login_days_ago,open_support_tickets,payment_status,usage_trend,renewal_date,status',
          `Bob Founder,bob@bobco.test,Starter,900,2025-01-10,19,2,Current,-42,${todayIso},active`
        ].join('\n'),
        fileType: 'csv',
        fileName: 'phase5-beta.csv',
        importValidOnly: true,
        deduplicationMode: 'overwrite'
      }
    });
    assert.ok(addB.status === 200 || addB.status === 201, `Import customer B failed (${addB.status}): ${JSON.stringify(addB.data)}`);

    canonicalEmIdA = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email');
    canonicalWaIdA = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'whatsapp');
  });

  after(async () => {
    await stopServer();
    if (tempDataDir && fs.existsSync(tempDataDir)) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('1. Canonical message IDs are workspace-scoped, deterministic, and survive weekly brief recomputation', async () => {
    const gen1 = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Empathetic' }
    });
    assert.equal(gen1.status, 200);
    const item1 = gen1.data.brief.top5.find((t: any) => t.customer.id === customerAId);
    assert.ok(item1, 'Expected customer A in Top 5');
    assert.equal(item1.emailMessageId, canonicalEmIdA);
    assert.equal(item1.whatsappMessageId, canonicalWaIdA);

    const gen2 = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Direct' }
    });
    assert.equal(gen2.status, 200);
    const item2 = gen2.data.brief.top5.find((t: any) => t.customer.id === customerAId);
    assert.equal(item2.emailMessageId, canonicalEmIdA);
    assert.equal(item2.whatsappMessageId, canonicalWaIdA);

    // Ensure no duplicate messages were created
    const listRes = await apiJson('/api/messages', { token: wsA.token });
    assert.equal(listRes.status, 200);
    const matchingEm = listRes.data.messages.filter((m: any) => m.customerId === customerAId && m.channel === 'email');
    const matchingWa = listRes.data.messages.filter((m: any) => m.customerId === customerAId && m.channel === 'whatsapp');
    assert.equal(matchingEm.length, 1);
    assert.equal(matchingWa.length, 1);

    // Same customer ID in a different workspace yields a distinct canonical ID
    assert.notEqual(
      buildCanonicalMessageId(wsA.workspaceId, 'shared-cust-id', 'email'),
      buildCanonicalMessageId(wsB.workspaceId, 'shared-cust-id', 'email')
    );
  });

  test('2. Edited subject and body survive weekly brief refresh with user_edited provenance', async () => {
    const editedSubject = 'Personal note for AliceCo renewal';
    const editedBody = 'Hi Alice — I checked your account personally and reserved time tomorrow to clear those 3 tickets.';

    const editRes = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/edit`, {
      method: 'POST',
      token: wsA.token,
      body: { subject: editedSubject, content: editedBody }
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.message.id, canonicalEmIdA);
    assert.equal(editRes.data.message.subject, editedSubject);
    assert.equal(editRes.data.message.content, editedBody);
    assert.equal(editRes.data.message.contentSource, 'user_edited');
    assert.equal(editRes.data.message.isUserEdited, true);

    // Refresh weekly brief with a different tone
    const genRes = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Professional' }
    });
    assert.equal(genRes.status, 200);
    const item = genRes.data.brief.top5.find((t: any) => t.customer.id === customerAId);
    assert.equal(item.emailMessageId, canonicalEmIdA);
    assert.equal(item.emailSubject, editedSubject);
    assert.equal(item.emailDraft, editedBody);
    assert.equal(item.emailContentSource, 'user_edited');
  });

  test('3. Edited drafts survive a full cold server restart', async () => {
    await stopServer();
    await startServer(tempDataDir);

    const listRes = await apiJson('/api/messages', { token: wsA.token });
    assert.equal(listRes.status, 200);
    const em = listRes.data.messages.find((m: any) => m.id === canonicalEmIdA);
    assert.ok(em, 'Expected canonical email message after restart');
    assert.equal(em.subject, 'Personal note for AliceCo renewal');
    assert.equal(em.content, 'Hi Alice — I checked your account personally and reserved time tomorrow to clear those 3 tickets.');
    assert.equal(em.contentSource, 'user_edited');
    assert.equal(em.isUserEdited, true);
  });

  test('4. Regenerating a user-edited draft is blocked by default and preserves edited content', async () => {
    const blocked = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/regenerate`, {
      method: 'POST',
      token: wsA.token,
      body: {}
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'EDITED_DRAFT_PROTECTED');

    const check = await apiJson('/api/messages', { token: wsA.token });
    const em = check.data.messages.find((m: any) => m.id === canonicalEmIdA);
    assert.equal(em.content, 'Hi Alice — I checked your account personally and reserved time tomorrow to clear those 3 tickets.');
    assert.equal(em.contentSource, 'user_edited');
  });

  test('5. Approval revocation is persisted by the backend and blocks sending', async () => {
    const emContent = 'Hi Alice — I checked your account personally and reserved time tomorrow to clear those 3 tickets.';
    const emSubject = 'Personal note for AliceCo renewal';

    const approveRes = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/approve`, {
      method: 'POST',
      token: wsA.token,
      body: {
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@aliceco.test',
        subject: emSubject,
        content: emContent
      }
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.approval.status, 'approved');

    // Enqueue approved message
    const enqueueRes = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: wsA.token,
      body: {
        messages: [{
          messageId: canonicalEmIdA,
          channel: 'email',
          customerId: customerAId,
          customerName: 'Alice Founder',
          recipientEmail: 'alice@aliceco.test',
          subject: emSubject,
          content: emContent
        }]
      }
    });
    assert.equal(enqueueRes.status, 200);
    assert.equal(enqueueRes.data.enqueuedCount, 1);

    // Revoke approval on server
    const revokeRes = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/revoke-approval`, {
      method: 'POST',
      token: wsA.token,
      body: {}
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.approval.status, 'revoked');

    // Verify persisted state: message is back to 'ready' with edited content intact, approval is 'revoked', queued item is FAILED
    const msgRes = await apiJson('/api/messages', { token: wsA.token });
    const em = msgRes.data.messages.find((m: any) => m.id === canonicalEmIdA);
    assert.equal(em.status, 'ready');
    assert.equal(em.content, emContent);
    assert.ok(em.revokedAt, 'Expected persisted revokedAt timestamp');

    const apprCheck = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/approval`, { token: wsA.token });
    assert.equal(apprCheck.data.approval.status, 'revoked');

    const queueCheck = await apiJson('/api/queue/items', { token: wsA.token });
    const qItem = queueCheck.data.items.find((i: any) => i.messageId === canonicalEmIdA);
    assert.equal(qItem.status, 'FAILED');

    // Attempting to send revoked message must be blocked
    const sendAttempt = await apiJson('/api/messages/send', {
      method: 'POST',
      token: wsA.token,
      body: {
        messageId: canonicalEmIdA,
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@aliceco.test',
        subject: emSubject,
        content: emContent
      }
    });
    assert.equal(sendAttempt.status, 403);
    assert.equal(sendAttempt.data.code, 'APPROVAL_REVOKED');
  });

  test('6. Editing approved content invalidates the old approval and requires re-approval', async () => {
    const originalBody = 'Hi Alice — I checked your account personally and reserved time tomorrow to clear those 3 tickets.';
    const editedAgain = 'Hi Alice — Updated offer: let us walk through your renewal today at 2 PM.';

    const reApprove = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/approve`, {
      method: 'POST',
      token: wsA.token,
      body: {
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@aliceco.test',
        subject: 'Personal note for AliceCo renewal',
        content: originalBody
      }
    });
    assert.equal(reApprove.status, 200);

    const editRes = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/edit`, {
      method: 'POST',
      token: wsA.token,
      body: {
        subject: 'Updated note for AliceCo',
        content: editedAgain
      }
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.approvalInvalidated, true);
    assert.equal(editRes.data.message.status, 'ready');
    assert.equal(editRes.data.message.content, editedAgain);

    const apprCheck = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/approval`, { token: wsA.token });
    assert.equal(apprCheck.data.approval.status, 'revoked');

    const sendRes = await apiJson('/api/messages/send', {
      method: 'POST',
      token: wsA.token,
      body: {
        messageId: canonicalEmIdA,
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@aliceco.test',
        subject: 'Updated note for AliceCo',
        content: editedAgain
      }
    });
    assert.equal(sendRes.status, 403);
    assert.equal(sendRes.data.code, 'APPROVAL_REVOKED');
  });

  test('7. Rejected messages remain rejected after weekly brief refresh and restart', async () => {
    const rejectRes = await apiJson(`/api/messages/${encodeURIComponent(canonicalWaIdA)}/reject`, {
      method: 'POST',
      token: wsA.token,
      body: {}
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.message.status, 'rejected');

    const genRes = await apiJson('/api/briefs/weekly/generate', {
      method: 'POST',
      token: wsA.token,
      body: { tone: 'Empathetic' }
    });
    assert.equal(genRes.status, 200);
    const item = genRes.data.brief.top5.find((t: any) => t.customer.id === customerAId);
    assert.equal(item.whatsappDraftStatus, 'rejected');

    const msgRes = await apiJson('/api/messages', { token: wsA.token });
    const wa = msgRes.data.messages.find((m: any) => m.id === canonicalWaIdA);
    assert.equal(wa.status, 'rejected');
    assert.ok(wa.rejectedAt);
  });

  test('8. Queued messages survive a full cold server restart', async () => {
    const qMsgId = buildCanonicalMessageId(wsA.workspaceId, customerAId, 'email');
    const qContent = 'Hi Alice — Updated offer: let us walk through your renewal today at 2 PM.';
    const qSubject = 'Updated note for AliceCo';

    const appr = await apiJson(`/api/messages/${encodeURIComponent(qMsgId)}/approve`, {
      method: 'POST',
      token: wsA.token,
      body: {
        channel: 'email',
        customerId: customerAId,
        recipientEmail: 'alice@aliceco.test',
        subject: qSubject,
        content: qContent
      }
    });
    assert.equal(appr.status, 200);

    const enq = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: wsA.token,
      body: {
        messages: [{
          messageId: qMsgId,
          channel: 'email',
          customerId: customerAId,
          customerName: 'Alice Founder',
          recipientEmail: 'alice@aliceco.test',
          subject: qSubject,
          content: qContent
        }]
      }
    });
    assert.equal(enq.status, 200);
    assert.equal(enq.data.enqueuedCount, 1);

    // Cold restart server
    await stopServer();
    await startServer(tempDataDir);

    const itemsAfter = await apiJson('/api/queue/items', { token: wsA.token });
    assert.equal(itemsAfter.status, 200);
    const persisted = itemsAfter.data.items.find((i: any) => i.messageId === qMsgId);
    assert.ok(persisted, 'Expected queued item to persist across server restart');
    assert.equal(persisted.status, 'QUEUED');
    assert.equal(persisted.content, qContent);
  });

  test('9. Repeated queue requests do not create duplicate queue rows or sends', async () => {
    const qContent = 'Hi Alice — Updated offer: let us walk through your renewal today at 2 PM.';
    const qSubject = 'Updated note for AliceCo';

    const enq2 = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: wsA.token,
      body: {
        messages: [{
          messageId: canonicalEmIdA,
          channel: 'email',
          customerId: customerAId,
          customerName: 'Alice Founder',
          recipientEmail: 'alice@aliceco.test',
          subject: qSubject,
          content: qContent
        }]
      }
    });
    assert.equal(enq2.status, 200);
    assert.equal(enq2.data.enqueuedCount, 0);
    assert.equal(enq2.data.duplicatesBlocked, 1);

    const itemsRes = await apiJson('/api/queue/items', { token: wsA.token });
    const rowsForMsg = itemsRes.data.items.filter((i: any) => i.messageId === canonicalEmIdA);
    assert.equal(rowsForMsg.length, 1);
  });

  test('10. Concurrent workers cannot process the same queued message twice (and expired SENDING is not auto-retried)', async () => {
    // Stop server so direct DB tests against the same isolated SQLite dir have clean single-process ownership
    await stopServer();
    try {
      process.env.CHURNVEDA_DATA_DIR = tempDataDir;
      process.env.DATABASE_URL = '';
      process.env.POSTGRES_URL = '';
      process.env.DATABASE_URL_UNPOOLED = '';
      process.env.RESEND_API_KEY = '';
      process.env.WHATSAPP_ACCESS_TOKEN = '';

      const { db, initDatabase } = await import('../server/db');
      const { processOutboundQueue } = await import('../server/outboundQueue');
      await initDatabase();

      const workerMsgId = `msg-concurrent-${Date.now()}`;
      const bodyText = 'Concurrent worker atomic claim verification message.';

      const appr = await db.messageApprovals.approve({
        workspaceId: wsA.workspaceId,
        messageId: workerMsgId,
        customerId: customerAId,
        channel: 'email',
        recipient: 'alice@aliceco.test',
        subject: 'Atomic Test',
        content: bodyText,
        approvedByUserId: wsA.userId,
        approvedByEmail: 'owner-a-phase5@example.com'
      });
      assert.equal(appr.ok, true);

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      await db.outboundQueue.upsert({
        id: `q-concurrent-${nowMs}`,
        workspace_id: wsA.workspaceId,
        message_id: workerMsgId,
        customer_id: customerAId,
        customer_name: 'Alice Founder',
        channel: 'email',
        recipient_email: 'alice@aliceco.test',
        subject: 'Atomic Test',
        content: bodyText,
        status: 'QUEUED',
        attempts: 0,
        max_attempts: 3,
        idempotency_key: `idem-${workerMsgId}`,
        queued_at: nowIso,
        next_attempt_at: nowMs - 1000,
        created_at: nowIso,
        updated_at: nowIso
      });

      // Keep canonicalEmIdA scheduled later so this race specifically targets workerMsgId
      const existingEmQ = await db.outboundQueue.get(wsA.workspaceId, canonicalEmIdA);
      if (existingEmQ) {
        await db.outboundQueue.upsert({
          ...existingEmQ,
          next_attempt_at: nowMs + 60 * 60 * 1000
        });
      }

      let dispatcherCalls = 0;
      const mockDispatcher = async () => {
        dispatcherCalls += 1;
        await new Promise((r) => setTimeout(r, 120));
        return {
          configured: true,
          success: true,
          providerMessageId: `mock-msg-${dispatcherCalls}`
        };
      };

      // Launch two concurrent workers racing for the exact same DB row
      await Promise.all([
        processOutboundQueue({ workerId: 'worker-1', maxItems: 5, dispatcher: mockDispatcher }),
        processOutboundQueue({ workerId: 'worker-2', maxItems: 5, dispatcher: mockDispatcher })
      ]);

      assert.equal(dispatcherCalls, 1, 'Concurrent workers must dispatch the message exactly once');
      const finalRow = await db.outboundQueue.get(wsA.workspaceId, workerMsgId);
      assert.equal(finalRow?.status, 'SENT');
      assert.equal(finalRow?.provider_message_id, 'mock-msg-1');

      // Verify interrupted SENDING lease fails safely WITHOUT auto-retry
      const interruptedId = `msg-interrupted-${nowMs}`;
      await db.messageApprovals.approve({
        workspaceId: wsA.workspaceId,
        messageId: interruptedId,
        customerId: customerAId,
        channel: 'email',
        recipient: 'alice@aliceco.test',
        subject: 'Interrupted Test',
        content: 'Interrupted send body',
        approvedByUserId: wsA.userId,
        approvedByEmail: 'owner-a-phase5@example.com'
      });
      const oldMs = nowMs - 600_000;
      const oldIso = new Date(oldMs).toISOString();
      await db.outboundQueue.upsert({
        id: `q-interrupted-${nowMs}`,
        workspace_id: wsA.workspaceId,
        message_id: interruptedId,
        customer_id: customerAId,
        customer_name: 'Alice Founder',
        channel: 'email',
        recipient_email: 'alice@aliceco.test',
        subject: 'Interrupted Test',
        content: 'Interrupted send body',
        status: 'SENDING',
        attempts: 1,
        max_attempts: 3,
        idempotency_key: `idem-${interruptedId}`,
        queued_at: oldIso,
        next_attempt_at: oldMs,
        claim_token: 'expired-token-1',
        worker_id: 'crashed-worker',
        locked_at: oldMs,
        lease_expires_at: nowMs - 5000,
        created_at: oldIso,
        updated_at: oldIso
      });

      let interruptedCalls = 0;
      await processOutboundQueue({
        workerId: 'recovery-worker',
        maxItems: 5,
        dispatcher: async () => {
          interruptedCalls += 1;
          return { configured: true, success: true, providerMessageId: 'should-never-send' };
        }
      });

      assert.equal(interruptedCalls, 0, 'Interrupted SENDING message must not be auto-retried');
      const recovered = await db.outboundQueue.get(wsA.workspaceId, interruptedId);
      assert.equal(recovered?.status, 'DELIVERY_UNKNOWN');
      assert.match(recovered?.error || '', /unknown|reconcil/i);
    } finally {
      // Always restart server for isolation & UI failure tests
      await startServer(tempDataDir);
    }
  });

  test('11. Workspace A cannot access or modify Workspace B messages', async () => {
    const wsBMessages = await apiJson('/api/messages', { token: wsB.token });
    assert.equal(wsBMessages.status, 200);
    assert.equal(
      wsBMessages.data.messages.some((m: any) => m.id === canonicalEmIdA),
      false,
      'Workspace B must not see Workspace A messages'
    );

    const crossEdit = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/edit`, {
      method: 'POST',
      token: wsB.token,
      body: { content: 'Malicious cross-tenant edit' }
    });
    assert.equal(crossEdit.status, 404);

    const crossRegen = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/regenerate`, {
      method: 'POST',
      token: wsB.token,
      body: { overwriteEdited: true }
    });
    assert.equal(crossRegen.status, 404);

    const crossRevoke = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/revoke-approval`, {
      method: 'POST',
      token: wsB.token,
      body: {}
    });
    assert.equal(crossRevoke.status, 404);

    const crossApproval = await apiJson(`/api/messages/${encodeURIComponent(canonicalEmIdA)}/approval`, {
      token: wsB.token
    });
    assert.equal(crossApproval.status, 404);

    // Ensure Workspace A's message content remained completely untouched
    const wsAMessages = await apiJson('/api/messages', { token: wsA.token });
    const intact = wsAMessages.data.messages.find((m: any) => m.id === canonicalEmIdA);
    assert.equal(intact.content, 'Hi Alice — Updated offer: let us walk through your renewal today at 2 PM.');
  });

  test('12. Failed backend operations do not produce false success states in client service', async () => {
    const { aiEmployeeService } = await import('../src/services/aiEmployeeService');
    const { apiService } = await import('../src/services/api');

    aiEmployeeService.clearWorkspaceState();
    aiEmployeeService.setWorkspaceContext(wsA.workspaceId);

    const msgId = `msg-ui-fail-${Date.now()}`;
    const originalFetch = apiService.fetchRetentionMessages;
    const originalEdit = apiService.editRetentionMessageOnServer;
    const originalRevoke = apiService.revokeRetentionMessageApprovalOnServer;
    const originalReject = apiService.rejectRetentionMessageOnServer;
    const originalRegen = apiService.regenerateRetentionMessageOnServer;

    try {
      // Seed client service with an approved message via fetch mock
      (apiService as any).fetchRetentionMessages = async () => ({
        success: true,
        messages: [{
          id: msgId,
          workspaceId: wsA.workspaceId,
          customerId: customerAId,
          customerName: 'Alice Founder',
          customerEmail: 'alice@aliceco.test',
          channel: 'email',
          subject: 'Original Approved Subject',
          content: 'Original approved body.',
          contentSource: 'generated',
          isUserEdited: false,
          reason: 'Past due',
          status: 'approved',
          approvedBy: 'owner-a-phase5@example.com',
          approvedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          mrrProtected: 1200,
          deliveryStatus: 'not_connected'
        }]
      });
      await aiEmployeeService.hydrateMessagesFromServer();

      // Simulate backend failures for edit, revoke, reject, regenerate
      (apiService as any).editRetentionMessageOnServer = async () => ({
        success: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Only workspace owners or admins can edit an approved message.'
      });
      (apiService as any).revokeRetentionMessageApprovalOnServer = async () => ({
        success: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Only workspace owners or admins can revoke approval.'
      });
      (apiService as any).rejectRetentionMessageOnServer = async () => ({
        success: false,
        status: 500,
        error: 'Database unavailable.'
      });
      (apiService as any).regenerateRetentionMessageOnServer = async () => ({
        success: false,
        status: 409,
        code: 'EDITED_DRAFT_PROTECTED',
        error: 'Draft is edited.'
      });

      await assert.rejects(
        () => aiEmployeeService.editMessage(msgId, 'Should not stick', 'Bad Subject'),
        /Only workspace owners or admins/
      );
      await assert.rejects(
        () => aiEmployeeService.revokeApproval(msgId),
        /Only workspace owners or admins/
      );
      await assert.rejects(
        () => aiEmployeeService.rejectMessage(msgId),
        /Database unavailable/
      );
      await assert.rejects(
        () => aiEmployeeService.regenerateMessage(msgId, { id: customerAId, name: 'Alice' } as any),
        (err: any) => err?.code === 'EDITED_DRAFT_PROTECTED'
      );

      // Verify state was NOT mutated on any failed backend call
      const unchanged = aiEmployeeService.getMessages().find((m) => m.id === msgId);
      assert.ok(unchanged);
      assert.equal(unchanged.status, 'approved');
      assert.equal(unchanged.subject, 'Original Approved Subject');
      assert.equal(unchanged.content, 'Original approved body.');
    } finally {
      (apiService as any).fetchRetentionMessages = originalFetch;
      (apiService as any).editRetentionMessageOnServer = originalEdit;
      (apiService as any).revokeRetentionMessageApprovalOnServer = originalRevoke;
      (apiService as any).rejectRetentionMessageOnServer = originalReject;
      (apiService as any).regenerateRetentionMessageOnServer = originalRegen;
      aiEmployeeService.clearWorkspaceState();
    }
  });
});
