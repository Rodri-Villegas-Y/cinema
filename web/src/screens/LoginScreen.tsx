import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { OnScreenKeyboard } from '../components/OnScreenKeyboard';

interface LoginScreenProps {
  onSignedIn: () => void;
}

/** Message shown after a failed login; includes the backend error code. */
function loginError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.code ? ` (${error.code})` : '';
    if (error.status === 401) return `Wrong password.${code}`;
    if (error.status === 0) return 'Cannot reach the Cinema backend.';
    return `Login failed: HTTP ${error.status}${code}`;
  }
  return 'Login failed.';
}

export function LoginScreen({ onSignedIn }: LoginScreenProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || password.length === 0) return;
    setBusy(true);
    setError(null);
    api
      .login(password)
      .then(() => onSignedIn())
      .catch((failure: unknown) => {
        setError(loginError(failure));
        setBusy(false);
      });
  };

  const append = (char: string) => {
    setPassword((value) => value + char);
    setError(null);
  };

  return (
    <div className="login">
      <div className="login__panel">
        <h1 className="login__brand">Cinema</h1>
        <p className="login__hint">
          Enter the admin password — click the keys, or type on a keyboard.
        </p>
        <form className="login__form" onSubmit={submit}>
          <input
            className="login__input"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
            placeholder="Admin password"
            aria-label="Admin password"
            autoComplete="current-password"
            spellCheck={false}
          />
          {error && (
            <p className="login__error" role="alert">
              {error}
            </p>
          )}
          <OnScreenKeyboard
            onChar={append}
            onBackspace={() => setPassword((value) => value.slice(0, -1))}
            onClear={() => {
              setPassword('');
              setError(null);
            }}
          />
          <button
            type="submit"
            className="btn btn--primary btn--xl"
            disabled={busy || password.length === 0}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
