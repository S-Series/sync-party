import { describe, expect, it } from 'vitest'
import { dummyGame as g } from './dummy'

const at = (nowMs: number) => ({ tick: 0, nowMs })

describe('dummy game', () => {
  it('모두 누르면 수신 시각 순으로 순위가 정해진다', () => {
    let s = g.init([1, 2, 3], 1)
    for (const [seat, ms] of [[2, 120], [1, 300], [3, 300]] as const) {
      const out = g.input(s, seat, { kind: 'press' }, at(ms))
      expect(out.ok).toBe(true)
      s = out.state
    }
    expect(g.result(s)).toEqual([
      { seat: 1, rank: 2, reason: 'OK' },
      { seat: 2, rank: 1, reason: 'OK' },
      { seat: 3, rank: 2, reason: 'OK' },
    ])
  })

  it('두 번째 입력과 형식이 틀린 입력은 상태를 바꾸지 않는다', () => {
    let s = g.init([1, 2], 1)
    s = g.input(s, 1, { kind: 'press' }, at(100)).state
    const again = g.input(s, 1, { kind: 'press' }, at(50))
    expect(again).toEqual({ ok: false, state: s, code: 'ALREADY_PRESSED' })
    expect(g.input(s, 2, { kind: 'jump' }, at(60)).ok).toBe(false)
    expect(g.result(s)).toBeNull()
  })

  it('제한 시간이 지나면 안 누른 사람은 기록 없음', () => {
    let s = g.init([1, 2], 1)
    s = g.input(s, 1, { kind: 'press' }, at(100)).state
    s = g.advance(s, at(g.limitMs))
    expect(g.input(s, 2, { kind: 'press' }, at(g.limitMs)).ok).toBe(false)
    expect(g.result(s)).toEqual([
      { seat: 1, rank: 1, reason: 'OK' },
      { seat: 2, rank: null, reason: 'NO_INPUT' },
    ])
  })

  it('진행 중에는 다른 사람의 기록을 보여 주지 않는다', () => {
    let s = g.init([1, 2], 1)
    s = g.input(s, 1, { kind: 'press' }, at(100)).state
    expect(g.view(s, 2)).toEqual({ pressed: [1], times: {} })
    expect(g.view(s, 1)).toEqual({ pressed: [1], times: { 1: 100 } })
  })
})
