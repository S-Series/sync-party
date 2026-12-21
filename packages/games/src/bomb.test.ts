import { describe, expect, it } from 'vitest'
import { bombGame as g, type BombState } from './bomb'

const at = (nowMs: number) => ({ tick: 0, nowMs })

/** 호스트와 같은 순서: 도착 시각까지의 만료 사건을 먼저 처리한 뒤 명령을 넣는다. */
function pass(s: BombState, from: number, to: number, nowMs: number, over: Partial<{ bombId: number; version: number }> = {}) {
  const advanced = g.advance(s, at(nowMs))
  const cmd = { kind: 'pass', bombId: over.bombId ?? s.bomb!.bombId, version: over.version ?? s.bomb!.version, targetSeat: to }
  return g.input(advanced, from, cmd, at(nowMs))
}

/** 소유자가 seat인 상태로 맞춘다(시드 추첨 결과와 무관하게 시험하려고). */
function owned(seats: number[], owner: number, version = 0, canPassAtMs = 400): BombState {
  const s = g.init(seats, 42)
  return { ...s, bomb: { ...s.bomb!, owner, version, canPassAtMs } }
}

/** 불변 조건: 진행 중이면 폭탄은 하나이고 소유자는 생존자다. */
function invariant(s: BombState) {
  if (g.result(s) === null) {
    expect(s.bomb).not.toBeNull()
    expect(s.alive).toContain(s.bomb!.owner)
  }
  expect(new Set([...s.alive, ...s.eliminated.map((e) => e.seat)]).size).toBe(s.seats.length)
}

describe('bomb game: 기획서 12장 경계 사례', () => {
  it('폭발 5,000ms, A→B가 4,999ms에 도착하면 B로 넘어가고 5,000ms에 B가 탈락한다', () => {
    const out = pass(owned([1, 2, 3], 1), 1, 2, 4_999)
    expect(out.ok).toBe(true)
    expect(out.state.bomb).toMatchObject({ owner: 2, version: 1, explodeAtMs: 5_000 })
    const after = g.advance(out.state, at(5_000))
    expect(after.eliminated).toEqual([{ seat: 2, atMs: 5_000 }])
    invariant(after)
  })

  it('Q07 같은 조건에서 5,000ms에 도착하면 A가 탈락하고 이전 폭탄에 대한 입력은 거절된다', () => {
    const out = pass(owned([1, 2, 3], 1), 1, 2, 5_000)
    expect(out).toMatchObject({ ok: false, code: 'STALE_BOMB' })
    expect(out.state.eliminated).toEqual([{ seat: 1, atMs: 5_000 }])
    expect(out.state.bomb).toMatchObject({ bombId: 2, version: 0, explodeAtMs: 10_000 })
    invariant(out.state)
  })

  it('타이머가 늦게 불려도 폭발 시각 이후의 전달은 살리지 않는다', () => {
    const out = pass(owned([1, 2, 3], 1), 1, 2, 5_250)
    expect(out.ok).toBe(false)
    expect(out.state.eliminated[0]).toEqual({ seat: 1, atMs: 5_000 })
  })

  it('A가 버전 4에서 B와 C에게 동시에 보내면 먼저 받은 한 건만 적용된다', () => {
    const s = owned([1, 2, 3], 1, 4)
    const first = pass(s, 1, 2, 1_000, { version: 4 })
    expect(first.ok).toBe(true)
    const second = pass(first.state, 1, 3, 1_000, { version: 4 })
    expect(second).toMatchObject({ ok: false, code: 'VERSION_MISMATCH' })
    expect(second.state.bomb).toMatchObject({ owner: 2, version: 5 })
  })

  it('B의 전달 가능 시각이 2,400ms일 때 2,399ms 요청은 쿨타임 거절, 2,400ms는 성공', () => {
    const s = owned([1, 2, 3], 2, 3, 2_400)
    const early = pass(s, 2, 3, 2_399)
    expect(early).toMatchObject({ ok: false, code: 'COOLDOWN' })
    expect(early.state.bomb).toMatchObject({ owner: 2, version: 3 })
    expect(pass(s, 2, 3, 2_400).ok).toBe(true)
  })
})

describe('bomb game: 규칙', () => {
  it('자기 자신, 탈락자, 연결이 끊긴 사람, 없는 좌석에게는 넘길 수 없고 소유자만 넘길 수 있다', () => {
    let s = owned([1, 2, 3, 4], 1)
    s = { ...s, alive: [1, 2, 3], eliminated: [{ seat: 4, atMs: 0 }] }
    s = g.presence!(s, 3, false, at(0))
    for (const target of [1, 4, 3, 9]) expect(pass(s, 1, target, 1_000)).toMatchObject({ ok: false, code: 'BAD_TARGET' })
    expect(pass(s, 2, 1, 1_000)).toMatchObject({ ok: false, code: 'NOT_OWNER' })
    expect(pass(s, 4, 1, 1_000)).toMatchObject({ ok: false, code: 'NOT_PARTICIPANT' })
    expect(g.input(s, 1, { kind: 'pass', bombId: 1 }, at(1_000))).toMatchObject({ ok: false, code: 'BAD_PAYLOAD' })
    expect(pass(s, 1, 2, 1_000).ok).toBe(true)
  })

  it('직전 소유자에게 되돌려줄 수 있고, 폭발 400ms 전에 받으면 다시 넘길 수 없다', () => {
    let s = owned([1, 2], 1)
    s = pass(s, 1, 2, 1_000).state
    s = pass(s, 2, 1, 1_400).state
    expect(s.bomb).toMatchObject({ owner: 1, version: 2 })
    s = pass(s, 1, 2, 4_700).state
    expect(pass(s, 2, 1, 4_999)).toMatchObject({ ok: false, code: 'COOLDOWN' })
    const end = g.advance(s, at(5_000))
    expect(g.result(end)).toEqual([
      { seat: 1, rank: 1, reason: 'OK' },
      { seat: 2, rank: 2, reason: 'OK' },
    ])
  })

  it('8명이면 5초마다 한 명씩 탈락해 7번의 폭발(35초)로 끝나고 순위가 모두 다르다', () => {
    let s = g.init([1, 2, 3, 4, 5, 6, 7, 8], 2024)
    for (let t = 5_000; t <= 35_000; t += 5_000) {
      expect(g.nextWakeMs(s)).toBe(t)
      s = g.advance(s, at(t))
      invariant(s)
    }
    expect(s.eliminated.map((e) => e.atMs)).toEqual([5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 35_000])
    const ranks = g.result(s)!.map((p) => p.rank).sort()
    expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(g.nextWakeMs(s)).toBeNull()
  })

  it('같은 시드면 소유자 추첨이 같다', () => {
    const run = (seed: number) => {
      let s = g.init([1, 2, 3, 4, 5], seed)
      const owners = [s.bomb!.owner]
      for (let t = 5_000; t <= 15_000; t += 5_000) {
        s = g.advance(s, at(t))
        owners.push(s.bomb!.owner)
      }
      return owners
    }
    expect(run(7)).toEqual(run(7))
  })

  it('무작위 명령을 경기가 끝날 때까지 넣어도 불변 조건이 유지되고 버전은 성공한 전달만큼만 오른다', () => {
    // 단순 참조 모델: 유효한 전달만 세어 제품 코드의 결과와 비교한다.
    let seed = 99
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) >>> 0
      return (seed >>> 16) % n
    }
    for (const n of [4, 8]) {
      const seats = Array.from({ length: n }, (_, i) => i + 1)
      let s = g.init(seats, 1 + n)
      let now = 0
      let successes = 0
      let ref = { bombId: s.bomb!.bombId, owner: s.bomb!.owner, version: 0, canPassAt: 400 }
      for (let i = 0; i < 2_500 && g.result(s) === null; i++) {
        now += rand(40)
        s = g.advance(s, at(now))
        if (g.result(s) !== null) break
        if (s.bomb!.bombId !== ref.bombId) ref = { bombId: s.bomb!.bombId, owner: s.bomb!.owner, version: 0, canPassAt: s.bomb!.canPassAtMs }
        const actor = seats[rand(n)]!
        const target = seats[rand(n)]!
        const stale = rand(5) === 0
        const cmd = { kind: 'pass', bombId: ref.bombId, version: stale ? ref.version - 1 : ref.version, targetSeat: target }
        const expectOk = !stale && actor === ref.owner && now >= ref.canPassAt && target !== actor && s.alive.includes(target) && s.alive.includes(actor)
        const out = g.input(s, actor, cmd, at(now))
        expect(out.ok).toBe(expectOk)
        s = out.state
        if (expectOk) {
          successes++
          ref = { ...ref, owner: target, version: ref.version + 1, canPassAt: now + 400 }
        }
        expect(s.bomb).toMatchObject({ owner: ref.owner, version: ref.version })
        invariant(s)
      }
      expect(successes).toBeGreaterThan(20)
    }
  })
})
