'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
export default function Login() {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const form = new FormData(e.currentTarget);
          try {
            const r = await fetch('/api/auth', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(Object.fromEntries(form)),
            });
            const d = await r.json();
            if (!r.ok) throw new Error(d.error);
            router.push('/');
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Sign in failed');
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="brand-mark">
          W<span>≈</span>
        </div>
        <span className="eyebrow">WORLD TECHNOLOGIES</span>
        <h1>Welcome to your workspace.</h1>
        <p>Sign in with your invited team account. Public signup is disabled.</p>
        <label>
          Email
          <input type="email" name="email" required autoComplete="username" />
        </label>
        <label>
          Password
          <input type="password" name="password" required autoComplete="current-password" />
        </label>
        {error && (
          <p role="alert" className="error-box">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
