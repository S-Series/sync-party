import { z } from 'zod'

/** 메시지 규약 버전. 맞지 않으면 VERSION_MISMATCH로 새로고침을 안내한다. */
export const PROTOCOL_VERSION = 1

export const MAX_SEATS = 8
export const MIN_PLAYERS = 2
/** 클라이언트 메시지 한 건의 수신 한도(바이트). */
export const MAX_CLIENT_MESSAGE_BYTES = 8 * 1024
/** 연결당 초당 메시지 한도. */
export const MAX_CLIENT_MESSAGES_PER_SEC = 90

export type Phase =
  | 'LOBBY'
  | 'INTRO'
  | 'COUNTDOWN'
  | 'PLAY'
  | 'ROUND_RESULT'
  | 'FINAL'
  | 'CLOSED'

export const REJECT_CODES = [
  'BAD_PAYLOAD',
  'VERSION_MISMATCH',
  'RATE_LIMITED',
  'NOT_IN_ROOM',
  'ALREADY_IN_ROOM',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'ROOM_IN_PROGRESS',
  'BAD_NICKNAME',
  'NICKNAME_TAKEN',
  'NOT_HOST',
  'NOT_READY',
  'NOT_ENOUGH_PLAYERS',
  'WRONG_PHASE',
  'STALE_ROUND',
  'NOT_PARTICIPANT',
  'REQUEST_CONFLICT',
  'ALREADY_PRESSED',
  'ROUND_OVER',
  'DEV_ONLY',
] as const
export type RejectCode = (typeof REJECT_CODES)[number] | (string & {})

// ---------------------------------------------------------------------------
// 클라이언트 -> 서버. 서버는 보낸 사람을 연결에서 알아내며 본문의 좌석 값을 믿지 않는다.
// ---------------------------------------------------------------------------

const envelope = {
  v: z.literal(PROTOCOL_VERSION),
  roomId: z.string().max(16).optional(),
  matchId: z.string().max(32).optional(),
  roundId: z.string().max(40).optional(),
  requestId: z.string().min(1).max(40).optional(),
}

const msg = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({ ...envelope, type: z.literal(type), payload })

const empty = z.object({}).strict()

export const clientMessageSchema = z.discriminatedUnion('type', [
  msg('clock.ping', z.object({ probeId: z.number().int(), c0: z.number().finite() })),
  // fast는 개발 모드 서버에서만 통한다. 단계 대기 시간을 줄인 방을 만든다.
  msg('room.create', z.object({ nickname: z.string().max(64), fast: z.boolean().optional() })),
  msg('room.join', z.object({ nickname: z.string().max(64), code: z.string().max(16) })),
  msg('room.ready', z.object({ ready: z.boolean() })),
  msg('room.leave', empty),
  // games는 개발 모드 서버에서만 통한다. 이번 경기의 게임 순서를 직접 정한다.
  msg('match.start', z.object({ games: z.array(z.string().max(32)).min(1).max(8).optional() }).strict()),
  msg('match.return', empty),
  msg('intro.ack', empty),
  // payload는 현재 게임이 직접 검증한다. roundId와 requestId가 필수다.
  msg('game.input', z.unknown()),
  // 이동 입력 묶음. 고정 스텝 1~4개의 방향 비트. 응답은 없고 스냅샷의 ack로 확인한다.
  msg(
    'move.batch',
    z.object({ firstSeq: z.number().int().min(0), dirs: z.array(z.number().int().min(0).max(15)).min(1).max(4) }),
  ),
  msg('state.request', empty),
])

export type ClientMessage = z.infer<typeof clientMessageSchema>
export type ClientMessageType = ClientMessage['type']

// ---------------------------------------------------------------------------
// 서버 -> 클라이언트
// ---------------------------------------------------------------------------

export type SeatView = { seat: number; nickname: string; ready: boolean; connected: boolean }

export type PlacementView = { seat: number; rank: number | null; reason: string }

export type RoundResultView = {
  roundId: string
  gameId: string
  index: number
  /** 참가자 부족 등으로 무효가 된 라운드 */
  voided: boolean
  placements: PlacementView[]
  /** 이번 라운드 획득점 (seat -> 점수) */
  points: Record<number, number>
  /** 게임이 공개한 최종 상세(기록, 비교값 등). 결과 화면이 쓴다. */
  detail?: unknown
}

export type MatchView = {
  matchId: string
  /** 경기 시작 시점에 고정한 좌석 명단과 인원 N */
  roster: number[]
  n: number
  gameOrder: string[]
  results: RoundResultView[]
  /** 누적 점수표 전체. 클라이언트는 더하지 않고 통째로 교체한다. */
  totals: Record<number, number>
  aborted: boolean
}

export type RoundView = {
  roundId: string
  gameId: string
  index: number
  acked: number[]
  participants: number[] | null
  /** 서버 시각 기준 PLAY 시작·마감. COUNTDOWN에 들어갈 때 예약된다. */
  startAtMs: number | null
  deadlineAtMs: number | null
  /** 게임이 이 수신자에게 공개한 상태 */
  game: unknown
}

export type RoomView = {
  code: string
  /** 방 사건 순번. 사건을 하나 적용할 때마다 1씩 증가한다. */
  rev: number
  phase: Phase
  /** 현재 단계가 끝날 예정인 서버 시각. 없으면 null */
  phaseEndsAtMs: number | null
  hostSeat: number
  seats: SeatView[]
  match: MatchView | null
  round: RoundView | null
}

export type RoomEvent =
  | { kind: 'seat.joined'; seat: SeatView }
  | { kind: 'seat.left'; seat: number }
  | { kind: 'seat.ready'; seat: number; ready: boolean }
  | { kind: 'seat.connection'; seat: number; connected: boolean }
  | { kind: 'host.changed'; hostSeat: number }
  | { kind: 'intro.acked'; seat: number }
  | {
      kind: 'phase.changed'
      phase: Phase
      phaseEndsAtMs: number | null
      match: MatchView | null
      round: RoundView | null
      /** 로비로 돌아갈 때처럼 좌석 전체가 바뀌면 함께 보낸다. */
      seats?: SeatView[]
    }
  | { kind: 'game.event'; roundId: string; game: unknown }
  | { kind: 'round.result'; result: RoundResultView; totals: Record<number, number> }

export type ServerMessage =
  | { v: number; type: 'clock.pong'; payload: { probeId: number; c0: number; s1: number; s2: number } }
  | { v: number; type: 'state.full'; payload: { you: { seat: number }; serverNowMs: number; room: RoomView } }
  | { v: number; type: 'room.event'; payload: { rev: number; serverNowMs: number; event: RoomEvent } }
  | {
      v: number
      type: 'cmd.result'
      requestId?: string
      payload: { forType: string; ok: boolean; code?: RejectCode; message?: string }
    }
  /** 위치 스냅샷. 곧 새 값으로 대체되므로 rev를 올리지 않는다. 더 최신 tick만 쓴다. */
  | { v: number; type: 'state.snapshot'; payload: { roundId: string; tick: number; rev: number; game: unknown } }
  | { v: number; type: 'room.closed'; payload: { reason: string } }

export function encode(message: ServerMessage | ClientMessage): string {
  return JSON.stringify(message)
}
