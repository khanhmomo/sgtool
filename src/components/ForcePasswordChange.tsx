"use client";

import { signOut } from "next-auth/react";
import { useState } from "react";
import { KeyRound } from "lucide-react";
import { Button, Card, CardHeader, Field, Input, Notice } from "@/components/ui";

/** Server-enforced forced-password remediation screen. The (app) layout
    renders this INSTEAD of any protected page while the authoritative
    account record carries mustChangePassword — no client-side flag or
    redirect can bypass it, and the password rotation itself invalidates
    the session (IA-02), so success means signing in again. */
export default function ForcePasswordChange() {
  const [pw, setPw] = useState({ next: "", confirm: "" });
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (pw.next !== pw.confirm) {
      setMsg({ kind: "error", text: "New passwords do not match." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // mustChangePassword accounts authenticate with the temporary
        // password they logged in with — no current-password re-check.
        body: JSON.stringify({ newPassword: pw.next }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ kind: "error", text: data.error || "Password change failed." });
      } else {
        setDone(true);
      }
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="mx-auto max-w-md">
        <Card className="p-6 text-center">
          <KeyRound size={22} className="mx-auto mb-2 text-emerald-600" />
          <h1 className="mb-2 text-lg font-bold text-slate-900">Password updated</h1>
          <p className="mb-4 text-sm text-slate-600">
            For your security all existing sessions were signed out. Please sign in again with your
            new password.
          </p>
          <Button onClick={() => signOut({ callbackUrl: "/login" })}>Sign in again</Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md">
      <Card>
        <CardHeader title="Set a new password" icon={<KeyRound size={15} className="text-blue-600" />} />
        <form onSubmit={submit} className="grid gap-4 p-4">
          <p className="text-sm text-slate-600">
            Your account requires a password change before you can continue.
          </p>
          {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
          <Field label="New password" hint="Minimum 8 characters">
            <Input
              type="password"
              value={pw.next}
              onChange={(e) => setPw({ ...pw, next: e.target.value })}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </Field>
          <Field label="Confirm new password">
            <Input
              type="password"
              value={pw.confirm}
              onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </Field>
          <Button type="submit" disabled={busy}>
            <KeyRound size={14} /> {busy ? "Updating…" : "Update password"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
