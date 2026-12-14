import { createContext } from 'react';
import type { AuthSession } from '../api/auth.js';

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

export interface SignUpInput {
  email: string;
  password: string;
  displayName: string;
}

export interface SignInInput {
  email: string;
  password: string;
}

export interface AuthContextValue {
  status: AuthStatus;
  session: AuthSession | null;
  refreshSession: () => Promise<void>;
  signIn: (input: SignInInput) => Promise<AuthSession>;
  signUp: (input: SignUpInput) => Promise<AuthSession>;
  updateInterests: (interests: string[]) => Promise<AuthSession>;
  updateDisplayName: (displayName: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
