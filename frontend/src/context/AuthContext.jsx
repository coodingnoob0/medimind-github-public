import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, setAccessToken, setSessionLostHandler } from '../api/client.js';

// Session state. `contexts` (patient / caretaker / provider / admin) comes
// from the account's relationships, computed by the API, never a stored role.
const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, contexts: [], pending: {} });

  const loadMe = useCallback(async () => {
    const { data } = await api.get('/me');
    setState({ loading: false, user: data.user, contexts: data.contexts, pending: data.pending });
    return data;
  }, []);

  const clear = useCallback(() => {
    setAccessToken(null);
    setState({ loading: false, user: null, contexts: [], pending: {} });
  }, []);

  useEffect(() => {
    setSessionLostHandler(clear);
    refreshSession()
      .then(loadMe)
      .catch(clear);
  }, [loadMe, clear]);

  const startSession = useCallback(
    async ({ accessToken }) => {
      setAccessToken(accessToken);
      return loadMe();
    },
    [loadMe],
  );

  const value = useMemo(
    () => ({
      ...state,
      // With two-step login on, there's no session yet: returns { mfa }
      // for the second step (components/MfaChallenge.jsx).
      async login(email, password) {
        const { data } = await api.post('/auth/login', { email, password });
        if (data.mfaRequired) return { mfa: data };
        return startSession(data);
      },
      async signup(body) {
        const { data } = await api.post('/auth/signup', body);
        return startSession(data);
      },
      startSession,
      refreshMe: loadMe,
      async logout() {
        await api.post('/auth/logout').catch(() => {});
        clear();
      },
    }),
    [state, startSession, loadMe, clear],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

// Where an account lands after login, by what it can do. An account with
// nothing yet (new, no medications or links) goes to Get started.
export function homePath(contexts = []) {
  const types = contexts.map((c) => c.type);
  if (types.includes('patient')) return '/me/dashboard';
  if (types.includes('caretaker')) return '/caretaking';
  if (types.includes('provider')) return '/provider';
  if (types.includes('admin')) return '/admin';
  return '/get-started';
}
