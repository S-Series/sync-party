import { describe, expect, it } from 'vitest'
import {
  PROTOCOL_VERSION,
  applyServerMessage,
  clientMessageSchema,
  normalizeNickname,
  type ClientRoom,
  type RoomView,
  type ServerMessage,
} from './index'

const baseRoom = (): RoomView => ({
  code: 'ABCDEF',
  rev: 10,
  phase: 'PLAY',
  phaseEndsAtMs: null,
  hostSeat: 1,
  seats: [
    { seat: 1, nickname: '소라', ready: true, connected: true },
    { seat: 2, nickname: '여울', ready: true, connected: true },
  ],
  match: {
    matchId: 'M1',
    roster: [1, 2],
    n: 2,
    gameOrder: ['dummy', 'dummy'],
    results: [],
    totals: { 1: 0, 2: 0 },
    aborted: false,
  },
  round: {
    roundId: 'M1-1',
    gameId: 'dummy',
    index: 0,
    acked: [1, 2],
    participants: [1, 2],
    startAtMs: 1000,
    deadlineAtMs: 11000,
    game: { pressed: [], times: {} },
  },
})

const full = (room: RoomView): ServerMessage => ({
  v: PROTOCOL_VERSION,
  type: 'state.full',
  payload: { you: { seat: 1 }, serverNowMs: 0, room },
})

const resultEvent = (rev: number): ServerMessage => ({
  v: PROTOCOL_VERSION,
  type: 'room.event',
  payload: {
    rev,
    serverNowMs: 0,
    event: {
      kind: 'round.result',
      result: {
        roundId: 'M1-1',
        gameId: 'dummy',
        index: 0,
        voided: false,
        placements: [
          { seat: 1, rank: 1, reason: 'OK' },
          { seat: 2, rank: 2, reason: 'OK' },
        ],
        points: { 1: 4, 2: 2 },
      },
      totals: { 1: 4, 2: 2 },
    },
  },
})

const start = (): ClientRoom => applyServerMessage(null, full(baseRoom())).state!

describe('applyServerMessage', () => {
  it('Q14 같은 결과 메시지를 두 번 받아도 점수는 한 번만 반영된다', () => {
    const once = applyServerMessage(start(), resultEvent(11))
    expect(once.outcome).toBe('applied')
    const twice = applyServerMessage(once.state, resultEvent(11))
    expect(twice.outcome).toBe('duplicate')
    expect(twice.state!.room.match!.totals).toEqual({ 1: 4, 2: 2 })
    expect(twice.state!.room.match!.results).toHaveLength(1)
    expect(twice.state!.room.rev).toBe(11)
  })

  it('같은 라운드 결과가 새 rev로 다시 와도 누적표를 더하지 않는다', () => {
    const once = applyServerMessage(start(), resultEvent(11))
    const again = applyServerMessage(once.state, resultEvent(12))
    expect(again.outcome).toBe('applied')
    expect(again.state!.room.match!.totals).toEqual({ 1: 4, 2: 2 })
    expect(again.state!.room.match!.results).toHaveLength(1)
  })

  it('rev 공백이면 추측해서 적용하지 않고 전체 상태를 받을 때까지 멈춘다', () => {
    const gap = applyServerMessage(start(), resultEvent(13))
    expect(gap.outcome).toBe('gap')
    expect(gap.state!.needsResync).toBe(true)
    expect(gap.state!.room.rev).toBe(10)
    expect(gap.state!.room.match!.totals).toEqual({ 1: 0, 2: 0 })

    const stillStopped = applyServerMessage(gap.state, resultEvent(11))
    expect(stillStopped.outcome).toBe('gap')

    const healed = applyServerMessage(gap.state, full({ ...baseRoom(), rev: 13 }))
    expect(healed.state!.needsResync).toBe(false)
    expect(healed.state!.room.rev).toBe(13)
  })

  it('끝난 라운드의 게임 사건은 현재 라운드 상태를 바꾸지 않는다', () => {
    const out = applyServerMessage(start(), {
      v: PROTOCOL_VERSION,
      type: 'room.event',
      payload: {
        rev: 11,
        serverNowMs: 0,
        event: { kind: 'game.event', roundId: 'M0-2', game: { pressed: [1, 2], times: {} } },
      },
    })
    expect(out.state!.room.round!.game).toEqual({ pressed: [], times: {} })
  })
})

describe('clientMessageSchema', () => {
  it('규약 버전이 다르거나 본문이 틀리면 거절한다', () => {
    const ok = { v: 1, type: 'room.ready', payload: { ready: true } }
    expect(clientMessageSchema.safeParse(ok).success).toBe(true)
    expect(clientMessageSchema.safeParse({ ...ok, v: 2 }).success).toBe(false)
    expect(clientMessageSchema.safeParse({ ...ok, payload: { ready: 'yes' } }).success).toBe(false)
    expect(clientMessageSchema.safeParse({ ...ok, type: 'room.destroy' }).success).toBe(false)
  })
})

describe('normalizeNickname', () => {
  it('공백 제거와 길이 제한', () => {
    expect(normalizeNickname('  소라  ')).toBe('소라')
    expect(normalizeNickname('가')).toBeNull()
    expect(normalizeNickname('가나다라마바사아자차카')).toBeNull()
    expect(normalizeNickname('ab\u0007c')).toBeNull()
  })
})
