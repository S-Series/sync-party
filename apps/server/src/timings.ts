/** 단계별 시간(ms). 기획서 04장의 값이 기본이다. */
export type Timings = {
  introMs: number
  /** INTRO 응답이 빠진 사람을 추가로 기다리는 최대 시간 */
  introGraceMs: number
  countdownMs: number
  roundResultMs: number
  finalMs: number
  lobbyIdleMs: number
}

export const DEFAULT_TIMINGS: Timings = {
  introMs: 6_000,
  introGraceMs: 4_000,
  countdownMs: 3_000,
  roundResultMs: 6_000,
  finalMs: 30_000,
  lobbyIdleMs: 15 * 60_000,
}

/** 자동 시험용. 단계 대기 시간만 줄이고 게임 규칙의 시간은 건드리지 않는다. */
export function scaleTimings(t: Timings, scale: number): Timings {
  return {
    introMs: t.introMs * scale,
    introGraceMs: t.introGraceMs * scale,
    countdownMs: t.countdownMs * scale,
    roundResultMs: t.roundResultMs * scale,
    finalMs: t.finalMs * scale,
    lobbyIdleMs: t.lobbyIdleMs,
  }
}
