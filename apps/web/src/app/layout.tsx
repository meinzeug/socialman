import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "Social MAN", template: "%s · Social MAN" },
  description: "One input. Every network. Complete control.",
};

export default async function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  await connection();
  return (
    <html lang="de" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
