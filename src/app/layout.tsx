import type { Metadata } from "next";
import Script from "next/script";
import localFont from "next/font/local";
import "./globals.css";
import { TooltipProvider } from "@/components/ui/tooltip";

// Fonts are self-hosted (Latin subset, downloaded once from Google Fonts into
// ./fonts) so builds never fetch them: Railway's builder kept receiving a
// Google Fonts stylesheet that next/font/google could not parse.

// Existing review-page typography (kept so the review pages don't shift).
const plexSans = localFont({
  variable: "--font-plex-sans",
  src: [{ path: "./fonts/ibm-plex-sans-400-700-normal.woff2", weight: "400 700", style: "normal" }],
  display: "swap",
});

const plexMono = localFont({
  variable: "--font-plex-mono",
  src: [
    { path: "./fonts/ibm-plex-mono-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-mono-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/ibm-plex-mono-600-normal.woff2", weight: "600", style: "normal" },
  ],
  display: "swap",
});

// Roastfolio brand typography — clean body + editorial display + utility mono.
const inter = localFont({
  variable: "--font-inter",
  src: [{ path: "./fonts/inter-400-700-normal.woff2", weight: "400 700", style: "normal" }],
  display: "swap",
});

const jetbrainsMono = localFont({
  variable: "--font-jetbrains",
  src: [{ path: "./fonts/jetbrains-mono-400-500-normal.woff2", weight: "400 500", style: "normal" }],
  display: "swap",
});

const bricolage = localFont({
  variable: "--font-bricolage",
  src: [{ path: "./fonts/bricolage-grotesque-400-800-normal.woff2", weight: "400 800", style: "normal" }],
  display: "swap",
});

// Closest free Google equivalent to Anthropic's Tiempos display (used by /v2).
const sourceSerif = localFont({
  variable: "--font-source-serif",
  src: [
    { path: "./fonts/source-serif-4-400-700-normal.woff2", weight: "400 700", style: "normal" },
    { path: "./fonts/source-serif-4-400-700-italic.woff2", weight: "400 700", style: "italic" },
  ],
  display: "swap",
});

const SITE_URL = process.env.PUBLIC_BASE_URL ?? "https://ux-roastfolio.com";
const SITE_TITLE = "Roastfolio — Know if your portfolio is ready for hiring";
const SITE_DESCRIPTION =
  "See your portfolio the way a hiring manager would. Get an honest read on what's working, what's holding you back, and the concrete moves that get you more interviews.";

export const metadata: Metadata = {
  // Link previews need absolute image URLs; the opengraph-image / twitter-image
  // files next to this layout are resolved against this base.
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    template: "%s · Roastfolio",
  },
  description: SITE_DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "Roastfolio",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plexSans.variable} ${plexMono.variable} ${inter.variable} ${jetbrainsMono.variable} ${bricolage.variable} ${sourceSerif.variable} h-full antialiased`}
    >
      <body className="bg-background text-foreground flex min-h-full flex-col font-sans">
        <TooltipProvider delay={200}>
          {children}
        </TooltipProvider>
        {/* Cloudflare Web Analytics — only load in production so local dev
            traffic isn't counted. */}
        {process.env.NODE_ENV === "production" && (
          <Script
            strategy="afterInteractive"
            src="https://static.cloudflareinsights.com/beacon.min.js"
            data-cf-beacon='{"token": "126130a377a648b0bf00438477b20524"}'
          />
        )}
      </body>
    </html>
  );
}
