"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="account">
      <h1>Something went wrong</h1>
      <p>Your invoices are safe. Please try again.</p>
      <button type="button" className="button button-main" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
