/**
 * Churnveda Stage 1 — Firestore Emulator Security Rules Test Suite
 *
 * Tests `firestore.staging.rules` (including the new 'Unassigned' customer plan)
 * against a live Firebase Firestore Emulator via `@firebase/rules-unit-testing`.
 *
 * Prerequisites (on Java 11+ staging/CI runner):
 *   npm install --no-save @firebase/rules-unit-testing
 *   firebase emulators:exec --config firebase.staging.json "node --test tests/staging-firestore-emulator.rules.mjs"
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

let initializeTestEnvironment;
let assertFails;
let assertSucceeds;
let doc;
let getDoc;
let setDoc;
let updateDoc;
let collection;
let getDocs;
let query;
let where;
let serverTimestamp;

const RULES_FILE = path.resolve(process.cwd(), process.env.FIRESTORE_RULES_FILE || 'firestore.staging.rules');
const PROJECT_ID = 'gen-lang-client-0513246541';

let testEnv;

function validUserDoc(uid, email, workspaceId, overrides = {}) {
  return {
    id: uid,
    email,
    fullName: 'Test User',
    companyName: 'Test Co',
    role: 'Viewer',
    workspaceId,
    selectedPlan: 'starter',
    billingCycle: 'monthly',
    billingStatus: 'trialing',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

function validWorkspaceDoc(workspaceId, ownerId, overrides = {}) {
  return {
    id: workspaceId,
    name: 'Workspace Name',
    ownerId,
    plan: 'starter',
    billingStatus: 'trialing',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

function validCustomerDoc(customerId, workspaceId, ownerId, overrides = {}) {
  return {
    id: customerId,
    workspaceId,
    ownerId,
    name: 'Acme Synthetic',
    email: 'buyer@acme.test',
    companyDomain: 'acme.test',
    plan: 'Growth',
    mrr: 500,
    ltv: 6000,
    lastLoginDays: 3,
    openTicketsCount: 1,
    paymentStatus: 'Current',
    usageTrendPercentage: 0,
    emailOpenRate: 65,
    riskScore: 22,
    riskCategory: 'Low',
    recommendedAction: 'Monitor',
    status: 'active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides
  };
}

before(async () => {
  try {
    ({ initializeTestEnvironment, assertFails, assertSucceeds } = await import('@firebase/rules-unit-testing'));
    ({
      doc,
      getDoc,
      setDoc,
      updateDoc,
      collection,
      getDocs,
      query,
      where,
      serverTimestamp
    } = await import('firebase/firestore'));
  } catch (err) {
    throw new Error(
      `Missing @firebase/rules-unit-testing or firebase SDK. Install dev runner dependency first: ${err?.message || err}`
    );
  }

  const hostPort = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8088').split(':');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host: hostPort[0],
      port: Number(hostPort[1] || 8088),
      rules: fs.readFileSync(RULES_FILE, 'utf8')
    }
  });
});

beforeEach(async () => {
  if (testEnv) await testEnv.clearFirestore();
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

test('1. Unauthenticated and unverified-email users are denied customer and workspace access', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'workspaces/ws_a'), validWorkspaceDoc('ws_a', 'uid_a'));
    await setDoc(doc(db, 'workspaces/ws_a/customers/cust_1'), validCustomerDoc('cust_1', 'ws_a', 'uid_a'));
  });

  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(unauthDb, 'workspaces/ws_a')));
  await assertFails(getDoc(doc(unauthDb, 'workspaces/ws_a/customers/cust_1')));

  const unverifiedDb = testEnv
    .authenticatedContext('uid_a', { email: 'ownera@test.dev', email_verified: false })
    .firestore();
  await assertFails(getDoc(doc(unverifiedDb, 'workspaces/ws_a/customers/cust_1')));
  await assertFails(setDoc(doc(unverifiedDb, 'workspaces/ws_a/customers/cust_2'), validCustomerDoc('cust_2', 'ws_a', 'uid_a')));
});

test('2. Verified workspace owner can create, read, and update customer with plan = Unassigned; invalid plans fail', async () => {
  const ownerADb = testEnv
    .authenticatedContext('uid_a', { email: 'ownera@test.dev', email_verified: true })
    .firestore();

  await assertSucceeds(setDoc(doc(ownerADb, 'workspaces/ws_a'), validWorkspaceDoc('ws_a', 'uid_a')));

  // New 'Unassigned' plan succeeds under firestore.staging.rules
  await assertSucceeds(
    setDoc(
      doc(ownerADb, 'workspaces/ws_a/customers/cust_unassigned'),
      validCustomerDoc('cust_unassigned', 'ws_a', 'uid_a', { plan: 'Unassigned' })
    )
  );
  const snap = await assertSucceeds(getDoc(doc(ownerADb, 'workspaces/ws_a/customers/cust_unassigned')));
  assert.equal(snap.data()?.plan, 'Unassigned');

  // Existing valid plans still succeed
  await assertSucceeds(
    setDoc(
      doc(ownerADb, 'workspaces/ws_a/customers/cust_ent'),
      validCustomerDoc('cust_ent', 'ws_a', 'uid_a', { plan: 'Enterprise' })
    )
  );

  // Invalid / arbitrary plan string MUST be denied
  await assertFails(
    setDoc(
      doc(ownerADb, 'workspaces/ws_a/customers/cust_bad'),
      validCustomerDoc('cust_bad', 'ws_a', 'uid_a', { plan: 'PlatinumVIP' })
    )
  );
});

test('3. Cross-workspace reads, list queries, and writes are strictly denied', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'workspaces/ws_a'), validWorkspaceDoc('ws_a', 'uid_a'));
    await setDoc(doc(db, 'workspaces/ws_a/customers/cust_a1'), validCustomerDoc('cust_a1', 'ws_a', 'uid_a', { plan: 'Unassigned' }));
    await setDoc(doc(db, 'workspaces/ws_b'), validWorkspaceDoc('ws_b', 'uid_b'));
  });

  const ownerBDb = testEnv
    .authenticatedContext('uid_b', { email: 'ownerb@test.dev', email_verified: true })
    .firestore();

  await assertFails(getDoc(doc(ownerBDb, 'workspaces/ws_a')));
  await assertFails(getDoc(doc(ownerBDb, 'workspaces/ws_a/customers/cust_a1')));
  await assertFails(
    getDocs(query(collection(ownerBDb, 'workspaces/ws_a/customers'), where('workspaceId', '==', 'ws_a')))
  );
  await assertFails(
    setDoc(
      doc(ownerBDb, 'workspaces/ws_a/customers/cust_inject'),
      validCustomerDoc('cust_inject', 'ws_a', 'uid_b')
    )
  );
});

test('4. Non-admin role escalation and billing/subscription tampering are denied', async () => {
  const userDb = testEnv
    .authenticatedContext('uid_nonadmin', { email: 'founder@other.dev', email_verified: true })
    .firestore();

  // Cannot self-assign Admin on user profile creation
  await assertFails(
    setDoc(
      doc(userDb, 'users/uid_nonadmin'),
      validUserDoc('uid_nonadmin', 'founder@other.dev', 'ws_other', { role: 'Admin' })
    )
  );

  // Can create Viewer profile in trialing state
  await assertSucceeds(
    setDoc(
      doc(userDb, 'users/uid_nonadmin'),
      validUserDoc('uid_nonadmin', 'founder@other.dev', 'ws_other')
    )
  );

  // Cannot mutate billingStatus -> active or selectedPlan -> pro directly from client
  await assertFails(
    updateDoc(doc(userDb, 'users/uid_nonadmin'), {
      billingStatus: 'active',
      selectedPlan: 'pro',
      updatedAt: serverTimestamp()
    })
  );

  // Cannot create or update workspace subscriptions directly as non-admin
  await assertSucceeds(setDoc(doc(userDb, 'workspaces/ws_other'), validWorkspaceDoc('ws_other', 'uid_nonadmin')));
  await assertFails(
    setDoc(doc(userDb, 'workspaces/ws_other/subscriptions/sub_1'), {
      id: 'sub_1',
      workspaceId: 'ws_other',
      ownerId: 'uid_nonadmin',
      tier: 'pro',
      billingCycle: 'annual',
      status: 'active',
      paymentVerificationStatus: 'verified',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    })
  );
});
