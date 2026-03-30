import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { SERVER_URL } from '../config';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/session`, {
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error('Error de sesión');
      }
      const data = await response.json();
      setUser(data.user);
    } catch (err) {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [SERVER_URL]);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  const login = async (username, password) => {
    const response = await fetch(`${SERVER_URL}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });

    if (!response.ok) {
      let message = 'Credenciales inválidas.';
      try {
        const data = await response.json();
        if (data?.message) message = data.message;
      } catch (err) {
        // ignore parse error
      }
      throw new Error(message);
    }

    const data = await response.json();
    setUser(data.user);
    return data.user;
  };

  const logout = async () => {
    try {
      await fetch(`${SERVER_URL}/api/logout`, {
        method: 'POST',
        credentials: 'include',
      });
    } finally {
      setUser(null);
    }
  };

  const value = useMemo(() => ({
    user,
    loading,
    login,
    logout,
    refreshSession,
  }), [user, loading]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth debe usarse dentro de AuthProvider');
  }
  return context;
}
