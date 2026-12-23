import Link from "next/link";
import type { ReactNode } from "react";

/** One number with its name. With `href` the whole tile is a link to what it counts. */
export function Tile({ label, value, note, href }: { label: string; value: ReactNode; note?: string; href?: string }) {
  const inside = (
    <>
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}</span>
      {note && <span className="sub">{note}</span>}
    </>
  );
  return <li className="tile">{href ? <Link href={href}>{inside}</Link> : inside}</li>;
}

export function Tiles({ children }: { children: ReactNode }) {
  return <ul className="tiles">{children}</ul>;
}

/** Drawn with attributes, because our security rules block inline styles. The number stands next to it. */
export function Bar({ share }: { share: number }) {
  return (
    <svg className="bar" aria-hidden="true">
      {share > 0 && (
        <>
          <rect width={`${share * 100}%`} height="12" rx="4" />
          <rect width="4" height="12" />
        </>
      )}
    </svg>
  );
}
