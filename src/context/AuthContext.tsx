import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { api, setAuthTokenProvider } from '../lib/api.ts';
import {
  auth,
  ensureFirebaseUserProfile,
  googleProvider,
  testConnection,
  updateFirebaseDisplayName,
} from '../lib/firebase.ts';
import type { AppUser } from '../lib/types.ts';

interface AuthContextValue {
  user: AppUser | null;
  authReady: boolean;
  getToken: () => Promise<string | null>;
  signInWithGoogle: () => Promise<void>;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (displayName: string, email: string, password: string) => Promise<void>;
  updateDisplayName: (displayName: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  // Session token held strictly in JS memory (never stored in localStorage/sessionStorage)
  const localTokenRef = useRef<string | null>(null);

  const getToken = useCallback(async () => {
    if (localTokenRef.current) return localTokenRef.current;
    if (auth.currentUser) {
      return auth.currentUser.getIdToken();
    }
    return null;
  }, []);

  useEffect(() => {
    setAuthTokenProvider(getToken);
    testConnection();
  }, [getToken]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (localTokenRef.current) {
        setAuthReady(true);
        return;
      }
      if (!fbUser) {
        setUser(null);
        setAuthReady(true);
        return;
      }
      try {
        const profile = await ensureFirebaseUserProfile(
          fbUser.uid,
          fbUser.email || '',
          fbUser.displayName || fbUser.email || 'Analyst',
        );
        if (!profile.active) {
          await signOut(auth);
          setUser(null);
        } else {
          setUser({
            uid: fbUser.uid,
            email: fbUser.email || '',
            displayName: profile.displayName,
            role: profile.role,
            active: profile.active,
            source: 'firebase',
          });
        }
      } catch (err) {
        console.error('Failed to sync Firebase user profile:', err);
        setUser({
          uid: fbUser.uid,
          email: fbUser.email || '',
          displayName: fbUser.displayName || 'Analyst',
          role: 'analyst',
          active: true,
          source: 'firebase',
        });
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    localTokenRef.current = null;
    await signInWithPopup(auth, googleProvider);
  }, []);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    const { data } = await api.post('/auth/login', { email, password });
    localTokenRef.current = data.token;
    setUser({
      uid: data.user.uid,
      email: data.user.email,
      displayName: data.user.displayName,
      role: data.user.role,
      active: data.user.active,
      source: 'local',
      createdAt: data.user.createdAt,
    });
  }, []);

  const registerWithEmail = useCallback(async (displayName: string, email: string, password: string) => {
    const { data } = await api.post('/auth/register', { displayName, email, password });
    localTokenRef.current = data.token;
    setUser({
      uid: data.user.uid,
      email: data.user.email,
      displayName: data.user.displayName,
      role: data.user.role,
      active: data.user.active,
      source: 'local',
      createdAt: data.user.createdAt,
    });
  }, []);

  const updateDisplayName = useCallback(async (displayName: string) => {
    if (!user) return;
    if (user.source === 'firebase') {
      await updateFirebaseDisplayName(user.uid, displayName);
    }
    await api.patch('/profile', { displayName });
    setUser({ ...user, displayName });
  }, [user]);

  const logout = useCallback(async () => {
    localTokenRef.current = null;
    if (auth.currentUser) {
      await signOut(auth);
    }
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        getToken,
        signInWithGoogle,
        loginWithEmail,
        registerWithEmail,
        updateDisplayName,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
