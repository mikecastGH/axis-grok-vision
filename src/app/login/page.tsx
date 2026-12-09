import { LoginForm } from "@/components/login-form";

export default function LoginPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6">
      <p className="text-sm text-muted">Private</p>
      <h1 className="mt-1 font-serif text-5xl">Axis Grok Vision</h1>
      <p className="mt-3 text-sm leading-6 text-muted">One outdoor camera. No audio stream, no faces, no plates.</p>
      <LoginForm />
    </main>
  );
}
