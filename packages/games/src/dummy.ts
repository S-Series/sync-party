import { rankAscending, type Placement } from '@sync-party/sim'
import type { Game, InputOutcome, Step } from './types'

/**
 * 더미 게임. 시작 후 아무 키나 한 번 누르면 끝난다.
 * 순위는 서버가 입력을 받은 시각(기획서 10장의 A 방식) 기준이라 네트워크 지연이 그대로 섞인다.
 * 방·점수·전송 경로를 검증하기 위한 자리 표시이며 번쩍!으로 교체한다.
 */
export type DummyState = {
  seats: number[]
  /** seat -> 서버 수신 기준 경과 ms */
  presses: Record<number, number>
  timedOut: boolean
}

export type DummyView = {
  pressed: number[]
  /** 확정된 기록. 진행 중에는 본인 것만 보인다. */
  times: Record<number, number>
}

export const DUMMY_LIMIT_MS = 10_000

export const dummyGame: Game<DummyState, DummyView> = {
  id: 'dummy',
  limitMs: DUMMY_LIMIT_MS,

  init(seats) {
    return { seats: [...seats], presses: {}, timedOut: false }
  },

  input(s, actor, cmd, at: Step): InputOutcome<DummyState> {
    if (typeof cmd !== 'object' || cmd === null || (cmd as { kind?: unknown }).kind !== 'press') {
      return { ok: false, state: s, code: 'BAD_PAYLOAD' }
    }
    if (!s.seats.includes(actor)) return { ok: false, state: s, code: 'NOT_PARTICIPANT' }
    if (s.timedOut) return { ok: false, state: s, code: 'ROUND_OVER' }
    if (actor in s.presses) return { ok: false, state: s, code: 'ALREADY_PRESSED' }
    const elapsed = Math.round(at.nowMs * 1000) / 1000
    return { ok: true, state: { ...s, presses: { ...s.presses, [actor]: elapsed } } }
  },

  advance(s, to) {
    if (!s.timedOut && to.nowMs >= DUMMY_LIMIT_MS) return { ...s, timedOut: true }
    return s
  },

  nextWakeMs(s) {
    return s.timedOut ? null : DUMMY_LIMIT_MS
  },

  view(s, viewer) {
    const done = isDone(s)
    const times: Record<number, number> = {}
    for (const [seat, ms] of Object.entries(s.presses)) {
      if (done || Number(seat) === viewer) times[Number(seat)] = ms
    }
    return { pressed: Object.keys(s.presses).map(Number).sort((a, b) => a - b), times }
  },

  result(s): Placement[] | null {
    if (!isDone(s)) return null
    const ranks = rankAscending(
      Object.entries(s.presses).map(([seat, value]) => ({ seat: Number(seat), value })),
    )
    return s.seats.map((seat) => {
      const rank = ranks.get(seat)
      return rank === undefined
        ? { seat, rank: null, reason: 'NO_INPUT' }
        : { seat, rank, reason: 'OK' }
    })
  },
}

function isDone(s: DummyState): boolean {
  return s.timedOut || s.seats.every((seat) => seat in s.presses)
}
