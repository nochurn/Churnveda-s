/**
 * Server Auth & Identity Layer
 *
 * All external Supabase cloud connections have been removed and migrated to Firebase.
 */
import type { Request, Response } from 'express';

export interface ServerAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  siteUrl: string;
  projectRef: string;
  isConfigured: boolean;
  oauthProviders: {
    google: boolean;
    microsoft: boolean;
  };
}

export function isValidSupabaseUrl(_url?: string): boolean {
  return false;
}

export function normalizeSupabaseUrl(_rawUrl?: string, _fallbackAnonKey?: string): string {
  return '';
}

export const DEFAULT_PRODUCTION_SITE_URL = 'https://churnveda-s-2.onrender.com';
const VERIFIED_PRODUCTION_HOST = 'churnveda-s-2.onrender.com';

export function resolveCanonicalSiteUrl(): string {
  const isProd = process.env.NODE_ENV === 'production' && !process.env.AIS_DEV_ENVIRONMENT;
  const isStaging = String(process.env.STAGING_MODE || '').toLowerCase() === 'true' ||
    String(process.env.APP_ENV || '').toLowerCase() === 'staging';

  const allowlistedOrigins = new Set<string>([
    DEFAULT_PRODUCTION_SITE_URL,
    ...(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  ]);

  const candidates = [
    process.env.APP_URL,
    process.env.VITE_SITE_URL,
    process.env.NEXT_PUBLIC_SITE_URL
  ];

  for (const raw of candidates) {
    const trimmed = (raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;

      const host = parsed.hostname.toLowerCase();
      const isLocalhost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host);
      if (isLocalhost) continue;

      const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(/\/+$/, '');
      const origin = `${parsed.protocol}//${parsed.host}`;

      if (host === VERIFIED_PRODUCTION_HOST && parsed.protocol === 'https:') {
        return normalized;
      }
      if (allowlistedOrigins.has(origin) && parsed.protocol === 'https:') {
        return normalized;
      }
      if (isStaging && parsed.protocol === 'https:' && host.endsWith('.onrender.com')) {
        return normalized;
      }
      if (!isProd && parsed.protocol === 'https:' && (host.endsWith('.run.app') || host.endsWith('.onrender.com'))) {
        return normalized;
      }
      // Reject unverified custom domains so canonical/email/referral links cannot be hijacked
    } catch {
      continue;
    }
  }

  return DEFAULT_PRODUCTION_SITE_URL;
}

export function getValidatedAuthConfig(): ServerAuthConfig {
  return {
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: '',
    siteUrl: resolveCanonicalSiteUrl(),
    projectRef: 'firebase',
    isConfigured: true,
    oauthProviders: {
      google: true,
      microsoft: false
    }
  };
}

export function getAdminClient(): any {
  return null;
}

export function getPublicClient(): any {
  return null;
}

export function extractAuthToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  const sessionHeader = req.headers['x-session-token'] as string;
  if (sessionHeader) {
    return sessionHeader.trim();
  }

  if (req.cookies && req.cookies['cs-access-token']) {
    return req.cookies['cs-access-token'];
  }
  if (req.cookies && req.cookies['sb-access-token']) {
    return req.cookies['sb-access-token'];
  }

  return null;
}

export async function getSupabaseUser(_req: Request): Promise<any | null> {
  // Supabase connection completely removed
  return null;
}

export function setAuthCookies(res: Response, accessToken: string, _refreshToken?: string, maxAgeDays = 0) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.APP_URL?.startsWith('https'));
  const cookieOpts: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'lax';
    path: string;
    maxAge?: number;
  } = {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/'
  };

  if (maxAgeDays > 0) {
    cookieOpts.maxAge = maxAgeDays * 24 * 60 * 60 * 1000;
  }

  res.cookie('cs-access-token', accessToken, cookieOpts);
}

export function clearAuthCookies(res: Response) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.APP_URL?.startsWith('https'));
  const baseOpts = { path: '/', httpOnly: true, sameSite: 'lax' as const };
  res.clearCookie('cs-access-token', { ...baseOpts, secure: isProd });
  res.clearCookie('cs-access-token', { path: '/' });
  res.clearCookie('sb-access-token', { ...baseOpts, secure: isProd });
  res.clearCookie('sb-access-token', { path: '/' });
  res.clearCookie('sb-refresh-token', { ...baseOpts, secure: isProd });
  res.clearCookie('sb-refresh-token', { path: '/' });
}

export function validateRedirectDestination(requestedUrl?: string | null): string {
  if (!requestedUrl) return '/dashboard';
  const clean = requestedUrl.trim();
  if (clean.startsWith('http://') || clean.startsWith('https://') || clean.startsWith('//')) {
    return '/dashboard';
  }
  return clean.startsWith('/') ? clean : `/${clean}`;
}
