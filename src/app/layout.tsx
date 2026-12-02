import type { Metadata, Viewport } from "next";
import { ThemeProvider } from "next-themes";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { PwaRegister } from "@/components/pwa-register";
// Issue #89 (QA hrošč 7): theme-color sledi ROČNEMU preklopu (next-themes class
// strategija — prefers-color-scheme meta ne bi odražala uporabnikove izbire).
import { ThemeColorMeta } from "@/components/theme-color-meta";
import { Geist, Geist_Mono } from "next/font/google";

/* P0 (2. 12. 2026): globals.css mapira --font-sans na --font-geist-sans,
   vendar spremenljivka ni bila nikoli definirana (v projektu ni bilo
   next/font), zato je cela aplikacija tekla na sistemskem skladu
   ui-sans-serif. latin-ext je nujen zaradi č/š/ž v slovenščini in hrvaščini. */
const geistSans = Geist({
  subsets: ["latin", "latin-ext"],
  variable: "--font-geist-sans",
  display: "swap",
});
const geistMono = Geist_Mono({
  subsets: ["latin", "latin-ext"],
  variable: "--font-geist-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "RestaurantOS — restavracijski POS",
  description:
    "Restavracijski POS: blagajna, naročila, mize, kuhinja, plačilne povezave, zaloga, HACCP.",
  icons: {
    icon: "/pwa-icon-192.png",
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "RestaurantOS" },
};

export const viewport: Viewport = {
  themeColor: "#047857",
  width: "device-width",
  initialScale: 1,
  // Naloga #11 (WCAG 1.4.4): maximumScale:1 je onemogočalo pinč-povečavo na
  // POS in čitalniku — številke na zaslonu so majhne, uporabniki s slabšim
  // vidom pa so bili ujeti. Povečava je vedno dovoljena; namenski kiosk
  // terminal svojo omejitev nastavi v lastnem brskalniku, ne prek meta.
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="sl" suppressHydrationWarning>
      <body className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased bg-stone-50 text-stone-900`}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
          <Toaster />
          <PwaRegister />
          <ThemeColorMeta />
        </ThemeProvider>
      </body>
    </html>
  );
}
