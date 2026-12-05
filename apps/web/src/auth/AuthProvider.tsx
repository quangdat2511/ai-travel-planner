import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { type AuthSession, fetchCurrentSession, logoutSession } from '../api/auth';
import { setUnauthenticatedHandler } from '../api/client';
import { AuthContext, type AuthStatus } from './auth-context';

export interface AuthProviderProps {
  children: ReactNode;
}

async function resolveSession(
  signal?: AbortSignal,
): Promise<{ session: AuthSession | null; aborted: boolean }> {
  try {
    const current = await fetchCurrentSession(signal);
    return { session: current, aborted: signal?.aborted ?? false };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { session: null, aborted: true };
    }
    return { session: null, aborted: signal?.aborted ?? false };
  }
}

export function AuthProvider({ children }: AuthProviderProps) {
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
    void resolveSession(controller.signal).then((result) => {
      if (result.aborted) return;
      setSession(result.session);
      setStatus(result.session === null ? 'anonymous' : 'authenticated');
    });
    return () => {
      controller.abort();
    };
  }, []);

  const refreshSession = useCallback(async () => {
    setStatus('loading');
    const result = await resolveSession();
    setSession(result.session);
    setStatus(result.session === null ? 'anonymous' : 'authenticated');
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logoutSession();
    } finally {
      setSession(null);
      setStatus('anonymous');
    }
  }, []);

  return (
    <AuthContext.Provider value={{ status, session, refreshSession, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}
