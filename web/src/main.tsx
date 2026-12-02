import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import {
  DEFAULT_THEME,
  activateTheme,
  readThemeCache,
  themeStorage,
} from './lib/themes';
import './styles.css';
import './themes.css';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element in index.html');

// Paint the last known theme before React renders (T10, S1): a TV browser
// caches aggressively, and asking the API first would flash the default theme
// on every reload. The server-wide value reconciles in `App` once signed in.
const storage = themeStorage();
activateTheme(
  document.documentElement,
  storage,
  readThemeCache(storage) ?? DEFAULT_THEME,
);

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
