import {
  GoogleAuthProvider,
  signInWithPopup,
  reauthenticateWithPopup,
  onAuthStateChanged
} from 'firebase/auth';
import { auth as fbAuth } from '../lib/firebaseClient';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly'
] as const;

export interface GmailConnectionState {
  connected: boolean;
  email: string | null;
  messagesTotal: number | null;
  threadsTotal: number | null;
  connectedAt: string | null;
  lastError: string | null;
}

export interface GmailThreadMessage {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  snippet: string;
}

// Memory-only OAuth access token storage (never persisted to localStorage/sessionStorage)
let inMemoryGmailAccessToken: string | null = null;
let gmailState: GmailConnectionState = {
  connected: false,
  email: null,
  messagesTotal: null,
  threadsTotal: null,
  connectedAt: null,
  lastError: null
};

const listeners = new Set<(state: GmailConnectionState) => void>();

function notifyListeners(): void {
  const snapshot = getGmailConnectionState();
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // ignore subscriber errors
    }
  });
}

if (typeof window !== 'undefined') {
  try {
    onAuthStateChanged(fbAuth, (user) => {
      if (!user) {
        clearGmailToken();
      }
    });
  } catch {
    // ignore listener error in SSR/test contexts
  }
}

export function subscribeGmailState(listener: (state: GmailConnectionState) => void): () => void {
  listeners.add(listener);
  listener(getGmailConnectionState());
  return () => {
    listeners.delete(listener);
  };
}

export function getGmailConnectionState(): GmailConnectionState {
  return { ...gmailState };
}

export function hasGmailAccessToken(): boolean {
  return Boolean(inMemoryGmailAccessToken && gmailState.connected);
}

export function clearGmailToken(): void {
  inMemoryGmailAccessToken = null;
  gmailState = {
    connected: false,
    email: null,
    messagesTotal: null,
    threadsTotal: null,
    connectedAt: null,
    lastError: null
  };
  notifyListeners();
}

function createGmailProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  GMAIL_SCOPES.forEach((scope) => provider.addScope(scope));
  provider.setCustomParameters({
    prompt: 'consent select_account'
  });
  return provider;
}

function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function connectGmailAccount(): Promise<{
  success: boolean;
  email?: string;
  error?: string;
}> {
  const provider = createGmailProvider();

  try {
    const currentFbUser = fbAuth.currentUser;
    const isGoogleUser = Boolean(
      currentFbUser?.providerData?.some((p) => p?.providerId === 'google.com')
    );

    const result =
      currentFbUser && isGoogleUser
        ? await reauthenticateWithPopup(currentFbUser, provider)
        : await signInWithPopup(fbAuth, provider);

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = credential?.accessToken || null;

    if (!accessToken) {
      gmailState = {
        ...gmailState,
        connected: false,
        lastError: 'Google did not return a Gmail access token. Please grant Gmail access permissions when prompted.'
      };
      notifyListeners();
      return {
        success: false,
        error: gmailState.lastError!
      };
    }

    // Verify access via Gmail user profile endpoint
    const profileRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });
    const profileData = await profileRes.json().catch(() => ({} as any));

    if (!profileRes.ok) {
      const apiMsg =
        profileData?.error?.message ||
        `Gmail API verification failed (${profileRes.status}). Make sure Gmail scopes were approved.`;
      gmailState = {
        ...gmailState,
        connected: false,
        lastError: apiMsg
      };
      notifyListeners();
      return { success: false, error: apiMsg };
    }

    inMemoryGmailAccessToken = accessToken;
    gmailState = {
      connected: true,
      email: String(profileData?.emailAddress || result.user?.email || 'Connected Gmail'),
      messagesTotal: typeof profileData?.messagesTotal === 'number' ? profileData.messagesTotal : null,
      threadsTotal: typeof profileData?.threadsTotal === 'number' ? profileData.threadsTotal : null,
      connectedAt: new Date().toISOString(),
      lastError: null
    };
    notifyListeners();

    return {
      success: true,
      email: gmailState.email || undefined
    };
  } catch (err: any) {
    const code = err?.code || '';
    let message = err?.message || 'Failed to connect Gmail account.';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      message = 'Google authorization window was closed before completing setup.';
    } else if (code === 'auth/popup-blocked') {
      message = 'Your browser blocked the Google Sign-In popup. Please allow popups and try again.';
    } else if (code === 'auth/unauthorized-domain') {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      message = `Domain "${host}" is not authorized in Firebase Authentication settings.`;
    }
    gmailState = {
      ...gmailState,
      connected: false,
      lastError: message
    };
    notifyListeners();
    return { success: false, error: message };
  }
}

export async function disconnectGmailAccount(): Promise<void> {
  const token = inMemoryGmailAccessToken;
  clearGmailToken();
  if (token) {
    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      });
    } catch {
      // ignore network error on best-effort revoke
    }
  }
}

function getHeaderValue(headers: Array<{ name?: string; value?: string }> | undefined, name: string): string {
  if (!Array.isArray(headers)) return '';
  const target = name.toLowerCase();
  const match = headers.find((h) => String(h?.name || '').toLowerCase() === target);
  return String(match?.value || '');
}

export async function fetchCustomerEmailThreads(
  queryEmailOrFilter: string,
  maxResults: number = 5
): Promise<{ success: boolean; messages: GmailThreadMessage[]; error?: string }> {
  if (!inMemoryGmailAccessToken || !gmailState.connected) {
    return { success: false, messages: [], error: 'Gmail account is not connected. Authorize Gmail in Integrations first.' };
  }

  const q = queryEmailOrFilter.trim();
  const listUrl = q
    ? `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${Math.min(Math.max(1, maxResults), 15)}`
    : `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${Math.min(Math.max(1, maxResults), 15)}`;

  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${inMemoryGmailAccessToken}` }
  });

  if (listRes.status === 401 || listRes.status === 403) {
    clearGmailToken();
    return {
      success: false,
      messages: [],
      error: 'Your Gmail authorization expired or lacks permission. Please reconnect Gmail.'
    };
  }

  const listData = await listRes.json().catch(() => ({} as any));
  if (!listRes.ok) {
    return {
      success: false,
      messages: [],
      error: listData?.error?.message || `Gmail list query failed (${listRes.status}).`
    };
  }

  const messageRefs: Array<{ id: string; threadId: string }> = Array.isArray(listData?.messages)
    ? listData.messages
    : [];

  if (messageRefs.length === 0) {
    return { success: true, messages: [] };
  }

  const detailed = await Promise.all(
    messageRefs.map(async (ref) => {
      try {
        const msgRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`,
          {
            headers: { Authorization: `Bearer ${inMemoryGmailAccessToken}` }
          }
        );
        if (!msgRes.ok) return null;
        const msgData = await msgRes.json();
        const headers = msgData?.payload?.headers;
        return {
          id: String(msgData.id || ref.id),
          threadId: String(msgData.threadId || ref.threadId || ''),
          subject: getHeaderValue(headers, 'Subject') || '(No Subject)',
          from: getHeaderValue(headers, 'From') || '',
          to: getHeaderValue(headers, 'To') || '',
          date: getHeaderValue(headers, 'Date') || '',
          snippet: String(msgData.snippet || '')
        } as GmailThreadMessage;
      } catch {
        return null;
      }
    })
  );

  return {
    success: true,
    messages: detailed.filter((m): m is GmailThreadMessage => Boolean(m))
  };
}

export interface GmailSendResult {
  success: boolean;
  outcome: 'confirmed' | 'uncertain' | 'failed';
  uncertain?: boolean;
  messageId?: string;
  threadId?: string;
  error?: string;
}

export async function sendGmailRetentionEmail(params: {
  to: string;
  subject: string;
  body: string;
}): Promise<GmailSendResult> {
  if (!inMemoryGmailAccessToken || !gmailState.connected) {
    return {
      success: false,
      outcome: 'failed',
      uncertain: false,
      error: 'Gmail is not connected. Connect your Gmail account in Integrations before sending.'
    };
  }

  const cleanTo = params.to.trim();
  if (!cleanTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
    return {
      success: false,
      outcome: 'failed',
      uncertain: false,
      error: 'Recipient email address is invalid.'
    };
  }

  const subjectLine = (params.subject || 'Checking in regarding your account').replace(/[\r\n]+/g, ' ').trim();
  const fromHeader = gmailState.email ? `From: ${gmailState.email}\r\n` : '';
  const mimeMessage = [
    `${fromHeader}To: ${cleanTo}`,
    `Subject: ${subjectLine}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.body.trim()
  ].join('\r\n');

  const raw = encodeBase64UrlUtf8(mimeMessage);

  let sendRes: Response;
  try {
    sendRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${inMemoryGmailAccessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ raw })
    });
  } catch (networkErr: any) {
    return {
      success: false,
      outcome: 'uncertain',
      uncertain: true,
      error: `Network error before Gmail confirmation (${networkErr?.message || 'connection interrupted'}). The email may have been sent — check your Gmail Sent folder before retrying.`
    };
  }

  if (sendRes.status === 401 || sendRes.status === 403) {
    clearGmailToken();
    return {
      success: false,
      outcome: 'failed',
      uncertain: false,
      error: 'Your Gmail session expired or permission was revoked. Please reconnect Gmail.'
    };
  }

  const data = await sendRes.json().catch(() => null as any);
  if (!sendRes.ok) {
    const isAmbiguousServerStatus = sendRes.status >= 500;
    return {
      success: false,
      outcome: isAmbiguousServerStatus ? 'uncertain' : 'failed',
      uncertain: isAmbiguousServerStatus,
      error:
        data?.error?.message ||
        (isAmbiguousServerStatus
          ? `Gmail returned HTTP ${sendRes.status}. Delivery outcome is uncertain — check your Gmail Sent folder before retrying.`
          : `Gmail send failed (${sendRes.status}).`)
    };
  }

  const messageId = typeof data?.id === 'string' ? data.id.trim() : '';
  if (!messageId) {
    // Never treat a 200 OK without a verified Gmail message ID as confirmed sent.
    return {
      success: false,
      outcome: 'uncertain',
      uncertain: true,
      error: 'Gmail did not return a message ID receipt. Delivery outcome is uncertain — check your Gmail Sent folder before retrying.'
    };
  }

  return {
    success: true,
    outcome: 'confirmed',
    uncertain: false,
    messageId,
    threadId: typeof data?.threadId === 'string' ? data.threadId.trim() : undefined
  };
}
