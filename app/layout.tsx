import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import IdleSignOut from "./components/IdleSignOut";
import { ConfirmProvider } from "./components/confirm/ConfirmProvider";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "TravelDesk",
  description: "Corporate travel management by Amadeus",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* Extensions such as Grammarly add attributes to <body> before React
          loads; suppressHydrationWarning ignores attribute differences on this
          one element only, so real mismatches in the page still report. */}
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        {/* Signed-in pages only: 10 minutes without input signs out. */}
        <IdleSignOut />
        {/* Our own confirm box (useConfirm), in place of window.confirm(). */}
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
