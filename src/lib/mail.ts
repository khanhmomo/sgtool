import nodemailer from "nodemailer";

/**
 * Welcome email for a new Team Leader account, sent via Gmail SMTP.
 * Requires GMAIL_USER (address) + GMAIL_APP_PASSWORD (app password —
 * myaccount.google.com/apppasswords, needs 2FA on the account).
 * Throws on failure — callers should catch so account creation still succeeds.
 */
export async function sendWelcomeEmail(opts: {
  name: string;
  acronym: string;
  email: string;
  tempPassword: string;
  loginUrl: string;
}) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD are not set");

  const transport = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass },
  });

  await transport.sendMail({
    from: `"Sportograf TL Tool" <${user}>`,
    to: opts.email,
    subject: "Welcome to Sportograf TL Tool — your account is ready",
    text: [
      `Hi ${opts.name},`,
      "",
      "Your Team Leader account on the Sportograf TL Tool has been created.",
      "",
      `Email: ${opts.email}`,
      `Acronym: ${opts.acronym}`,
      `Temporary password: ${opts.tempPassword}`,
      "",
      `Sign in at ${opts.loginUrl}`,
      "",
      "For security, please change your password right away:",
      "1. Sign in with the temporary password above",
      "2. Click your name (top right) and open Settings",
      "3. In \"Change password\", enter your new password twice and click Update",
      "",
      "— Sportograf TL Tool",
    ].join("\n"),
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
        <h2 style="margin-bottom:4px">Welcome to Sportograf TL Tool</h2>
        <p>Hi ${opts.name},</p>
        <p>Your Team Leader account has been created.</p>
        <table style="border-collapse:collapse;margin:12px 0">
          <tr><td style="padding:4px 12px 4px 0;color:#64748b">Email</td><td><b>${opts.email}</b></td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#64748b">Acronym</td><td><b>${opts.acronym}</b></td></tr>
          <tr><td style="padding:4px 12px 4px 0;color:#64748b">Temporary password</td><td><b>${opts.tempPassword}</b></td></tr>
        </table>
        <p>
          <a href="${opts.loginUrl}" style="display:inline-block;background:#0f172a;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Sign in</a>
        </p>
        <p style="color:#334155;font-size:14px;margin-top:20px"><b>Then set your own password:</b></p>
        <ol style="color:#475569;font-size:14px;padding-left:20px;line-height:1.6">
          <li>Sign in with the temporary password above</li>
          <li>Click your name (top right) and open <b>Settings</b></li>
          <li>In <b>Change password</b>, enter your new password twice and click <b>Update password</b></li>
        </ol>
        <p style="color:#94a3b8;font-size:12px;margin-top:24px">— Sportograf TL Tool</p>
      </div>`,
  });
}

/**
 * Camera-check denial email — sent ONLY when a submission that had been
 * accepted is later denied by the team leader. That photographer believes
 * they are checked in already, so this is the one outcome they must be told
 * about. Throws on failure — callers catch so the review action still succeeds.
 */
export async function sendCameraCheckDeniedEmail(opts: {
  email: string;
  photographerName: string;
  eventName: string;
  reason?: string;
  eventUrl?: string;
}) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD are not set");

  const transport = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass },
  });

  const subject = `Camera check denied — ${opts.eventName}`;

  const text = [
    `Hi ${opts.photographerName},`,
    "",
    `Your camera check for ${opts.eventName} — which had been accepted — was reviewed again by the team leader and has been denied.`,
    "",
    `Reason: ${opts.reason || "—"}`,
    "",
    "You are NOT checked in yet. Please correct your camera settings and send a new camera check",
    opts.eventUrl ? `at ${opts.eventUrl}` : "from the event page.",
    "",
    "— Sportograf TL Tool",
  ].join("\n");

  const html = `
    <div style="font-family:sans-serif;max-width:480px;margin:0 auto">
      <h2 style="margin-bottom:4px">Camera check denied</h2>
      <p>Hi ${opts.photographerName},</p>
      <p>Your camera check for <b>${opts.eventName}</b> — which had been accepted — was reviewed again by the team leader and has been <b style="color:#dc2626">denied</b>.</p>
      <table style="border-collapse:collapse;margin:12px 0">
        <tr><td style="padding:4px 12px 4px 0;color:#64748b">Event</td><td><b>${opts.eventName}</b></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#64748b;vertical-align:top">Reason</td><td><b>${opts.reason || "—"}</b></td></tr>
      </table>
      ${
        opts.eventUrl
          ? `<p><a href="${opts.eventUrl}" style="display:inline-block;background:#0f172a;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:600">Open event page</a></p>`
          : ""
      }
      <p style="color:#334155;font-size:14px;margin-top:20px"><b>You are not checked in yet — to fix this:</b></p>
      <ol style="color:#475569;font-size:14px;padding-left:20px;line-height:1.6">
        <li>Correct your camera settings (see the reason above)</li>
        <li>Open the event page and start a new camera check</li>
        <li>Validate again — clean checks are accepted instantly</li>
      </ol>
      <p style="color:#94a3b8;font-size:12px;margin-top:24px">— Sportograf TL Tool</p>
    </div>`;

  await transport.sendMail({
    from: `"Sportograf TL Tool" <${user}>`,
    to: opts.email,
    subject,
    text,
    html,
  });
}
