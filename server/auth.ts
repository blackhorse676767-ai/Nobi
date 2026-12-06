import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

export interface AuthenticatedUser {
  uid: string;
  email: string;
  displayName: string;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
  gmailAccessToken?: string;
}

interface FirebaseConfig {
  apiKey: string;
  projectId: string;
}

function loadFirebaseConfig(): FirebaseConfig {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as FirebaseConfig;
  if (!parsed.apiKey) {
    throw new Error('Firebase apiKey missing in firebase-applet-config.json');
  }
  return parsed;
}

const firebaseConfig = loadFirebaseConfig();

const idTokenCache = new Map<string, { user: AuthenticatedUser; expiresAt: number }>();

async function verifyFirebaseIdToken(idToken: string): Promise<AuthenticatedUser> {
  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = idTokenCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );

  if (!res.ok) {
    throw new Error('Invalid or expired authentication token');
  }

  const data = (await res.json()) as {
    users?: Array<{
      localId?: string;
      email?: string;
      displayName?: string;
    }>;
  };

  const account = data.users?.[0];
  if (!account?.localId || !account?.email) {
    throw new Error('Account details missing from Firebase token');
  }

  const authUser: AuthenticatedUser = {
    uid: account.localId,
    email: account.email.toLowerCase(),
    displayName: account.displayName || account.email,
  };

  idTokenCache.set(tokenHash, {
    user: authUser,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });

  if (idTokenCache.size > 500) {
    const now = Date.now();
    for (const [k, v] of idTokenCache.entries()) {
      if (v.expiresAt <= now) {
        idTokenCache.delete(k);
      }
    }
  }

  return authUser;
}

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const idToken = req.header('X-Firebase-Auth')?.trim();
    if (!idToken) {
      res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
      return;
    }

    const authUser = await verifyFirebaseIdToken(idToken);
    req.authUser = authUser;

    const bearer = req.header('Authorization');
    if (bearer && bearer.startsWith('Bearer ')) {
      req.gmailAccessToken = bearer.slice(7).trim();
    }

    next();
  } catch (error) {
    res.status(401).json({
      error: error instanceof Error ? error.message : 'Authentication verification failed',
    });
  }
}

export function requireGmailAccessToken(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const token = req.gmailAccessToken;
  if (!token) {
    res.status(401).json({
      error: 'Gmail access token missing or expired. Please reconnect your Gmail account.',
      code: 'GMAIL_TOKEN_REQUIRED',
    });
    return;
  }
  next();
}
