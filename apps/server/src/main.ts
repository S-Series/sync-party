import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RealClock } from '@sync-party/sim'
import { startServer } from './server'
import { DEFAULT_TIMINGS, scaleTimings } from './timings'

const port = Number(process.env.PORT ?? 8787)
const scale = Number(process.env.SP_TIME_SCALE ?? 1)
const verbose = process.env.SP_LOG === '1'
// 개발 모드는 기본으로 켜져 있다. 공개 시연에서는 SP_DEV=0 또는 NODE_ENV=production으로 끈다.
const devMode = process.env.SP_DEV !== '0' && process.env.NODE_ENV !== 'production'
const webDist = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist')

const server = await startServer({
  clock: new RealClock(),
  timings: scale === 1 ? DEFAULT_TIMINGS : scaleTimings(DEFAULT_TIMINGS, scale),
  port,
  webDist,
  devMode,
  // 예: SP_GAMES=dummy,dummy
  gameOrder: process.env.SP_GAMES?.split(',').filter(Boolean),
  allowedOrigins: process.env.SP_ALLOWED_ORIGINS?.split(',').filter(Boolean),
  log: verbose ? (entry) => console.log(JSON.stringify(entry)) : undefined,
})

console.log(`[sync-party] server listening on http://localhost:${server.port} (ws: /ws)${devMode ? ' · dev mode: /dev' : ''}`)
