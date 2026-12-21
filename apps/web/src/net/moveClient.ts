import type { MoverView } from '@sync-party/games'
import { SUB, TICK_HZ, stepMove, type Bounds, type Point } from '@sync-party/sim'
import type { GameConnection, SnapshotEntry } from './connection'

/**
 * 이동 게임의 클라이언트 쪽 동기화 (기획서 14장).
 *  - 로컬 예측: 60Hz 고정 스텝마다 방향을 기록하고 서버와 같은 이동 함수를 바로 적용한다.
 *  - 서버 승인: 스냅샷의 ack까지 입력을 지우고, 확정 위치에서 남은 입력을 다시 적용한다.
 *  - 화면 보정: 재계산 전후 차이가 25단위 이하면 80ms에 걸쳐 줄이고, 더 크면 즉시 맞춘다.
 *  - 원격 보간: 상대는 추정 서버 시각보다 100ms 전의 두 스냅샷 사이를 선형으로 잇는다.
 * 탈락은 서버만 확정한다. 화면 그리기와 분리되어 있어 2D·3D 화면이 같은 값을 쓴다.
 */
export type MoveSettings = { predict: boolean; interpolate: boolean }

type MoveView = { tick: number; players: MoverView[]; ack: number }
type Buffered = { tick: number; receivedAtMs: number; view: MoveView }

export type MoveMetrics = {
  /** 방향 입력이 생긴 순간부터 내 위치가 처음 달라져 그려질 때까지(ms) */
  firstMoveMs: number[]
  /** 재적용 전후 예측 좌표의 차이(월드 단위). 0은 세지 않는다. */
  corrections: number[]
  snaps: number
  unacked: number
  snapshots: number
}

export type RenderState<V> = {
  /** 가장 최근 스냅샷의 게임 상태 */
  view: V | null
  /** 추정 서버 틱(소수) */
  serverTick: number | null
  players: { seat: number; x: number; y: number; alive: boolean; self: boolean }[]
  /** 내 서버 확정 위치(월드 단위). 실험 화면에서 예측과 나란히 그린다. */
  serverSelf: Point | null
}

const SMOOTH_MAX_UNITS = 25
const SMOOTH_MS = 80
const INTERP_DELAY_TICKS = 6
const MAX_UNACKED = 120
const SEND_EVERY_STEPS = 2
const STEP_MS = 1000 / TICK_HZ

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!
}

export class MoveClient<V extends MoveView> {
  settings: MoveSettings = { predict: true, interpolate: true }
  readonly metrics: MoveMetrics = { firstMoveMs: [], corrections: [], snaps: 0, unacked: 0, snapshots: 0 }

  private buffer: Buffered[] = []
  private seq = 0
  private pending: { seq: number; dir: number }[] = []
  private outbox: number[] = []
  private outboxFirstSeq = 0
  private predicted: Point | null = null
  private smooth: { dx: number; dy: number; fromMs: number } | null = null
  private lastStepAtMs: number | null = null
  private prevDir = 0
  /** 측정 중인 출발: 입력 시각과 그때 그려져 있던 위치 */
  private pendingStart: { atMs: number; x: number; y: number } | null = null
  private lastDrawn: Point | null = null
  private readonly off: () => void

  constructor(
    private readonly connection: GameConnection,
    private readonly opts: { roundId: string; startAtMs: number; seat: number; bounds: Bounds; participating: boolean },
  ) {
    this.off = connection.onSnapshot((e) => this.onSnapshot(e))
  }

  dispose(): void {
    this.off()
  }

  private latest(): Buffered | undefined {
    return this.buffer[this.buffer.length - 1]
  }

  private selfOf(view: MoveView): MoverView | undefined {
    return view.players.find((p) => p.seat === this.opts.seat)
  }

  private onSnapshot(e: SnapshotEntry): void {
    if (e.roundId !== this.opts.roundId) return
    const last = this.latest()
    // 더 최신 틱만 쓴다.
    if (last && e.tick <= last.tick) return
    const view = e.game as V
    this.buffer.push({ tick: e.tick, receivedAtMs: e.receivedAtMs, view })
    if (this.buffer.length > 20) this.buffer.shift()
    this.metrics.snapshots++

    const self = this.selfOf(view)
    if (!self) return
    this.pending = this.pending.filter((p) => p.seq > view.ack)
    if (this.pending.length > MAX_UNACKED) this.pending = []
    this.metrics.unacked = this.pending.length
    // 확정 위치에서 아직 승인되지 않은 입력을 순서대로 다시 적용한다.
    let re: Point = { x: self.x, y: self.y }
    if (self.alive) for (const p of this.pending) re = stepMove(re, p.dir, this.opts.bounds)
    const before = this.predicted
    this.predicted = re
    if (!before || !this.settings.predict) return
    // 같은 시점(현재)의 예측끼리 비교한다. 서버의 과거 위치와 현재 예측을 직접 비교하지 않는다.
    const dx = before.x - re.x
    const dy = before.y - re.y
    const units = Math.hypot(dx, dy) / SUB
    if (units === 0) return
    this.metrics.corrections.push(units)
    if (units <= SMOOTH_MAX_UNITS && self.alive) {
      this.smooth = { dx, dy, fromMs: performance.now() }
    } else {
      this.smooth = null
      this.metrics.snaps++
    }
  }

  /** 프레임마다 부른다. 밀린 만큼 60Hz 고정 스텝을 진행한다. dir은 현재 방향 비트. */
  update(nowMs: number, dir: number, pressAtMs: number): void {
    const last = this.latest()
    const self = last && this.selfOf(last.view)
    const active = this.opts.participating && !!self?.alive
    if (this.lastStepAtMs === null) this.lastStepAtMs = nowMs
    let steps = Math.min(5, Math.floor((nowMs - this.lastStepAtMs) / STEP_MS))
    if (steps >= 5) this.lastStepAtMs = nowMs
    else this.lastStepAtMs += steps * STEP_MS
    for (; steps > 0; steps--) {
      const d = active ? dir : 0
      if (d !== 0 && this.prevDir === 0 && this.lastDrawn) {
        this.pendingStart = { atMs: pressAtMs || nowMs, x: this.lastDrawn.x, y: this.lastDrawn.y }
      }
      this.prevDir = d
      // 방향이 없는 스텝은 서버에서도 아무 효과가 없으므로 보내지 않는다.
      if (d !== 0) {
        const seq = this.seq++
        this.pending.push({ seq, dir: d })
        if (this.predicted) this.predicted = stepMove(this.predicted, d, this.opts.bounds)
        if (this.outbox.length === 0) this.outboxFirstSeq = seq
        this.outbox.push(d)
      }
      // 두 스텝이 모이거나 입력이 멈추면 바로 보낸다(기본 30Hz).
      if (this.outbox.length >= SEND_EVERY_STEPS || (d === 0 && this.outbox.length > 0)) this.flush()
    }
    this.metrics.unacked = this.pending.length
  }

  private flush(): void {
    this.connection.sendMove(this.opts.roundId, this.outboxFirstSeq, this.outbox)
    this.outbox = []
  }

  /** 지금 그릴 위치들을 계산한다. 좌표는 월드 단위다. */
  render(nowMs: number): RenderState<V> {
    const last = this.latest()
    const serverNow = this.connection.serverNow()
    const serverTick = serverNow === null ? null : ((serverNow - this.opts.startAtMs) * TICK_HZ) / 1000
    if (!last) return { view: null, serverTick, players: [], serverSelf: null }

    const renderTick = serverTick === null ? last.tick : serverTick - INTERP_DELAY_TICKS
    let a = last
    let b = last
    if (this.settings.interpolate) {
      for (let i = this.buffer.length - 1; i > 0; i--) {
        if (this.buffer[i - 1]!.tick <= renderTick) {
          a = this.buffer[i - 1]!
          b = this.buffer[i]!
          break
        }
      }
      if (renderTick <= this.buffer[0]!.tick) a = b = this.buffer[0]!
    }
    const t = b.tick === a.tick ? 1 : Math.min(1, Math.max(0, (renderTick - a.tick) / (b.tick - a.tick)))

    let serverSelf: Point | null = null
    const players = last.view.players.map((p) => {
      if (p.seat === this.opts.seat) {
        serverSelf = { x: p.x / SUB, y: p.y / SUB }
        let pos: Point = { x: p.x, y: p.y }
        if (this.settings.predict && this.predicted && p.alive) {
          pos = this.predicted
          if (this.smooth) {
            const k = 1 - (nowMs - this.smooth.fromMs) / SMOOTH_MS
            if (k <= 0) this.smooth = null
            else pos = { x: pos.x + this.smooth.dx * k, y: pos.y + this.smooth.dy * k }
          }
        }
        const drawn = { x: pos.x / SUB, y: pos.y / SUB }
        // 첫 이동 반영 시간: 입력 뒤 내 위치가 처음 달라져 그려지는 순간.
        if (this.pendingStart && this.lastDrawn && (drawn.x !== this.pendingStart.x || drawn.y !== this.pendingStart.y)) {
          this.metrics.firstMoveMs.push(nowMs - this.pendingStart.atMs)
          if (this.metrics.firstMoveMs.length > 600) this.metrics.firstMoveMs.shift()
          this.pendingStart = null
        }
        this.lastDrawn = drawn
        return { seat: p.seat, ...drawn, alive: p.alive, self: true }
      }
      const pa = a.view.players.find((q) => q.seat === p.seat) ?? p
      const pb = b.view.players.find((q) => q.seat === p.seat) ?? p
      return {
        seat: p.seat,
        x: (pa.x + (pb.x - pa.x) * t) / SUB,
        y: (pa.y + (pb.y - pa.y) * t) / SUB,
        alive: p.alive,
        self: false,
      }
    })
    return { view: last.view as V, serverTick, players, serverSelf }
  }
}
