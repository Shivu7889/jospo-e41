import './globals.css';
import { AuthProvider } from '@/contexts/AuthContext';
import { PlantProvider } from '@/contexts/PlantContext';
import { ToastProvider } from '@/components/Toast';
import { ScannerProvider } from '@/contexts/ScannerContext';
import PwaRegister from '@/components/PwaRegister';

export const metadata = {
  title: 'Jospo Enterprise - Multi-Plant Manufacturing & Stock Management',
  description: 'Internal multi-plant production, inventory, and dispatch management system.',
  manifest: '/manifest.json',
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Jospo ERP',
  },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#4f46e5',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <PwaRegister />
        <AuthProvider>
          <PlantProvider>
            <ToastProvider>
              <ScannerProvider>
                {children}
              </ScannerProvider>
            </ToastProvider>
          </PlantProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
