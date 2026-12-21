import type { RoomEvent, RoomView, ServerMessage } from './messages'

/**
 * 클라이언트가 들고 있는 방 상태. 브라우저와 봇이 같은 함수를 쓴다.
 * 규칙(기획서 21장): 사건은 현재 rev+1만 적용하고, 과거는 버리고, 공백이면 추측하지 않고 전체 상태를 다시 받는다.
 */
export type ClientRoom = {
  you: { seat: number }
  room: RoomView
  /** rev 공백을 감지했다. state.full을 받을 때까지 사건 적용을 멈춘다. */
  needsResync: boolean
  stats: { applied: number; duplicates: number; gaps: number }
}

export type ApplyOutcome = 'applied' | 'duplicate' | 'gap' | 'replaced' | 'ignored'

export function applyServerMessage(
  state: ClientRoom | null,
  message: ServerMessage,
): { state: ClientRoom | null; outcome: ApplyOutcome } {
  if (message.type === 'state.full') {
    return {
      state: {
        you: message.payload.you,
        room: message.payload.room,
        needsResync: false,
        stats: state?.stats ?? { applied: 0, duplicates: 0, gaps: 0 },
      },
      outcome: 'replaced',
    }
  }
  if (message.type === 'room.closed') return { state: null, outcome: 'replaced' }
  if (message.type !== 'room.event' || !state) return { state, outcome: 'ignored' }

  const { rev, event } = message.payload
  if (rev <= state.room.rev) {
    return {
      state: { ...state, stats: { ...state.stats, duplicates: state.stats.duplicates + 1 } },
      outcome: 'duplicate',
    }
  }
  if (rev !== state.room.rev + 1 || state.needsResync) {
    return {
      state: {
        ...state,
        needsResync: true,
        stats: { ...state.stats, gaps: state.stats.gaps + (state.needsResync ? 0 : 1) },
      },
      outcome: 'gap',
    }
  }
  return {
    state: {
      ...state,
      room: { ...applyEvent(state.room, event), rev },
      stats: { ...state.stats, applied: state.stats.applied + 1 },
    },
    outcome: 'applied',
  }
}

function applyEvent(room: RoomView, event: RoomEvent): RoomView {
  switch (event.kind) {
    case 'seat.joined':
      return {
        ...room,
        seats: [...room.seats.filter((s) => s.seat !== event.seat.seat), event.seat].sort(
          (a, b) => a.seat - b.seat,
        ),
      }
    case 'seat.left':
      return { ...room, seats: room.seats.filter((s) => s.seat !== event.seat) }
    case 'seat.ready':
      return {
        ...room,
        seats: room.seats.map((s) => (s.seat === event.seat ? { ...s, ready: event.ready } : s)),
      }
    case 'seat.connection':
      return {
        ...room,
        seats: room.seats.map((s) =>
          s.seat === event.seat ? { ...s, connected: event.connected } : s,
        ),
      }
    case 'host.changed':
      return { ...room, hostSeat: event.hostSeat }
    case 'intro.acked':
      if (!room.round || room.round.acked.includes(event.seat)) return room
      return { ...room, round: { ...room.round, acked: [...room.round.acked, event.seat] } }
    case 'phase.changed':
      return {
        ...room,
        phase: event.phase,
        phaseEndsAtMs: event.phaseEndsAtMs,
        match: event.match,
        round: event.round,
        seats: event.seats ?? room.seats,
      }
    case 'game.event':
      // 이미 끝난 라운드의 사건은 버린다.
      if (!room.round || room.round.roundId !== event.roundId) return room
      return { ...room, round: { ...room.round, game: event.game } }
    case 'round.result': {
      if (!room.match) return room
      // 같은 라운드 결과는 한 번만 기록하고, 누적표는 더하지 않고 서버 값으로 교체한다.
      const already = room.match.results.some((r) => r.roundId === event.result.roundId)
      return {
        ...room,
        match: {
          ...room.match,
          results: already ? room.match.results : [...room.match.results, event.result],
          totals: event.totals,
        },
      }
    }
  }
}
