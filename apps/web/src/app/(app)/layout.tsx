import type { ReactNode } from 'react';
import '@waggle/ui/primitives.css';
import '@/styles/app.css';

export default function AppLayout({ children }: { children: ReactNode }) {
  return children;
}
