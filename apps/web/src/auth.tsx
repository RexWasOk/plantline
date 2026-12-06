import { can, type Permission, type User } from '@plantline/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api, ApiError, SESSION_EXPIRED } from './api';
import { Login } from './pages/Login';
import { ErrorState, Loading } from './ui';

export const AuthContext = createContext<User | null>(null);

export function useUser(): User {
  const user = useContext(AuthContext);
  if (!user) throw new Error('useUser needs a signed-in user');
  return user;
}

export function useCan(permission: Permission): boolean {
  return can(useUser().role, permission);
}

/** Show the sign-in page until there is a session; drop all cached data when it ends. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () =>
      api<User>('/auth/me').catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
    staleTime: Infinity,
  });
  useEffect(() => {
    const expire = () => client.setQueryData(['me'], null);
    window.addEventListener(SESSION_EXPIRED, expire);
    return () => window.removeEventListener(SESSION_EXPIRED, expire);
  }, [client]);

  if (me.isPending) return <Loading label="Loading Plantline" />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data) return <Login />;
  return <AuthContext value={me.data}>{children}</AuthContext>;
}
