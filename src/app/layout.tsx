import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "HRIS Platform",
  description: "Enterprise Multi-Tenant HRIS SaaS Platform",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
