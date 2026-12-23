import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Invoice Inbox", template: "%s · Invoice Inbox" },
  description: "Upload invoices, check the details, and export clean data.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Every page carries a one-time security code (proxy.ts), so none can be pre-built.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
