import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

let isSigningIn = false;
// Store Gmail OAuth access token strictly in memory (never localStorage or sessionStorage)
let cachedAccessToken: string | null = null;

function buildGoogleProvider(loginHint?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {
    prompt: 'select_account',
  };
  if (loginHint && loginHint.trim()) {
    params.login_hint = loginHint.trim();
  }
  provider.setCustomParameters(params);
  return provider;
}

export function formatFirebaseAuthError(error: unknown): {
  message: string;
  code?: string;
} {
  const err = error as { code?: string; message?: string } | undefined;
  const code = err?.code || '';

  if (code === 'auth/popup-blocked') {
    return {
      code,
      message:
        'Your browser blocked the Google sign-in popup. Allow popups for this site or open Free SmartMail in a full browser tab using the link below.',
    };
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      code,
      message:
        'The Google sign-in window was closed before completing sign-in. Please click Sign in with Google again.',
    };
  }
  if (code === 'auth/unauthorized-domain') {
    return {
      code,
      message: `This domain (${window.location.hostname}) is not authorized in Firebase Authentication. Add it to Firebase Console → Authentication → Settings → Authorized domains.`,
    };
  }
  if (code === 'auth/operation-not-allowed') {
    return {
      code,
      message:
        'Google sign-in provider is not enabled in Firebase Authentication for this project.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      code,
      message:
        'Network error while contacting Google sign-in. Check your connection or disable strict tracking blockers for accounts.google.com.',
    };
  }

  return {
    code,
    message:
      err?.message || 'Google sign-in failed. Please try again or open the app in a new tab.',
  };
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string | null) => void,
  onAuthFailure?: () => void,
  onAuthError?: (message: string) => void
) => {
  // Handle redirect sign-in result if user signed in via full-tab redirect
  getRedirectResult(auth)
    .then((result) => {
      if (result) {
        const credential = GoogleAuthProvider.credentialFromResult(result);
        if (credential?.accessToken) {
          cachedAccessToken = credential.accessToken;
        }
        if (onAuthSuccess) {
          onAuthSuccess(result.user, cachedAccessToken);
        }
      }
    })
    .catch((err) => {
      if (onAuthError) {
        onAuthError(formatFirebaseAuthError(err).message);
      }
    });

  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (!isSigningIn && onAuthSuccess) {
        onAuthSuccess(user, cachedAccessToken);
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (
  loginHint?: string
): Promise<{ user: User; accessToken: string }> => {
  const provider = buildGoogleProvider(loginHint);

  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Signed in, but Google did not return a Gmail access token. Please accept the Gmail permissions prompt.'
      );
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    const err = error as { code?: string };
    // Only use redirect fallback when running top-level (not inside an iframe)
    if (
      (err?.code === 'auth/popup-blocked' ||
        err?.code === 'auth/operation-not-supported-in-this-environment') &&
      window.top === window.self
    ) {
      await signInWithRedirect(auth, provider);
      throw new Error('Redirecting to Google sign-in...');
    }
    throw new Error(formatFirebaseAuthError(error).message);
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const getCurrentUser = (): User | null => {
  return auth.currentUser;
};

export const getFirebaseIdToken = async (): Promise<string | null> => {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdToken();
};

export const logout = async (): Promise<void> => {
  cachedAccessToken = null;
  await auth.signOut();
};
