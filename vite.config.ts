import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import firebaseConfig from './firebase-applet-config.json';
import { validateViteFirebaseBuildEnv } from './src/lib/firebaseConfigResolver';

export default defineConfig(({ mode }) => {
  // Load environment variables from .env files and system environment
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), '') };
  const resolvedFirebase = validateViteFirebaseBuildEnv(firebaseConfig, env);

  const siteUrl = env.VITE_SITE_URL || env.NEXT_PUBLIC_SITE_URL || env.APP_URL || env.URL || 'http://localhost:3000';
  const apiUrl = env.VITE_API_URL || env.API_URL || '';
  const razorpayKey = env.VITE_RAZORPAY_KEY_ID || env.RAZORPAY_KEY_ID || '';

  const firebaseDefines = resolvedFirebase.isStaging
    ? {
        'import.meta.env.VITE_CHURNVEDA_ENV': JSON.stringify('staging'),
        'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify(resolvedFirebase.firebaseConfig.apiKey),
        'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': JSON.stringify(resolvedFirebase.firebaseConfig.authDomain),
        'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify(resolvedFirebase.firebaseConfig.projectId),
        'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': JSON.stringify(resolvedFirebase.firebaseConfig.storageBucket || ''),
        'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': JSON.stringify(resolvedFirebase.firebaseConfig.messagingSenderId || ''),
        'import.meta.env.VITE_FIREBASE_APP_ID': JSON.stringify(resolvedFirebase.firebaseConfig.appId),
        'import.meta.env.VITE_FIREBASE_DATABASE_ID': JSON.stringify(env.VITE_FIREBASE_DATABASE_ID || '(default)')
      }
    : {
        // Production / standard builds MUST never consume staging VITE_FIREBASE_* variables even if present in environment
        'import.meta.env.VITE_CHURNVEDA_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
        'import.meta.env.VITE_FIREBASE_API_KEY': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_AUTH_DOMAIN': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_PROJECT_ID': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_STORAGE_BUCKET': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_APP_ID': JSON.stringify(''),
        'import.meta.env.VITE_FIREBASE_DATABASE_ID': JSON.stringify('')
      };

  const stagingStripProdFirebaseConfigPlugin = resolvedFirebase.isStaging
    ? [
        {
          name: 'staging-strip-prod-firebase-config',
          enforce: 'pre' as const,
          resolveId(source: string) {
            if (source.endsWith('firebase-applet-config.json')) {
              return '\0virtual:staging-empty-firebase-config';
            }
            return null;
          },
          load(id: string) {
            if (id === '\0virtual:staging-empty-firebase-config') {
              return 'export default {};';
            }
            return null;
          },
        },
      ]
    : [];

  return {
    plugins: [...stagingStripProdFirebaseConfigPlugin, react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    define: {
      'process.env.VITE_SITE_URL': JSON.stringify(siteUrl),
      'process.env.NEXT_PUBLIC_SITE_URL': JSON.stringify(siteUrl),
      'import.meta.env.VITE_SITE_URL': JSON.stringify(siteUrl),
      'process.env.VITE_API_URL': JSON.stringify(apiUrl),
      'import.meta.env.VITE_API_URL': JSON.stringify(apiUrl),
      'process.env.VITE_RAZORPAY_KEY_ID': JSON.stringify(razorpayKey),
      'import.meta.env.VITE_RAZORPAY_KEY_ID': JSON.stringify(razorpayKey),
      ...firebaseDefines
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom'],
            'vendor-firebase': ['firebase/app', 'firebase/auth', 'firebase/firestore'],
            'vendor-pdf': ['jspdf', 'jspdf-autotable', 'html2canvas'],
            'vendor-ui': ['lucide-react', 'motion']
          }
        }
      }
    },
    server: {
      // HMR and WebSocket servers are disabled in AI Studio
      hmr: false,
      ws: false,
      watch: null,
    },
  };
});
