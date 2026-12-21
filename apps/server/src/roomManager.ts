import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, normalizeRoomCode } from '@sync-party/protocol'
import type { Clock } from '@sync-party/sim'
import { Room, type RoomHooks } from './room'
import { scaleTimings, type Timings } from './timings'

/** 개발 모드의 '빠른 진행' 방이 쓰는 단계 시간 배율 */
export const FAST_SCALE = 0.25

export class RoomManager {
  private readonly rooms = new Map<string, Room>()

  constructor(
    private readonly clock: Clock,
    private readonly timings: Timings,
    private readonly hooks: Pick<RoomHooks, 'log' | 'nextSeed' | 'devMode' | 'gameOrder'> = {},
    private readonly random: () => number = Math.random,
  ) {}

  get size(): number {
    return this.rooms.size
  }

  create(opts: { fast?: boolean } = {}): Room {
    let code: string
    do {
      code = Array.from(
        { length: ROOM_CODE_LENGTH },
        () => ROOM_CODE_ALPHABET[Math.floor(this.random() * ROOM_CODE_ALPHABET.length)],
      ).join('')
    } while (this.rooms.has(code))
    const timings = opts.fast && this.hooks.devMode ? scaleTimings(this.timings, FAST_SCALE) : this.timings
    const room = new Room(code, this.clock, timings, {
      ...this.hooks,
      onClosed: (r) => this.rooms.delete(r.code),
    })
    this.rooms.set(code, room)
    return room
  }

  find(rawCode: string): Room | undefined {
    return this.rooms.get(normalizeRoomCode(rawCode))
  }
}
