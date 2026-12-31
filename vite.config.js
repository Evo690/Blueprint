import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: process?.env?.BASE_PATH || '/Blueprint/',
  server: {
    host: '0.0.0.0',
    // Sandbox previews are served through e2b.app proxy hosts.
    allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1'],
  },
  resolve: {
    alias: [
      // Mock Next.js navigation imports that nextstepjs might try to access
      {
        find: 'next/navigation',
        replacement: path.join(process.cwd(), 'src/mocks/next-navigation.ts'),
      },
    ]
  },
  ssr: {
    noExternal: ['nextstepjs', 'motion']
  }
})
