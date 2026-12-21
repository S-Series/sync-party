import { PROTOCOL_VERSION, applyServerMessage, type ClientRoom, type ServerMessage } from '@sync-party/protocol'
import { RealClock } from '@sync-party/sim'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { startServer } from './server'
import { DEFAULT_TIMINGS, scaleTimings } from './timings'

/** 실제 소켓으로 붙는 시험용 참가자. */
class SocketClient {
  state: ClientRoom | null = null
  results: Extract<ServerMessage, { type: 'cmd.result' }>[] = []
  pongs: Extract<ServerMessage, { type: 'clock.pong' }>[] = []
  private waiters: (() => void)[] = []
  private n = 0

  private constructor(private readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString()) as ServerMessage
      if (message.type === 'cmd.result') this.results.push(message)
      if (message.type === 'clock.pong') this.pongs.push(message)
      this.state = applyServerMessage(this.state, message).state
      for (const w of this.waiters.splice(0)) w()
    })
  }

  static open(port: number): Promise<SocketClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
      ws.once('open', () => resolve(new SocketClient(ws)))
      ws.once('error', reject)
    })
  }

  send(type: string, payload: unknown = {}, extra: Record<string, unknown> = {}) {
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type, payload, ...extra }))
  }

  sendRaw(text: string) {
    this.ws.send(text)
  }

  async until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
      if (Date.now() > deadline) throw new Error('timeout waiting for condition')
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 50)
        this.waiters.push(() => {
          clearTimeout(t)
          resolve()
        })
      })
    }
  }

  phase() {
    return this.state?.room.phase
  }

  press() {
    this.send('game.input', { kind: 'press' }, { roundId: this.state!.room.round!.roundId, requestId: `q${++this.n}` })
  }

  close() {
    this.ws.close()
  }
}

let server: Awaited<ReturnType<typeof startServer>>

beforeAll(async () => {
  server = await startServer({
    clock: new RealClock(),
    timings: scaleTimings(DEFAULT_TIMINGS, 0.05),
    port: 0,
    host: '127.0.0.1',
    gameOrder: ['dummy', 'dummy'],
  })
})

afterAll(async () => {
  await server.close()
})

describe('실제 소켓 두 개로 더미 경기', () => {
  it('같은 방에서 경기를 끝내고 재경기까지 두 결과표가 일치한다', async () => {
    const a = await SocketClient.open(server.port)
    const b = await SocketClient.open(server.port)

    a.send('room.create', { nickname: '소라' })
    await a.until(() => a.state !== null)
    const code = a.state!.room.code
    b.send('room.join', { nickname: '여울', code: code.toLowerCase() })
    await b.until(() => b.state !== null)
    await a.until(() => a.state!.room.seats.length === 2)

    for (let matchNo = 1; matchNo <= 2; matchNo++) {
      a.send('room.ready', { ready: true })
      b.send('room.ready', { ready: true })
      await a.until(() => a.state!.room.seats.every((s) => s.ready))
      a.send('match.start')
      for (let round = 1; round <= 2; round++) {
        const roundId = `${code}-M${matchNo}-${round}`
        await a.until(() => a.phase() === 'INTRO' && a.state!.room.round?.roundId === roundId)
        await b.until(() => b.phase() === 'INTRO' && b.state!.room.round?.roundId === roundId)
        a.send('intro.ack', {}, { roundId })
        b.send('intro.ack', {}, { roundId })
        await a.until(() => a.phase() === 'PLAY')
        await b.until(() => b.phase() === 'PLAY')
        expect(a.state!.room.round!.startAtMs).toBe(b.state!.room.round!.startAtMs)
        b.press()
        await a.until(() => (a.state!.room.round?.game as { pressed: number[] })?.pressed.includes(2))
        a.press()
        await a.until(() => a.state!.room.match!.results.length === round)
        await b.until(() => b.state!.room.match!.results.length === round)
      }
      await a.until(() => a.phase() === 'FINAL')
      await b.until(() => b.phase() === 'FINAL')
      expect(a.state!.room.match!.matchId).toBe(`${code}-M${matchNo}`)
      expect(a.state!.room.match!.totals).toEqual({ 1: 4, 2: 8 })
      expect(b.state!.room.match).toEqual(a.state!.room.match)
      a.send('match.return')
      await b.until(() => b.phase() === 'LOBBY')
      await a.until(() => a.phase() === 'LOBBY')
    }
    expect(a.state!.stats).toMatchObject({ duplicates: 0, gaps: 0 })
    expect(b.state!.stats).toMatchObject({ duplicates: 0, gaps: 0 })

    a.close()
    b.close()
    await new Promise((r) => setTimeout(r, 100))
    expect(server.rooms.size).toBe(0)
  })

  it('시계 응답, 규약 버전, 형식 오류, 없는 방을 처리한다', async () => {
    const c = await SocketClient.open(server.port)
    c.send('clock.ping', { probeId: 1, c0: 123.5 })
    await c.until(() => c.pongs.length === 1)
    const pong = c.pongs[0]!.payload
    expect(pong.c0).toBe(123.5)
    expect(pong.s2).toBeGreaterThanOrEqual(pong.s1)

    c.sendRaw(JSON.stringify({ v: 99, type: 'room.create', payload: { nickname: '소라' } }))
    c.sendRaw('not json')
    c.send('room.join', { nickname: '소라', code: 'ZZZZZZ' })
    c.send('room.ready', { ready: true })
    await c.until(() => c.results.length === 4)
    expect(c.results.map((r) => r.payload.code)).toEqual([
      'VERSION_MISMATCH',
      'BAD_PAYLOAD',
      'ROOM_NOT_FOUND',
      'NOT_IN_ROOM',
    ])
    c.close()
  })
})
