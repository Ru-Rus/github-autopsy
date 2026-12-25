import type { Metadata } from "next";
import type { ReactNode } from "react";
import pkg from "../package.json";
import "./globals.css";
export const metadata: Metadata = {
  title: "GitHub Autopsy — Repository health, with evidence",
  description:
    "Understand how a public GitHub repository evolves through transparent engineering signals.",
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <footer
          style={{
            textAlign: "center",
            padding: "1rem 0 1.5rem",
            fontSize: "0.75rem",
            opacity: 0.6,
          }}
        >
          GitHub Autopsy v{pkg.version}
        </footer>
      </body>
    </html>
  );
}
