import { useEffect, useState } from 'react';
import { api } from './lib/api';
import type { Route } from './lib/routes';
import { navigate, useLocation, useRoute } from './lib/use-route';
import { TopBar } from './components/TopBar';
import { LoginScreen } from './screens/LoginScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { BrowseScreen } from './screens/BrowseScreen';
import { DetailScreen } from './screens/DetailScreen';
import { LibraryScreen } from './screens/LibraryScreen';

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

  // A signed-in visitor never needs the login screen.
  useEffect(() => {
    if (auth === 'signed-in' && route.name === 'login') {
      navigate('/', { replace: true });
    }
  }, [auth, route.name]);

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
