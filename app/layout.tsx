import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "KHL Test",
  applicationName: "KHL Test",
  icons: { apple: "/icons/icon-192.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        {children}
        <div
          style={{
            position: "fixed",
            bottom: 8,
            left: 8,
            zIndex: 100,
            padding: "2px 8px",
            borderRadius: 999,
            background: "#b91c1c",
            color: "#fff",
            fontSize: 11,
            fontWeight: 700,
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          TEST COPY
        </div>
      </body>
    </html>
  );
}
