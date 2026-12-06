import { can, type Permission } from '@plantline/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Component, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { api } from './api';
import { useUser } from './auth';
import { humanise } from './format';
import { currentTheme, setTheme } from './theme';

const NAV: { group: string; links: { to: string; label: string; needs?: Permission }[] }[] = [
  { group: 'Overview', links: [{ to: '/', label: 'Dashboard' }] },
  {
    group: 'Sales',
    links: [
      { to: '/orders', label: 'Sales orders' },
      { to: '/customers', label: 'Customers' },
    ],
  },
  {
    group: 'Operations',
    links: [
      { to: '/inventory', label: 'Inventory' },
      { to: '/production', label: 'Production' },
      { to: '/purchasing', label: 'Purchasing' },
      { to: '/planning', label: 'Planning', needs: 'planning:run' },
      { to: '/trace', label: 'Traceability' },
    ],
  },
  {
    group: 'System',
    links: [
      { to: '/integration', label: 'ERP integration', needs: 'integration:manage' },
      { to: '/users', label: 'Users', needs: 'users:manage' },
      { to: '/audit', label: 'Audit trail', needs: 'audit:read' },
    ],
  },
];

export function Layout() {
  const user = useUser();
  const client = useQueryClient();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [theme, setThemeState] = useState(currentTheme);

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
  }, [location.pathname]);

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    client.clear();
    window.location.assign('/');
  }

  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <button
          className="button button-small menu-button"
          aria-expanded={open}
          aria-controls="nav"
          onClick={() => setOpen((v) => !v)}
        >
          Menu
        </button>
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width="26" height="26" />
          Plantline
        </Link>
      </header>
      <nav id="nav" className={open ? 'sidebar open' : 'sidebar'} aria-label="Main">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width="26" height="26" />
          Plantline
        </Link>
        {NAV.map(({ group, links }) => {
          const visible = links.filter((l) => !l.needs || can(user.role, l.needs));
          return (
            <div key={group}>
              <p>{group}</p>
              <ul>
                {visible.map((l) => (
                  <li key={l.to}>
                    <NavLink to={l.to} end={l.to === '/'}>
                      {l.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        <div className="account">
          <Link to="/account">
            <strong>{user.name}</strong>
            <span>{humanise(user.role)}</span>
          </Link>
          <button
            className="link-button"
            onClick={() => {
              const next = theme === 'dark' ? 'light' : 'dark';
              setTheme(next);
              setThemeState(next);
            }}
          >
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          <button className="link-button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </nav>
      <main id="main" tabIndex={-1}>
        <ErrorBoundary key={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}

/** A crash on one screen must not take the navigation down with it. */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="notice notice-error" role="alert">
        <p>This screen could not be shown.</p>
        <button className="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
