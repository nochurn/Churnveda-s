import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isStagingRuntime } from './stagingGuard.ts';

let cachedFallbackSecret: string | null = null;

function getEncryptionKeyBuffer(): Buffer {
  const isStaging = isStagingRuntime();
  const explicitKey = (process.env.INTEGRATION_ENCRYPTION_KEY || '').trim();
  const sessionSecret = isStaging ? '' : (process.env.SESSION_SECRET || '').trim();
  let secretMaterial = explicitKey || sessionSecret;

  if (!secretMaterial) {
    const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
    if (isStaging) {
      throw new Error(
        '[Staging Isolation] Missing dedicated INTEGRATION_ENCRYPTION_KEY in staging. Falling back to SESSION_SECRET or local disk key is forbidden.'
      );
    }
    if (isProd) {
      throw new Error(
        'Missing INTEGRATION_ENCRYPTION_KEY (or SESSION_SECRET) in production environment. Configure a persistent server-side encryption key before encrypting or decrypting integration credentials.'
      );
    }
    if (!cachedFallbackSecret) {
      const dataDir = process.env.CHURNVEDA_DATA_DIR?.trim()
        ? path.resolve(process.env.CHURNVEDA_DATA_DIR.trim())
        : path.resolve(process.cwd(), 'data');
      const keyFile = path.join(dataDir, '.integration-key');
      try {
        if (fs.existsSync(keyFile)) {
          cachedFallbackSecret = fs.readFileSync(keyFile, 'utf8').trim();
        }
      } catch {
        // ignore read error
      }
      if (!cachedFallbackSecret) {
        cachedFallbackSecret = crypto.randomBytes(32).toString('hex');
      }
    }
    secretMaterial = cachedFallbackSecret;
  }

  return crypto.createHash('sha256').update(secretMaterial, 'utf8').digest();
}

export function encryptIntegrationCredentials(payload: Record<string, unknown>): string {
  const key = getEncryptionKeyBuffer();
  const hasDedicatedKey = Boolean((process.env.INTEGRATION_ENCRYPTION_KEY || '').trim());
  const version = hasDedicatedKey ? 'v2' : 'v1';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${version}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

function deriveAesKey(secretMaterial: string): Buffer {
  return crypto.createHash('sha256').update(secretMaterial, 'utf8').digest();
}

function getDecryptionCandidateKeys(version: 'v1' | 'v2'): Buffer[] {
  const explicitKey = (process.env.INTEGRATION_ENCRYPTION_KEY || '').trim();
  // v2 ciphertexts strictly require INTEGRATION_ENCRYPTION_KEY — never fall back to SESSION_SECRET
  if (version === 'v2') {
    if (!explicitKey) {
      return [];
    }
    return [deriveAesKey(explicitKey)];
  }

  // Legacy v1 ciphertexts: try primary key first, then non-staging legacy fallbacks only
  const candidates: Buffer[] = [getEncryptionKeyBuffer()];
  if (isStagingRuntime()) {
    return candidates;
  }
  const seen = new Set<string>([
    explicitKey || (process.env.SESSION_SECRET || '').trim()
  ]);
  for (const fallback of [
    (process.env.INTEGRATION_ENCRYPTION_KEY_LEGACY || '').trim(),
    (process.env.SESSION_SECRET || '').trim()
  ]) {
    if (fallback && !seen.has(fallback)) {
      seen.add(fallback);
      candidates.push(deriveAesKey(fallback));
    }
  }
  return candidates;
}

export function decryptIntegrationCredentials(ciphertext?: string | null): Record<string, any> | null {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || (parts[0] !== 'v1' && parts[0] !== 'v2')) return null;
  const version = parts[0] as 'v1' | 'v2';
  let iv: Buffer;
  let authTag: Buffer;
  let encrypted: Buffer;
  let candidateKeys: Buffer[];
  try {
    iv = Buffer.from(parts[1], 'base64');
    authTag = Buffer.from(parts[2], 'base64');
    encrypted = Buffer.from(parts[3], 'base64');
    candidateKeys = getDecryptionCandidateKeys(version);
  } catch {
    return null;
  }
  for (const key of candidateKeys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      return JSON.parse(decrypted);
    } catch {
      // try next candidate key (v1 non-staging legacy compatibility only)
    }
  }
  return null;
}

export function maskCredentialHint(value?: string | null, visiblePrefix = 8, visibleSuffix = 4): string {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.length <= visiblePrefix + visibleSuffix) {
    return `${s.slice(0, 3)}***`;
  }
  return `${s.slice(0, visiblePrefix)}••••${s.slice(-visibleSuffix)}`;
}
