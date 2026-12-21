import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const serverPort = process.env.SP_SERVER_PORT ?? '8787'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 개발 중에는 /ws를 게임 서버로 넘긴다. 배포에서는 같은 호스트가 둘 다 제공한다.
    proxy: {
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
    },
  },
})
