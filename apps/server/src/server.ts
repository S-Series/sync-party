import { existsSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import fastifyStatic from '@fastify/static'
import {
  MAX_CLIENT_MESSAGES_PER_SEC,
  MAX_CLIENT_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  clientMessageSchema,
  encode,
  type ClientMessage,
  type RejectCode,
  type ServerMessage,
} from '@sync-party/protocol'
import type { Clock } from '@sync-party/sim'
import Fastify from 'fastify'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Room, RoomLogEntry } from './room'
import { RoomManager } from './roomManager'
import type { Timings } from './timings'

export type ServerOptions = {
  clock: Clock
  timings: Timings
  port: number
  host?: string
  /** 빌드한 웹 폴더. 있으면 같은 호스트에서 정적 파일도 제공한다. */
  webDist?: string
  /** 비어 있으면 Origin을 검사하지 않는다(개발용). */
  allowedOrigins?: string[]
  log?: (entry: RoomLogEntry) => void
  /** 개발 모드. /dev 화면이 쓰는 시험용 명령을 허용한다. */
  devMode?: boolean
  /** 기본 게임 순서 */
  gameOrder?: string[]
}

type Session = { room: Room | null; seat: number | null; windowStart: number; count: number }

export async function startServer(opts: ServerOptions) {
  const { clock } = opts
  const rooms = new RoomManager(clock, opts.timings, { log: opts.log, devMode: opts.devMode, gameOrder: opts.gameOrder })
  const app = Fastify({ logger: false })

  app.get('/health', async () => ({ ok: true }))
  app.get('/ready', async () => ({ ready: true, rooms: rooms.size, dev: !!opts.devMode }))
  if (opts.webDist && existsSync(opts.webDist)) {
    await app.register(fastifyStatic, { root: opts.webDist })
    // /dev 같은 화면 경로는 같은 index.html로 보낸다.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && req.headers.accept?.includes('text/html')) return reply.sendFile('index.html')
      return reply.code(404).send({ error: 'not found' })
    })
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CLIENT_MESSAGE_BYTES })

  app.server.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '').split('?')[0]
    const origin = req.headers.origin
    const originOk =
      !opts.allowedOrigins?.length || (origin !== undefined && opts.allowedOrigins.includes(origin))
    if (path !== '/ws' || !originOk) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  wss.on('connection', (ws: WebSocket) => {
    const session: Session = { room: null, seat: null, windowStart: clock.now(), count: 0 }
    const send = (message: ServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(encode(message))
    }
    const conn = { send }
    const rejectCmd = (forType: string, code: RejectCode, message?: string, requestId?: string) =>
      send({
        v: PROTOCOL_VERSION,
        type: 'cmd.result',
        ...(requestId ? { requestId } : {}),
        payload: { forType, ok: false, code, ...(message ? { message } : {}) },
      })

    ws.on('message', (data, isBinary) => {
      // 입구에서 도착 시각을 먼저 찍는다. 시계 응답의 S1이기도 하다.
      const s1 = clock.now()
      if (isBinary) return rejectCmd('unknown', 'BAD_PAYLOAD')

      if (s1 - session.windowStart >= 1000) {
        session.windowStart = s1
        session.count = 0
      }
      if (++session.count > MAX_CLIENT_MESSAGES_PER_SEC) return rejectCmd('unknown', 'RATE_LIMITED')

      let raw: unknown
      try {
        raw = JSON.parse(data.toString())
      } catch {
        return rejectCmd('unknown', 'BAD_PAYLOAD')
      }
      const head = raw as { v?: unknown; type?: unknown; requestId?: unknown } | null
      const type = typeof head?.type === 'string' ? head.type : 'unknown'
      if (head && typeof head === 'object' && head.v !== PROTOCOL_VERSION) {
        return rejectCmd(type, 'VERSION_MISMATCH', '새 버전이 나왔어요. 새로고침해 주세요.')
      }
      const parsed = clientMessageSchema.safeParse(raw)
      if (!parsed.success) {
        const requestId = typeof head?.requestId === 'string' ? head.requestId.slice(0, 40) : undefined
        return rejectCmd(type, 'BAD_PAYLOAD', undefined, requestId)
      }
      dispatch(parsed.data, s1)
    })

    function dispatch(message: ClientMessage, s1: number) {
      if (message.type === 'clock.ping') {
        return send({
          v: PROTOCOL_VERSION,
          type: 'clock.pong',
          payload: { probeId: message.payload.probeId, c0: message.payload.c0, s1, s2: clock.now() },
        })
      }
      if (message.type === 'room.create' || message.type === 'room.join') {
        if (session.room && !session.room.isClosed) return rejectCmd(message.type, 'ALREADY_IN_ROOM')
        let room: Room | undefined
        let created = false
        if (message.type === 'room.create') {
          room = rooms.create({ fast: message.payload.fast })
          created = true
        } else {
          room = rooms.find(message.payload.code)
          if (!room) {
            return rejectCmd(
              message.type,
              'ROOM_NOT_FOUND',
              '그 코드의 방을 찾지 못했어요. 코드를 다시 확인해 주세요.',
              message.requestId,
            )
          }
        }
        const joined = room.join(conn, message.payload.nickname)
        if (!joined.ok) {
          // 방금 만든 방에 못 들어갔다면(닉네임 오류 등) 빈 방을 남기지 않는다.
          if (created) room.closeIfEmpty()
          return rejectCmd(message.type, joined.result.code!, joined.result.message, message.requestId)
        }
        session.room = room
        session.seat = joined.seat
        return send({
          v: PROTOCOL_VERSION,
          type: 'cmd.result',
          ...(message.requestId ? { requestId: message.requestId } : {}),
          payload: { forType: message.type, ok: true },
        })
      }
      if (!session.room || session.seat === null || session.room.isClosed) {
        return rejectCmd(message.type, 'NOT_IN_ROOM', undefined, message.requestId)
      }
      const room = session.room
      const seat = session.seat
      if (message.type === 'room.leave') {
        session.room = null
        session.seat = null
      }
      room.handle(seat, message)
    }

    ws.on('close', () => {
      if (session.room && session.seat !== null) session.room.disconnect(session.seat)
      session.room = null
      session.seat = null
    })
    ws.on('error', () => ws.close())
  })

  await app.listen({ port: opts.port, host: opts.host ?? '0.0.0.0' })
  const port = (app.server.address() as AddressInfo).port

  return {
    port,
    rooms,
    async close() {
      for (const client of wss.clients) client.terminate()
      wss.close()
      await app.close()
    },
  }
}
