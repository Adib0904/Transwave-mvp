"use client";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import type { UserContext } from "@transwave/contracts";
import { api, authStorageKey, supabase } from "./api";

type AuthValue = { session: Session | null; user: UserContext | null; loading: boolean; error: string; signIn(email: string, password: string): Promise<void>; signOut(): Promise<void> };
const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<UserContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sessionRef = useRef(session);
  const signingOut = useRef(false);
  sessionRef.current = session;

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => { if (active && !signingOut.current) setSession(data.session); }).catch(() => { if (active && !signingOut.current) setLoading(false); });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => { if (!signingOut.current) setSession(next); });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (signingOut.current) return;
    const activeSession = sessionRef.current;
    if (!activeSession) { setUser(null); setLoading(false); return; }
    setLoading(true); setError("");
    let active = true;
    api.me(activeSession).then(value => { if (active && !signingOut.current) setUser(value); }).catch(reason => { if (active && !signingOut.current) { setError(reason instanceof Error ? reason.message : "Unable to load account"); setUser(null); } }).finally(() => { if (active && !signingOut.current) setLoading(false); });
    return () => { active = false; };
  }, [session?.user.id]);

  const value = useMemo<AuthValue>(() => ({ session, user, loading, error,
    async signIn(email, password) {
      setLoading(true); setError("");
      const result = await supabase.auth.signInWithPassword({ email, password });
      if (result.error) { setLoading(false); throw result.error; }
      if (result.data.session) await api.authEvent(result.data.session, "login").catch(() => undefined);
    },
    async signOut() {
      if (signingOut.current) return;
      signingOut.current = true;
      const activeSession = sessionRef.current;
      setLoading(true);
      setUser(null);
      setSession(null);
      setError("");
      try {
        if (activeSession) await api.authEvent(activeSession, "logout", AbortSignal.timeout(2000)).catch(() => undefined);
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            supabase.auth.signOut(),
            new Promise<void>((resolve) => { timeout = setTimeout(resolve, 3000); }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      } catch {
        // Local sign-out still completes when the authentication service fails.
      } finally {
        // A failed or stalled remote logout must not restore the browser session.
        try {
          window.localStorage.removeItem(authStorageKey);
          window.localStorage.removeItem(`${authStorageKey}-user`);
        } finally {
          window.location.replace("/");
        }
      }
    }
  }), [session, user, loading, error]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be inside AuthProvider");
  return value;
}
