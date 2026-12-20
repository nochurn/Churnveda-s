import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut as fbSignOut } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { resolveFrontendFirebaseSettings } from './firebaseConfigResolver';

let frontendEnv: Record<string, unknown> = {};
try {
  frontendEnv = {
    VITE_CHURNVEDA_ENV: (import.meta as any).env.VITE_CHURNVEDA_ENV,
    VITE_FIREBASE_API_KEY: (import.meta as any).env.VITE_FIREBASE_API_KEY,
    VITE_FIREBASE_AUTH_DOMAIN: (import.meta as any).env.VITE_FIREBASE_AUTH_DOMAIN,
    VITE_FIREBASE_PROJECT_ID: (import.meta as any).env.VITE_FIREBASE_PROJECT_ID,
    VITE_FIREBASE_STORAGE_BUCKET: (import.meta as any).env.VITE_FIREBASE_STORAGE_BUCKET,
    VITE_FIREBASE_MESSAGING_SENDER_ID: (import.meta as any).env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    VITE_FIREBASE_APP_ID: (import.meta as any).env.VITE_FIREBASE_APP_ID,
    VITE_FIREBASE_DATABASE_ID: (import.meta as any).env.VITE_FIREBASE_DATABASE_ID,
  };
} catch {
  frontendEnv = {};
}
const resolved = resolveFrontendFirebaseSettings(firebaseConfig, frontendEnv);

// Initialize Firebase App
const app = getApps().length > 0 ? getApp() : initializeApp(resolved.firebaseConfig);

// Initialize Auth & Firestore (named DB in production, explicit VITE_FIREBASE_DATABASE_ID in staging)
export const auth = getAuth(app);
export const db = resolved.databaseId ? getFirestore(app, resolved.databaseId) : getFirestore(app);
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
