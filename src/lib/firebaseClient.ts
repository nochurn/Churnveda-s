import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut as fbSignOut } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const env = (import.meta as any).env || {};
const effectiveFirebaseConfig = {
  ...firebaseConfig,
  ...(env.VITE_FIREBASE_API_KEY ? { apiKey: String(env.VITE_FIREBASE_API_KEY).trim() } : {}),
  ...(env.VITE_FIREBASE_AUTH_DOMAIN ? { authDomain: String(env.VITE_FIREBASE_AUTH_DOMAIN).trim() } : {}),
  ...(env.VITE_FIREBASE_PROJECT_ID ? { projectId: String(env.VITE_FIREBASE_PROJECT_ID).trim() } : {}),
  ...(env.VITE_FIREBASE_STORAGE_BUCKET ? { storageBucket: String(env.VITE_FIREBASE_STORAGE_BUCKET).trim() } : {}),
  ...(env.VITE_FIREBASE_MESSAGING_SENDER_ID ? { messagingSenderId: String(env.VITE_FIREBASE_MESSAGING_SENDER_ID).trim() } : {}),
  ...(env.VITE_FIREBASE_APP_ID ? { appId: String(env.VITE_FIREBASE_APP_ID).trim() } : {}),
};

// Initialize Firebase App
const app = getApps().length > 0 ? getApp() : initializeApp(effectiveFirebaseConfig);

// Initialize Auth & Firestore with dedicated Database ID from env or config
const rawDatabaseId =
  (env.VITE_FIREBASE_DATABASE_ID && String(env.VITE_FIREBASE_DATABASE_ID).trim()) ||
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
const databaseId = rawDatabaseId && rawDatabaseId !== '(default)' ? rawDatabaseId : undefined;
export const auth = getAuth(app);
export const db = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

async function testConnection() {
  if (typeof window === 'undefined') return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
  if (errInfo.error.includes('Missing or insufficient permissions') && !auth.currentUser) {
    console.info('[Firestore Sync]: Waiting for authentication state to resolve:', errInfo.path);
    return;
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export { signInWithPopup, fbSignOut };
