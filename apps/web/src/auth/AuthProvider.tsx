import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  type AuthSession,
  changeAccountPassword,
  fetchCurrentSession,
  logoutSession,
  signInAccount,
  signUpAccount,
  updateMyDisplayName,
  updateMyInterests,
} from '../api/auth.js';
import { setAuthToken, setUnauthenticatedHandler } from '../api/client.js';
import {
  AuthContext,
  type AuthStatus,
  type SignInInput,
  type SignUpInput,
} from './auth-context.js';

export type SessionLoader = (signal?: AbortSignal) => Promise<AuthSession | null>;

export interface AuthProviderProps {
  children: ReactNode;
  loadSession?: SessionLoader;
}

async function resolveSession(
  loader: SessionLoader,
  signal?: AbortSignal,
): Promise<{ session: AuthSession | null; aborted: boolean }> {
  try {
    const current = await loader(signal);
    return { session: current, aborted: signal?.aborted ?? false };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { session: null, aborted: true };
    }
    return { session: null, aborted: signal?.aborted ?? false };
  }
}

export function AuthProvider({ children, loadSession = fetchCurrentSession }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [session, setSession] = useState<AuthSession | null>(null);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setSession(null);
      setStatus('anonymous');
    });
    return () => {
      setUnauthenticatedHandler(null);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void resolveSession(loadSession, controller.signal).then((result) => {
      if (result.aborted) return;
      setSession(result.session);
      setStatus(result.session === null ? 'anonymous' : 'authenticated');
    });
    return () => {
      controller.abort();
    };
  }, [loadSession]);

  const refreshSession = useCallback(async () => {
    setStatus('loading');
    const result = await resolveSession(loadSession);
    setSession(result.session);
    setStatus(result.session === null ? 'anonymous' : 'authenticated');
  }, [loadSession]);

  const signIn = useCallback(async (input: SignInInput): Promise<AuthSession> => {
    const result = await signInAccount(input);
    setAuthToken(result.token);
    setSession(result.account);
    setStatus('authenticated');
    return result.account;
  }, []);

  const signUp = useCallback(async (input: SignUpInput): Promise<AuthSession> => {
    const result = await signUpAccount(input);
    setAuthToken(result.token);
    setSession(result.account);
    setStatus('authenticated');
    return result.account;
  }, []);

  const updateInterests = useCallback(async (interests: string[]): Promise<AuthSession> => {
    const updated = await updateMyInterests(interests);
    setSession((current) =>
      current?.id === updated.id ? { ...current, interests: updated.interests } : current,
    );
    return updated;
  }, []);

  const updateDisplayName = useCallback(async (displayName: string) => {
    const updated = await updateMyDisplayName(displayName);
    setSession((current) =>
      current?.id === updated.id ? { ...current, displayName: updated.displayName } : current,
    );
  }, []);

  const clearSession = useCallback(() => {
    setAuthToken(null);
    setSession(null);
    setStatus('anonymous');
  }, []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      await changeAccountPassword(currentPassword, newPassword);
      clearSession();
    },
    [clearSession],
  );

  const signOut = useCallback(async () => {
    try {
      await logoutSession();
    } catch {
      // Phiên ở máy khách vẫn bị xóa. Lỗi mạng không được thành unhandled rejection.
    } finally {
      clearSession();
    }
  }, [clearSession]);

  return (
    <AuthContext.Provider
      value={{
        status,
        session,
        refreshSession,
        signIn,
        signUp,
        updateInterests,
        updateDisplayName,
        changePassword,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
