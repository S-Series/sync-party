import {
  STAR_CHECK_EVERY_TICKS,
  STAR_H,
  STAR_HIT_DIST2,
  STAR_LIMIT_TICKS,
  STAR_PATTERN_VERSION,
  STAR_PLAYER_RADIUS,
  STAR_W,
  SUB,
  TICK_HZ,
  activeStars,
  popStep,
  starChecksum,
  stepMove,
  upcomingStarXs,
  type Bounds,
  type Placement,
} from '@sync-party/sim'
import { acceptMove, cloneMovers, newMover, stopMover, survivalPlacements, type Mover, type MoverView } from './moveShared'
import type { Game, InputOutcome } from './types'

/**
 * 별비 피하기 (기획서 15~16장). 떨어지는 별을 피해 살아남는다.
 * 플레이어 이동과 피격은 항상 서버가 계산한다. 비교하는 것은 별을 클라이언트에 전하는 방법뿐이다:
 *   A 좌표형: 스냅샷마다 살아 있는 별의 ID·x·y를 보낸다.
 *   C 시드형: 시드와 패턴 버전만 주고, 클라이언트가 같은 함수로 별을 재생성한다. 60틱마다 검증값을 보낸다.
 * 전송 방식은 참가자마다 따로 고를 수 있어, 같은 경기 안에서 두 방식의 수신량을 바로 비교할 수 있다.
 */
export const STARFALL_INVINCIBLE_TICKS = 2 * TICK_HZ
export const STARFALL_BOUNDS: Bounds = {
  minX: STAR_PLAYER_RADIUS * SUB,
  maxX: (STAR_W - STAR_PLAYER_RADIUS) * SUB,
  minY: STAR_PLAYER_RADIUS * SUB,
  maxY: (STAR_H - STAR_PLAYER_RADIUS) * SUB,
}

export type StarMode = 'A' | 'C'

export type StarfallState = {
  seats: number[]
  seed: number
  tick: number
  players: Record<number, Mover>
  modes: Record<number, StarMode>
  hits: { seat: number; tick: number; starId: number; x: number; y: number }[]
  done: boolean
}

export type StarfallView = {
  tick: number
  players: MoverView[]
  ack: number
  seed: number
  patternVersion: number
  mode: StarMode
  /** 좌표형일 때만: [id, x, y] 목록과 경고선 x 좌표 */
  stars?: [number, number, number][]
  warn?: number[]
  /** 시드형일 때 60틱마다: 그 틱의 별 목록 검증값 */
  check?: { tick: number; sum: number }
  eliminated: { seat: number; tick: number; starId: number; x: number; y: number }[]
  invincibleUntilTick: number
  limitTicks: number
}

function stepTick(s: StarfallState): void {
  const tick = ++s.tick
  for (const p of Object.values(s.players)) {
    if (!p.alive) continue
    const dir = popStep(p.input)
    if (dir) Object.assign(p, stepMove(p, dir, STARFALL_BOUNDS))
  }
  if (tick > STARFALL_INVINCIBLE_TICKS) {
    const stars = activeStars(s.seed, tick)
    for (const seat of s.seats) {
      const p = s.players[seat]!
      if (!p.alive) continue
      // 충돌 직전에 두 물체를 같은 단위(월드 단위)로 맞춘다.
      const px = p.x / SUB
      const py = p.y / SUB
      const hit = stars.find((st) => (st.x - px) ** 2 + (st.y - py) ** 2 <= STAR_HIT_DIST2)
      if (hit) {
        // 같은 틱에 여러 별과 겹쳐도 탈락 사건은 하나다.
        p.alive = false
        p.elimTick = tick
        stopMover(p)
        s.hits.push({ seat, tick, starId: hit.id, x: hit.x, y: hit.y })
      }
    }
  }
  const alive = Object.values(s.players).filter((p) => p.alive).length
  if (alive <= 1 || tick >= STAR_LIMIT_TICKS) s.done = true
}

export const starfallGame: Game<StarfallState, StarfallView> = {
  id: 'starfall',
  limitMs: (STAR_LIMIT_TICKS / TICK_HZ) * 1000,
  tickHz: TICK_HZ,

  init(seats, seed) {
    const players: Record<number, Mover> = {}
    seats.forEach((seat, i) => {
      // 화면 하단 80% 지점에 좌석별로 벌려 놓는다.
      players[seat] = newMover(Math.round(((i + 1) * STAR_W) / (seats.length + 1)) * SUB, STAR_H * 0.8 * SUB)
    })
    return {
      seats: [...seats],
      seed: seed >>> 0 || 1,
      tick: 0,
      players,
      modes: Object.fromEntries(seats.map((seat) => [seat, 'C' as StarMode])),
      hits: [],
      done: false,
    }
  },

  input(s, actor, cmd): InputOutcome<StarfallState> {
    const c = cmd as { kind?: unknown; mode?: unknown } | null
    if (s.done) return { ok: false, state: s, code: 'ROUND_OVER' }
    if (c?.kind === 'move') {
      return acceptMove(s.players[actor], cmd) ? { ok: true, state: s } : { ok: false, state: s, code: 'BAD_PAYLOAD' }
    }
    if (c?.kind === 'mode' && (c.mode === 'A' || c.mode === 'C') && actor in s.modes) {
      return { ok: true, state: { ...s, modes: { ...s.modes, [actor]: c.mode } } }
    }
    return { ok: false, state: s, code: 'BAD_PAYLOAD' }
  },

  advance(s, to) {
    if (s.done || to.tick <= s.tick) return s
    const next: StarfallState = { ...s, players: cloneMovers(s.players), hits: [...s.hits] }
    while (!next.done && next.tick < to.tick) stepTick(next)
    return next
  },

  nextWakeMs() {
    return null
  },

  presence(s, seat, connected) {
    if (!connected) stopMover(s.players[seat])
    return s
  },

  view(s, viewer) {
    const mode: StarMode = viewer !== null ? (s.modes[viewer] ?? 'C') : 'C'
    const view: StarfallView = {
      tick: s.tick,
      players: s.seats.map((seat) => {
        const p = s.players[seat]!
        return { seat, x: p.x, y: p.y, alive: p.alive }
      }),
      ack: viewer !== null ? (s.players[viewer]?.input.ack ?? -1) : -1,
      seed: s.seed,
      patternVersion: STAR_PATTERN_VERSION,
      mode,
      eliminated: s.hits,
      invincibleUntilTick: STARFALL_INVINCIBLE_TICKS,
      limitTicks: STAR_LIMIT_TICKS,
    }
    if (mode === 'A') {
      view.stars = activeStars(s.seed, s.tick).map((st) => [st.id, st.x, st.y])
      view.warn = upcomingStarXs(s.seed, s.tick)
    } else if (s.tick % STAR_CHECK_EVERY_TICKS === 0) {
      view.check = { tick: s.tick, sum: starChecksum(activeStars(s.seed, s.tick)) }
    }
    return view
  },

  result(s): Placement[] | null {
    return s.done ? survivalPlacements(s.seats, s.players) : null
  },
}
