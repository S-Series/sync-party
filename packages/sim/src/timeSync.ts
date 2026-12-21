/**
 * 기획서 19장. 네 시각(C0 송신, S1 서버 수신, S2 서버 송신, C3 수신)으로
 * 왕복 지연과 서버 오프셋을 추정한다. 상향·하향 지연이 다르면 편향이 남는다.
 */
export type ClockSample = { rttMs: number; offsetMs: number }

export function makeSample(c0: number, s1: number, s2: number, c3: number): ClockSample | null {
  const rttMs = c3 - c0 - (s2 - s1)
  if (![c0, s1, s2, c3].every(Number.isFinite) || rttMs < 0) return null
  return { rttMs, offsetMs: (s1 - c0 + (s2 - c3)) / 2 }
}

export const SYNC_WINDOW = 8
export const SYNC_BEST = 3

export type ClockEstimate = { offsetMs: number; rttMs: number; samples: number }

/** 최근 8개 표본 중 RTT가 가장 작은 3개의 오프셋 중앙값. 3개 미만이면 아직 동기화 중이다. */
export function estimateOffset(samples: ClockSample[]): ClockEstimate | null {
  const recent = samples.slice(-SYNC_WINDOW)
  if (recent.length < SYNC_BEST) return null
  const best = [...recent].sort((a, b) => a.rttMs - b.rttMs).slice(0, SYNC_BEST)
  const offsets = best.map((s) => s.offsetMs).sort((a, b) => a - b)
  const rtts = recent.map((s) => s.rttMs).sort((a, b) => a - b)
  return {
    offsetMs: offsets[1]!,
    rttMs: rtts[Math.floor(rtts.length / 2)]!,
    samples: recent.length,
  }
}
