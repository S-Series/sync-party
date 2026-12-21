import { DEFAULT_GAME_ORDER, GAMES, type Game } from '@sync-party/games'
import {
  MAX_SEATS,
  MIN_PLAYERS,
  PROTOCOL_VERSION,
  normalizeNickname,
  type ClientMessage,
  type MatchView,
  type Phase,
  type RejectCode,
  type RoomEvent,
  type RoomView,
  type RoundResultView,
  type RoundView,
  type SeatView,
  type ServerMessage,
} from '@sync-party/protocol'
import { SNAPSHOT_EVERY_TICKS, scoreRound, type Clock, type Placement, type TimerHandle } from '@sync-party/sim'
import type { Timings } from './timings'

/** 방이 참가자에게 말하는 통로. 실제 소켓이든 테스트용 가짜든 상관없다. */
export interface Connection {
  send(message: ServerMessage): void
}

export type RoomLogEntry = {
  atMs: number
  room: string
  rev: number
  event: string
  [key: string]: unknown
}

export type RoomHooks = {
  onClosed?: (room: Room) => void
  /** 실험·디버깅용 기록. 참가자는 좌석 번호로만 남긴다. */
  log?: (entry: RoomLogEntry) => void
  /** 라운드 시드. 테스트에서 고정한다. */
  nextSeed?: () => number
  /** 개발 모드. 게임 순서 지정 같은 시험용 명령을 허용한다. */
  devMode?: boolean
  /** 기본 게임 순서. 없으면 등록표의 기본값을 쓴다. */
  gameOrder?: string[]
}

type Seat = {
  seat: number
  nickname: string
  ready: boolean
  connected: boolean
  conn: Connection | null
}

type Match = {
  matchId: string
  roster: number[]
  n: number
  gameOrder: string[]
  /** 결과의 단일 기록 지점. 키는 roundId이며 이미 있으면 다시 쓰지 않는다. */
  results: Map<string, RoundResultView>
  totals: Record<number, number>
  aborted: boolean
  /** 단발 명령 재시도 캐시. 키는 seat:roundId:requestId */
  commandCache: Map<string, { body: string; response: CmdResult }>
}

type Round = {
  roundId: string
  gameId: string
  index: number
  seed: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  game: Game<any, unknown>
  acked: Set<number>
  participants: number[] | null
  startAtMs: number | null
  deadlineAtMs: number | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  state: any
  introMinElapsed: boolean
  /** 고정 틱 게임의 현재 틱 */
  tick: number
}

type CmdResult = { ok: boolean; code?: RejectCode; message?: string }

const OK: CmdResult = { ok: true }
const MAX_COMMAND_CACHE = 2_000

/**
 * 방 하나의 상태를 혼자 쓰는 주인.
 * 모든 입력과 타이머는 이 객체의 메서드를 동기적으로 한 번에 하나씩 실행하므로
 * 방 안의 사건 순서는 메서드가 불린 순서로 정해진다. 사건마다 rev가 1씩 오른다.
 */
export class Room {
  readonly code: string
  private phase: Phase = 'LOBBY'
  private phaseEndsAtMs: number | null = null
  private rev = 0
  private hostSeat = 0
  private readonly seats = new Map<number, Seat>()
  private match: Match | null = null
  private round: Round | null = null
  private matchCounter = 0
  /** 현재 단계가 건 타이머들. 단계가 바뀌면 전부 해제한다. */
  private phaseTimers: TimerHandle[] = []
  private idleTimer: TimerHandle | null = null
  /** 현재 게임이 예약한 다음 사건 타이머 */
  private gameTimer: TimerHandle | null = null

  constructor(
    code: string,
    private readonly clock: Clock,
    private readonly timings: Timings,
    private readonly hooks: RoomHooks = {},
  ) {
    this.code = code
    this.touch()
  }

  // ------------------------------------------------------------------ 조회

  get currentPhase(): Phase {
    return this.phase
  }
  get currentRev(): number {
    return this.rev
  }
  get isClosed(): boolean {
    return this.phase === 'CLOSED'
  }
  get seatCount(): number {
    return this.seats.size
  }
  get pendingPhaseTimers(): number {
    return this.phaseTimers.length + (this.gameTimer ? 1 : 0)
  }

  // ------------------------------------------------------------------ 입장·이탈

  join(conn: Connection, rawNickname: string): { ok: true; seat: number } | { ok: false; result: CmdResult } {
    if (this.phase === 'CLOSED') return fail('ROOM_NOT_FOUND', '이미 닫힌 방이에요. 새 방을 만들어 주세요.')
    if (this.phase !== 'LOBBY') return fail('ROOM_IN_PROGRESS', '경기가 진행 중이라 지금은 들어갈 수 없어요.')
    if (this.seats.size >= MAX_SEATS) return fail('ROOM_FULL', '방이 가득 찼어요. (최대 8명)')
    const nickname = normalizeNickname(rawNickname)
    if (!nickname) return fail('BAD_NICKNAME', '닉네임은 2~10자로 입력해 주세요.')
    for (const s of this.seats.values()) {
      if (s.nickname === nickname) return fail('NICKNAME_TAKEN', '같은 닉네임이 이미 있어요.')
    }
    let seatNo = 1
    while (this.seats.has(seatNo)) seatNo++
    const seat: Seat = { seat: seatNo, nickname, ready: false, connected: true, conn }
    this.seats.set(seatNo, seat)
    const first = this.seats.size === 1
    if (first) this.hostSeat = seatNo
    this.touch()
    // 새 참가자는 사건을 적용한 뒤의 전체 상태를 받고, 기존 참가자는 사건만 받는다.
    this.emit({ kind: 'seat.joined', seat: toSeatView(seat) }, { except: seatNo })
    this.sendFull(seatNo)
    return { ok: true, seat: seatNo }
  }

  /** 자발적 퇴장. 로비에서는 좌석을 비우고, 경기 중에는 연결 끊김과 같게 처리한다. */
  leave(seatNo: number): void {
    this.dropSeat(seatNo)
  }

  /** 소켓이 끊겼다. (재접속 유예와 토큰 복귀는 아직 구현 전이다.) */
  disconnect(seatNo: number): void {
    this.dropSeat(seatNo)
  }

  /** 아무도 앉지 못한 방을 정리한다. */
  closeIfEmpty(): void {
    if (this.seats.size === 0) this.close('EMPTY')
  }

  private dropSeat(seatNo: number): void {
    const seat = this.seats.get(seatNo)
    if (!seat || this.phase === 'CLOSED') return
    seat.conn = null
    if (this.phase === 'LOBBY') {
      this.seats.delete(seatNo)
      this.emit({ kind: 'seat.left', seat: seatNo })
    } else {
      if (!seat.connected) return
      seat.connected = false
      this.emit({ kind: 'seat.connection', seat: seatNo, connected: false })
      // 진행 중인 게임에도 알린다(전달 대상 제외, 이동 입력 정지 등).
      const round = this.round
      if (this.phase === 'PLAY' && round?.game.presence && round.participants?.includes(seatNo)) {
        const nowMs = this.clock.now() - round.startAtMs!
        round.state = round.game.presence(round.state, seatNo, false, { tick: round.tick, nowMs })
        this.emitGameEvent(round)
      }
    }
    const connected = this.connectedSeats()
    if (connected.length === 0) {
      this.close('EMPTY')
      return
    }
    if (this.hostSeat === seatNo) {
      this.hostSeat = connected[0]!
      this.emit({ kind: 'host.changed', hostSeat: this.hostSeat })
    }
  }

  // ------------------------------------------------------------------ 명령

  /** 연결이 확인된 좌석의 메시지 한 건을 처리한다. */
  handle(seatNo: number, message: ClientMessage): void {
    const seat = this.seats.get(seatNo)
    if (!seat || this.phase === 'CLOSED') return
    this.touch()
    switch (message.type) {
      case 'room.ready':
        return this.reply(seatNo, message, this.setReady(seat, message.payload.ready))
      case 'match.start':
        return this.reply(seatNo, message, this.startMatch(seatNo, message.payload.games))
      case 'match.return':
        return this.reply(seatNo, message, this.returnToLobby(seatNo))
      case 'intro.ack':
        return this.reply(seatNo, message, this.ackIntro(seatNo, message.roundId))
      case 'game.input':
        return this.reply(seatNo, message, this.gameInput(seatNo, message))
      case 'move.batch':
        return this.moveInput(seatNo, message)
      case 'state.request':
        return this.sendFull(seatNo)
      case 'room.leave':
        return this.leave(seatNo)
      default:
        return
    }
  }

  private setReady(seat: Seat, ready: boolean): CmdResult {
    if (this.phase !== 'LOBBY') return reject('WRONG_PHASE', '대기실에서만 준비 상태를 바꿀 수 있어요.')
    if (seat.ready !== ready) {
      seat.ready = ready
      this.emit({ kind: 'seat.ready', seat: seat.seat, ready })
    }
    return OK
  }

  private startMatch(seatNo: number, games?: string[]): CmdResult {
    // 연속 클릭은 두 번째부터 WRONG_PHASE가 되어 경기 ID가 하나만 생긴다. (Q03)
    if (this.phase !== 'LOBBY') return reject('WRONG_PHASE', '이미 경기가 시작됐어요.')
    if (seatNo !== this.hostSeat) return reject('NOT_HOST', '방장만 시작할 수 있어요.')
    if (this.seats.size < MIN_PLAYERS) {
      return reject('NOT_ENOUGH_PLAYERS', '두 명 이상 모이면 시작할 수 있어요.')
    }
    const waiting = [...this.seats.values()].filter((s) => !s.ready)
    if (waiting.length > 0) {
      const names = waiting.map((s) => s.nickname).join(', ')
      return reject('NOT_READY', `${names} 님이 준비하면 시작할 수 있어요.`)
    }
    if (games) {
      if (!this.hooks.devMode) return reject('DEV_ONLY', '게임 순서 지정은 개발 모드에서만 쓸 수 있어요.')
      const unknown = games.find((id) => !GAMES[id])
      if (unknown) return reject('BAD_PAYLOAD', `등록되지 않은 게임이에요: ${unknown}`)
    }
    const roster = [...this.seats.keys()].sort((a, b) => a - b)
    this.matchCounter++
    this.match = {
      matchId: `${this.code}-M${this.matchCounter}`,
      roster,
      n: roster.length,
      gameOrder: [...(games ?? this.hooks.gameOrder ?? DEFAULT_GAME_ORDER)],
      results: new Map(),
      totals: Object.fromEntries(roster.map((s) => [s, 0])),
      aborted: false,
      commandCache: new Map(),
    }
    this.enterIntro(0)
    return OK
  }

  private returnToLobby(seatNo: number): CmdResult {
    if (this.phase !== 'FINAL') return reject('WRONG_PHASE', '최종 결과 화면에서만 돌아갈 수 있어요.')
    if (seatNo !== this.hostSeat) return reject('NOT_HOST', '방장만 대기실로 돌아갈 수 있어요.')
    this.enterLobby()
    return OK
  }

  private ackIntro(seatNo: number, roundId: string | undefined): CmdResult {
    const round = this.round
    if (!round || roundId !== round.roundId) return reject('STALE_ROUND')
    if (this.phase !== 'INTRO') return reject('WRONG_PHASE')
    if (!this.match!.roster.includes(seatNo)) return reject('NOT_PARTICIPANT')
    if (!round.acked.has(seatNo)) {
      round.acked.add(seatNo)
      this.emit({ kind: 'intro.acked', seat: seatNo })
      if (round.introMinElapsed && this.allConnectedAcked()) this.enterCountdown()
    }
    return OK
  }

  private gameInput(seatNo: number, message: Extract<ClientMessage, { type: 'game.input' }>): CmdResult {
    // 입력이 도착한 순간의 시각을 먼저 찍는다.
    const arrivedAtMs = this.clock.now()
    const round = this.round
    const match = this.match
    if (!round || !match || message.roundId !== round.roundId) return reject('STALE_ROUND')
    if (!message.requestId) return reject('BAD_PAYLOAD', 'requestId가 필요해요.')

    // 같은 요청 ID와 본문이면 처음 응답을 그대로 돌려주고 상태는 건드리지 않는다.
    const cacheKey = `${seatNo}:${round.roundId}:${message.requestId}`
    const body = JSON.stringify(message.payload ?? null)
    const cached = match.commandCache.get(cacheKey)
    if (cached) return cached.body === body ? cached.response : reject('REQUEST_CONFLICT')

    const response = this.applyGameInput(seatNo, round, message.payload, arrivedAtMs)
    if (match.commandCache.size < MAX_COMMAND_CACHE) {
      match.commandCache.set(cacheKey, { body, response })
    }
    return response
  }

  /** 이동 입력. 대기열에 넣기만 하고 응답하지 않는다. 반영 여부는 스냅샷의 ack로 알린다. */
  private moveInput(seatNo: number, message: Extract<ClientMessage, { type: 'move.batch' }>): void {
    const round = this.round
    if (!round || this.phase !== 'PLAY' || message.roundId !== round.roundId) return
    if (!round.game.tickHz || !round.participants?.includes(seatNo)) return
    const at = { tick: round.tick, nowMs: this.clock.now() - round.startAtMs! }
    round.state = round.game.input(round.state, seatNo, { kind: 'move', ...message.payload }, at).state
  }

  private applyGameInput(seatNo: number, round: Round, payload: unknown, arrivedAtMs: number): CmdResult {
    if (this.phase !== 'PLAY' || round.startAtMs === null) return reject('WRONG_PHASE', '아직 시작 전이에요.')
    if (!round.participants?.includes(seatNo)) return reject('NOT_PARTICIPANT')
    const at = { tick: round.tick, nowMs: arrivedAtMs - round.startAtMs }
    // 도착 시각 이하의 만료 사건을 먼저 처리한다. 타이머 콜백이 늦어도 마감 뒤 입력은 살리지 않는다.
    // (고정 틱 게임은 틱 루프만 시간을 진행시킨다.)
    const advanced = round.game.tickHz ? round.state : round.game.advance(round.state, at)
    const expired = advanced !== round.state
    round.state = advanced
    const outcome = round.game.input(round.state, seatNo, payload, at)
    round.state = outcome.state
    if (outcome.ok) this.log('game.input', { seat: seatNo, round: round.roundId, elapsedMs: at.nowMs })
    if (outcome.ok || expired) this.emitGameEvent(round)
    const placements = round.game.result(round.state)
    if (placements) this.finishRound(round, placements, false)
    else if (!round.game.tickHz) this.armGameTimer(round)
    return outcome.ok ? OK : reject(outcome.code)
  }

  // ------------------------------------------------------------------ 단계 전이

  private enterIntro(index: number): void {
    const match = this.match!
    if (this.connectedRoster().length < MIN_PLAYERS) {
      match.aborted = true
      this.enterFinal()
      return
    }
    const gameId = match.gameOrder[index]!
    const game = GAMES[gameId]
    if (!game) throw new Error(`unknown game: ${gameId}`)
    const round: Round = {
      roundId: `${match.matchId}-${index + 1}`,
      gameId,
      index,
      seed: this.hooks.nextSeed?.() ?? ((Math.random() * 0xffffffff) >>> 0 || 1),
      game,
      acked: new Set(),
      participants: null,
      startAtMs: null,
      deadlineAtMs: null,
      state: null,
      introMinElapsed: false,
      tick: 0,
    }
    this.round = round
    this.setPhase('INTRO', this.timings.introMs)
    this.schedule(this.timings.introMs, () => {
      round.introMinElapsed = true
      if (this.allConnectedAcked()) this.enterCountdown()
      else this.schedule(this.timings.introGraceMs, () => this.enterCountdown())
    })
  }

  private enterCountdown(): void {
    const round = this.round!
    const participants = this.connectedRoster().filter((s) => round.acked.has(s))
    round.participants = participants
    if (participants.length < MIN_PLAYERS) {
      // 참가자 부족: 무효 라운드, 모두 0점.
      const placements = this.match!.roster.map((seat) => ({ seat, rank: null, reason: 'VOID' }))
      this.finishRound(round, placements, true)
      return
    }
    // 서버가 정한 하나의 시작 시각. 모든 클라이언트가 이 값을 자기 시계로 환산해 쓴다.
    round.startAtMs = this.clock.now() + this.timings.countdownMs
    round.deadlineAtMs = round.startAtMs + round.game.limitMs
    round.state = round.game.init(participants, round.seed)
    this.setPhase('COUNTDOWN', this.timings.countdownMs)
    this.schedule(this.timings.countdownMs, () => this.enterPlay())
  }

  private enterPlay(): void {
    const round = this.round!
    this.setPhase('PLAY', round.deadlineAtMs! - this.clock.now(), round.deadlineAtMs)
    if (round.game.tickHz) this.runTicks(round)
    else this.armGameTimer(round)
  }

  /**
   * 고정 틱 루프 (기획서 19장). 목표 틱 = floor(경과 ms × 틱수 ÷ 1,000).
   * 한 번에 최대 5틱을 따라잡고 나머지는 다음 루프로 넘긴다. 틱을 건너뛰지 않는다.
   * 3틱마다 참가자별 위치 스냅샷을 보낸다.
   */
  private runTicks(round: Round): void {
    this.gameTimer = null
    if (this.round !== round || this.phase !== 'PLAY') return
    const hz = round.game.tickHz!
    const elapsedMs = this.clock.now() - round.startAtMs!
    // 부동소수 오차로 예약한 틱 시각이 한 틱 모자라게 계산되지 않도록 아주 작은 여유를 둔다.
    const target = Math.floor((elapsedMs * hz) / 1000 + 1e-6)
    const until = Math.min(target, round.tick + 5)
    while (round.tick < until) {
      round.tick++
      round.state = round.game.advance(round.state, { tick: round.tick, nowMs: (round.tick * 1000) / hz })
      const placements = round.game.result(round.state)
      if (placements) {
        this.finishRound(round, placements, false)
        return
      }
      if (round.tick % SNAPSHOT_EVERY_TICKS === 0) this.sendSnapshots(round)
    }
    const nextAtMs = round.startAtMs! + ((round.tick + 1) * 1000) / hz
    this.gameTimer = this.clock.setTimeout(() => this.runTicks(round), Math.max(0, nextAtMs - this.clock.now()))
  }

  private sendSnapshots(round: Round): void {
    for (const seat of this.seats.values()) {
      seat.conn?.send({
        v: PROTOCOL_VERSION,
        type: 'state.snapshot',
        payload: { roundId: round.roundId, tick: round.tick, rev: this.rev, game: round.game.view(round.state, seat.seat) },
      })
    }
  }

  /** 게임이 알려 준 다음 사건 시각에 타이머를 건다. 한 번에 하나만 유지한다. */
  private armGameTimer(round: Round): void {
    if (this.gameTimer) this.clock.clearTimeout(this.gameTimer)
    this.gameTimer = null
    const wakeMs = round.game.nextWakeMs(round.state)
    if (wakeMs === null || this.phase !== 'PLAY') return
    const delay = round.startAtMs! + wakeMs - this.clock.now()
    this.gameTimer = this.clock.setTimeout(() => {
      this.gameTimer = null
      if (this.round !== round || this.phase !== 'PLAY') return
      // 콜백이 늦게 불려도 최소한 예약한 시각까지는 진행한다.
      const nowMs = Math.max(this.clock.now() - round.startAtMs!, wakeMs)
      const next = round.game.advance(round.state, { tick: 0, nowMs })
      const changed = next !== round.state
      round.state = next
      if (changed) this.emitGameEvent(round)
      const placements = round.game.result(round.state)
      if (placements) this.finishRound(round, placements, false)
      else this.armGameTimer(round)
    }, delay)
  }

  private finishRound(round: Round, gamePlacements: Placement[], voided: boolean): void {
    const match = this.match!
    if (match.results.has(round.roundId)) return
    // 게임이 모르는 사람(안내 응답 누락 등)은 기록 없음으로 채운다.
    const placements = match.roster.map(
      (seat) =>
        gamePlacements.find((p) => p.seat === seat) ?? { seat, rank: null, reason: 'NOT_PARTICIPATING' },
    )
    const points = scoreRound(placements, match.n)
    const result: RoundResultView = {
      roundId: round.roundId,
      gameId: round.gameId,
      index: round.index,
      voided,
      placements,
      points,
      detail: round.state === null ? null : round.game.view(round.state, null),
    }
    this.recordResult(result)
    this.emit({ kind: 'round.result', result, totals: { ...match.totals } })
    this.setPhase('ROUND_RESULT', this.timings.roundResultMs)
    const next = round.index + 1
    this.schedule(this.timings.roundResultMs, () => {
      if (next < match.gameOrder.length) this.enterIntro(next)
      else this.enterFinal()
    })
  }

  /** 경기 ID + 라운드 번호당 한 번만 점수를 더한다. 다시 불려도 누적표는 그대로다. */
  recordResult(result: RoundResultView): boolean {
    const match = this.match
    if (!match || match.results.has(result.roundId)) return false
    match.results.set(result.roundId, result)
    for (const [seat, pts] of Object.entries(result.points)) {
      match.totals[Number(seat)] = (match.totals[Number(seat)] ?? 0) + pts
    }
    this.log('round.result', { round: result.roundId, points: result.points, voided: result.voided })
    return true
  }

  private enterFinal(): void {
    this.round = null
    this.setPhase('FINAL', this.timings.finalMs)
    this.schedule(this.timings.finalMs, () => this.enterLobby())
  }

  private enterLobby(): void {
    // 재경기 준비: 준비 표시와 점수를 지우고, 끊긴 좌석은 비운다.
    for (const seat of [...this.seats.values()]) {
      if (!seat.connected) this.seats.delete(seat.seat)
      else seat.ready = false
    }
    this.match = null
    this.round = null
    this.setPhase('LOBBY', null, null, true)
  }

  private close(reason: string): void {
    if (this.phase === 'CLOSED') return
    this.clearPhaseTimers()
    if (this.idleTimer) this.clock.clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.phase = 'CLOSED'
    this.log('room.closed', { reason })
    for (const seat of this.seats.values()) {
      seat.conn?.send({ v: PROTOCOL_VERSION, type: 'room.closed', payload: { reason } })
    }
    this.hooks.onClosed?.(this)
  }

  private setPhase(phase: Phase, durationMs: number | null, endsAtMs?: number | null, withSeats = false): void {
    this.clearPhaseTimers()
    this.phase = phase
    this.phaseEndsAtMs = endsAtMs !== undefined ? endsAtMs : durationMs === null ? null : this.clock.now() + durationMs
    this.emit((viewer) => ({
      kind: 'phase.changed',
      phase,
      phaseEndsAtMs: this.phaseEndsAtMs,
      match: this.matchView(),
      round: this.roundView(viewer),
      ...(withSeats ? { seats: this.seatViews() } : {}),
    }))
  }

  /** 단계에 묶인 타이머. 단계가 바뀌면 해제되므로 예전 라운드의 콜백이 새 라운드를 건드리지 못한다. */
  private schedule(delayMs: number, fn: () => void): void {
    const handle = this.clock.setTimeout(() => {
      this.phaseTimers = this.phaseTimers.filter((h) => h !== handle)
      fn()
    }, delayMs)
    this.phaseTimers.push(handle)
  }

  private clearPhaseTimers(): void {
    for (const h of this.phaseTimers) this.clock.clearTimeout(h)
    this.phaseTimers = []
    if (this.gameTimer) this.clock.clearTimeout(this.gameTimer)
    this.gameTimer = null
  }

  /** 방치된 로비는 활동 없이 15분이 지나면 닫는다. */
  private touch(): void {
    if (this.idleTimer) this.clock.clearTimeout(this.idleTimer)
    this.idleTimer = this.clock.setTimeout(() => {
      this.idleTimer = null
      if (this.phase === 'LOBBY') this.close('IDLE')
      else this.touch()
    }, this.timings.lobbyIdleMs)
  }

  // ------------------------------------------------------------------ 전송

  private emit(
    event: RoomEvent | ((viewer: number) => RoomEvent),
    opts: { except?: number } = {},
  ): void {
    this.rev++
    const serverNowMs = this.clock.now()
    const sample = typeof event === 'function' ? event(0) : event
    this.log(sample.kind, sample.kind === 'phase.changed' ? { phase: sample.phase } : {})
    for (const seat of this.seats.values()) {
      if (!seat.conn || seat.seat === opts.except) continue
      seat.conn.send({
        v: PROTOCOL_VERSION,
        type: 'room.event',
        payload: {
          rev: this.rev,
          serverNowMs,
          event: typeof event === 'function' ? event(seat.seat) : event,
        },
      })
    }
  }

  private emitGameEvent(round: Round): void {
    this.emit((viewer) => ({
      kind: 'game.event',
      roundId: round.roundId,
      game: round.game.view(round.state, viewer),
    }))
  }

  private sendFull(seatNo: number): void {
    this.seats.get(seatNo)?.conn?.send({
      v: PROTOCOL_VERSION,
      type: 'state.full',
      payload: { you: { seat: seatNo }, serverNowMs: this.clock.now(), room: this.view(seatNo) },
    })
  }

  private reply(seatNo: number, message: ClientMessage, result: CmdResult): void {
    this.seats.get(seatNo)?.conn?.send({
      v: PROTOCOL_VERSION,
      type: 'cmd.result',
      ...(message.requestId ? { requestId: message.requestId } : {}),
      payload: { forType: message.type, ...result },
    })
  }

  // ------------------------------------------------------------------ 공개 상태

  view(viewer: number): RoomView {
    return {
      code: this.code,
      rev: this.rev,
      phase: this.phase,
      phaseEndsAtMs: this.phaseEndsAtMs,
      hostSeat: this.hostSeat,
      seats: this.seatViews(),
      match: this.matchView(),
      round: this.roundView(viewer),
    }
  }

  private seatViews(): SeatView[] {
    return [...this.seats.values()].sort((a, b) => a.seat - b.seat).map(toSeatView)
  }

  private matchView(): MatchView | null {
    const m = this.match
    if (!m) return null
    return {
      matchId: m.matchId,
      roster: [...m.roster],
      n: m.n,
      gameOrder: [...m.gameOrder],
      results: [...m.results.values()],
      totals: { ...m.totals },
      aborted: m.aborted,
    }
  }

  private roundView(viewer: number): RoundView | null {
    const r = this.round
    if (!r) return null
    return {
      roundId: r.roundId,
      gameId: r.gameId,
      index: r.index,
      acked: [...r.acked].sort((a, b) => a - b),
      participants: r.participants ? [...r.participants] : null,
      startAtMs: r.startAtMs,
      deadlineAtMs: r.deadlineAtMs,
      game: r.state === null ? null : r.game.view(r.state, viewer),
    }
  }

  private connectedSeats(): number[] {
    return [...this.seats.values()]
      .filter((s) => s.connected)
      .map((s) => s.seat)
      .sort((a, b) => a - b)
  }

  private connectedRoster(): number[] {
    const roster = this.match?.roster ?? []
    return this.connectedSeats().filter((s) => roster.includes(s))
  }

  private allConnectedAcked(): boolean {
    const round = this.round
    return !!round && this.connectedRoster().every((s) => round.acked.has(s))
  }

  private log(event: string, extra: Record<string, unknown>): void {
    this.hooks.log?.({ atMs: this.clock.now(), room: this.code, rev: this.rev, event, ...extra })
  }
}

function toSeatView(s: Seat): SeatView {
  return { seat: s.seat, nickname: s.nickname, ready: s.ready, connected: s.connected }
}

function reject(code: RejectCode, message?: string): CmdResult {
  return { ok: false, code, ...(message ? { message } : {}) }
}

function fail(code: RejectCode, message: string): { ok: false; result: CmdResult } {
  return { ok: false, result: reject(code, message) }
}
