import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { MovedToast } from "@/components/MovedToast";
import { RumBeacon } from "@/components/RumBeacon";
import "leaflet/dist/leaflet.css";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Resolves relative OG image paths (e.g. /logo.png) to absolute URLs —
  // VERCEL_URL on Vercel, AUTH_URL elsewhere, production domain as fallback.
  metadataBase: new URL(
    process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : process.env.AUTH_URL || "https://sgtool.ktprod.com"
  ),
  title: "Sportograf TL Tool",
  description: "One event. One source of truth. Sportograf Team Leader operations platform.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <RumBeacon />
        {children}
        <MovedToast />
        <Analytics />
      </body>
    </html>
  );
}
