import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // "frontend" is the Playwright container's name for this server; the
    // ngrok domains let Twilio-driven demos load the UI through the tunnel.
    // ".medimap.online" (leading dot) allows medimap.online and every
    // subdomain, e.g. a dev hostname routed through Cloudflare Tunnel.
    allowedHosts: ['localhost', 'frontend', '.ngrok-free.app', '.ngrok.app', '.medimap.online'],
    proxy: {
      // In Docker the backend is reachable as "backend"; on the host, localhost.
      '/api': process.env.VITE_API_PROXY_TARGET || 'http://localhost:4000',
    },
  },
});
