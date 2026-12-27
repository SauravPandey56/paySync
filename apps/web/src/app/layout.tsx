import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import localFont from "next/font/local";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import "./globals.css";

// latin-ext holds the rupee sign.
const plex = IBM_Plex_Sans({ subsets: ["latin", "latin-ext"], variable: "--font-plex", display: "swap" });
const plexMono = IBM_Plex_Mono({ weight: ["400", "500"], subsets: ["latin"], variable: "--font-plex-mono", display: "swap", preload: false });
/** The display cut of Source Serif 4 at one weight: 21 kB, where the family with its optical sizes is 122 kB. */
const serif = localFont({ src: "../fonts/source-serif-4-display-500-latin.woff2", weight: "500", variable: "--font-serif4", display: "swap", adjustFontFallback: "Times New Roman" });

export const metadata: Metadata = {
  description: "Reliable webhook delivery, intelligent recovery and automated financial reconciliation across all your payment gateways.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Reading the request makes every page render with its own script nonce.
  await headers();
  return (
    <html lang="en" className={`${plex.variable} ${plexMono.variable} ${serif.variable}`}>
      <body>{children}</body>
    </html>
  );
}
