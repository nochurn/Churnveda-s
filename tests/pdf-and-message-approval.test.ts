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
let unitDbDir = '';
let serverProc: ChildProcess | null = null;
const serverLogs: string[] = [];

function buildMinimalPdfBase64(text: string): string {
  const safe = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
  const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length ${stream.length} >>
stream
${stream}
endstream
endobj
xref
0 6
0000000000 65535 f 
trailer << /Size 6 /Root 1 0 R >>
startxref
0
%%EOF`;
  return Buffer.from(pdf, 'latin1').toString('base64');
}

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
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Isolated test server failed to start within ${timeoutMs}ms.\nLogs:\n${serverLogs.join('')}`);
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
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

describe('Fix #5 (Strict PDF Extraction) & Fix #7 (Server-Side Message Approval)', () => {
  let tokenOwnerA = '';
  let workspaceA = '';
  let tokenMemberA = '';
  let tokenOwnerB = '';
  let workspaceB = '';

  before(async () => {
    testPort = await getFreePort();
    baseUrl = `http://127.0.0.1:${testPort}`;
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-fix57-'));

    const tsxBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsx');
    serverProc = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(testPort),
        NODE_ENV: 'development',
        DATABASE_URL: '',
        POSTGRES_URL: '',
        DATABASE_URL_UNPOOLED: '',
        CHURNVEDA_DATA_DIR: tempDataDir,
        GEMINI_API_KEY: '',
        RESEND_API_KEY: '',
        WHATSAPP_ACCESS_TOKEN: '',
        WHATSAPP_PHONE_NUMBER_ID: '',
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

    // Workspace A owner
    const regA = await apiJson('/api/auth/signup', {
      method: 'POST',
      body: {
        email: 'owner-a@fix57.test',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        fullName: 'Owner A',
        companyName: 'Fix57 Workspace A',
        agreedToTerms: true
      }
    });
    assert.ok(regA.status === 200 || regA.status === 201, `Signup A failed (${regA.status}): ${JSON.stringify(regA.data)}`);
    tokenOwnerA = regA.data.token;
    workspaceA = regA.data.workspace?.id || regA.data.user?.workspaceId || regA.data.user?.workspace_id;

    // Workspace A non-owner member
    const regMemberA = await apiJson('/api/auth/signup', {
      method: 'POST',
      body: {
        email: 'member-a@fix57.test',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        fullName: 'Member A',
        companyName: 'Member Personal Temp',
        agreedToTerms: true
      }
    });
    assert.ok(regMemberA.status === 200 || regMemberA.status === 201, `Signup Member A failed (${regMemberA.status}): ${JSON.stringify(regMemberA.data)}`);
    tokenMemberA = regMemberA.data.token;

    const addMember = await apiJson('/api/admin/members', {
      method: 'POST',
      token: tokenOwnerA,
      body: { email: 'member-a@fix57.test', role: 'member' }
    });
    assert.ok(addMember.status === 200 || addMember.status === 201, `Add member failed (${addMember.status}): ${JSON.stringify(addMember.data)}`);

    // Workspace B owner
    const regB = await apiJson('/api/auth/signup', {
      method: 'POST',
      body: {
        email: 'owner-b@fix57.test',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        fullName: 'Owner B',
        companyName: 'Fix57 Workspace B',
        agreedToTerms: true
      }
    });
    assert.ok(regB.status === 200 || regB.status === 201, `Signup B failed (${regB.status}): ${JSON.stringify(regB.data)}`);
    tokenOwnerB = regB.data.token;
    workspaceB = regB.data.workspace?.id || regB.data.user?.workspaceId || regB.data.user?.workspace_id;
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
    if (unitDbDir && fs.existsSync(unitDbDir)) {
      fs.rmSync(unitDbDir, { recursive: true, force: true });
    }
  });

  test('Fix #5: Gemini PDF prompt contains strict anti-fabrication rules and no synthesis instructions', () => {
    const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
    const promptStart = serverSrc.indexOf('You are a strict SaaS customer data extraction parser');
    assert.ok(promptStart > 0, 'Strict PDF prompt not found in server.ts');
    const promptBlock = serverSrc.slice(promptStart, promptStart + 2500);
    assert.match(promptBlock, /STRICT ANTI-FABRICATION RULES/);
    assert.match(promptBlock, /Return null for ANY field that is missing, blank, unreadable, ambiguous/);
    assert.match(promptBlock, /NEVER synthesize, guess, estimate, infer, or default/);
    assert.doesNotMatch(promptBlock, /"mrr":\s*1500|"email":\s*"contact@|"plan":\s*"Growth"/i);
  });

  test('Fix #5 Case 1: PDF with missing email is rejected (400) with no synthetic record', async () => {
    const res = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        fileType: 'pdf',
        fileName: 'missing-email.pdf',
        rawPdfBase64: buildMinimalPdfBase64('Acme Corp MRR 2500 Plan Enterprise'),
        validateOnly: true
      }
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.success, false);
  });

  test('Fix #5 Case 2: PDF with malformed emails is rejected (400) with no synthetic record', async () => {
    const res = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        fileType: 'pdf',
        fileName: 'malformed-email.pdf',
        rawPdfBase64: buildMinimalPdfBase64('Contact: not-an-email | broken@ | @missingdomain.com'),
        validateOnly: true
      }
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.success, false);
  });

  test('Fix #5 Cases 3, 4, 5: PDF with email only keeps MRR, plan, and dates blank and fails strict validation', async () => {
    const res = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        fileType: 'pdf',
        fileName: 'partial-fields.pdf',
        rawPdfBase64: buildMinimalPdfBase64('Customer contact: buyer@partial.test'),
        validateOnly: true
      }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.validRowsCount, 0);
    assert.equal(res.data.failedRowsCount, 1);
    const inv = res.data.errors[0];
    assert.equal(inv.field, 'mrr');
    assert.match(inv.reason, /Missing required MRR/i);
    assert.equal(inv.data.email, 'buyer@partial.test');
    assert.equal(inv.data.mrr, '');
    assert.equal(inv.data.plan, '');
    assert.equal(inv.data.signup_date, '');
    assert.equal(inv.data.last_login, '');
    assert.equal(inv.data.customer_name, '');
    assert.equal(inv.data.health_score, '');
    assert.equal(inv.data.support_tickets_30d, '');
    assert.equal(inv.data.nps_score, '');

    // Also confirm missing signup_date fails when MRR is present
    const missingDateRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: 'customer_id,customer_name,email,plan,mrr,signup_date\nc_nodate,No Date Corp,nodate@fix57.test,Growth,500,',
        fileName: 'missing-date.csv',
        validateOnly: true
      }
    });
    assert.equal(missingDateRes.status, 200);
    assert.equal(missingDateRes.data.validRowsCount, 0);
    assert.equal(missingDateRes.data.errors[0].field, 'signup_date');
  });

  test('Fix #5 Case 6: Valid complete record preserves values and scores real risk with monotonic probabilities', async () => {
    const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
    const res = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,plan,mrr,signup_date,last_login,health_score,support_tickets_30d,nps_score',
          `c_complete,Complete SaaS,ops@complete.test,Enterprise,4200,2025-06-01,${yesterday},35,4,4`
        ].join('\n'),
        fileName: 'complete.csv',
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.importedCount, 1);

    const listRes = await apiJson('/api/customers', { token: tokenOwnerA });
    assert.equal(listRes.status, 200);
    const cust = (listRes.data.customers || []).find((c: any) => c.email === 'ops@complete.test');
    assert.ok(cust, 'Imported complete customer not found');
    assert.equal(cust.plan, 'Enterprise');
    assert.equal(cust.mrr, 4200);
    assert.notEqual(cust.riskCategory, 'Insufficient Data');
    assert.ok(cust.riskScore > 0);
    assert.ok(cust.churnProbability.day30 <= cust.churnProbability.day60);
    assert.ok(cust.churnProbability.day60 <= cust.churnProbability.day90);
  });

  test('Fix #5 Case 7: Ambiguous values are rejected and missing telemetry is classified Insufficient Data (not Low)', async () => {
    const ambigRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,plan,mrr,signup_date',
          'c_amb1,Ambig 1,amb1@fix57.test,Growth,~1200,2026-01-01',
          'c_amb2,Ambig 2,amb2@fix57.test,Growth,TBD,2026-01-01'
        ].join('\n'),
        fileName: 'ambiguous.csv',
        validateOnly: true
      }
    });
    assert.equal(ambigRes.status, 200);
    assert.equal(ambigRes.data.validRowsCount, 0);
    assert.equal(ambigRes.data.failedRowsCount, 2);

    const noTelemRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,plan,mrr,signup_date',
          'c_notelem,No Telemetry Ltd,notelem@fix57.test,Starter,200,2026-01-15'
        ].join('\n'),
        fileName: 'no-telemetry.csv',
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(noTelemRes.status, 200);
    assert.equal(noTelemRes.data.importedCount, 1);

    const listRes = await apiJson('/api/customers', { token: tokenOwnerA });
    const cust = (listRes.data.customers || []).find((c: any) => c.email === 'notelem@fix57.test');
    assert.ok(cust, 'Missing-telemetry customer not found');
    assert.equal(cust.riskCategory, 'Insufficient Data');
    assert.equal(cust.riskScore, 0);
    assert.deepEqual(cust.churnProbability, { day30: 0, day60: 0, day90: 0 });
  });

  test('Fix #7 Cases 1 & 2: Unapproved /api/messages/send rejected regardless of client isApproved flag', async () => {
    const forgedTrue = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        messageId: 'msg-forged-true',
        channel: 'email',
        customerId: 'c_complete',
        recipientEmail: 'ops@complete.test',
        subject: 'Check in',
        content: 'Unapproved attempt with forged flag',
        isApproved: true
      }
    });
    assert.equal(forgedTrue.status, 403);
    assert.equal(forgedTrue.data.code, 'APPROVAL_REQUIRED');

    const unapprovedFalse = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        messageId: 'msg-unapproved-false',
        channel: 'email',
        customerId: 'c_complete',
        recipientEmail: 'ops@complete.test',
        subject: 'Check in',
        content: 'Unapproved attempt',
        isApproved: false
      }
    });
    assert.equal(unapprovedFalse.status, 403);
    assert.equal(unapprovedFalse.data.code, 'APPROVAL_REQUIRED');
  });

  test('Fix #7 Case 3: Persistently approved message by owner passes enqueue & send approval gate', async () => {
    const payload = {
      channel: 'email' as const,
      customerId: 'c_complete',
      customerName: 'Complete SaaS',
      recipientEmail: 'ops@complete.test',
      subject: 'Account check-in',
      content: 'Hi team, let us review your onboarding progress.'
    };
    const approve = await apiJson('/api/messages/msg-owner-approved/approve', {
      method: 'POST',
      token: tokenOwnerA,
      body: payload
    });
    assert.equal(approve.status, 200);
    assert.equal(approve.data.approval.status, 'approved');
    assert.equal(approve.data.approval.workspaceId, workspaceA);

    const enqueue = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerA,
      body: { messages: [{ messageId: 'msg-owner-approved', ...payload }] }
    });
    assert.equal(enqueue.status, 200);
    assert.equal(enqueue.data.enqueuedCount, 1);

    // Duplicate enqueue is suppressed
    const dup = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerA,
      body: { messages: [{ messageId: 'msg-owner-approved', ...payload }] }
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.data.duplicatesBlocked, 1);

    // Direct send passes approval gate and stops honestly at provider-not-configured (400, NOT 403)
    const send = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenOwnerA,
      body: { messageId: 'msg-owner-approved', ...payload }
    });
    assert.equal(send.status, 400);
    assert.equal(send.data.status, 'FAILED');
  });

  test('Fix #7 Case 4: Approved message from Workspace A cannot be sent or enqueued by Workspace B', async () => {
    const payload = {
      messageId: 'msg-owner-approved',
      channel: 'email',
      customerId: 'c_complete',
      recipientEmail: 'ops@complete.test',
      subject: 'Account check-in',
      content: 'Hi team, let us review your onboarding progress.'
    };
    const crossSend = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenOwnerB,
      body: payload
    });
    assert.equal(crossSend.status, 403);
    assert.equal(crossSend.data.code, 'APPROVAL_REQUIRED');

    const crossEnqueue = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerB,
      body: { messages: [payload] }
    });
    assert.equal(crossEnqueue.status, 403);
    assert.equal(crossEnqueue.data.code, 'APPROVAL_REQUIRED');
  });

  test('Fix #7 Case 5: Non-owner member is forbidden (403) from approving a message', async () => {
    const memberApprove = await apiJson('/api/messages/msg-member-denied/approve', {
      method: 'POST',
      token: tokenMemberA,
      headers: { 'x-workspace-id': workspaceA },
      body: {
        channel: 'email',
        customerId: 'c_complete',
        recipientEmail: 'ops@complete.test',
        subject: 'Unauthorized',
        content: 'Member attempting to approve'
      }
    });
    assert.equal(memberApprove.status, 403);
  });

  test('Fix #7 Case 6: Revoked approval is rejected (403 APPROVAL_REVOKED) on send and enqueue', async () => {
    const payload = {
      channel: 'email',
      customerId: 'c_complete',
      recipientEmail: 'ops@complete.test',
      subject: 'Revoke test',
      content: 'Draft to be revoked before send.'
    };
    const approve = await apiJson('/api/messages/msg-revoke-test/approve', {
      method: 'POST',
      token: tokenOwnerA,
      body: payload
    });
    assert.equal(approve.status, 200);

    const revoke = await apiJson('/api/messages/msg-revoke-test/revoke-approval', {
      method: 'POST',
      token: tokenOwnerA,
      body: {}
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.data.approval.status, 'revoked');

    const sendAfterRevoke = await apiJson('/api/messages/send', {
      method: 'POST',
      token: tokenOwnerA,
      body: { messageId: 'msg-revoke-test', ...payload }
    });
    assert.equal(sendAfterRevoke.status, 403);
    assert.equal(sendAfterRevoke.data.code, 'APPROVAL_REVOKED');

    const enqueueAfterRevoke = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerA,
      body: { messages: [{ messageId: 'msg-revoke-test', ...payload }] }
    });
    assert.equal(enqueueAfterRevoke.status, 403);
    assert.equal(enqueueAfterRevoke.data.code, 'APPROVAL_REVOKED');
  });

  test('Fix #7 Case 8: Enqueue independently rejects forged isApproved and tampered content/recipient', async () => {
    const forgedEnqueue = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        messages: [
          {
            messageId: 'msg-enqueue-forged',
            channel: 'email',
            customerId: 'c_complete',
            recipientEmail: 'ops@complete.test',
            content: 'Never approved on server',
            isApproved: true
          }
        ]
      }
    });
    assert.equal(forgedEnqueue.status, 403);
    assert.equal(forgedEnqueue.data.code, 'APPROVAL_REQUIRED');

    const tamperedEnqueue = await apiJson('/api/queue/enqueue', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        messages: [
          {
            messageId: 'msg-owner-approved',
            channel: 'email',
            customerId: 'c_complete',
            recipientEmail: 'attacker@evil.test',
            subject: 'Account check-in',
            content: 'Hi team, let us review your onboarding progress.'
          }
        ]
      }
    });
    assert.equal(tamperedEnqueue.status, 403);
    assert.equal(tamperedEnqueue.data.code, 'APPROVAL_MISMATCH');
  });

  test('Fix #7 Case 7 (DB-level): Duplicate send is rejected (409 MESSAGE_ALREADY_SENT) and expired approval is rejected (403 APPROVAL_EXPIRED)', async () => {
    if (!unitDbDir) unitDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-appr-unit-'));
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';
    process.env.DATABASE_URL_UNPOOLED = '';
    process.env.CHURNVEDA_DATA_DIR = unitDbDir;
    const { db, initDatabase } = await import('../server/db.ts');
    await initDatabase();

    const appr = await db.messageApprovals.approve({
      workspaceId: 'ws-unit-a',
      messageId: 'msg-unit-sent',
      channel: 'email',
      recipient: 'user@unit.test',
      subject: 'Hello',
      content: 'Approved content',
      approvedByUserId: 'usr-1',
      approvedByEmail: 'owner@unit.test'
    });
    assert.equal(appr.ok, true);

    // Mark sent once
    await db.messageApprovals.markSent('ws-unit-a', 'msg-unit-sent', 'prov_123');

    // Second dispatch attempt MUST fail with 409 MESSAGE_ALREADY_SENT
    const dupCheck = await db.messageApprovals.verifyForDispatch({
      workspaceId: 'ws-unit-a',
      messageId: 'msg-unit-sent',
      channel: 'email',
      recipient: 'user@unit.test',
      subject: 'Hello',
      content: 'Approved content'
    });
    assert.equal(dupCheck.allowed, false);
    if (!dupCheck.allowed) {
      const denied = dupCheck as { allowed: false; statusCode: number; code: string; error: string };
      assert.equal(denied.statusCode, 409);
      assert.equal(denied.code, 'MESSAGE_ALREADY_SENT');
    }

    // Expired approval MUST fail with 403 APPROVAL_EXPIRED
    const expired = await db.messageApprovals.approve({
      workspaceId: 'ws-unit-a',
      messageId: 'msg-unit-expired',
      channel: 'email',
      recipient: 'user@unit.test',
      subject: 'Stale',
      content: 'Expired content',
      approvedByUserId: 'usr-1',
      approvedByEmail: 'owner@unit.test'
    });
    assert.equal(expired.ok, true);
    if (expired.ok) {
      const { DatabaseSync } = await import('node:sqlite');
      const rawDb = new DatabaseSync(path.join(unitDbDir, 'nochurn.db'));
      const row = rawDb.prepare('SELECT notes FROM retention_actions WHERE id = ?').get(expired.approval.id) as { notes: string };
      const parsed = JSON.parse(row.notes);
      parsed.expires_at = new Date(Date.now() - 60_000).toISOString();
      rawDb.prepare('UPDATE retention_actions SET notes = ? WHERE id = ?').run(JSON.stringify(parsed), expired.approval.id);
      rawDb.close();
    }
    const expCheck = await db.messageApprovals.verifyForDispatch({
      workspaceId: 'ws-unit-a',
      messageId: 'msg-unit-expired',
      channel: 'email',
      recipient: 'user@unit.test',
      subject: 'Stale',
      content: 'Expired content'
    });
    assert.equal(expCheck.allowed, false);
    if (!expCheck.allowed) {
      const denied = expCheck as { allowed: false; statusCode: number; code: string; error: string };
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.code, 'APPROVAL_EXPIRED');
    }
  });

  test('Data Integrity (Plan Cases 1-6): Missing or invalid plans never default to Growth across PDF, CSV, manual, views, and exports', async () => {
    // 1. PDF import with no plan (raw PDF base64 validateOnly + structured PDF record with high MRR & null plan)
    const pdfNoPlanB64 = buildMinimalPdfBase64('Billing Statement Acme Ops billing@pdfnoplan.test MRR $950');
    const pdfRawRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawPdfBase64: pdfNoPlanB64,
        fileType: 'pdf',
        fileName: 'statement-no-plan.pdf',
        validateOnly: true
      }
    });
    assert.equal(pdfRawRes.status, 200);
    for (const row of pdfRawRes.data.previewRows || []) {
      assert.notEqual(row.plan, 'Growth');
    }

    const pdfRecordRes = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        fileName: 'extracted-no-plan.pdf',
        customers: [
          {
            customer_id: 'c_pdf_noplan',
            customer_name: 'PDF Missing Plan Corp',
            email: 'pdfnoplan@plancheck.test',
            plan: null,
            mrr: 1200,
            signup_date: '2026-01-12'
          }
        ]
      }
    });
    assert.equal(pdfRecordRes.status, 200);
    assert.equal(pdfRecordRes.data.importedCount, 1);

    // 2. CSV with NO plan column
    const csvNoCol = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,mrr,signup_date',
          'c_csv_nocol,No Plan Col Inc,nocol@plancheck.test,750,2026-01-15'
        ].join('\n'),
        fileName: 'no-plan-col.csv',
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(csvNoCol.status, 200);
    assert.equal(csvNoCol.data.importedCount, 1);

    // 3. CSV with EMPTY plan cell & 4. INVALID plan value & 5. VALID Starter/Growth/Enterprise
    const csvMixed = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,plan,mrr,signup_date',
          'c_csv_empty,Empty Plan LLC,emptyplan@plancheck.test,,600,2026-01-16',
          'c_csv_invalid,Invalid Plan Co,badplan@plancheck.test,PlatinumVIP,800,2026-01-17',
          'c_valid_starter,Valid Starter,starter@plancheck.test,Starter,49,2026-01-18',
          'c_valid_growth,Valid Growth,growth@plancheck.test,Growth,149,2026-01-18',
          'c_valid_ent,Valid Enterprise,ent@plancheck.test,Enterprise,999,2026-01-18'
        ].join('\n'),
        fileName: 'mixed-plans.csv',
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(csvMixed.status, 200);
    assert.equal(csvMixed.data.importedCount, 5);

    // Manual entry with omitted plan and invalid plan must also resolve to Unassigned (not Growth/Starter)
    const manualMissing = await apiJson('/api/customers/manual', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        id: 'c_manual_noplan',
        name: 'Manual No Plan',
        email: 'manualnoplan@plancheck.test',
        mrr: 500
      }
    });
    assert.equal(manualMissing.status, 200);
    assert.equal(manualMissing.data.customer.plan, 'Unassigned');

    // 6. Existing customer with previously assigned Enterprise plan is preserved when re-imported without plan column
    const overwriteWithoutPlan = await apiJson('/api/customers/import', {
      method: 'POST',
      token: tokenOwnerA,
      body: {
        rawCsv: [
          'customer_id,customer_name,email,mrr,signup_date',
          'c_valid_ent,Valid Enterprise,ent@plancheck.test,1050,2026-01-18'
        ].join('\n'),
        fileName: 'overwrite-no-plan.csv',
        deduplicationMode: 'overwrite'
      }
    });
    assert.equal(overwriteWithoutPlan.status, 200);

    // Verify GET /api/customers, plan=Unassigned filter, and JSON/CSV exports
    const listRes = await apiJson('/api/customers?limit=100', { token: tokenOwnerA });
    assert.equal(listRes.status, 200);
    const byId = new Map<string, any>((listRes.data.customers || []).map((c: any) => [c.id, c]));

    assert.equal(byId.get('c_pdf_noplan')?.plan, 'Unassigned');
    assert.equal(byId.get('c_csv_nocol')?.plan, 'Unassigned');
    assert.equal(byId.get('c_csv_empty')?.plan, 'Unassigned');
    assert.equal(byId.get('c_csv_invalid')?.plan, 'Unassigned');
    assert.equal(byId.get('c_manual_noplan')?.plan, 'Unassigned');
    assert.equal(byId.get('c_valid_starter')?.plan, 'Starter');
    assert.equal(byId.get('c_valid_growth')?.plan, 'Growth');
    assert.equal(byId.get('c_valid_ent')?.plan, 'Enterprise');

    const unassignedFilterRes = await apiJson('/api/customers?plan=Unassigned', { token: tokenOwnerA });
    assert.equal(unassignedFilterRes.status, 200);
    assert.ok((unassignedFilterRes.data.customers || []).some((c: any) => c.id === 'c_pdf_noplan'));
    assert.ok((unassignedFilterRes.data.customers || []).every((c: any) => c.plan === 'Unassigned'));

    const exportJsonRes = await apiJson('/api/export?format=json', { token: tokenOwnerA });
    assert.equal(exportJsonRes.status, 200);
    const exportedNoCol = (exportJsonRes.data || []).find((c: any) => c.id === 'c_csv_nocol');
    assert.equal(exportedNoCol?.plan, 'Unassigned');

    const csvExportRes = await fetch(`${baseUrl}/api/export?format=csv`, {
      headers: { Authorization: `Bearer ${tokenOwnerA}` }
    });
    assert.equal(csvExportRes.status, 200);
    const csvText = await csvExportRes.text();
    assert.ok(csvText.includes('"c_csv_nocol","No Plan Col Inc","nocol@plancheck.test","Unassigned",'));
    assert.ok(!csvText.includes('"c_csv_nocol","No Plan Col Inc","nocol@plancheck.test","Growth",'));

    // Verify customerSelectors getPlanDistribution buckets missing/unassigned plans cleanly
    const { getPlanDistribution } = await import('../src/utils/customerSelectors.ts');
    const dist = getPlanDistribution(listRes.data.customers || []);
    assert.ok(dist.some((d) => d.plan === 'Unassigned' && d.count >= 5));
  });

  test('Approval Concurrency (HTTP): Simultaneous enqueue creates exactly 1 queue job and blocks duplicates; revoked queued job fails on process', async () => {
    const msgId = 'msg-concurrent-enqueue-1';
    const payload = {
      channel: 'email' as const,
      customerId: 'c_valid_ent',
      customerName: 'Valid Enterprise',
      recipientEmail: 'ent@plancheck.test',
      subject: 'Concurrent enqueue test',
      content: 'Testing simultaneous enqueue deduplication.'
    };
    const approve = await apiJson(`/api/messages/${msgId}/approve`, {
      method: 'POST',
      token: tokenOwnerA,
      body: payload
    });
    assert.equal(approve.status, 200);

    // Fire 3 concurrent enqueue requests simultaneously
    const responses = await Promise.all([
      apiJson('/api/queue/enqueue', { method: 'POST', token: tokenOwnerA, body: { messages: [{ messageId: msgId, ...payload }] } }),
      apiJson('/api/queue/enqueue', { method: 'POST', token: tokenOwnerA, body: { messages: [{ messageId: msgId, ...payload }] } }),
      apiJson('/api/queue/enqueue', { method: 'POST', token: tokenOwnerA, body: { messages: [{ messageId: msgId, ...payload }] } })
    ]);
    for (const r of responses) {
      assert.equal(r.status, 200);
    }
    const totalCreated = responses.reduce((sum, r) => sum + Number(r.data?.enqueuedCount || 0), 0);
    const totalBlocked = responses.reduce((sum, r) => sum + Number(r.data?.duplicatesBlocked || 0), 0);
    assert.equal(totalCreated, 1, 'Exactly one concurrent enqueue must create a job');
    assert.equal(totalBlocked, 2, 'Two concurrent duplicate enqueues must be blocked');

    const itemsRes = await apiJson('/api/queue/items', { token: tokenOwnerA });
    assert.equal(itemsRes.status, 200);
    const matching = (itemsRes.data.items || []).filter((i: any) => i.messageId === msgId);
    assert.equal(matching.length, 1, 'Queue must contain strictly 1 job for messageId');

    // Revoke after enqueueing, then trigger queue processor: must transition to FAILED and never dispatch
    const revoke = await apiJson(`/api/messages/${msgId}/revoke-approval`, {
      method: 'POST',
      token: tokenOwnerA,
      body: {}
    });
    assert.equal(revoke.status, 200);

    const proc = await apiJson('/api/queue/process', {
      method: 'POST',
      token: tokenOwnerA,
      body: {}
    });
    assert.equal(proc.status, 200);

    const itemsAfterProc = await apiJson('/api/queue/items', { token: tokenOwnerA });
    const afterItem = (itemsAfterProc.data.items || []).find((i: any) => i.messageId === msgId);
    assert.equal(afterItem?.status, 'FAILED');
    assert.match(String(afterItem?.error || ''), /revoked/i);
  });

  test('Approval Concurrency (HTTP + Atomic DB Claim): Simultaneous send requests cannot double-claim; release/markSent transitions are strictly token-guarded', async () => {
    const msgId = 'msg-concurrent-send-http';
    const payload = {
      channel: 'email' as const,
      customerId: 'c_valid_ent',
      customerName: 'Valid Enterprise',
      recipientEmail: 'ent@plancheck.test',
      subject: 'Concurrent send test',
      content: 'Testing simultaneous send mutual exclusion.'
    };
    const approve = await apiJson(`/api/messages/${msgId}/approve`, {
      method: 'POST',
      token: tokenOwnerA,
      body: payload
    });
    assert.equal(approve.status, 200);

    // Concurrent HTTP /api/messages/send calls while email provider is unconfigured:
    // At least one enters claim (returns 400 unconfigured) and overlapping concurrent request gets 409 MESSAGE_SEND_IN_PROGRESS
    const sendPair = await Promise.all([
      apiJson('/api/messages/send', { method: 'POST', token: tokenOwnerA, body: { messageId: msgId, ...payload } }),
      apiJson('/api/messages/send', { method: 'POST', token: tokenOwnerA, body: { messageId: msgId, ...payload } }),
      apiJson('/api/messages/send', { method: 'POST', token: tokenOwnerA, body: { messageId: msgId, ...payload } })
    ]);
    const statuses: number[] = sendPair.map((r) => r.status);
    assert.ok(!statuses.includes(200), 'No concurrent send request may fake 200');
    assert.ok(statuses.every((s) => s === 400 || s === 409), `Unexpected send statuses: ${statuses.join(', ')}`);

    // Also test expired queued item fails inside processOutboundQueue() instead of sending
    if (!unitDbDir) unitDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'churnveda-appr-unit-'));
    process.env.DATABASE_URL = '';
    process.env.POSTGRES_URL = '';
    process.env.DATABASE_URL_UNPOOLED = '';
    process.env.CHURNVEDA_DATA_DIR = unitDbDir;
    const { db: qDb, initDatabase: initQDb } = await import('../server/db.ts');
    const { enqueueApprovedMessage, processOutboundQueue, getQueueItem } = await import('../server/outboundQueue.ts');
    await initQDb();

    const apprExp = await qDb.messageApprovals.approve({
      workspaceId: 'ws-qexp',
      messageId: 'msg-qexp-1',
      channel: 'email',
      recipient: 'qexp@test.dev',
      subject: 'Expire check',
      content: 'Should not send once expired',
      approvedByUserId: 'usr-1',
      approvedByEmail: 'owner@qexp.dev'
    });
    assert.equal(apprExp.ok, true);

    enqueueApprovedMessage({
      messageId: 'msg-qexp-1',
      workspaceId: 'ws-qexp',
      channel: 'email',
      customerId: 'cust-1',
      customerName: 'QExp Co',
      recipientEmail: 'qexp@test.dev',
      subject: 'Expire check',
      content: 'Should not send once expired',
      isApproved: true
    });

    if (apprExp.ok) {
      const { DatabaseSync } = await import('node:sqlite');
      const rawDb = new DatabaseSync(path.join(unitDbDir, 'nochurn.db'));
      const row = rawDb.prepare('SELECT notes FROM retention_actions WHERE id = ?').get(apprExp.approval.id) as { notes: string };
      const parsed = JSON.parse(row.notes);
      parsed.expires_at = new Date(Date.now() - 60_000).toISOString();
      rawDb.prepare('UPDATE retention_actions SET notes = ? WHERE id = ?').run(JSON.stringify(parsed), apprExp.approval.id);
      rawDb.close();
    }

    const procRes = await processOutboundQueue();
    assert.equal(procRes.succeeded, 0);
    const qItem = getQueueItem('msg-qexp-1', 'ws-qexp');
    assert.equal(qItem?.status, 'FAILED');
    assert.match(String(qItem?.error || ''), /expired/i);

    // Direct atomic DB concurrency test (5 concurrent claimForDispatch calls on same approved record)
    await qDb.messageApprovals.approve({
      workspaceId: 'ws-race',
      messageId: 'msg-race-1',
      channel: 'email',
      recipient: 'race@test.dev',
      subject: 'Race Check',
      content: 'Only one winner allowed',
      approvedByUserId: 'usr-1',
      approvedByEmail: 'owner@race.dev'
    });

    const claims = await Promise.all(
      Array.from({ length: 5 }, () =>
        qDb.messageApprovals.claimForDispatch({
          workspaceId: 'ws-race',
          messageId: 'msg-race-1',
          channel: 'email',
          recipient: 'race@test.dev',
          subject: 'Race Check',
          content: 'Only one winner allowed'
        })
      )
    );
    const winners = claims.filter((c) => c.allowed);
    const losers = claims.filter((c) => !c.allowed);
    assert.equal(winners.length, 1, 'Strictly one concurrent claimForDispatch may succeed');
    assert.equal(losers.length, 4);
    for (const l of losers) {
      if (!l.allowed) {
        const denied = l as { allowed: false; statusCode: number; code: string; error: string };
        assert.equal(denied.statusCode, 409);
        assert.equal(denied.code, 'MESSAGE_SEND_IN_PROGRESS');
      }
    }

    const winningToken = winners[0].allowed ? winners[0].claimToken : '';
    // Wrong claimToken cannot release or markSent
    await qDb.messageApprovals.releaseClaim('ws-race', 'msg-race-1', 'wrong-token');
    const stillSending = await qDb.messageApprovals.get('ws-race', 'msg-race-1');
    assert.equal(stillSending?.status, 'sending');

    const wrongMark = await qDb.messageApprovals.markSent('ws-race', 'msg-race-1', 'prov_bad', 'wrong-token');
    assert.equal(wrongMark, false);

    // Revoke is blocked while sending (409 MESSAGE_SEND_IN_PROGRESS)
    const revokeWhileSending = await qDb.messageApprovals.revoke({
      workspaceId: 'ws-race',
      messageId: 'msg-race-1',
      revokedByUserId: 'usr-1',
      revokedByEmail: 'owner@race.dev'
    });
    assert.equal(revokeWhileSending.ok, false);

    // Winning token marks sent -> subsequent claimForDispatch fails with 409 MESSAGE_ALREADY_SENT
    const okMark = await qDb.messageApprovals.markSent('ws-race', 'msg-race-1', 'prov_ok_1', winningToken);
    assert.equal(okMark, true);

    const postSentClaim = await qDb.messageApprovals.claimForDispatch({
      workspaceId: 'ws-race',
      messageId: 'msg-race-1',
      channel: 'email',
      recipient: 'race@test.dev',
      subject: 'Race Check',
      content: 'Only one winner allowed'
    });
    assert.equal(postSentClaim.allowed, false);
    if (!postSentClaim.allowed) {
      const denied = postSentClaim as { allowed: false; statusCode: number; code: string; error: string };
      assert.equal(denied.statusCode, 409);
      assert.equal(denied.code, 'MESSAGE_ALREADY_SENT');
    }
  });
});
