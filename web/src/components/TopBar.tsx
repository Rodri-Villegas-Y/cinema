import type { Route } from '../lib/routes';
import { navigate } from '../lib/use-route';

interface TopBarProps {
  route: Route;
  userLabel: string;
  onSignOut: () => void;
}

interface NavButtonProps {
  label: string;
  to: string;
  active: boolean;
}

function NavButton({ label, to, active }: NavButtonProps) {
  return (
    <button
      type="button"
      className={`navbtn${active ? ' navbtn--active' : ''}`}
      onClick={() => navigate(to)}
    >
      {label}
    </button>
  );
}

export function TopBar({ route, userLabel, onSignOut }: TopBarProps) {
  return (
    <header className="topbar">
      <button
        type="button"
        className="topbar__brand"
        onClick={() => navigate('/')}
      >
        {/* Classic only (themes.css): a film frame around a play triangle. */}
        <svg
          className="topbar__brand-mark"
          viewBox="0 0 32 32"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id="brand-mark-fill" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#3b6fe0" />
              <stop offset="0.5" stopColor="#22d3ee" />
              <stop offset="1" stopColor="#8b5cf6" />
            </linearGradient>
          </defs>
          <rect x="1" y="3" width="30" height="26" rx="5" fill="url(#brand-mark-fill)" />
          <path
            d="M5 6h3v3H5zm0 8.5h3v3H5zM5 23h3v3H5zM24 6h3v3h-3zm0 8.5h3v3h-3zM24 23h3v3h-3z"
            fill="#070a17"
          />
          <rect x="10.5" y="6" width="11" height="20" rx="2" fill="#070a17" />
          <path d="M13.5 11.5 20 16l-6.5 4.5z" fill="#eaf6ff" />
        </svg>
        Cinema
      </button>
      <nav className="topbar__nav" aria-label="Sections">
        <NavButton
          label="Dashboard"
          to="/"
          active={route.name === 'dashboard'}
        />
        <NavButton
          label="Browse"
          to="/browse"
          active={route.name === 'browse'}
        />
        <NavButton
          label="Library"
          to="/library"
          active={route.name === 'library'}
        />
        <NavButton
          label="Watched"
          to="/watched"
          active={route.name === 'watched'}
        />
        <NavButton
          label="Settings"
          to="/settings"
          active={route.name === 'settings'}
        />
      </nav>
      <div className="topbar__user">
        <span className="topbar__state">{userLabel}</span>
        <button type="button" className="btn btn--ghost" onClick={onSignOut}>
          Log out
        </button>
      </div>
    </header>
  );
}
