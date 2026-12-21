import { redirect } from "next/navigation";
import { requireUser } from "@/auth";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models";
import AppShell from "@/components/AppShell";
import ForcePasswordChange from "@/components/ForcePasswordChange";
import { CURRENT_RELEASE } from "@/lib/release";
import { normalizeTheme } from "@/lib/theme";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Authoritative guard: identity comes from the JWT, but validity, role and
  // remediation state come from the database-backed record (bounded cache) —
  // a demoted/deactivated/reset account loses page access within the
  // documented revocation window even though its token is still unexpired.
  const user = await requireUser();
  if (!user) redirect("/login");

  // Avatar isn't in the JWT — fetch it fresh so uploads show without re-login.
  // The same authoritative read carries release acknowledgement, so the tour
  // never needs a client-side preference fetch and can't flash open for a
  // Team Leader who already acknowledged this version.
  await connectDB();
  const me = await User.findById(user.id).select("image releaseAcks theme").lean();
  const image = (me as { image?: string } | null)?.image || "";
  const acks = (me as { releaseAcks?: string[] } | null)?.releaseAcks || [];
  const theme = normalizeTheme((me as { theme?: string } | null)?.theme);

  return (
    <AppShell
      user={{ name: user.name || "", acronym: user.acronym || "", email: user.email || "", role: user.role || "team_leader", image }}
      userId={String(user.id)}
      releaseVersion={CURRENT_RELEASE.version}
      releaseAcknowledged={acks.includes(CURRENT_RELEASE.version)}
      initialTheme={theme}
      mustChangePassword={!!user.mustChangePassword}
    >
      {user.mustChangePassword ? <ForcePasswordChange /> : children}
    </AppShell>
  );
}
