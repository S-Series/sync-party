import { Rng } from './rng'

/**
 * 별비 피하기의 탄막 (기획서 15~16장, 패턴 버전 1).
 * 시드와 틱만으로 모든 별의 위치가 정해진다. 서버 판정과 시드형 클라이언트가 이 파일 하나를 같이 쓴다.
 * 위치는 초기 위치 + 정수 속도 × 경과 틱으로 계산하며 프레임마다 누적하지 않는다.
 */
export const STAR_PATTERN_VERSION = 1
export const STAR_W = 960
export const STAR_H = 540
export const STAR_LANES = 16
export const STAR_LANE_W = 60
export const STAR_START_Y = -6
export const STAR_FIRST_WAVE_TICK = 60
export const STAR_LIMIT_TICKS = 2_700
export const STAR_WARN_TICKS = 12
export const STAR_RADIUS = 6
export const STAR_PLAYER_RADIUS = 10
/** 중심 거리의 제곱이 이 값 이하이면 피격 */
export const STAR_HIT_DIST2 = (STAR_RADIUS + STAR_PLAYER_RADIUS) ** 2
export const STAR_CHECK_EVERY_TICKS = 60

const SECTIONS = [
  { from: STAR_FIRST_WAVE_TICK, until: 900, every: 30, count: 4, vy: 3 },
  { from: 900, until: 1_800, every: 20, count: 6, vy: 4 },
  { from: 1_800, until: STAR_LIMIT_TICKS, every: 15, count: 8, vy: 5 },
] as const

export type Wave = { index: number; tick: number; section: 0 | 1 | 2 }
export type StarSpawn = { id: number; x0: number; vx: number; vy: number; spawnTick: number }
export type Star = { id: number; x: number; y: number }

/** 웨이브 일정. 구간 경계(900·1,800틱)에서 주기를 새로 잡는다. 시드와 무관하다. */
export const WAVES: readonly Wave[] = (() => {
  const waves: Wave[] = []
  SECTIONS.forEach((sec, section) => {
    for (let tick = sec.from; tick < sec.until; tick += sec.every) {
      waves.push({ index: waves.length, tick, section: section as 0 | 1 | 2 })
    }
  })
  return waves
})()

/** 한 웨이브의 별들. 난수 소비 순서: 빈 차선, 차선 선택(별마다), 가로 방향(별마다). */
export function waveStars(seed: number, wave: Wave): StarSpawn[] {
  const sec = SECTIONS[wave.section]
  const rng = new Rng((seed ^ wave.index) >>> 0 || 1)
  const gap = rng.next() % 15
  const lanes = Array.from({ length: STAR_LANES }, (_, i) => i).filter((l) => l !== gap && l !== gap + 1)
  const picked: number[] = []
  for (let i = 0; i < sec.count; i++) picked.push(lanes.splice(rng.next() % lanes.length, 1)[0]!)
  return picked.map((lane, order) => {
    const r = rng.next()
    const vx = wave.section === 0 ? 0 : wave.section === 1 ? (r % 2 === 0 ? -1 : 1) : (r % 3) - 1
    return { id: wave.index * 16 + order, x0: lane * STAR_LANE_W + STAR_LANE_W / 2, vx, vy: sec.vy, spawnTick: wave.tick }
  })
}

const cache = new Map<number, StarSpawn[][]>()
function allWaves(seed: number): StarSpawn[][] {
  let hit = cache.get(seed)
  if (!hit) {
    hit = WAVES.map((w) => waveStars(seed, w))
    cache.clear()
    cache.set(seed, hit)
  }
  return hit
}

/** 가장 느린 별(틱당 3)이 화면을 벗어나는 데 걸리는 틱 수보다 넉넉한 값 */
const MAX_LIFE_TICKS = 190

/** 해당 틱에 살아 있는 별을 ID 순으로 돌려준다. */
export function activeStars(seed: number, tick: number): Star[] {
  const waves = allWaves(seed)
  const out: Star[] = []
  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i]!
    if (w.tick > tick) break
    if (tick - w.tick > MAX_LIFE_TICKS) continue
    for (const s of waves[i]!) {
      const age = tick - s.spawnTick
      const x = s.x0 + s.vx * age
      const y = STAR_START_Y + s.vy * age
      if (x < -6 || x > STAR_W + 6 || y > STAR_H + 6) continue
      out.push({ id: s.id, x, y })
    }
  }
  return out
}

/** 곧 생성될 별의 x 좌표(경고선). 생성 12틱 전부터 표시한다. */
export function upcomingStarXs(seed: number, tick: number): number[] {
  const waves = allWaves(seed)
  const out: number[] = []
  for (let i = 0; i < WAVES.length; i++) {
    const w = WAVES[i]!
    if (w.tick <= tick) continue
    if (w.tick - tick > STAR_WARN_TICKS) break
    for (const s of waves[i]!) out.push(s.x0)
  }
  return out
}

/** ID·x·y 정수열의 비보안 체크섬(FNV-1a 32비트). 같은 틱의 목록이 같은지 빠르게 비교한다. */
export function starChecksum(stars: Star[]): number {
  let h = 0x811c9dc5
  for (const s of stars) {
    for (const v of [s.id, s.x, s.y]) {
      h ^= v & 0xffff
      h = Math.imul(h, 0x01000193)
      h ^= (v >> 16) & 0xffff
      h = Math.imul(h, 0x01000193)
    }
  }
  return h >>> 0
}
