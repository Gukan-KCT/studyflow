import { createContext, useContext } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { api } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get('/auth/me'),
    retry: false,
    staleTime: 5 * 60_000,
  });

  const invalidate = () => {
    queryClient.clear();
    queryClient.invalidateQueries({ queryKey: ['me'] });
  };

  const login = useMutation({
    mutationFn: (body) => api.post('/auth/login', body),
    onSuccess: invalidate,
  });
  const register = useMutation({
    mutationFn: (body) => api.post('/auth/register', body),
    onSuccess: invalidate,
  });
  const logout = useMutation({
    mutationFn: () => api.post('/auth/logout'),
    onSuccess: invalidate,
  });

  const value = {
    user: meQuery.data?.user ?? null,
    status: meQuery.status, // pending | error | success
    login,
    register,
    logout,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
//
