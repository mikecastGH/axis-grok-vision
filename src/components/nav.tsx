"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Live" },
  { href: "/events", label: "Log" },
  { href: "/watch", label: "Watch" },
  { href: "/ask", label: "Ask" },
  { href: "/story", label: "Story" },
];

export function Nav() {
  const pathname = usePathname();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-ink/95 backdrop-blur">
      <ul className="mx-auto flex max-w-5xl justify-between px-2 pb-[max(0.4rem,env(safe-area-inset-bottom))] pt-1">
        {LINKS.map((link) => {
          const current = pathname === link.href;
          return (
            <li key={link.href} className="flex-1">
              <Link
                href={link.href}
                aria-current={current ? "page" : undefined}
                className={`flex h-12 items-center justify-center rounded-xl text-sm font-medium ${current ? "text-amber" : "text-muted"}`}
              >
                {link.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function TopBar() {
  return (
    <header className="flex items-center justify-between px-4 pb-2 pt-4">
      <Link href="/" className="font-serif text-2xl tracking-tight">
        Axis Grok Vision
      </Link>
      <Link href="/settings" aria-label="Settings" className="flex h-11 w-11 items-center justify-center rounded-full border border-line text-paper">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12 3.5v2.2M12 18.3V20.5M4.8 6.7l1.6 1.6M17.6 15.7l1.6 1.6M3.5 12h2.2M18.3 12H20.5M4.8 17.3l1.6-1.6M17.6 8.3l1.6-1.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </Link>
    </header>
  );
}
