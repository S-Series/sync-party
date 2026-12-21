import {
  AXIS_STEP,
  DIR_DOWN,
  DIR_LEFT,
  DIR_RIGHT,
  DIR_UP,
  STAR_HIT_DIST2,
  SUB,
  WAVES,
  activeStars,
  newInputQueue,
  popStep,
  pushSteps,
  starChecksum,
  stepMove,
  waveStars,
} from '@sync-party/sim'
import { describe, expect, it } from 'vitest'
import { STARFALL_BOUNDS, starfallGame, type StarfallState } from './starfall'
import { TILE_BOUNDS, TILE_LIMIT_TICKS, cellOf, makePattern, tilesGame, type TilesState } from './tiles'

const at = (tick: number) => ({ tick, nowMs: (tick * 1000) / 60 })
const FREE = { minX: -1e9, maxX: 1e9, minY: -1e9, maxY: 1e9 }

describe('공유 이동', () => {
  it('Q11 가로와 대각선으로 60틱 이동한 거리 차이는 1단위 미만', () => {
    let a = { x: 0, y: 0 }
    let d = { x: 0, y: 0 }
    for (let i = 0; i < 60; i++) {
      a = stepMove(a, DIR_RIGHT, FREE)
      d = stepMove(d, DIR_RIGHT | DIR_DOWN, FREE)
    }
    expect(a.x / SUB).toBe(300)
    expect(Math.abs(Math.hypot(d.x, d.y) / SUB - 300)).toBeLessThan(1)
  })

  it('반대 키는 상쇄하고 경계에서 멈춘다', () => {
    expect(stepMove({ x: 500, y: 500 }, DIR_LEFT | DIR_RIGHT | DIR_UP | DIR_DOWN, FREE)).toEqual({ x: 500, y: 500 })
    expect(stepMove({ x: 1_000, y: 0 }, DIR_LEFT | DIR_UP, TILE_BOUNDS)).toEqual({ x: 0, y: 0 })
    expect(stepMove({ x: 799_000, y: 0 }, DIR_RIGHT, TILE_BOUNDS).x).toBe(799_999)
  })

  it('대기열은 한 틱에 한 스텝만 내주고 중복 seq를 버리며 12스텝을 넘으면 오래된 것부터 버린다', () => {
    const q = newInputQueue()
    pushSteps(q, 0, [8, 8])
    pushSteps(q, 1, [8, 4]) // seq 1은 중복
    expect(q.dirs).toEqual([8, 8, 4])
    expect(popStep(q)).toBe(8)
    expect(q.ack).toBe(0)
    pushSteps(q, 3, [1, 1, 1, 1])
    pushSteps(q, 7, [2, 2, 2, 2])
    pushSteps(q, 11, [4, 4, 4, 4])
    expect(q.dirs.length).toBe(12)
    expect(q.dropped).toBe(2)
    expect(q.ack).toBe(2)
    for (let i = 0; i < 12; i++) popStep(q)
    expect(popStep(q)).toBeNull()
    expect(q.ack).toBe(14)
  })
})

describe('와르르 발판', () => {
  it('Q09 x=199.999는 열 1, x=200은 열 2', () => {
    expect(cellOf(199_999, 0)).toBe(1)
    expect(cellOf(200_000, 0)).toBe(2)
    expect(cellOf(0, 100_000)).toBe(8)
  })

  it('패턴은 2×2 구역마다 안전한 칸을 남기고 같은 시드면 같다', () => {
    for (const count of [12, 20, 28]) {
      for (let index = 0; index < 30; index++) {
        const cells = makePattern(77, index, count)
        expect(new Set(cells).size).toBe(count)
        const perBlock = new Array(16).fill(0)
        for (const c of cells) perBlock[(Math.floor(c / 8) >> 1) * 4 + ((c % 8) >> 1)]++
        expect(Math.max(...perBlock)).toBeLessThanOrEqual(3)
        expect(makePattern(77, index, count)).toEqual(cells)
      }
    }
  })

  it('첫 경고는 2초 뒤, 1.8초 뒤 칸이 사라지고 다음 경고에서 복구된다', () => {
    let s = tilesGame.init([1, 2], 5)
    s = tilesGame.advance(s, at(119))
    expect(s.pattern).toBeNull()
    s = tilesGame.advance(s, at(120))
    expect(s.pattern).toMatchObject({ startTick: 120, endTick: 228 })
    expect(s.pattern!.cells).toHaveLength(12)
    expect(s.gone).toBe(false)
    // 두 사람을 안전한 칸에 세워 두고 진행한다.
    const safe = [...Array(64).keys()].filter((c) => !s.pattern!.cells.includes(c))
    const stand = (st: TilesState, cells: number[]) => {
      st.seats.forEach((seat, i) => {
        const c = cells[i]!
        st.players[seat]!.x = ((c % 8) * 100 + 50) * SUB
        st.players[seat]!.y = (Math.floor(c / 8) * 100 + 50) * SUB
      })
    }
    stand(s, safe)
    s = tilesGame.advance(s, at(228))
    expect(s.gone).toBe(true)
    expect(tilesGame.result(s)).toBeNull()
    s = tilesGame.advance(s, at(300))
    expect(s.pattern).toMatchObject({ index: 1, startTick: 300 })
    expect(s.gone).toBe(false)
  })

  it('경고 종료 틱에 안전한 칸으로 넘어가면 살고, 못 넘어가면 그 틱에 탈락한다', () => {
    let s = tilesGame.advance(tilesGame.init([1, 2, 3], 5), at(120))
    const doomed = s.pattern!.cells.find((c) => c % 8 < 7 && !s.pattern!.cells.includes(c + 1))!
    const safe = [...Array(64).keys()].find((c) => !s.pattern!.cells.includes(c) && c !== doomed + 1)!
    const put = (seat: number, x: number, y: number) => Object.assign(s.players[seat]!, { x, y })
    const row = Math.floor(doomed / 8)
    const edgeX = ((doomed % 8) + 1) * 100 * SUB // 오른쪽 안전한 칸의 왼쪽 경계
    // 좌석 1: 마지막 틱에 경계를 넘는다. 좌석 2: 한 스텝 모자란다. 좌석 3: 안전한 칸에서 대기.
    s = tilesGame.advance(s, at(227))
    put(1, edgeX - AXIS_STEP, (row * 100 + 50) * SUB)
    put(2, edgeX - 2 * AXIS_STEP, (row * 100 + 50) * SUB)
    put(3, ((safe % 8) * 100 + 50) * SUB, (Math.floor(safe / 8) * 100 + 50) * SUB)
    for (const seat of [1, 2]) tilesGame.input(s, seat, { kind: 'move', firstSeq: 0, dirs: [DIR_RIGHT] }, at(227))
    s = tilesGame.advance(s, at(228))
    expect(s.players[1]).toMatchObject({ alive: true, x: edgeX })
    expect(s.players[2]).toMatchObject({ alive: false, elimTick: 228 })
    expect(tilesGame.view(s, 1).ack).toBe(0)
  })

  it('Q10 같은 틱에 떨어진 두 사람은 공동 순위이고, 끝까지 남은 사람들은 공동 1위다', () => {
    let s = tilesGame.advance(tilesGame.init([1, 2, 3, 4], 9), at(120))
    const bad = s.pattern!.cells
    const safe = [...Array(64).keys()].filter((c) => !bad.includes(c))
    const center = (c: number) => ({ x: ((c % 8) * 100 + 50) * SUB, y: (Math.floor(c / 8) * 100 + 50) * SUB })
    Object.assign(s.players[1]!, center(bad[0]!))
    Object.assign(s.players[2]!, center(bad[1]!))
    Object.assign(s.players[3]!, center(safe[0]!))
    Object.assign(s.players[4]!, center(safe[1]!))
    s = tilesGame.advance(s, at(228))
    expect(tilesGame.result(s)).toBeNull()
    // 남은 두 사람이 제한 시간까지 버틴 것으로 본다.
    s = { ...s, tick: TILE_LIMIT_TICKS, done: true }
    expect(tilesGame.result(s)).toEqual([
      { seat: 1, rank: 3, reason: 'OK' },
      { seat: 2, rank: 3, reason: 'OK' },
      { seat: 3, rank: 1, reason: 'OK' },
      { seat: 4, rank: 1, reason: 'OK' },
    ])
  })

  it('제한 시간에 걸쳐 끝나는 경고는 만들지 않는다', () => {
    let s = tilesGame.init([1, 2], 3)
    let lastEnd = 0
    for (let t = 1; t <= TILE_LIMIT_TICKS && !s.done; t++) {
      // 탈락하지 않도록 매 틱 안전한 칸으로 옮긴다.
      s = tilesGame.advance(s, at(t))
      const bad = s.pattern?.cells ?? []
      const safe = [...Array(64).keys()].filter((c) => !bad.includes(c))
      s.seats.forEach((seat, i) => Object.assign(s.players[seat]!, { x: ((safe[i]! % 8) * 100 + 50) * SUB, y: (Math.floor(safe[i]! / 8) * 100 + 50) * SUB }))
      if (s.pattern) lastEnd = Math.max(lastEnd, s.pattern.endTick)
    }
    expect(s.tick).toBe(TILE_LIMIT_TICKS)
    expect(lastEnd).toBeLessThanOrEqual(TILE_LIMIT_TICKS)
    expect(tilesGame.result(s)!.every((p) => p.rank === 1)).toBe(true)
  })
})

describe('별비 피하기', () => {
  it('웨이브 일정: 첫 웨이브 60틱, 구간 경계 900·1,800틱에서 주기를 새로 잡는다', () => {
    expect(WAVES[0]).toMatchObject({ index: 0, tick: 60, section: 0 })
    expect(WAVES.filter((w) => w.section === 0).at(-1)!.tick).toBe(870)
    expect(WAVES.find((w) => w.section === 1)!.tick).toBe(900)
    expect(WAVES.find((w) => w.section === 2)!.tick).toBe(1_800)
    expect(WAVES.at(-1)!.tick).toBeLessThan(2_700)
  })

  it('웨이브마다 인접한 두 차선을 비우고 서로 다른 차선에 별을 만든다', () => {
    for (const wave of WAVES) {
      const stars = waveStars(1234, wave)
      const lanes = stars.map((s) => (s.x0 - 30) / 60)
      expect(stars).toHaveLength([4, 6, 8][wave.section]!)
      expect(new Set(lanes).size).toBe(lanes.length)
      expect(stars.map((s) => s.id)).toEqual(stars.map((_, i) => wave.index * 16 + i))
      expect(stars.every((s) => (wave.section === 0 ? s.vx === 0 : Math.abs(s.vx) <= 1))).toBe(true)
      const free = [...Array(16).keys()].filter((l) => !lanes.includes(l))
      expect(free.some((l) => free.includes(l + 1))).toBe(true)
    }
  })

  it('실험 S: 시드 20개에서 틱마다 누적해 움직인 기준 기록과 재생성한 목록이 2,700틱 내내 일치한다', () => {
    for (let seed = 1; seed <= 20; seed++) {
      // 기준 기록: 생성 정보만 받아 틱마다 속도를 더해 가는 독립 구현.
      let live: { id: number; x: number; y: number; vx: number; vy: number }[] = []
      for (let tick = 0; tick <= 2_700; tick++) {
        for (const s of live) {
          s.x += s.vx
          s.y += s.vy
        }
        for (const wave of WAVES) {
          if (wave.tick === tick) for (const s of waveStars(seed, wave)) live.push({ id: s.id, x: s.x0, y: -6, vx: s.vx, vy: s.vy })
        }
        live = live.filter((s) => !(s.x < -6 || s.x > 966 || s.y > 546))
        if (tick % 3 !== 0) continue
        const expected = live.map(({ id, x, y }) => ({ id, x, y })).sort((a, b) => a.id - b.id)
        expect(activeStars(seed, tick)).toEqual(expected)
      }
    }
    expect(starChecksum(activeStars(1, 600))).not.toBe(starChecksum(activeStars(2, 600)))
  })

  it('Q12 별과의 중심 거리 16은 피격, 17은 생존', () => {
    expect(STAR_HIT_DIST2).toBe(256)
    const setup = (dist: number): StarfallState => {
      const s = starfallGame.init([1, 2], 31)
      const tick = 400
      const star = activeStars(s.seed, tick + 1).find((st) => st.y > 100 && st.y < 400)!
      Object.assign(s.players[1]!, { x: star.x * SUB, y: (star.y + dist) * SUB })
      Object.assign(s.players[2]!, { x: 30 * SUB, y: 520 * SUB })
      return { ...s, tick }
    }
    const hit = starfallGame.advance(setup(16), at(401))
    expect(hit.players[1]).toMatchObject({ alive: false, elimTick: 401 })
    expect(hit.hits).toHaveLength(1)
    const miss = starfallGame.advance(setup(17), at(401))
    expect(miss.players[1]!.alive).toBe(true)
  })

  it('첫 2초는 무적이고 플레이어 중심은 외곽에서 10단위 안쪽에 머문다', () => {
    const s = starfallGame.init([1, 2], 31)
    Object.assign(s.players[1]!, { x: 12 * SUB, y: 12 * SUB })
    starfallGame.input(s, 1, { kind: 'move', firstSeq: 0, dirs: [DIR_LEFT | DIR_UP, DIR_LEFT | DIR_UP] }, at(0))
    const after = starfallGame.advance(s, at(120))
    expect(after.players[1]).toMatchObject({ x: STARFALL_BOUNDS.minX, y: STARFALL_BOUNDS.minY, alive: true })
    expect(after.hits).toEqual([])
  })

  it('전송 방식: 좌표형은 별 목록을, 시드형은 60틱마다 검증값만 보낸다', () => {
    let s = starfallGame.init([1, 2], 31)
    s = starfallGame.input(s, 1, { kind: 'mode', mode: 'A' }, at(0)).state
    s = starfallGame.advance(s, at(120))
    const a = starfallGame.view(s, 1)
    const c = starfallGame.view(s, 2)
    expect(a.mode).toBe('A')
    expect(a.stars!.length).toBeGreaterThan(0)
    expect(c.stars).toBeUndefined()
    expect(c.check).toEqual({ tick: 120, sum: starChecksum(activeStars(s.seed, 120)) })
    expect(a.stars).toEqual(activeStars(c.seed, 120).map((st) => [st.id, st.x, st.y]))
    expect(JSON.stringify(a).length).toBeGreaterThan(JSON.stringify(c).length)
    expect(starfallGame.view(starfallGame.advance(s, at(123)), 2).check).toBeUndefined()
  })
})
