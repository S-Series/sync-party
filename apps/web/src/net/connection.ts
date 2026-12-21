import {
  PROTOCOL_VERSION,
  applyServerMessage,
  type ClientMessageType,
  type ClientRoom,
  type ServerMessage,
} from '@sync-party/protocol'
import { SYNC_WINDOW, estimateOffset, makeSample, type ClockEstimate, type ClockSample } from '@sync-party/sim'

export type LinkStatus = 'connecting' | 'open' | 'closed'

/** 주고받은 메시지 한 건. /dev 화면의 기록과 전송량 집계에 쓴다. */
export type TrafficEntry = {
  n: number
  dir: 'out' | 'in'
  type: string
  detail: string
  /** JSON을 UTF-8로 인코딩한 바이트 수 (WebSocket·TCP 헤더 제외) */
  bytes: number
  atMs: number
}

export type Traffic = {
  sentCount: number
  sentBytes: number
  recvCount: number
  recvBytes: number
  /** 최근 기록. 시계 측정·이동 입력·스냅샷처럼 잦은 메시지는 집계에만 넣고 목록에서는 뺀다. */
  recent: TrafficEntry[]
  /** 메시지 종류별 누계 */
  byType: Record<string, { count: number; bytes: number }>
}

/** 받은 위치 스냅샷 한 건 */
export type SnapshotEntry = { roundId: string; tick: number; rev: number; game: unknown; receivedAtMs: number }

const QUIET_TYPES = new Set(['clock.ping', 'clock.pong', 'move.batch', 'state.snapshot'])
const TRAFFIC_FLUSH_MS = 500

/** 시험용 추가 지연(ms). 이 연결의 송신·수신에 각각 더한다. 시계 표본에도 똑같이 적용된다. */
export type Latency = { upMs: number; downMs: number }

export type Snapshot = {
  status: LinkStatus
  traffic: Traffic
  room: ClientRoom | null
  clock: ClockEstimate | null
  /** 가장 최근에 거절된 명령. 화면에 이유를 보여 준다. */
  lastError: { forType: string; code: string; message?: string } | null
  closedReason: string | null
}

const INITIAL_PROBES = 8
const INITIAL_PROBE_GAP_MS = 150
const STEADY_PROBE_GAP_MS = 2_000
const RECENT_LIMIT = 60
const encoder = new TextEncoder()

/**
 * 서버와의 연결 하나. 화면은 이 객체의 스냅샷만 읽고 명령만 보낸다.
 * 방 상태는 protocol의 applyServerMessage가 계산하므로 봇과 브라우저의 동작이 같다.
 */
export class GameConnection {
  private ws: WebSocket | null = null
  private listeners = new Set<() => void>()
  private snapshot: Snapshot = {
    status: 'connecting',
    traffic: { sentCount: 0, sentBytes: 0, recvCount: 0, recvBytes: 0, recent: [], byType: {} },
    room: null,
    clock: null,
    lastError: null,
    closedReason: null,
  }
  private samples: ClockSample[] = []
  private probeId = 0
  private probeTimer: ReturnType<typeof setTimeout> | null = null
  private requestCounter = 0
  private latency: Latency = { upMs: 0, downMs: 0 }
  /** 지연을 줘도 메시지 순서가 뒤집히지 않도록 방향별 마지막 방출 시각을 기억한다. */
  private lastRelease = { up: 0, down: 0 }
  private trafficSeq = 0
  private disposed = false
  private dropNext = false
  private lastResultText: string | null = null

  constructor(private readonly url: string) {
    this.connect()
  }

  setLatency(latency: Latency): void {
    this.latency = { upMs: Math.max(0, latency.upMs), downMs: Math.max(0, latency.downMs) }
    // 지연 조건이 바뀌면 이전 표본은 버리고 바로 다시 잰다.
    this.samples = []
    this.update({ clock: null })
    if (this.ws?.readyState === WebSocket.OPEN) {
      if (this.probeTimer) clearTimeout(this.probeTimer)
      this.scheduleProbe(0, INITIAL_PROBES)
    }
  }

  getLatency(): Latency {
    return this.latency
  }

  // ---- 시험용 장애 주입. /dev 화면에서만 부른다. ----

  /** 다음에 오는 방 사건 한 건을 버린다. 그다음 사건에서 순번 공백을 감지하고 전체 상태를 다시 받아야 한다. */
  dropNextEvent(): void {
    this.dropNext = true
  }

  /** 마지막으로 받은 라운드 결과 메시지를 한 번 더 넣는다. 점수가 늘면 안 된다. */
  replayLastResult(): boolean {
    if (!this.lastResultText) return false
    this.onMessage(this.lastResultText, performance.now())
    return true
  }

  /** 소켓을 끊는다. 다른 참가자 화면에서 이탈 처리를 본다. */
  dropConnection(): void {
    this.ws?.close()
  }

  /** 연결을 닫고 다시는 쓰지 않는다. */
  dispose(): void {
    this.disposed = true
    if (this.probeTimer) clearTimeout(this.probeTimer)
    this.ws?.close()
    this.listeners.clear()
  }

  /** 지연을 더하되 같은 방향의 앞선 메시지보다 먼저 나가지 않게 한다. */
  private delayed(dir: 'up' | 'down', fn: () => void): void {
    const delay = dir === 'up' ? this.latency.upMs : this.latency.downMs
    const now = performance.now()
    if (delay <= 0 && this.lastRelease[dir] <= now) {
      fn()
      return
    }
    const release = Math.max(now + delay, this.lastRelease[dir])
    this.lastRelease[dir] = release
    setTimeout(() => {
      if (!this.disposed) fn()
    }, release - now)
  }

  /** 잦은 메시지의 집계는 모아 두었다가 0.5초에 한 번만 화면에 알린다. */
  private quiet: Traffic | null = null
  private quietTimer: ReturnType<typeof setTimeout> | null = null

  private record(dir: 'out' | 'in', type: string, detail: string, text: string): void {
    const bytes = encoder.encode(text).length
    const t = this.quiet ?? this.snapshot.traffic
    const isQuiet = QUIET_TYPES.has(type)
    const prev = t.byType[type] ?? { count: 0, bytes: 0 }
    const next: Traffic = {
      sentCount: t.sentCount + (dir === 'out' ? 1 : 0),
      sentBytes: t.sentBytes + (dir === 'out' ? bytes : 0),
      recvCount: t.recvCount + (dir === 'in' ? 1 : 0),
      recvBytes: t.recvBytes + (dir === 'in' ? bytes : 0),
      recent: isQuiet
        ? t.recent
        : [...t.recent, { n: ++this.trafficSeq, dir, type, detail, bytes, atMs: performance.now() }].slice(-RECENT_LIMIT),
      byType: { ...t.byType, [type]: { count: prev.count + 1, bytes: prev.bytes + bytes } },
    }
    if (!isQuiet) {
      this.quiet = null
      this.update({ traffic: next })
      return
    }
    this.quiet = next
    this.quietTimer ??= setTimeout(() => {
      this.quietTimer = null
      if (this.quiet && !this.disposed) {
        const traffic = this.quiet
        this.quiet = null
        this.update({ traffic })
      }
    }, TRAFFIC_FLUSH_MS)
  }

  // ---- 위치 스냅샷. 화면 프레임이 직접 읽으므로 React 상태에 넣지 않는다. ----

  private snapshotListeners = new Set<(entry: SnapshotEntry) => void>()

  onSnapshot(listener: (entry: SnapshotEntry) => void): () => void {
    this.snapshotListeners.add(listener)
    return () => this.snapshotListeners.delete(listener)
  }

  /** 이동 입력 묶음을 보낸다. 응답은 없고 스냅샷의 ack로 확인한다. */
  sendMove(roundId: string, firstSeq: number, dirs: number[]): void {
    this.send('move.batch', { firstSeq, dirs }, { roundId })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): Snapshot => this.snapshot

  /** 추정 서버 시각(ms). 시계 표본이 모자라면 null. */
  serverNow(): number | null {
    const est = this.snapshot.clock
    return est ? performance.now() + est.offsetMs : null
  }

  send(type: ClientMessageType, payload: unknown = {}, extra: { roundId?: string; requestId?: string } = {}): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return
    const text = JSON.stringify({ v: PROTOCOL_VERSION, type, payload, ...extra })
    this.record('out', type, extra.requestId ?? '', text)
    this.delayed('up', () => {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(text)
    })
  }

  /** 단발 게임 명령. 재시도해도 서버가 한 번만 반영하도록 요청 ID를 붙인다. */
  sendGameInput(payload: unknown): void {
    const round = this.snapshot.room?.room.round
    if (!round) return
    this.send('game.input', payload, {
      roundId: round.roundId,
      requestId: `${round.roundId}:${++this.requestCounter}`,
    })
  }

  clearError(): void {
    if (this.snapshot.lastError) this.update({ lastError: null })
  }

  /** 방을 나간 뒤 첫 화면으로 돌아간다. */
  leaveRoom(): void {
    this.send('room.leave')
    this.update({ room: null, lastError: null, closedReason: null })
  }

  private connect(): void {
    const ws = new WebSocket(this.url)
    this.ws = ws
    ws.addEventListener('open', () => {
      this.update({ status: 'open' })
      this.samples = []
      this.scheduleProbe(0, INITIAL_PROBES)
    })
    ws.addEventListener('message', (ev) => {
      const text = ev.data as string
      // 수신 지연을 준 경우, 지연이 끝난 시각을 '받은 시각'으로 본다.
      this.delayed('down', () => this.onMessage(text, performance.now()))
    })
    ws.addEventListener('close', () => {
      if (this.probeTimer) clearTimeout(this.probeTimer)
      this.update({
        status: 'closed',
        clock: null,
        closedReason: this.snapshot.room ? '서버와 연결이 끊겼어요. 새로고침해서 다시 들어와 주세요.' : null,
      })
    })
  }

  private scheduleProbe(delayMs: number, burstLeft: number): void {
    this.probeTimer = setTimeout(() => {
      this.send('clock.ping', { probeId: ++this.probeId, c0: performance.now() })
      const left = Math.max(0, burstLeft - 1)
      this.scheduleProbe(left > 0 ? INITIAL_PROBE_GAP_MS : STEADY_PROBE_GAP_MS, left)
    }, delayMs)
  }

  private onMessage(text: string, receivedAt: number): void {
    let message: ServerMessage
    try {
      message = JSON.parse(text) as ServerMessage
    } catch {
      return
    }
    if (message.type === 'room.event') {
      if (this.dropNext) {
        this.dropNext = false
        this.record('in', 'room.event', `${describe(message)} · 시험용으로 버림`, text)
        return
      }
      if (message.payload.event.kind === 'round.result') this.lastResultText = text
    }
    this.record('in', message.type, describe(message), text)
    if (message.type === 'state.snapshot') {
      const entry: SnapshotEntry = { ...message.payload, receivedAtMs: receivedAt }
      for (const l of this.snapshotListeners) l(entry)
      return
    }
    if (message.type === 'clock.pong') {
      const { c0, s1, s2 } = message.payload
      const sample = makeSample(c0, s1, s2, receivedAt)
      if (sample) {
        this.samples = [...this.samples, sample].slice(-SYNC_WINDOW)
        this.update({ clock: estimateOffset(this.samples) })
      }
      return
    }
    if (message.type === 'cmd.result') {
      if (!message.payload.ok) {
        this.update({
          lastError: {
            forType: message.payload.forType,
            code: message.payload.code ?? 'UNKNOWN',
            message: message.payload.message,
          },
        })
      }
      return
    }
    const { state, outcome } = applyServerMessage(this.snapshot.room, message)
    if (outcome === 'gap' && !this.snapshot.room?.needsResync) {
      // 사건 순번에 공백이 생겼다. 빠진 사건을 추측하지 않고 전체 상태를 한 번 요청한다.
      this.send('state.request')
    }
    this.update({
      room: state,
      ...(message.type === 'room.closed' ? { closedReason: '방이 닫혔어요. 새 방을 만들어 주세요.' } : {}),
      ...(outcome === 'applied' || outcome === 'replaced' ? { lastError: null } : {}),
    })
  }

  private update(patch: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const l of this.listeners) l()
  }
}

function describe(message: ServerMessage): string {
  switch (message.type) {
    case 'room.event': {
      const e = message.payload.event
      return `rev ${message.payload.rev} · ${e.kind}${e.kind === 'phase.changed' ? ` → ${e.phase}` : ''}`
    }
    case 'state.full':
      return `rev ${message.payload.room.rev} · ${message.payload.room.phase}`
    case 'cmd.result':
      return `${message.payload.forType} ${message.payload.ok ? 'ok' : (message.payload.code ?? 'fail')}`
    default:
      return ''
  }
}

export function defaultWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${location.host}/ws`
}
