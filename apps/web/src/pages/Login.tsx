import { loginSchema, type User } from '@plantline/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { humanise } from '../format';

interface Meta {
  demo: { password: string; accounts: { email: string; role: string }[] } | null;
}

export function Login() {
  const client = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState('');
  const meta = useQuery({ queryKey: ['meta'], queryFn: () => api<Meta>('/meta') });
  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) => api<User>('/auth/login', { body }),
    onSuccess: (user) => client.setQueryData(['me'], user),
  });
  useEffect(() => {
    document.title = 'Sign in · Plantline';
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) return setProblem('Enter your email address and password.');
    setProblem('');
    login.mutate(parsed.data);
  }

  const error = problem || login.error?.message;
  return (
    <main className="login">
      <div className="login-intro">
        <div className="login-wedge" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
        <h1>Plantline</h1>
        <p>
          Take an order from the first phone call to proof of delivery, with stock, production and
          your ERP kept in step.
        </p>
      </div>
      <div className="login-form">
        <form onSubmit={submit} noValidate>
          <h2>Sign in</h2>
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <button className="button button-primary" disabled={login.isPending}>
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {meta.data?.demo && (
          <section className="demo" aria-label="Demo accounts">
            <p className="muted">This is a demo with sample data. Try a role:</p>
            <div className="actions">
              {meta.data.demo.accounts.map((a) => (
                <button
                  key={a.email}
                  className="button button-small"
                  onClick={() =>
                    login.mutate({ email: a.email, password: meta.data.demo!.password })
                  }
                >
                  {humanise(a.role)}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
