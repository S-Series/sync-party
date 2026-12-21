import { Rng, SUB, TICK_HZ, popStep, stepMove, type Bounds, type Placement } from '@sync-party/sim'
import { acceptMove, cloneMovers, newMover, stopMover, survivalPlacements, type Mover, type MoverView } from './moveShared'
import type { Game, InputOutcome } from './types'

/**
 * 와르르 발판 (기획서 13~14장). 8×8 보드에서 경고가 끝나면 사라지는 칸을 피해 살아남는다.
 * 판정 기준은 캐릭터 중심점이 속한 칸이다. 모든 판정은 서버의 고정 틱에서만 일어난다.
 *
 * 한 틱의 순서: ① 입력 한 스텝을 소비해 이동 ② 이 틱의 발판 상태 적용 ③ 서 있는 칸이 비었으면 탈락 ④ 종료 검사.
 */
export const TILE_COLS = 8
export const TILE_CELL = 100
export const TILE_BOARD = TILE_COLS * TILE_CELL
export const TILE_LIMIT_TICKS = 40 * TICK_HZ
export const TILE_FIRST_WARN_TICK = 2 * TICK_HZ
export const TILE_BOUNDS: Bounds = { minX: 0, maxX: TILE_BOARD * SUB - 1, minY: 0, maxY: TILE_BOARD * SUB - 1 }

/** 좌석 1~8의 시작 칸 (열, 행) */
const START_CELLS: [number, number][] = [[1, 1], [6, 6], [6, 1], [1, 6], [3, 0], [4, 7], [0, 4], [7, 3]]

/** 경고 시작 틱이 속한 구간으로 이번 주기를 정한다. */
function sectionAt(tick: number): { cells: number; warnTicks: number; periodTicks: number } {
  if (tick < 10 * TICK_HZ) return { cells: 12, warnTicks: 108, periodTicks: 180 }
  if (tick < 25 * TICK_HZ) return { cells: 20, warnTicks: 90, periodTicks: 150 }
  return { cells: 28, warnTicks: 72, periodTicks: 120 }
}

export type TilePattern = { index: number; startTick: number; endTick: number; cells: number[] }

/**
 * 사라질 칸을 고른다. 2×2 구역마다 안전한 칸이 한 칸 이상 남도록 한 구역에서 최대 3칸만 고른다.
 * (이 방식은 실패하지 않으므로 기획서의 '10회 실패 시 고정 패턴' 대비책은 필요 없다.)
 */
export function makePattern(seed: number, index: number, count: number): number[] {
  const rng = new Rng((seed ^ (index + 1)) >>> 0 || 1)
  const picked = new Set<number>()
  const perBlock = new Array<number>(16).fill(0)
  while (picked.size < count) {
    const cell = rng.int(TILE_COLS * TILE_COLS)
    const block = (Math.floor(cell / TILE_COLS) >> 1) * 4 + ((cell % TILE_COLS) >> 1)
    if (picked.has(cell) || perBlock[block]! >= 3) continue
    picked.add(cell)
    perBlock[block]!++
  }
  return [...picked].sort((a, b) => a - b)
}

/** 저장 좌표가 속한 칸 번호(행 × 8 + 열). x가 정확히 200이면 열 2다. */
export function cellOf(x: number, y: number): number {
  return Math.floor(y / (TILE_CELL * SUB)) * TILE_COLS + Math.floor(x / (TILE_CELL * SUB))
}

export type TilesState = {
  seats: number[]
  seed: number
  tick: number
  players: Record<number, Mover>
  pattern: TilePattern | null
  /** 현재 패턴의 칸이 사라진 상태인지 */
  gone: boolean
  nextWarnTick: number | null
  done: boolean
}

export type TilesView = {
  tick: number
  players: MoverView[]
  /** 보는 사람의 입력 중 서버가 마지막으로 소비하거나 버린 seq */
  ack: number
  pattern: { startTick: number; endTick: number; cells: number[] } | null
  gone: boolean
  eliminated: { seat: number; tick: number }[]
  limitTicks: number
}

function stepTick(s: TilesState): void {
  const tick = ++s.tick
  for (const p of Object.values(s.players)) {
    if (!p.alive) continue
    const dir = popStep(p.input)
    if (dir) Object.assign(p, stepMove(p, dir, TILE_BOUNDS))
  }
  if (tick === s.nextWarnTick) {
    // 새 경고가 시작되면 이전에 사라진 칸은 모두 복구된다.
    const sec = sectionAt(tick)
    const index = (s.pattern?.index ?? -1) + 1
    s.pattern = { index, startTick: tick, endTick: tick + sec.warnTicks, cells: makePattern(s.seed, index, sec.cells) }
    s.gone = false
    const next = tick + sec.periodTicks
    // 제한 시간에 걸쳐 끝나는 경고는 만들지 않는다.
    s.nextWarnTick = next + sectionAt(next).warnTicks <= TILE_LIMIT_TICKS ? next : null
  }
  if (s.pattern && tick === s.pattern.endTick) s.gone = true
  if (s.gone && s.pattern) {
    for (const p of Object.values(s.players)) {
      if (p.alive && s.pattern.cells.includes(cellOf(p.x, p.y))) {
        p.alive = false
        p.elimTick = tick
        stopMover(p)
      }
    }
  }
  const alive = Object.values(s.players).filter((p) => p.alive).length
  if (alive <= 1 || tick >= TILE_LIMIT_TICKS) s.done = true
}

export const tilesGame: Game<TilesState, TilesView> = {
  id: 'tiles',
  limitMs: (TILE_LIMIT_TICKS / TICK_HZ) * 1000,
  tickHz: TICK_HZ,

  init(seats, seed) {
    const players: Record<number, Mover> = {}
    for (const seat of seats) {
      const [col, row] = START_CELLS[(seat - 1) % START_CELLS.length]!
      players[seat] = newMover((col * TILE_CELL + TILE_CELL / 2) * SUB, (row * TILE_CELL + TILE_CELL / 2) * SUB)
    }
    return { seats: [...seats], seed, tick: 0, players, pattern: null, gone: false, nextWarnTick: TILE_FIRST_WARN_TICK, done: false }
  },

  input(s, actor, cmd): InputOutcome<TilesState> {
    if ((cmd as { kind?: unknown } | null)?.kind !== 'move') return { ok: false, state: s, code: 'BAD_PAYLOAD' }
    if (s.done) return { ok: false, state: s, code: 'ROUND_OVER' }
    // 이동 입력은 대기열에만 쌓고 틱에서 소비한다.
    return acceptMove(s.players[actor], cmd) ? { ok: true, state: s } : { ok: false, state: s, code: 'BAD_PAYLOAD' }
  },

  advance(s, to) {
    if (s.done || to.tick <= s.tick) return s
    const next: TilesState = { ...s, players: cloneMovers(s.players) }
    while (!next.done && next.tick < to.tick) stepTick(next)
    return next
  },

  nextWakeMs() {
    return null
  },

  presence(s, seat, connected) {
    // 연결이 끊기면 즉시 멈춘다. 판정은 계속한다.
    if (!connected) stopMover(s.players[seat])
    return s
  },

  view(s, viewer) {
    return {
      tick: s.tick,
      players: s.seats.map((seat) => {
        const p = s.players[seat]!
        return { seat, x: p.x, y: p.y, alive: p.alive }
      }),
      ack: viewer !== null ? (s.players[viewer]?.input.ack ?? -1) : -1,
      pattern: s.pattern && { startTick: s.pattern.startTick, endTick: s.pattern.endTick, cells: s.pattern.cells },
      gone: s.gone,
      eliminated: s.seats.filter((seat) => !s.players[seat]!.alive).map((seat) => ({ seat, tick: s.players[seat]!.elimTick! })),
      limitTicks: TILE_LIMIT_TICKS,
    }
  },

  result(s): Placement[] | null {
    return s.done ? survivalPlacements(s.seats, s.players) : null
  },
}
