import { Rng, rankAscending, type Placement } from '@sync-party/sim'
import type { Game, InputOutcome, Step } from './types'

/**
 * 번쩍! (기획서 09~10장). 다섯 번의 신호에 맞춰 키를 누른다.
 *
 * 공식 기록은 C 방식(클라이언트의 로컬 경과시간: 키다운 처리 시각 − 신호를 그리기 직전 시각)이다.
 * 같은 입력으로 A(서버 수신 시각 − 신호 시각)와 B(A − RTT ÷ 2)도 함께 계산해 비교용으로 남긴다.
 * C는 클라이언트를 믿는 방식이라 고의 조작은 막지 못한다. 친구끼리의 캐주얼 플레이를 전제한다.
 */

export const REACTION_ATTEMPTS = 5
export const REACTION_READY_MS = 500
export const REACTION_WAIT_MIN_MS = 1_500
export const REACTION_WAIT_MAX_MS = 3_000
export const REACTION_SIGNAL_MS = 1_000
/** 신호 후 접수를 닫는 시각. 유효 범위 1,000ms에 수신 여유 500ms를 더했다. */
export const REACTION_CLOSE_MS = 1_500
/** 접수를 닫은 뒤 결과를 보여 주는 시간 */
export const REACTION_FEEDBACK_MS = 1_000
export const REACTION_PENALTY_MS = 1_000
export const REACTION_MIN_SUCCESSES = 3
/** 신호 도달 후 이보다 늦게 처음 그렸으면 기술 실패 */
export const REACTION_MAX_DRAW_LATE_MS = 100
/** 이보다 짧은 기록은 검토 표시만 남긴다 */
export const REACTION_REVIEW_BELOW_MS = 50

export type ReactionStatus = 'OK' | 'EARLY' | 'TIMEOUT' | 'TECH'

export type ReactionRecord = {
  status: ReactionStatus
  /** 공식 기록(ms). 실패는 1,000 */
  ms: number
  /** 비교용 세 판정의 원값(ms). 계산할 수 없으면 null */
  a: number | null
  b: number | null
  c: number | null
  /** 이례적으로 짧은 기록 */
  review?: boolean
}

export type ReactionState = {
  seats: number[]
  /** 시도별 대기 길이. 서버만 안다. */
  waits: number[]
  attempt: number
  attemptStartMs: number
  /** 현재 시도의 접수가 닫혔고 결과를 보여 주는 중 */
  closed: boolean
  /** 현재 시도에 제출된 기록 */
  current: Record<number, ReactionRecord>
  /** 확정된 시도별 기록 */
  history: Record<number, ReactionRecord>[]
  done: boolean
}

export type ReactionMethod = 'A' | 'B' | 'C'

export type ReactionSummary = {
  seat: number
  successes: number
  /** 다섯 값(실패는 1,000)의 중앙값. 방식별 */
  median: Record<ReactionMethod, number>
  /** 방식별 순위. 기록 미달이면 null */
  rank: Record<ReactionMethod, number | null>
}

export type ReactionView = {
  total: number
  /** 현재 시도. 시각은 라운드 시작 기준 ms다. 다음 시도의 대기 시간은 보내지 않는다. */
  attempt: { index: number; startMs: number; signalMs: number; closeMs: number; closed: boolean } | null
  /** 현재 시도에 제출을 마친 좌석 */
  pressed: number[]
  /** 현재 시도의 내 제출 */
  mine: ReactionRecord | null
  /** 확정된 시도별 기록(모든 좌석) */
  history: Record<number, ReactionRecord>[]
  summary: ReactionSummary[] | null
}

type PressCmd = { kind: 'press'; attempt: number; shownAtMs: number; pressedAtMs: number; drawLateMs: number; rttMs: number | null }
type SimpleCmd = { kind: 'early'; attempt: number } | { kind: 'tech'; attempt: number }

function parseCmd(cmd: unknown): PressCmd | SimpleCmd | null {
  if (typeof cmd !== 'object' || cmd === null) return null
  const c = cmd as Record<string, unknown>
  if (!Number.isInteger(c.attempt)) return null
  if (c.kind === 'early') return { kind: 'early', attempt: c.attempt as number }
  if (c.kind === 'tech') return { kind: 'tech', attempt: c.attempt as number }
  if (c.kind !== 'press') return null
  const nums = [c.shownAtMs, c.pressedAtMs, c.drawLateMs]
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (c.rttMs !== null && !(typeof c.rttMs === 'number' && Number.isFinite(c.rttMs) && c.rttMs >= 0)) return null
  return c as unknown as PressCmd
}

const signalMs = (s: ReactionState) => s.attemptStartMs + REACTION_READY_MS + s.waits[s.attempt]!
const closeMs = (s: ReactionState) => signalMs(s) + REACTION_CLOSE_MS
const nextStartMs = (s: ReactionState) => closeMs(s) + REACTION_FEEDBACK_MS

const fail = (status: ReactionStatus, a: number | null = null, b: number | null = null, c: number | null = null): ReactionRecord => ({
  status,
  ms: REACTION_PENALTY_MS,
  a,
  b,
  c,
})

const round3 = (n: number) => Math.round(n * 1000) / 1000

export const reactionGame: Game<ReactionState, ReactionView> = {
  id: 'reaction',
  limitMs:
    REACTION_ATTEMPTS * (REACTION_READY_MS + REACTION_WAIT_MAX_MS + REACTION_CLOSE_MS + REACTION_FEEDBACK_MS),

  init(seats, seed) {
    const rng = new Rng(seed)
    const span = REACTION_WAIT_MAX_MS - REACTION_WAIT_MIN_MS + 1
    return {
      seats: [...seats],
      waits: Array.from({ length: REACTION_ATTEMPTS }, () => REACTION_WAIT_MIN_MS + rng.int(span)),
      attempt: 0,
      attemptStartMs: 0,
      closed: false,
      current: {},
      history: [],
      done: false,
    }
  },

  input(s, actor, raw, at: Step): InputOutcome<ReactionState> {
    const cmd = parseCmd(raw)
    if (!cmd) return { ok: false, state: s, code: 'BAD_PAYLOAD' }
    if (!s.seats.includes(actor)) return { ok: false, state: s, code: 'NOT_PARTICIPANT' }
    // 과거 시도나 이미 닫힌 시도의 입력은 무시한다.
    if (s.done || cmd.attempt !== s.attempt || s.closed) return { ok: false, state: s, code: 'STALE_ATTEMPT' }
    if (actor in s.current) return { ok: false, state: s, code: 'ALREADY_SUBMITTED' }

    const signal = signalMs(s)
    let record: ReactionRecord
    if (cmd.kind === 'tech') {
      record = fail('TECH')
    } else if (cmd.kind === 'early') {
      record = fail('EARLY')
    } else {
      const a = round3(at.nowMs - signal)
      const b = cmd.rttMs === null ? null : round3(a - cmd.rttMs / 2)
      const c = round3(cmd.pressedAtMs - cmd.shownAtMs)
      if (at.nowMs < signal) {
        // 신호 전에 서버에 도착한 '신호 후 입력'은 있을 수 없다.
        record = fail('EARLY', a, b, c)
      } else if (cmd.rttMs === null || cmd.drawLateMs > REACTION_MAX_DRAW_LATE_MS) {
        record = fail('TECH', a, b, c)
      } else if (c < 0 || c >= REACTION_SIGNAL_MS) {
        record = fail('TIMEOUT', a, b, c)
      } else {
        record = { status: 'OK', ms: Math.min(999, Math.round(c)), a, b, c }
        if (c < REACTION_REVIEW_BELOW_MS) record.review = true
      }
    }
    return { ok: true, state: { ...s, current: { ...s.current, [actor]: record } } }
  },

  advance(s, to) {
    let state = s
    for (;;) {
      if (state.done) return state
      if (!state.closed) {
        if (to.nowMs < closeMs(state)) return state
        // 접수 마감. 입력이 없던 사람은 서버가 직접 실패를 기록한다.
        const records: Record<number, ReactionRecord> = {}
        for (const seat of state.seats) records[seat] = state.current[seat] ?? fail('TIMEOUT')
        state = { ...state, closed: true, history: [...state.history, records] }
      } else {
        if (to.nowMs < nextStartMs(state)) return state
        if (state.attempt + 1 >= REACTION_ATTEMPTS) {
          state = { ...state, done: true, current: {} }
        } else {
          state = {
            ...state,
            attempt: state.attempt + 1,
            attemptStartMs: nextStartMs(state),
            closed: false,
            current: {},
          }
        }
      }
    }
  },

  nextWakeMs(s) {
    if (s.done) return null
    return s.closed ? nextStartMs(s) : closeMs(s)
  },

  view(s, viewer) {
    return {
      total: REACTION_ATTEMPTS,
      attempt: s.done
        ? null
        : { index: s.attempt, startMs: s.attemptStartMs, signalMs: signalMs(s), closeMs: closeMs(s), closed: s.closed },
      pressed: Object.keys(s.current).map(Number).sort((a, b) => a - b),
      mine: viewer !== null ? (s.current[viewer] ?? null) : null,
      history: s.history,
      summary: s.done ? summarize(s) : null,
    }
  },

  result(s): Placement[] | null {
    if (!s.done) return null
    return summarize(s).map((row) =>
      row.rank.C === null
        ? { seat: row.seat, rank: null, reason: 'TOO_FEW_VALID' }
        : { seat: row.seat, rank: row.rank.C, reason: 'OK' },
    )
  },
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/** 방식별 중앙값과 순위. 성공 3회 미만이면 어느 방식에서도 순위가 없다. */
export function summarize(s: ReactionState): ReactionSummary[] {
  const methods: ReactionMethod[] = ['A', 'B', 'C']
  const rows = s.seats.map((seat) => {
    const records = s.history.map((h) => h[seat] ?? fail('TIMEOUT'))
    const value = (r: ReactionRecord, m: ReactionMethod) => {
      if (r.status !== 'OK') return REACTION_PENALTY_MS
      const raw = m === 'A' ? r.a : m === 'B' ? r.b : r.c
      return raw === null ? REACTION_PENALTY_MS : Math.round(raw)
    }
    return {
      seat,
      successes: records.filter((r) => r.status === 'OK').length,
      median: Object.fromEntries(methods.map((m) => [m, median(records.map((r) => value(r, m)))])) as Record<ReactionMethod, number>,
      rank: { A: null, B: null, C: null } as Record<ReactionMethod, number | null>,
    }
  })
  const eligible = rows.filter((r) => r.successes >= REACTION_MIN_SUCCESSES)
  for (const m of methods) {
    const ranks = rankAscending(eligible.map((r) => ({ seat: r.seat, value: r.median[m] })))
    for (const row of eligible) row.rank[m] = ranks.get(row.seat) ?? null
  }
  return rows
}
