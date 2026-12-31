import { useEffect, useState } from 'react';
import { api } from './lib/api';
import { onSessionExpired } from './lib/session';
import { activateTheme, themeStorage } from './lib/themes';
import type { Route } from './lib/routes';
import { navigate, useLocation, useRoute } from './lib/use-route';
import { TopBar } from './components/TopBar';
import { LoginScreen } from './screens/LoginScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { BrowseScreen } from './screens/BrowseScreen';
import { DetailScreen } from './screens/DetailScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { WatchedScreen } from './screens/WatchedScreen';
import { PlayerScreen } from './screens/PlayerScreen';
import { SettingsScreen } from './screens/SettingsScreen';

type AuthState = 'checking' | 'signed-in' | 'signed-out';

const DASHBOARD: Route = { name: 'dashboard' };

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'browse':
      return <BrowseScreen filters={route.filters} />;
    case 'detail':
      return <DetailScreen tmdbId={route.tmdbId} />;
    case 'library':
      return <LibraryScreen />;
    case 'watched':
      return <WatchedScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'player':
      return <PlayerScreen itemId={route.itemId} />;
    case 'login':
    case 'dashboard':
      return <DashboardScreen />;
  }
}

export default function App() {
  const location = useLocation();
  const route = useRoute();
  const [auth, setAuth] = useState<AuthState>('checking');

  // The session is an httpOnly cookie: the only way to know it exists is to
  // ask the backend.
  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((session) => {
        if (alive) setAuth(session.authenticated ? 'signed-in' : 'signed-out');
      })
      .catch(() => {
        if (alive) setAuth('signed-out');
      });
    return () => {
      alive = false;
    };
  }, []);

  // Any screen can discover that the session cookie is gone (a 401); the API
  // client reports it and the shell shows the login screen.
  useEffect(
    () =>
      onSessionExpired(() => {
        setAuth('signed-out');
        navigate('/login', { replace: true });
      }),
    [],
  );

  // A signed-in visitor never needs the login screen.
  useEffect(() => {
    if (auth === 'signed-in' && route.name === 'login') {
      navigate('/', { replace: true });
    }
  }, [auth, route.name]);

  // The theme is server-wide (T10, S1): reconcile the startup value with the
  // stored one as soon as we know there is a session. A failure keeps the
  // cached theme, which is what the login screen already shows.
  useEffect(() => {
    if (auth !== 'signed-in') return;
    let alive = true;
    api
      .getSettings()
      .then((settings) => {
        if (!alive) return;
        activateTheme(document.documentElement, themeStorage(), settings.uiTheme);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [auth]);

  // New page: start at the top (the Browse grid is tall).
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location]);

  if (auth === 'checking') {
    return (
      <div className="boot">
        <span className="boot__mark">Cinema</span>
        <span className="notice">Loading…</span>
      </div>
    );
  }

  if (auth === 'signed-out') {
    return (
      <LoginScreen
        onSignedIn={() => {
          setAuth('signed-in');
          navigate('/', { replace: true });
        }}
      />
    );
  }

  const signOut = () => {
    api
      .logout()
      .catch(() => undefined)
      .then(() => {
        setAuth('signed-out');
        navigate('/login', { replace: true });
      });
  };

  return (
    <div className="app">
      <TopBar
        route={route}
        userLabel="Signed in as admin"
        onSignOut={signOut}
      />
      <main className="app__main">
        <Screen route={route.name === 'login' ? DASHBOARD : route} />
      </main>
    </div>
  );
}
