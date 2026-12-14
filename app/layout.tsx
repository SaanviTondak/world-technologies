import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'World Technologies · AI Sales Workspace',
  description: 'Industrial water solutions sales operations',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-SG">
      <body>{children}</body>
    </html>
  );
}
