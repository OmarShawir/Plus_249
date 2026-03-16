import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeProvider } from "@/components/atoms/ThemeProvider";

export const viewport: Viewport = {
  themeColor: "#007EA7",
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export const metadata: Metadata = {
  title: "+249 | الشهادة السودانية",
  description:
    "كل مواد الشهادة السودانية في مكان واحد - كتب، أوراق عمل، امتحانات سابقة، وفيديوهات تعليمية - مجاني 100%",
  manifest: "/manifest.json",
  icons: {
    icon: "/logo.svg",
    apple: "/logo.svg",
  },
  openGraph: {
    title: "+249 | الشهادة السودانية",
    description: "كل مواد الشهادة السودانية في مكان واحد",
    type: "website",
  },
  keywords: [
    "شهادة سودانية",
    "مواد دراسية",
    "امتحانات سابقة",
    "Sudan education",
    "+249",
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Alexandria:wght@300;400;500;600;700;800&family=Tajawal:wght@300;400;500;700;800&display=swap"
          rel="stylesheet"
        />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('theme') || 'light';
                  if (theme === 'dark') document.documentElement.classList.add('dark');
                } catch(e) {}
              })();
            `,
          }}
        />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
