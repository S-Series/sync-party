import { PROTOCOL_VERSION, applyServerMessage, type ClientMessage, type ClientRoom, type ServerMessage } from '@sync-party/protocol'
import { VirtualClock } from '@sync-party/sim'
import { describe, expect, it } from 'vitest'
import { Room } from './room'
import { DEFAULT_TIMINGS as T } from './timings'

/** 소켓 없이 방에 붙는 가짜 참가자. 받은 메시지를 실제 클라이언트와 같은 함수로 적용한다. */
class FakeClient {
  seat = 0
  state: ClientRoom | null = null
  received: ServerMessage[] = []
  results: Extract<ServerMessage, { type: 'cmd.result' }>[] = []
  private requestCounter = 0

  constructor(private readonly room: Room, readonly name: string) {}

  send = (message: ServerMessage) => {
    this.received.push(message)
    if (message.type === 'cmd.result') this.results.push(message)
    this.state = applyServerMessage(this.state, message).state
  }

  join() {
    const out = this.room.join(this, this.name)
    if (out.ok) this.seat = out.seat
    return out
  }

  cmd(type: ClientMessage['type'], payload: unknown = {}, extra: Record<string, unknown> = {}) {
    this.room.handle(this.seat, { v: PROTOCOL_VERSION, type, payload, ...extra } as ClientMessage)
    return this.results.at(-1)!.payload
  }

  ack() {
    return this.cmd('intro.ack', {}, { roundId: this.state!.room.round!.roundId })
  }

  press(requestId = `r${++this.requestCounter}`, roundId = this.state!.room.round?.roundId) {
    return this.cmd('game.input', { kind: 'press' }, { roundId, requestId })
  }
}

function setup(names = ['소라', '여울'], devMode = false) {
  const clock = new VirtualClock(1_000)
  const closed: string[] = []
  const room = new Room('TESTAA', clock, T, { onClosed: (r) => closed.push(r.code), nextSeed: () => 7, devMode, gameOrder: ['dummy', 'dummy'] })
  const clients = names.map((n) => new FakeClient(room, n))
  for (const c of clients) expect(c.join().ok).toBe(true)
  return { clock, room, clients, closed }
}

function readyAll(clients: FakeClient[]) {
  for (const c of clients) expect(c.cmd('room.ready', { ready: true }).ok).toBe(true)
}

/** INTRO 응답 -> 카운트다운 -> PLAY 진입까지 진행한다. */
function toPlay(clock: VirtualClock, clients: FakeClient[]) {
  for (const c of clients) expect(c.ack().ok).toBe(true)
  clock.advance(T.introMs)
  expect(clients[0]!.state!.room.phase).toBe('COUNTDOWN')
  clock.advance(T.countdownMs)
  expect(clients[0]!.state!.room.phase).toBe('PLAY')
}

describe('Room: 입장과 시작', () => {
  it('입장 순서대로 가장 작은 빈 좌석을 주고 두 화면의 상태가 같다', () => {
    const { clients } = setup(['소라', '여울', '노을'])
    expect(clients.map((c) => c.seat)).toEqual([1, 2, 3])
    expect(clients[0]!.state!.room).toEqual(clients[2]!.state!.room)
    expect(clients[0]!.state!.room.hostSeat).toBe(1)
  })

  it('Q01 8명이 찬 방에는 더 들어갈 수 없고 좌석은 모두 고유하다', () => {
    const { room, clients } = setup(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'])
    const a = new FakeClient(room, 'p8')
    const b = new FakeClient(room, 'p9')
    expect(a.join().ok).toBe(true)
    const late = b.join()
    expect(late.ok === false && late.result.code).toBe('ROOM_FULL')
    expect(new Set([...clients, a].map((c) => c.seat)).size).toBe(8)
  })

  it('닉네임 중복과 길이 오류를 거절한다', () => {
    const { room } = setup()
    const dup = new FakeClient(room, ' 소라 ').join()
    expect(dup.ok === false && dup.result.code).toBe('NICKNAME_TAKEN')
    const short = new FakeClient(room, 'a').join()
    expect(short.ok === false && short.result.code).toBe('BAD_NICKNAME')
  })

  it('Q02 준비 안 된 사람이 있거나 방장이 아니면 LOBBY를 유지하고 이유를 돌려준다', () => {
    const { room, clients } = setup()
    const [host, guest] = clients as [FakeClient, FakeClient]
    host.cmd('room.ready', { ready: true })
    expect(host.cmd('match.start')).toMatchObject({
      ok: false,
      code: 'NOT_READY',
      message: '여울 님이 준비하면 시작할 수 있어요.',
    })
    guest.cmd('room.ready', { ready: true })
    expect(guest.cmd('match.start')).toMatchObject({ ok: false, code: 'NOT_HOST' })
    expect(room.currentPhase).toBe('LOBBY')
  })

  it('Q03 방장이 시작을 연속으로 눌러도 경기는 하나만 생긴다', () => {
    const { clients } = setup()
    readyAll(clients)
    const host = clients[0]!
    expect(host.cmd('match.start').ok).toBe(true)
    expect(host.cmd('match.start')).toMatchObject({ ok: false, code: 'WRONG_PHASE' })
    expect(host.state!.room.match!.matchId).toBe('TESTAA-M1')
    const intros = host.received.filter(
      (m) => m.type === 'room.event' && m.payload.event.kind === 'phase.changed' && m.payload.event.phase === 'INTRO',
    )
    expect(intros).toHaveLength(1)
  })

  it('경기 중에는 새 참가자를 받지 않는다', () => {
    const { room, clients } = setup()
    readyAll(clients)
    clients[0]!.cmd('match.start')
    const late = new FakeClient(room, '구름').join()
    expect(late.ok === false && late.result.code).toBe('ROOM_IN_PROGRESS')
  })
})

describe('Room: 더미 라운드', () => {
  it('서버가 정한 시작 시각 하나를 두 클라이언트가 똑같이 받는다', () => {
    const { clock, clients } = setup()
    readyAll(clients)
    clients[0]!.cmd('match.start')
    for (const c of clients) c.ack()
    clock.advance(T.introMs)
    const [a, b] = clients.map((c) => c.state!.room.round!)
    expect(a!.startAtMs).toBe(clock.now() + T.countdownMs)
    expect(b!.startAtMs).toBe(a!.startAtMs)
  })

  it('시작 전 입력은 거절되고, 수신 순서대로 순위가 정해지며 두 결과표가 일치한다', () => {
    const { clock, clients } = setup()
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    for (const c of clients) c.ack()
    clock.advance(T.introMs)
    expect(a.press('early')).toMatchObject({ ok: false, code: 'WRONG_PHASE' })
    clock.advance(T.countdownMs)

    clock.advance(180)
    expect(b.press().ok).toBe(true)
    // 진행 중에는 상대 기록이 보이지 않는다.
    expect(a.state!.room.round!.game).toEqual({ pressed: [2], times: {} })
    clock.advance(40)
    expect(a.press().ok).toBe(true)

    expect(a.state!.room.phase).toBe('ROUND_RESULT')
    const result = a.state!.room.match!.results[0]!
    expect(result.placements).toEqual([
      { seat: 1, rank: 2, reason: 'OK' },
      { seat: 2, rank: 1, reason: 'OK' },
    ])
    expect(result.points).toEqual({ 1: 2, 2: 4 })
    expect(a.state!.room.match).toEqual(b.state!.room.match)
    expect(a.state!.room.rev).toBe(b.state!.room.rev)
  })

  it('Q08 같은 요청을 다시 보내면 처음 응답만 돌려주고 상태와 rev는 그대로다', () => {
    const { clock, room, clients } = setup(['소라', '여울', '노을'])
    readyAll(clients)
    clients[0]!.cmd('match.start')
    toPlay(clock, clients)
    clock.advance(100)
    const a = clients[0]!
    expect(a.press('same-id').ok).toBe(true)
    const rev = room.currentRev
    clock.advance(50)
    expect(a.press('same-id').ok).toBe(true)
    expect(room.currentRev).toBe(rev)
    // 같은 ID에 본문이 다르면 거절한다.
    expect(a.cmd('game.input', { kind: 'other' }, { roundId: a.state!.room.round!.roundId, requestId: 'same-id' }))
      .toMatchObject({ ok: false, code: 'REQUEST_CONFLICT' })
    // 새 ID로 다시 눌러도 기록은 바뀌지 않는다.
    expect(a.press('new-id')).toMatchObject({ ok: false, code: 'ALREADY_PRESSED' })
    expect((a.state!.room.round!.game as { times: Record<number, number> }).times[1]).toBe(100)
  })

  it('제한 시간까지 안 누른 사람은 0점이고, 마감 시각의 입력은 살리지 않는다', () => {
    const { clock, clients } = setup()
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    toPlay(clock, clients)
    clock.advance(300)
    a.press()
    const roundId = a.state!.room.round!.roundId
    clock.advance(10_000 - 300)
    expect(a.state!.room.phase).toBe('ROUND_RESULT')
    expect(b.press('late', roundId)).toMatchObject({ ok: false })
    expect(a.state!.room.match!.results[0]!.points).toEqual({ 1: 4, 2: 0 })
  })

  it('안내 응답이 없는 사람이 있으면 추가로 기다리고, 참가자가 부족하면 무효 라운드가 된다', () => {
    const { clock, clients } = setup()
    const [a] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    a.ack()
    clock.advance(T.introMs)
    expect(a.state!.room.phase).toBe('INTRO')
    clock.advance(T.introGraceMs)
    expect(a.state!.room.phase).toBe('ROUND_RESULT')
    expect(a.state!.room.match!.results[0]).toMatchObject({ voided: true, points: { 1: 0, 2: 0 } })
  })

  it('늦게 응답하면 추가 대기 중에 바로 카운트다운으로 넘어간다', () => {
    const { clock, clients } = setup()
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    a.ack()
    clock.advance(T.introMs + 500)
    b.ack()
    expect(a.state!.room.phase).toBe('COUNTDOWN')
  })
})

describe('Room: 결과 한 번만 기록, 두 번째 경기', () => {
  function playRound(clock: VirtualClock, clients: FakeClient[], order: number[]) {
    toPlay(clock, clients)
    for (const i of order) {
      clock.advance(100)
      expect(clients[i]!.press().ok).toBe(true)
    }
  }

  it('한 경기(더미 2라운드)를 끝내면 FINAL에서 누적표가 일치한다', () => {
    const { clock, clients } = setup()
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs)
    expect(a.state!.room.phase).toBe('INTRO')
    expect(a.state!.room.round!.roundId).toBe('TESTAA-M1-2')
    playRound(clock, clients, [1, 0])
    clock.advance(T.roundResultMs)
    expect(a.state!.room.phase).toBe('FINAL')
    expect(a.state!.room.match!.totals).toEqual({ 1: 6, 2: 6 })
    expect(b.state!.room).toEqual(a.state!.room)
  })

  it('같은 라운드 결과를 서버에 다시 기록해도 점수가 늘지 않는다', () => {
    const { clock, room, clients } = setup()
    readyAll(clients)
    clients[0]!.cmd('match.start')
    playRound(clock, clients, [0, 1])
    const result = clients[0]!.state!.room.match!.results[0]!
    expect(room.recordResult(result)).toBe(false)
    expect(room.view(1).match!.totals).toEqual({ 1: 4, 2: 2 })
  })

  it('Q04 이전 라운드 ID로 보낸 입력은 STALE_ROUND', () => {
    const { clock, room, clients } = setup()
    const a = clients[0]!
    readyAll(clients)
    a.cmd('match.start')
    const oldRound = a.state!.room.round!.roundId
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs)
    toPlay(clock, clients)
    const rev = room.currentRev
    expect(a.press('old', oldRound)).toMatchObject({ ok: false, code: 'STALE_ROUND' })
    expect(room.currentRev).toBe(rev)
  })

  it('Q16 재경기는 새 경기 ID로 시작하고 이전 점수·입력·타이머를 쓰지 않는다', () => {
    const { clock, room, clients } = setup()
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs)
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs)
    const firstMatchRound = 'TESTAA-M1-2'

    expect(b.cmd('match.return')).toMatchObject({ ok: false, code: 'NOT_HOST' })
    expect(a.cmd('match.return').ok).toBe(true)
    expect(a.state!.room.phase).toBe('LOBBY')
    expect(a.state!.room.match).toBeNull()
    expect(a.state!.room.seats.every((s) => !s.ready)).toBe(true)
    // FINAL의 30초 자동 복귀 타이머가 해제됐다.
    expect(room.pendingPhaseTimers).toBe(0)
    clock.advance(T.finalMs * 2)
    expect(a.state!.room.phase).toBe('LOBBY')

    readyAll(clients)
    expect(a.cmd('match.start').ok).toBe(true)
    expect(a.state!.room.match).toMatchObject({ matchId: 'TESTAA-M2', totals: { 1: 0, 2: 0 }, results: [] })
    toPlay(clock, clients)
    expect(a.press('x', firstMatchRound)).toMatchObject({ ok: false, code: 'STALE_ROUND' })
    clock.advance(100)
    expect(b.press().ok).toBe(true)
    clock.advance(50)
    expect(a.press().ok).toBe(true)
    expect(a.state!.room.match!.totals).toEqual({ 1: 2, 2: 4 })
    expect(b.state!.room).toEqual(a.state!.room)
  })

  it('방장이 돌아가지 않으면 30초 뒤 자동으로 대기실로 간다', () => {
    const { clock, clients } = setup()
    readyAll(clients)
    clients[0]!.cmd('match.start')
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs)
    playRound(clock, clients, [0, 1])
    clock.advance(T.roundResultMs + T.finalMs)
    expect(clients[1]!.state!.room.phase).toBe('LOBBY')
  })
})

describe('Room: 이탈', () => {
  it('대기실에서 방장이 나가면 가장 낮은 좌석이 방장이 되고 좌석이 빈다', () => {
    const { room, clients } = setup(['소라', '여울', '노을'])
    room.disconnect(1)
    expect(clients[1]!.state!.room.hostSeat).toBe(2)
    expect(clients[1]!.state!.room.seats.map((s) => s.seat)).toEqual([2, 3])
    const again = new FakeClient(room, '구름')
    again.join()
    expect(again.seat).toBe(1)
  })

  it('경기 중 한 명이 끊기면 라운드는 계속 판정하고 다음 라운드는 열지 않고 중단한다', () => {
    const { clock, room, clients } = setup()
    const [a] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start')
    toPlay(clock, clients)
    room.disconnect(2)
    expect(a.state!.room.seats[1]).toMatchObject({ seat: 2, connected: false })
    clock.advance(100)
    a.press()
    clock.advance(10_000)
    expect(a.state!.room.match!.results[0]!.points).toEqual({ 1: 4, 2: 0 })
    clock.advance(T.roundResultMs)
    expect(a.state!.room.phase).toBe('FINAL')
    expect(a.state!.room.match!.aborted).toBe(true)
  })

  it('모두 나가면 방을 닫고 타이머를 전부 해제한다', () => {
    const { clock, room, clients, closed } = setup()
    readyAll(clients)
    clients[0]!.cmd('match.start')
    room.disconnect(1)
    room.disconnect(2)
    expect(room.isClosed).toBe(true)
    expect(closed).toEqual(['TESTAA'])
    expect(clock.pendingTimers).toBe(0)
  })

  it('방치된 대기실은 15분 뒤 닫힌다', () => {
    const { clock, room } = setup()
    clock.advance(T.lobbyIdleMs)
    expect(room.isClosed).toBe(true)
  })
})

describe('Room: 개발 모드', () => {
  it('게임 순서를 지정해 한 라운드짜리 경기를 열 수 있다', () => {
    const { clock, clients } = setup(['소라', '여울'], true)
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    expect(a.cmd('match.start', { games: ['nope'] })).toMatchObject({ ok: false, code: 'BAD_PAYLOAD' })
    expect(a.cmd('match.start', { games: ['dummy'] }).ok).toBe(true)
    expect(a.state!.room.match!.gameOrder).toEqual(['dummy'])
    toPlay(clock, clients)
    clock.advance(10)
    a.press()
    b.press()
    clock.advance(T.roundResultMs)
    expect(a.state!.room.phase).toBe('FINAL')
  })

  it('일반 모드에서는 게임 순서 지정을 거절한다', () => {
    const { room, clients } = setup()
    readyAll(clients)
    expect(clients[0]!.cmd('match.start', { games: ['dummy'] })).toMatchObject({ ok: false, code: 'DEV_ONLY' })
    expect(room.currentPhase).toBe('LOBBY')
  })
})

describe('Room: 번쩍! (게임이 예약한 시각에 방이 깨어난다)', () => {
  it('입력이 전혀 없어도 다섯 시도를 스스로 닫고 전원 기록 미달로 끝낸다', () => {
    const { clock, room, clients } = setup(['소라', '여울'], true)
    const a = clients[0]!
    readyAll(clients)
    a.cmd('match.start', { games: ['reaction'] })
    toPlay(clock, clients)
    type V = { attempt: { index: number; signalMs: number; closed: boolean } | null; history: unknown[] }
    const view = () => a.state!.room.round!.game as V
    expect(view().attempt).toMatchObject({ index: 0, closed: false })
    clock.advance(view().attempt!.signalMs + 1_500)
    expect(view().attempt).toMatchObject({ index: 0, closed: true })
    expect(view().history).toHaveLength(1)
    clock.advance(1_000)
    expect(view().attempt).toMatchObject({ index: 1, closed: false })
    clock.advance(30_000)
    expect(a.state!.room.phase).not.toBe('PLAY')
    const result = a.state!.room.match!.results[0]!
    expect(result.placements.every((p) => p.rank === null && p.reason === 'TOO_FEW_VALID')).toBe(true)
    expect(result.points).toEqual({ 1: 0, 2: 0 })
    expect((result.detail as { summary: unknown[] }).summary).toHaveLength(2)
    clock.advance(T.roundResultMs + T.finalMs)
    expect(room.pendingPhaseTimers).toBe(0)
  })

  it('신호 뒤 입력은 공식 기록(C)으로 순위를 정하고 수신 순서와 무관하다', () => {
    const { clock, clients } = setup(['소라', '여울'], true)
    const [a, b] = clients as [FakeClient, FakeClient]
    readyAll(clients)
    a.cmd('match.start', { games: ['reaction'] })
    toPlay(clock, clients)
    const startAt = a.state!.room.round!.startAtMs!
    const press = (c: FakeClient, attempt: number, reactionMs: number) =>
      c.cmd(
        'game.input',
        { kind: 'press', attempt, shownAtMs: 0, pressedAtMs: reactionMs, drawLateMs: 3, rttMs: 0 },
        { roundId: c.state!.room.round!.roundId, requestId: `${c.name}-${attempt}` },
      )
    for (let i = 0; i < 5; i++) {
      const attempt = (a.state!.room.round!.game as { attempt: { signalMs: number } }).attempt
      clock.advance(startAt + attempt.signalMs - clock.now() + 250)
      // 여울(좌석 2)의 입력이 서버에 먼저 도착하지만 로컬 반응은 소라(좌석 1)가 더 빠르다.
      expect(press(b, i, 240).ok).toBe(true)
      clock.advance(50)
      expect(press(a, i, 200).ok).toBe(true)
      clock.advance(2_500)
    }
    const result = a.state!.room.match!.results[0]!
    expect(result.placements).toEqual([
      { seat: 1, rank: 1, reason: 'OK' },
      { seat: 2, rank: 2, reason: 'OK' },
    ])
    expect(b.state!.room.match).toEqual(a.state!.room.match)
  })
})
