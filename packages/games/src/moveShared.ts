import { clearSteps, newInputQueue, pushSteps, type InputQueue, type Placement } from '@sync-party/sim'

/** 이동 게임 두 종이 함께 쓰는 플레이어 상태와 순위 계산. */
export type Mover = { x: number; y: number; alive: boolean; elimTick: number | null; input: InputQueue }
export type MoverView = { seat: number; x: number; y: number; alive: boolean }

export function newMover(x: number, y: number): Mover {
  return { x, y, alive: true, elimTick: null, input: newInputQueue() }
}

export function cloneMovers(players: Record<number, Mover>): Record<number, Mover> {
  const out: Record<number, Mover> = {}
  for (const [seat, p] of Object.entries(players)) {
    out[Number(seat)] = { ...p, input: { ...p.input, dirs: [...p.input.dirs] } }
  }
  return out
}

/** move 명령을 대기열에 넣는다. 형식이 틀리면 false. 대기열은 제자리에서 바뀐다. */
export function acceptMove(player: Mover | undefined, cmd: unknown): boolean {
  const c = cmd as { firstSeq?: unknown; dirs?: unknown } | null
  if (!player || !c || !Number.isInteger(c.firstSeq) || (c.firstSeq as number) < 0) return false
  if (!Array.isArray(c.dirs) || c.dirs.length < 1 || c.dirs.length > 4) return false
  if (!c.dirs.every((d) => Number.isInteger(d) && d >= 0 && d <= 15)) return false
  if (player.alive) pushSteps(player.input, c.firstSeq as number, c.dirs as number[])
  return true
}

export function stopMover(player: Mover | undefined): void {
  if (player) clearSteps(player.input)
}

/**
 * 생존 게임 순위 (기획서 05장). 제한 시간까지 생존한 사람이 공동 1위,
 * 나머지는 탈락한 틱의 내림차순이며 같은 틱에 탈락하면 공동 순위다.
 */
export function survivalPlacements(seats: number[], players: Record<number, Mover>): Placement[] {
  const key = (seat: number) => players[seat]!.elimTick ?? Number.POSITIVE_INFINITY
  return seats.map((seat) => ({
    seat,
    rank: 1 + seats.filter((other) => key(other) > key(seat)).length,
    reason: 'OK',
  }))
}
