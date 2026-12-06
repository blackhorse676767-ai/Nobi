export interface GmailProfile {
  emailAddress: string;
  messagesTotal?: number;
  threadsTotal?: number;
}

export interface GmailSendResult {
  id: string;
  threadId: string;
}

export class GmailApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = 'GMAIL_API_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parseGoogleApiError(res: Response, context: string): Promise<GmailApiError> {
  let message = `${context} (${res.status})`;
  let code = res.status === 401 ? 'GMAIL_TOKEN_EXPIRED' : 'GMAIL_API_ERROR';

  try {
    const json = (await res.json()) as {
      error?: {
        message?: string;
        details?: Array<{
          reason?: string;
          metadata?: { activationUrl?: string; consumer?: string };
        }>;
      };
    };

    const details = json.error?.details || [];
    const disabledDetail = details.find((d) => d.reason === 'SERVICE_DISABLED');
    if (disabledDetail) {
      const activationUrl =
        disabledDetail.metadata?.activationUrl ||
        'https://console.developers.google.com/apis/api/gmail.googleapis.com/overview?project=311830222389';
      return new GmailApiError(
        `Gmail API is currently disabled on your Google Cloud project. Enable it at ${activationUrl}, wait ~1 minute, then click Send again.`,
        403,
        'GMAIL_API_DISABLED'
      );
    }

    if (json.error?.message) {
      message = json.error.message;
    }
  } catch {
    // ignore json parse failure
  }

  return new GmailApiError(message, res.status, code);
}

export async function getGmailProfile(accessToken: string): Promise<GmailProfile> {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    throw await parseGoogleApiError(res, 'Gmail profile fetch failed');
  }

  return (await res.json()) as GmailProfile;
}

export async function sendGmailRawMessage(
  accessToken: string,
  rawBase64Url: string
): Promise<GmailSendResult> {
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw: rawBase64Url,
    }),
  });

  if (!res.ok) {
    throw await parseGoogleApiError(res, 'Gmail API send error');
  }

  return (await res.json()) as GmailSendResult;
}

export interface BounceNotification {
  recipientEmail: string;
  reason: string;
  detectedAt: string;
}

export async function checkGmailBounces(
  accessToken: string,
  recipientEmails: string[],
  sinceEpochSeconds?: number
): Promise<BounceNotification[]> {
  if (recipientEmails.length === 0) return [];

  const qParts = ['(from:mailer-daemon OR subject:"Delivery Status Notification" OR subject:"Undeliverable")'];
  if (sinceEpochSeconds) {
    qParts.push(`after:${Math.floor(sinceEpochSeconds)}`);
  }

  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(
    qParts.join(' ')
  )}&maxResults=40`;

  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!listRes.ok) {
    throw new Error(`Failed to scan Gmail bounce messages (${listRes.status})`);
  }

  const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
  const messageIds = listData.messages || [];
  if (messageIds.length === 0) return [];

  const targetSet = new Set(recipientEmails.map((e) => e.toLowerCase()));
  const bounces: BounceNotification[] = [];
  const matchedEmails = new Set<string>();

  for (const item of messageIds.slice(0, 25)) {
    const msgRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=full`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!msgRes.ok) continue;

    const msgData = (await msgRes.json()) as {
      snippet?: string;
      internalDate?: string;
      payload?: {
        headers?: Array<{ name: string; value: string }>;
        parts?: Array<{ mimeType?: string; body?: { data?: string } }>;
        body?: { data?: string };
      };
    };

    const headersText = (msgData.payload?.headers || [])
      .map((h) => `${h.name}: ${h.value}`)
      .join('\n');

    let bodyText = msgData.snippet || '';
    const decodeB64 = (data?: string) => {
      if (!data) return '';
      try {
        return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      } catch {
        return '';
      }
    };

    if (msgData.payload?.body?.data) {
      bodyText += '\n' + decodeB64(msgData.payload.body.data);
    }
    for (const part of msgData.payload?.parts || []) {
      if (part.body?.data) {
        bodyText += '\n' + decodeB64(part.body.data);
      }
    }

    const combined = `${headersText}\n${bodyText}`.toLowerCase();

    for (const targetEmail of targetSet) {
      if (!matchedEmails.has(targetEmail) && combined.includes(targetEmail)) {
        matchedEmails.add(targetEmail);
        const detectedAt = msgData.internalDate
          ? new Date(Number(msgData.internalDate)).toISOString()
          : new Date().toISOString();
        bounces.push({
          recipientEmail: targetEmail,
          reason: msgData.snippet ? msgData.snippet.slice(0, 220) : 'Bounce notification received in Gmail',
          detectedAt,
        });
      }
    }
  }

  return bounces;
}
