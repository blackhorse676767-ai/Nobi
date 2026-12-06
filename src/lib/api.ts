import { getAccessToken, getFirebaseIdToken } from './firebaseAuth';

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function buildAuthHeaders(extraHeaders?: Record<string, string>, includeGmailToken = false) {
  const idToken = await getFirebaseIdToken();
  if (!idToken) {
    throw new ApiError('Please sign in with Google first.', 401, 'AUTH_REQUIRED');
  }
  const headers: Record<string, string> = {
    'X-Firebase-Auth': idToken,
    ...extraHeaders,
  };
  if (includeGmailToken) {
    const accessToken = getAccessToken();
    if (!accessToken) {
      throw new ApiError(
        'Gmail sending session expired or not connected. Please reconnect Gmail.',
        401,
        'GMAIL_TOKEN_REQUIRED'
      );
    }
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return headers;
}

export async function apiFetch<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    isFormData?: boolean;
    requireGmailToken?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', body, isFormData = false, requireGmailToken = false } = options;

  const extraHeaders: Record<string, string> = {};
  if (!isFormData && body !== undefined) {
    extraHeaders['Content-Type'] = 'application/json';
  }

  const headers = await buildAuthHeaders(extraHeaders, requireGmailToken);

  const res = await fetch(url, {
    method,
    headers,
    body:
      body === undefined
        ? undefined
        : isFormData
          ? (body as FormData)
          : JSON.stringify(body),
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const errJson = (await res.json()) as { error?: string; code?: string };
      if (errJson.error) message = errJson.error;
      if (errJson.code) code = errJson.code;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(message, res.status, code);
  }

  return (await res.json()) as T;
}

export async function apiDownloadBlob(url: string, filename: string): Promise<void> {
  const headers = await buildAuthHeaders();
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new ApiError(`Download failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function fetchAuthorizedObjectUrl(url: string): Promise<string> {
  const headers = await buildAuthHeaders();
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new ApiError(`Preview failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
