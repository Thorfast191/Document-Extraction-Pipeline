import Link from "next/link";
import { requirePageSession } from "../../lib/session";
import { SignOutButton } from "./sign-out-button";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePageSession();
  return (
    <>
      <a href="#content" className="skip">
        Skip to content
      </a>
      <header className="topbar">
        <Link href="/" className="brand">
          Invoice Inbox
        </Link>
        <nav aria-label="Main">
          <Link href="/">Invoices</Link>
          <Link href="/dashboard">Dashboard</Link>
          <Link href="/settings">Settings</Link>
          {session.isOperator && <Link href="/admin">Admin</Link>}
        </nav>
        <span className="company">{session.companyName}</span>
        <SignOutButton />
      </header>
      <main id="content" className="page">
        {children}
      </main>
    </>
  );
}
