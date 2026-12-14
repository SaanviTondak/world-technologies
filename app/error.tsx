'use client';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="loading-screen">
      <h1>Workspace unavailable</h1>
      <p>Check the application and database processes, then retry.</p>
      <button onClick={reset}>Retry</button>
    </main>
  );
}
