export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="account">
      <p className="brand">Invoice Inbox</p>
      <div className="card">{children}</div>
    </main>
  );
}
