import { describe, expect, it } from 'vitest'
import {
  REACTION_CLOSE_MS,
  REACTION_FEEDBACK_MS,
  REACTION_READY_MS,
  reactionGame as g,
  type ReactionState,
} from './reaction'

const at = (nowMs: number) => ({ tick: 0, nowMs })
const signalOf = (s: ReactionState) => s.attemptStartMs + REACTION_READY_MS + s.waits[s.attempt]!

type Plan = number | 'early' | 'none' | 'tech'

/** 좌석별 다섯 시도의 계획(반응 ms 또는 실패 종류)과 상향 지연으로 한 라운드를 끝까지 돌린다. */
function play(plans: Record<number, Plan[]>, upDelay: Record<number, number> = {}) {
  const seats = Object.keys(plans).map(Number)
  let s = g.init(seats, 12345)
  for (let i = 0; i < 5; i++) {
    const signal = signalOf(s)
    const sends = seats
      .map((seat) => ({ seat, plan: plans[seat]![i]!, delay: upDelay[seat] ?? 0 }))
      .filter((x) => x.plan !== 'none')
      .map((x) => ({
        ...x,
        arrive: (x.plan === 'early' ? signal - 300 : x.plan === 'tech' ? signal : signal + (x.plan as number)) + x.delay,
      }))
      .sort((p, q) => p.arrive - q.arrive)
    for (const x of sends) {
      s = g.advance(s, at(x.arrive))
      const cmd =
        typeof x.plan === 'number'
          ? { kind: 'press', attempt: i, shownAtMs: 5000, pressedAtMs: 5000 + x.plan, drawLateMs: 4, rttMs: x.delay * 2 }
          : { kind: x.plan, attempt: i }
      const out = g.input(s, x.seat, cmd, at(x.arrive))
      expect(out.ok).toBe(true)
      s = out.state
    }
    s = g.advance(s, at(signal + REACTION_CLOSE_MS + REACTION_FEEDBACK_MS))
  }
  return s
}

describe('reaction game', () => {
  it('대기 길이는 1.5~3.0초이고 같은 시드면 같다', () => {
    const a = g.init([1, 2], 99)
    const b = g.init([1, 2], 99)
    expect(a.waits).toEqual(b.waits)
    expect(a.waits.every((w) => w >= 1500 && w <= 3000)).toBe(true)
    expect(g.init([1, 2], 100).waits).not.toEqual(a.waits)
  })

  it('기획서 예시: 211·205·성급함·220·201의 최종값은 211ms, 성공 2회는 기록 미달 (Q06)', () => {
    const s = play({
      1: [211, 205, 'early', 220, 201],
      2: [190, 180, 'none', 'early', 'tech'],
    })
    expect(g.result(s)).toEqual([
      { seat: 1, rank: 1, reason: 'OK' },
      { seat: 2, rank: null, reason: 'TOO_FEW_VALID' },
    ])
    const view = g.view(s, 1)
    expect(view.summary![0]).toMatchObject({ seat: 1, successes: 4, median: { C: 211 } })
    expect(view.history[2]![1]).toMatchObject({ status: 'EARLY', ms: 1000 })
    expect(view.history[2]![2]).toMatchObject({ status: 'TIMEOUT', ms: 1000 })
    expect(view.history[4]![2]).toMatchObject({ status: 'TECH', ms: 1000 })
  })

  it('같은 시도에 두 번 제출할 수 없고 지난 시도의 입력은 무시한다', () => {
    let s = g.init([1, 2], 7)
    const signal = signalOf(s)
    const press = { kind: 'press', attempt: 0, shownAtMs: 0, pressedAtMs: 200, drawLateMs: 0, rttMs: 10 }
    s = g.input(s, 1, press, at(signal + 200)).state
    expect(g.input(s, 1, press, at(signal + 210))).toMatchObject({ ok: false, code: 'ALREADY_SUBMITTED' })
    expect(g.input(s, 2, { ...press, attempt: 3 }, at(signal + 220))).toMatchObject({ ok: false, code: 'STALE_ATTEMPT' })
    s = g.advance(s, at(signal + REACTION_CLOSE_MS))
    expect(g.input(s, 2, press, at(signal + REACTION_CLOSE_MS))).toMatchObject({ ok: false, code: 'STALE_ATTEMPT' })
    expect(s.history[0]![2]).toMatchObject({ status: 'TIMEOUT' })
  })

  it('신호 전에 도착한 입력, 늦게 그린 신호, 범위를 벗어난 기록은 실패다', () => {
    let s = g.init([1, 2, 3], 7)
    const signal = signalOf(s)
    const base = { kind: 'press', attempt: 0, shownAtMs: 0, pressedAtMs: 200, drawLateMs: 0, rttMs: 10 }
    s = g.input(s, 1, base, at(signal - 1)).state
    s = g.input(s, 2, { ...base, drawLateMs: 101 }, at(signal + 200)).state
    s = g.input(s, 3, { ...base, pressedAtMs: 1000 }, at(signal + 1000)).state
    expect(s.current[1]!.status).toBe('EARLY')
    expect(s.current[2]!.status).toBe('TECH')
    expect(s.current[3]!.status).toBe('TIMEOUT')
    expect(g.input(g.init([1, 2], 7), 1, { kind: 'press', attempt: 0, shownAtMs: 'x' }, at(0)).ok).toBe(false)
  })

  it('999.6ms는 999로 기록하고 50ms 미만은 검토 표시만 남긴다', () => {
    let s = g.init([1, 2], 7)
    const signal = signalOf(s)
    const base = { kind: 'press', attempt: 0, shownAtMs: 0, drawLateMs: 0, rttMs: 0 }
    s = g.input(s, 1, { ...base, pressedAtMs: 999.6 }, at(signal + 999.6)).state
    s = g.input(s, 2, { ...base, pressedAtMs: 30 }, at(signal + 30)).state
    expect(s.current[1]).toMatchObject({ status: 'OK', ms: 999 })
    expect(s.current[2]).toMatchObject({ status: 'OK', ms: 30, review: true })
  })

  it('진행 중에는 다음 시도의 신호 시각과 다른 사람의 미확정 기록을 보내지 않는다', () => {
    let s = g.init([1, 2], 7)
    const signal = signalOf(s)
    s = g.input(s, 1, { kind: 'press', attempt: 0, shownAtMs: 0, pressedAtMs: 200, drawLateMs: 0, rttMs: 0 }, at(signal + 200)).state
    const view = g.view(s, 2)
    expect(view.pressed).toEqual([1])
    expect(view.mine).toBeNull()
    expect(view.history).toEqual([])
    expect(view.attempt).toMatchObject({ index: 0, signalMs: signal })
    expect(JSON.stringify(view)).not.toContain('waits')
  })

  it('비대칭 지연: 수신 순서(A)는 순위가 뒤집히고 로컬 경과(C)는 유지된다', () => {
    // 좌석 1은 200ms로 더 빠르지만 상향 지연이 100ms다. 좌석 2는 240ms, 지연 없음.
    const s = play({ 1: [200, 200, 200, 200, 200], 2: [240, 240, 240, 240, 240] }, { 1: 100 })
    const [fast, slow] = g.view(s, null).summary!
    expect(fast!.median).toEqual({ A: 300, B: 200, C: 200 })
    expect(slow!.median).toEqual({ A: 240, B: 240, C: 240 })
    expect([fast!.rank.A, slow!.rank.A]).toEqual([2, 1])
    expect([fast!.rank.C, slow!.rank.C]).toEqual([1, 2])
    expect(g.result(s)![0]).toEqual({ seat: 1, rank: 1, reason: 'OK' })
  })
})
