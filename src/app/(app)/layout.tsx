import { Nav, TopBar } from "@/components/nav";

export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="mx-auto min-h-dvh max-w-5xl pb-[calc(7rem+env(safe-area-inset-bottom))]">
      <TopBar />
      {children}
      <Nav />
    </div>
  );
}
