/**
 * Churnveda Stage 1 — Staging PostgreSQL Compatibility & Concurrency Verification
 *
 * Refuses to run unless STAGING_DATABASE_URL (or DATABASE_URL with --confirm-staging)
 * is provided. Uses isolated synthetic workspaces (ws_staging_pg_*) and cleans them up
 * in finally{} so no test data remains.
 *
 * Checks:
 *  1. Schema DDL migrations (runPostgresMigrations) & Row-Level Security (RLS) on all 24 tables
 *  2. Customer CRUD with 'Unassigned' plan (zero DDL issues)
 *  3. Message approval lifecycle in PostgreSQL `retention_actions`:
 *     - approve(), verifyForDispatch(), 5-way concurrent claimForDispatch() (`SELECT ... FOR UPDATE`)
 *     - token-guarded releaseClaim() & markSent()
 *     - expired approval -> 403 APPROVAL_EXPIRED
 *     - revoked approval -> 403 APPROVAL_REVOKED
 *     - post-sent duplicate claim -> 409 MESSAGE_ALREADY_SENT
 *  4. Persistent `outbound_messages_log` idempotency PK & daily per-customer duplicate block
 *  5. Cross-workspace isolation (wsA vs wsB)
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Pool } from 'pg';

async function main() {
  const confirmStagingFlag = process.argv.includes('--confirm-staging');
  const rawUrl = (
    process.env.STAGING_DATABASE_URL ||
    (confirmStagingFlag ? process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL : '') ||
    ''
  ).trim();

  if (!rawUrl || (!rawUrl.startsWith('postgresql://') && !rawUrl.startsWith('postgres://'))) {
    console.error(
      'ERROR: Provide STAGING_DATABASE_URL=postgresql://... (or pass --confirm-staging with DATABASE_URL) to run staging PostgreSQL verification.'
    );
    process.exit(1);
  }

  // Enforce staging runtime safeguards before importing server/db.ts
  process.env.CHURNVEDA_ENV = 'staging';
  process.env.DISABLE_SQLITE_AUTO_MIGRATION = 'true';
  if (rawUrl.includes('localhost') || rawUrl.includes('127.0.0.1')) {
    process.env.STAGING_ALLOW_LOCAL_DB = process.env.STAGING_ALLOW_LOCAL_DB || 'true';
  }

  const { assertStagingDatabaseSafe } = await import('../server/stagingGuard.ts');
  assertStagingDatabaseSafe(rawUrl, process.env, { checkDotEnv: !process.env.STAGING_DATABASE_URL });

  // Ensure server/db.ts connects only to the validated staging DB URL
  process.env.DATABASE_URL = rawUrl;
  process.env.POSTGRES_URL = rawUrl;
  process.env.DATABASE_URL_UNPOOLED = rawUrl;

  const { db, initDatabase, runPostgresMigrations, getDatabaseStatusInfo } = await import('../server/db.ts');
  const initRes = await initDatabase();
  const status = getDatabaseStatusInfo();
  assert.equal(initRes.isPostgres, true, 'Expected PostgreSQL backend to be active');
  assert.equal(status.engine, 'postgresql');

  const pool = new Pool({
    connectionString: rawUrl,
    ssl: rawUrl.includes('localhost') || rawUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false }
  });

  const runId = crypto.randomBytes(4).toString('hex');
  const wsA = `ws_staging_pg_a_${runId}`;
  const wsB = `ws_staging_pg_b_${runId}`;
  const usrA = `usr_staging_a_${runId}`;
  const usrB = `usr_staging_b_${runId}`;
  const nowIso = new Date().toISOString();

  try {
    // 1. Verify DDL idempotency & RLS on all 24 tables
    await runPostgresMigrations(pool);
    const rlsRes = await pool.query(
      `SELECT c.relname, c.relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND c.relname = ANY(ARRAY[
           'workspaces','users','sessions','password_reset_tokens','workspace_members',
           'pending_signups','billing_plans','customers','csv_imports','retention_actions',
           'trial_verifications','subscriptions','razorpay_orders','webhook_events',
           'subscription_payments','audit_logs','unsubscribed_contacts','scheduler_settings',
           'owner_briefs','outbound_messages_log','workspace_integration_connections',
           'analytics_customer_metrics','analytics_feature_usage','analytics_site_insights'
         ])`
    );
    assert.equal(rlsRes.rows.length, 24, 'Expected all 24 tables to exist in PostgreSQL public schema');
    for (const row of rlsRes.rows) {
      assert.equal(row.relrowsecurity, true, `Expected RLS enabled on table ${row.relname}`);
    }

    // Seed temporary staging test workspaces
    await pool.query(
      'INSERT INTO workspaces (id, name, owner_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $4), ($5, $6, $7, $4, $4)',
      [wsA, 'Staging PG A', usrA, nowIso, wsB, 'Staging PG B', usrB]
    );

    // 2. Verify 'Unassigned' customer plan persists cleanly in PostgreSQL customers table
    const custId = `cust_unassigned_${runId}`;
    await db.customers.upsert(wsA, {
      id: custId,
      workspaceId: wsA,
      name: 'Staging Unassigned Co',
      email: `unassigned-${runId}@staging.test`,
      companyDomain: 'staging.test',
      plan: 'Unassigned',
      mrr: 450,
      ltv: 4500,
      lastLoginDays: 1,
      openTicketsCount: 0,
      paymentStatus: 'Current',
      usageTrendPercentage: 0,
      emailOpenRate: 60,
      riskScore: 15,
      riskCategory: 'Low',
      recommendedAction: 'Monitor',
      status: 'active',
      topFactors: [],
      churnProbability: { day30: 5, day60: 10, day90: 15 }
    } as any);

    const custRowsA = await db.customers.listByWorkspace(wsA);
    assert.equal(custRowsA.length, 1);
    assert.equal(custRowsA[0].plan, 'Unassigned');
    const custRowsB = await db.customers.listByWorkspace(wsB);
    assert.equal(custRowsB.length, 0, 'Cross-workspace customer isolation failed');

    // 3. Message approval lifecycle + 5-way concurrent claimForDispatch() (`SELECT ... FOR UPDATE`)
    const msgRace = `msg_pg_race_${runId}`;
    const approveRes = await db.messageApprovals.approve({
      workspaceId: wsA,
      messageId: msgRace,
      customerId: custId,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Staging PG Concurrency Check',
      content: 'Hello from staging Postgres concurrency test.',
      approvedByUserId: usrA,
      approvedByEmail: 'owner-a@staging.test'
    });
    assert.equal(approveRes.ok, true);

    // Cross-workspace lookup & claim must be denied
    const crossGet = await db.messageApprovals.get(wsB, msgRace);
    assert.equal(crossGet, null);
    const crossClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: wsB,
      messageId: msgRace,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Staging PG Concurrency Check',
      content: 'Hello from staging Postgres concurrency test.'
    });
    assert.equal(crossClaim.allowed, false);
    if (!crossClaim.allowed) assert.equal(crossClaim.code, 'APPROVAL_REQUIRED');

    // 5 concurrent claimForDispatch calls on wsA -> strictly 1 winner
    const claims = await Promise.all(
      Array.from({ length: 5 }, () =>
        db.messageApprovals.claimForDispatch({
          workspaceId: wsA,
          messageId: msgRace,
          channel: 'email',
          recipient: `unassigned-${runId}@staging.test`,
          subject: 'Staging PG Concurrency Check',
          content: 'Hello from staging Postgres concurrency test.'
        })
      )
    );
    const winners = claims.filter((c) => c.allowed);
    const losers = claims.filter((c) => !c.allowed);
    assert.equal(winners.length, 1, 'Expected strictly 1 winner in PostgreSQL FOR UPDATE race');
    assert.equal(losers.length, 4);

    const claimToken = winners[0].allowed ? winners[0].claimToken : '';
    await db.messageApprovals.releaseClaim(wsA, msgRace, 'wrong-token');
    assert.equal((await db.messageApprovals.get(wsA, msgRace))?.status, 'sending');
    assert.equal(await db.messageApprovals.markSent(wsA, msgRace, 'bad_prov', 'wrong-token'), false);

    // Release with valid token, re-claim, and markSent with valid token
    await db.messageApprovals.releaseClaim(wsA, msgRace, claimToken);
    assert.equal((await db.messageApprovals.get(wsA, msgRace))?.status, 'approved');

    const claim2 = await db.messageApprovals.claimForDispatch({
      workspaceId: wsA,
      messageId: msgRace,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Staging PG Concurrency Check',
      content: 'Hello from staging Postgres concurrency test.'
    });
    assert.equal(claim2.allowed, true);
    const token2 = claim2.allowed ? claim2.claimToken : '';
    assert.equal(await db.messageApprovals.markSent(wsA, msgRace, `pg_prov_${runId}`, token2), true);

    const postSentClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: wsA,
      messageId: msgRace,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Staging PG Concurrency Check',
      content: 'Hello from staging Postgres concurrency test.'
    });
    assert.equal(postSentClaim.allowed, false);
    if (!postSentClaim.allowed) assert.equal(postSentClaim.code, 'MESSAGE_ALREADY_SENT');

    // Revocation check
    const msgRev = `msg_pg_rev_${runId}`;
    await db.messageApprovals.approve({
      workspaceId: wsA,
      messageId: msgRev,
      customerId: custId,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Revoke PG',
      content: 'To revoke',
      approvedByUserId: usrA,
      approvedByEmail: 'owner-a@staging.test'
    });
    const revRes = await db.messageApprovals.revoke({
      workspaceId: wsA,
      messageId: msgRev,
      revokedByUserId: usrA,
      revokedByEmail: 'owner-a@staging.test'
    });
    assert.equal(revRes.ok, true);
    const revClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: wsA,
      messageId: msgRev,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Revoke PG',
      content: 'To revoke'
    });
    assert.equal(revClaim.allowed, false);
    if (!revClaim.allowed) assert.equal(revClaim.code, 'APPROVAL_REVOKED');

    // Expiration check (backdate expires_at in notes JSON)
    const msgExp = `msg_pg_exp_${runId}`;
    const expAppr = await db.messageApprovals.approve({
      workspaceId: wsA,
      messageId: msgExp,
      customerId: custId,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Expire PG',
      content: 'To expire',
      approvedByUserId: usrA,
      approvedByEmail: 'owner-a@staging.test'
    });
    assert.equal(expAppr.ok, true);
    if (expAppr.ok) {
      const notes = { ...expAppr.approval, expires_at: new Date(Date.now() - 60_000).toISOString() };
      await pool.query('UPDATE retention_actions SET notes = $1 WHERE id = $2', [JSON.stringify(notes), expAppr.approval.id]);
    }
    const expClaim = await db.messageApprovals.claimForDispatch({
      workspaceId: wsA,
      messageId: msgExp,
      channel: 'email',
      recipient: `unassigned-${runId}@staging.test`,
      subject: 'Expire PG',
      content: 'To expire'
    });
    assert.equal(expClaim.allowed, false);
    if (!expClaim.allowed) assert.equal(expClaim.code, 'APPROVAL_EXPIRED');

    // 4. Persistent outbound_messages_log idempotency + daily duplicate prevention
    const idemKey = `idem_${runId}`;
    await db.outboundLog.recordSent({
      idempotency_key: idemKey,
      workspace_id: wsA,
      message_id: msgRace,
      channel: 'email',
      customer_id: custId,
      recipient: `unassigned-${runId}@staging.test`,
      provider_message_id: `pg_prov_${runId}`,
      status: 'SENT',
      sent_at: nowIso,
      created_at: nowIso
    });
    const storedLog = await db.outboundLog.getByIdempotencyKey(idemKey);
    assert.ok(storedLog);
    assert.equal(
      await db.outboundLog.hasCustomerSentToday(wsA, custId, 'email', nowIso.slice(0, 10)),
      true
    );
    assert.equal(
      await db.outboundLog.hasCustomerSentToday(wsB, custId, 'email', nowIso.slice(0, 10)),
      false
    );

    console.log('PASS: Staging PostgreSQL migrations, RLS, Unassigned plan, atomic claimForDispatch, expiration, revocation, duplicate log, and workspace isolation verified.');
  } finally {
    await pool.query('DELETE FROM workspaces WHERE id IN ($1, $2)', [wsA, wsB]).catch(() => {});
    await pool.query('DELETE FROM outbound_messages_log WHERE workspace_id IN ($1, $2)', [wsA, wsB]).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
