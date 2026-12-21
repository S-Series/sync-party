import { describe, expect, it } from 'vitest'
import { VirtualClock, estimateOffset, makeSample, rankAscending, scoreRound } from './index'

describe('scoreRound', () => {
  it('4인 단독 순위는 8·6·4·2점', () => {
    const pts = scoreRound(
      [1, 2, 3, 4].map((seat, i) => ({ seat, rank: i + 1, reason: 'OK' })),
      4,
    )
    expect(pts).toEqual({ 1: 8, 2: 6, 3: 4, 4: 2 })
  })

  it('Q15 공동 1위 둘이면 7·7·4·2점, 합 20점', () => {
    const pts = scoreRound(
      [
        { seat: 1, rank: 1, reason: 'OK' },
        { seat: 2, rank: 1, reason: 'OK' },
        { seat: 3, rank: 3, reason: 'OK' },
        { seat: 4, rank: 4, reason: 'OK' },
      ],
      4,
    )
    expect(pts).toEqual({ 1: 7, 2: 7, 3: 4, 4: 2 })
    expect(Object.values(pts).reduce((a, b) => a + b, 0)).toBe(20)
  })

  it('유효 기록이 없으면 0점이고 N은 그대로 유지', () => {
    const pts = scoreRound(
      [
        { seat: 1, rank: 1, reason: 'OK' },
        { seat: 2, rank: 2, reason: 'OK' },
        { seat: 3, rank: 3, reason: 'OK' },
        { seat: 4, rank: null, reason: 'NO_INPUT' },
      ],
      4,
    )
    expect(pts).toEqual({ 1: 8, 2: 6, 3: 4, 4: 0 })
  })

  it('8인 공동 순위 평균은 항상 정수', () => {
    for (let tied = 1; tied <= 8; tied++) {
      const pts = scoreRound(
        Array.from({ length: tied }, (_, i) => ({ seat: i + 1, rank: 1, reason: 'OK' })),
        8,
      )
      expect(Number.isInteger(pts[1])).toBe(true)
    }
  })
})

describe('rankAscending', () => {
  it('같은 값은 공동 순위, 다음 순위는 건너뛴다', () => {
    const r = rankAscending([
      { seat: 1, value: 200 },
      { seat: 2, value: 150 },
      { seat: 3, value: 200 },
      { seat: 4, value: 300 },
    ])
    expect([r.get(2), r.get(1), r.get(3), r.get(4)]).toEqual([1, 2, 2, 4])
  })
})

describe('VirtualClock', () => {
  it('만료 시각 순서로 실행하고 취소한 타이머는 실행하지 않는다', () => {
    const clock = new VirtualClock()
    const log: string[] = []
    clock.setTimeout(() => log.push(`b@${clock.now()}`), 200)
    clock.setTimeout(() => log.push(`a@${clock.now()}`), 100)
    const c = clock.setTimeout(() => log.push('c'), 150)
    clock.clearTimeout(c)
    clock.setTimeout(() => clock.setTimeout(() => log.push(`d@${clock.now()}`), 50), 100)
    clock.advance(300)
    expect(log).toEqual(['a@100', 'd@150', 'b@200'])
    expect(clock.now()).toBe(300)
    expect(clock.pendingTimers).toBe(0)
  })
})

describe('time sync', () => {
  it('기획서 19장 예시: RTT 60ms, 오프셋 5,000ms', () => {
    expect(makeSample(1000, 6030, 6032, 1062)).toEqual({ rttMs: 60, offsetMs: 5000 })
  })

  it('음수 RTT는 버리고 표본 3개 미만이면 추정하지 않는다', () => {
    expect(makeSample(1000, 5000, 5100, 1050)).toBeNull()
    expect(estimateOffset([{ rttMs: 10, offsetMs: 1 }])).toBeNull()
  })

  it('RTT가 가장 작은 3개의 오프셋 중앙값을 쓴다', () => {
    const est = estimateOffset([
      { rttMs: 300, offsetMs: 900 },
      { rttMs: 20, offsetMs: 101 },
      { rttMs: 22, offsetMs: 99 },
      { rttMs: 21, offsetMs: 100 },
      { rttMs: 250, offsetMs: -500 },
    ])
    expect(est?.offsetMs).toBe(100)
  })
})
