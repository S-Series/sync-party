import { Rng, type Placement } from '@sync-party/sim'
import type { Game, InputOutcome, Step } from './types'

/**
 * 폭탄 배송 (기획서 11~12장). 폭탄 하나를 넘기다가 터지는 순간 들고 있던 사람이 탈락한다.
 *
 * 전달 성공 여부는 서버가 명령을 받은 시각으로만 정한다. 남은 시간이 0인 순간에는 폭발이 먼저다.
 * 소유권이 바뀔 때마다 version이 1 오르고, 폭탄이 새로 생기면 bombId가 바뀌며 version은 0부터 시작한다.
 * 불변 조건: 진행 중이고 생존자가 둘 이상이면 폭탄은 하나, 소유자는 한 명이며 그 소유자는 생존자다.
 */

export const BOMB_FUSE_MS = 5_000
export const BOMB_COOLDOWN_MS = 400
/** 예외 감시 상한. 정상적인 8인전은 7번의 폭발(35초)이면 끝난다. */
export const BOMB_LIMIT_MS = 36_000

export type Bomb = { bombId: number; owner: number; version: number; explodeAtMs: number; canPassAtMs: number }

export type BombEvent =
  | { kind: 'spawn'; atMs: number; bombId: number; to: number }
  | { kind: 'pass'; atMs: number; bombId: number; version: number; from: number; to: number }
  | { kind: 'explode'; atMs: number; bombId: number; seat: number }

export type BombState = {
  seats: number[]
  alive: number[]
  /** 탈락 순서대로 */
  eliminated: { seat: number; atMs: number }[]
  disconnected: number[]
  bomb: Bomb | null
  rngState: number
  last: BombEvent | null
  timedOut: boolean
}

export type BombView = {
  bomb: Bomb | null
  alive: number[]
  eliminated: { seat: number; atMs: number }[]
  disconnected: number[]
  last: BombEvent | null
  done: boolean
}

function draw(s: BombState, from: number[]): { seat: number; rngState: number } {
  const rng = new Rng(s.rngState)
  const value = rng.next()
  return { seat: from[value % from.length]!, rngState: value }
}

function spawn(s: BombState, atMs: number, bombId: number, explodeAtMs: number): BombState {
  // 연결이 끊긴 사람에게는 가능하면 주지 않는다.
  const reachable = s.alive.filter((seat) => !s.disconnected.includes(seat))
  const { seat, rngState } = draw(s, reachable.length > 0 ? reachable : s.alive)
  return {
    ...s,
    rngState,
    bomb: { bombId, owner: seat, version: 0, explodeAtMs, canPassAtMs: atMs + BOMB_COOLDOWN_MS },
    last: { kind: 'spawn', atMs, bombId, to: seat },
  }
}

const isDone = (s: BombState) => s.timedOut || s.alive.length <= 1

export const bombGame: Game<BombState, BombView> = {
  id: 'bomb',
  limitMs: BOMB_LIMIT_MS,

  init(seats, seed) {
    const base: BombState = {
      seats: [...seats],
      alive: [...seats],
      eliminated: [],
      disconnected: [],
      bomb: null,
      rngState: seed >>> 0 || 1,
      last: null,
      timedOut: false,
    }
    return spawn(base, 0, 1, BOMB_FUSE_MS)
  },

  input(s, actor, raw, at: Step): InputOutcome<BombState> {
    const cmd = raw as { kind?: unknown; bombId?: unknown; version?: unknown; targetSeat?: unknown } | null
    if (
      typeof cmd !== 'object' ||
      cmd === null ||
      cmd.kind !== 'pass' ||
      !Number.isInteger(cmd.bombId) ||
      !Number.isInteger(cmd.version) ||
      !Number.isInteger(cmd.targetSeat)
    ) {
      return { ok: false, state: s, code: 'BAD_PAYLOAD' }
    }
    const bomb = s.bomb
    if (isDone(s) || !bomb) return { ok: false, state: s, code: 'ROUND_OVER' }
    // 호스트가 도착 시각까지의 폭발을 먼저 처리했으므로, 이미 터진 폭탄을 가리키면 여기서 걸린다.
    if (cmd.bombId !== bomb.bombId) return { ok: false, state: s, code: 'STALE_BOMB' }
    if (!s.alive.includes(actor)) return { ok: false, state: s, code: 'NOT_PARTICIPANT' }
    if (cmd.version !== bomb.version) return { ok: false, state: s, code: 'VERSION_MISMATCH' }
    if (bomb.owner !== actor) return { ok: false, state: s, code: 'NOT_OWNER' }
    if (at.nowMs < bomb.canPassAtMs) return { ok: false, state: s, code: 'COOLDOWN' }
    const target = cmd.targetSeat as number
    if (target === actor || !s.alive.includes(target) || s.disconnected.includes(target)) {
      return { ok: false, state: s, code: 'BAD_TARGET' }
    }
    // 전달해도 폭발 시각은 바뀌지 않는다.
    const version = bomb.version + 1
    return {
      ok: true,
      state: {
        ...s,
        bomb: { ...bomb, owner: target, version, canPassAtMs: at.nowMs + BOMB_COOLDOWN_MS },
        last: { kind: 'pass', atMs: at.nowMs, bombId: bomb.bombId, version, from: actor, to: target },
      },
    }
  },

  advance(s, to) {
    let state = s
    while (!isDone(state) && state.bomb && to.nowMs >= state.bomb.explodeAtMs) {
      const { bombId, owner, explodeAtMs } = state.bomb
      state = {
        ...state,
        alive: state.alive.filter((seat) => seat !== owner),
        eliminated: [...state.eliminated, { seat: owner, atMs: explodeAtMs }],
        bomb: null,
        last: { kind: 'explode', atMs: explodeAtMs, bombId, seat: owner },
      }
      // 추가 연출 시간을 퓨즈 밖에 넣지 않는다. 다음 폭발은 정확히 한 주기 뒤다.
      if (state.alive.length > 1) state = spawn(state, explodeAtMs, bombId + 1, explodeAtMs + BOMB_FUSE_MS)
    }
    if (!isDone(state) && to.nowMs >= BOMB_LIMIT_MS) state = { ...state, timedOut: true, bomb: null }
    return state
  },

  nextWakeMs(s) {
    if (isDone(s)) return null
    return Math.min(s.bomb?.explodeAtMs ?? BOMB_LIMIT_MS, BOMB_LIMIT_MS)
  },

  presence(s, seat, connected) {
    const disconnected = connected ? s.disconnected.filter((x) => x !== seat) : [...new Set([...s.disconnected, seat])]
    return { ...s, disconnected }
  },

  view(s) {
    return {
      bomb: s.bomb,
      alive: s.alive,
      eliminated: s.eliminated,
      disconnected: s.disconnected,
      last: s.last,
      done: isDone(s),
    }
  },

  result(s): Placement[] | null {
    if (!isDone(s)) return null
    // 끝까지 남은 사람이 1위, 나머지는 늦게 탈락한 순서.
    const out = new Map<number, number>()
    for (const seat of s.alive) out.set(seat, 1)
    const order = [...s.eliminated].reverse()
    order.forEach((e, i) => out.set(e.seat, s.alive.length + i + 1))
    return s.seats.map((seat) => ({ seat, rank: out.get(seat) ?? null, reason: out.has(seat) ? 'OK' : 'NO_INPUT' }))
  },
}
