import { PROTOCOL_VERSION, applyServerMessage, type ClientMessage, type ClientRoom, type ServerMessage } from '@sync-party/protocol'
import type { BombView, StarfallView, TilesView } from '@sync-party/games'
import { AXIS_STEP, VirtualClock } from '@sync-party/sim'
import { describe, expect, it } from 'vitest'
import { Room } from './room'
import { DEFAULT_TIMINGS as T } from './timings'

type Snapshot = Extract<ServerMessage, { type: 'state.snapshot' }>

class FakeClient {
  seat = 0
  state: ClientRoom | null = null
  snapshots: Snapshot[] = []
  results: Extract<ServerMessage, { type: 'cmd.result' }>[] = []
  events = 0
  private n = 0

  constructor(private readonly room: Room, readonly name: string) {}

  send = (message: ServerMessage) => {
    if (message.type === 'state.snapshot') this.snapshots.push(message)
    if (message.type === 'cmd.result') this.results.push(message)
    if (message.type === 'room.event') this.events++
    this.state = applyServerMessage(this.state, message).state
  }

  raw(type: ClientMessage['type'], payload: unknown, extra: Record<string, unknown> = {}) {
    this.room.handle(this.seat, { v: PROTOCOL_VERSION, type, payload, ...extra } as ClientMessage)
  }

  cmd(type: ClientMessage['type'], payload: unknown = {}, extra: Record<string, unknown> = {}) {
    this.raw(type, payload, { requestId: `${this.name}-${++this.n}`, ...extra })
    return this.results.at(-1)!.payload
  }

  get roundId() {
    return this.state!.room.round!.roundId
  }

  move(firstSeq: number, dirs: number[], roundId = this.roundId) {
    this.raw('move.batch', { firstSeq, dirs }, { roundId })
  }

  view<V>() {
    return this.snapshots.at(-1)!.payload.game as V
  }
}

function play(game: string, names = ['소라', '여울']) {
  const clock = new VirtualClock(1_000)
  const room = new Room('TESTAA', clock, T, { onClosed: () => {}, nextSeed: () => 7, devMode: true })
  const clients = names.map((n) => new FakeClient(room, n))
  for (const c of clients) {
    const out = room.join(c, c.name)
    if (out.ok) c.seat = out.seat
    c.cmd('room.ready', { ready: true })
  }
  expect(clients[0]!.cmd('match.start', { games: [game] }).ok).toBe(true)
  for (const c of clients) expect(c.cmd('intro.ack', {}, { roundId: c.roundId }).ok).toBe(true)
  clock.advance(T.introMs + T.countdownMs)
  expect(clients[0]!.state!.room.phase).toBe('PLAY')
  return { clock, room, clients }
}

describe('고정 틱 게임: 틱 루프와 스냅샷', () => {
  it('60틱/초로 진행하고 3틱마다 스냅샷을 보낸다. 스냅샷은 방 순번을 올리지 않는다', () => {
    const { clock, clients } = play('tiles')
    const [a, b] = clients as [FakeClient, FakeClient]
    const rev = a.state!.room.rev
    const events = a.events
    clock.advance(1_000)
    expect(a.snapshots).toHaveLength(20)
    expect(b.snapshots).toHaveLength(20)
    expect(a.snapshots.map((s) => s.payload.tick)).toEqual(Array.from({ length: 20 }, (_, i) => (i + 1) * 3))
    expect(a.state!.room.rev).toBe(rev)
    expect(a.events).toBe(events)
    expect(a.snapshots.at(-1)!.payload.roundId).toBe(a.roundId)
  })

  it('이동 입력 묶음은 틱마다 하나씩 소비되고, 보낸 사람의 스냅샷에만 ack가 실린다', () => {
    const { clock, clients } = play('tiles')
    const [a, b] = clients as [FakeClient, FakeClient]
    clock.advance(50)
    const x0 = a.view<TilesView>().players[0]!.x
    const results = a.results.length
    a.move(0, [8, 8, 8, 8])
    // 이동 입력에는 응답 메시지가 없다.
    expect(a.results).toHaveLength(results)
    clock.advance(50) // 3틱 진행
    expect(a.view<TilesView>().players[0]!.x).toBe(x0 + 3 * AXIS_STEP)
    expect(a.view<TilesView>().ack).toBe(2)
    clock.advance(50)
    expect(a.view<TilesView>().players[0]!.x).toBe(x0 + 4 * AXIS_STEP)
    expect(a.view<TilesView>().ack).toBe(3)
    // 상대 화면에도 같은 위치가 가고, 상대의 ack는 그대로다.
    expect(b.view<TilesView>().players[0]!.x).toBe(x0 + 4 * AXIS_STEP)
    expect(b.view<TilesView>().ack).toBe(-1)
  })

  it('같은 묶음을 다시 보내거나 겹쳐 보내도 한 번만 반영한다', () => {
    const { clock, clients } = play('tiles')
    const a = clients[0]!
    clock.advance(50)
    const x0 = a.view<TilesView>().players[0]!.x
    a.move(0, [8, 8])
    a.move(0, [8, 8])
    a.move(1, [8, 8, 8])
    clock.advance(200)
    expect(a.view<TilesView>().players[0]!.x).toBe(x0 + 4 * AXIS_STEP)
    expect(a.view<TilesView>().ack).toBe(3)
  })

  it('지난 라운드 ID의 이동 입력은 버린다', () => {
    const { clock, clients } = play('tiles')
    const a = clients[0]!
    clock.advance(50)
    const x0 = a.view<TilesView>().players[0]!.x
    a.move(0, [8, 8], 'old-round')
    clock.advance(100)
    expect(a.view<TilesView>().players[0]!.x).toBe(x0)
    expect(a.view<TilesView>().ack).toBe(-1)
  })

  it('라운드가 끝나면 결과가 한 번 기록되고 틱 타이머가 남지 않는다', () => {
    const { clock, room, clients } = play('tiles')
    const [a, b] = clients as [FakeClient, FakeClient]
    // 가만히 서 있으면 발판이 꺼지며 일찍 끝날 수 있다. 늦어도 제한 시간(40초)에는 끝난다.
    let waited = 0
    while (a.state!.room.phase === 'PLAY' && waited < 41_000) {
      clock.advance(100)
      waited += 100
    }
    expect(a.state!.room.phase).toBe('ROUND_RESULT')
    const count = a.snapshots.length
    const results = a.state!.room.match!.results
    expect(results).toHaveLength(1)
    expect(results[0]!.placements.map((p) => p.seat).sort()).toEqual([1, 2])
    expect(b.state!.room.match).toEqual(a.state!.room.match)
    clock.advance(T.roundResultMs + T.finalMs)
    expect(a.snapshots).toHaveLength(count)
    expect(a.state!.room.phase).toBe('LOBBY')
    expect(room.pendingPhaseTimers).toBe(0)
  })
})

describe('별비 피하기: 참가자별 전송 방식', () => {
  it('좌표형은 별 목록을, 시드형은 시드와 60틱마다 검증값만 받는다', () => {
    const { clock, clients } = play('starfall')
    const [a, b] = clients as [FakeClient, FakeClient]
    expect(a.cmd('game.input', { kind: 'mode', mode: 'A' }, { roundId: a.roundId }).ok).toBe(true)
    clock.advance(2_500)
    expect(a.state!.room.phase).toBe('PLAY')
    const va = a.view<StarfallView>()
    const vb = b.view<StarfallView>()
    expect(va.mode).toBe('A')
    expect(va.stars!.length).toBeGreaterThan(0)
    expect(vb.mode).toBe('C')
    expect(vb.stars).toBeUndefined()
    expect(vb.seed).toBe(va.seed)
    const checks = b.snapshots.filter((s) => (s.payload.game as StarfallView).check)
    expect(checks.map((s) => s.payload.tick)).toEqual([60, 120])
    expect(a.snapshots.some((s) => (s.payload.game as StarfallView).check)).toBe(false)
    const bytes = (c: FakeClient) => c.snapshots.reduce((n, s) => n + JSON.stringify(s).length, 0)
    expect(bytes(b)).toBeLessThan(bytes(a))
    // 두 사람이 보는 플레이어 위치는 방식과 무관하게 같다.
    expect(vb.players).toEqual(va.players)
  })
})

describe('폭탄 배송: 방 안에서의 흐름', () => {
  it('전달은 방 사건으로 모두에게 가고, 낡은 버전은 거절되며, 폭발 시각에 라운드가 끝난다', () => {
    const { clock, clients } = play('bomb')
    const bomb = () => (clients[0]!.state!.room.round!.game as BombView).bomb!
    const first = bomb()
    const holder = clients.find((c) => c.seat === first.owner)!
    const other = clients.find((c) => c.seat !== first.owner)!
    const pass = (c: FakeClient, version: number, to: number) =>
      c.cmd('game.input', { kind: 'pass', bombId: first.bombId, version, targetSeat: to }, { roundId: c.roundId })
    expect(pass(holder, 0, other.seat)).toMatchObject({ ok: false, code: 'COOLDOWN' })
    clock.advance(500)
    const rev = other.state!.room.rev
    expect(pass(holder, 0, other.seat).ok).toBe(true)
    expect(other.state!.room.rev).toBe(rev + 1)
    expect(bomb()).toMatchObject({ owner: other.seat, version: 1, explodeAtMs: first.explodeAtMs })
    // 이전 소유자가 낡은 버전으로 다시 보낸다.
    expect(pass(holder, 0, other.seat)).toMatchObject({ ok: false, code: 'VERSION_MISMATCH' })
    clock.advance(4_500)
    expect(holder.state!.room.phase).toBe('ROUND_RESULT')
    const result = holder.state!.room.match!.results[0]!
    expect(result.placements.find((p) => p.seat === other.seat)!.rank).toBe(2)
    expect(result.placements.find((p) => p.seat === holder.seat)!.rank).toBe(1)
    // 폭발 뒤 도착한 전달은 살리지 않는다.
    expect(pass(other, 1, holder.seat).ok).toBe(false)
    expect(other.state!.room.match).toEqual(holder.state!.room.match)
  })
})
