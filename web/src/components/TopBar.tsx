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
