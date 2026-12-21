/**
 * 서버와 클라이언트가 함께 쓰는 정수 이동 (기획서 13장).
 * 좌표는 1 월드 단위를 정수 1,000으로 저장한다. 한 틱의 축 이동은 5,000(초당 300단위),
 * 대각선은 축마다 3,536이다. 같은 축의 반대 키는 상쇄한다.
 */
export const SUB = 1_000
export const AXIS_STEP = 5_000
export const DIAG_STEP = 3_536
export const TICK_HZ = 60
export const SNAPSHOT_EVERY_TICKS = 3

export const DIR_UP = 1
export const DIR_DOWN = 2
export const DIR_LEFT = 4
export const DIR_RIGHT = 8

/** 저장 좌표(정수)의 허용 범위. 양 끝 포함. */
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number }
export type Point = { x: number; y: number }

export function stepMove(p: Point, dir: number, b: Bounds): Point {
  const dx = (dir & DIR_RIGHT ? 1 : 0) - (dir & DIR_LEFT ? 1 : 0)
  const dy = (dir & DIR_DOWN ? 1 : 0) - (dir & DIR_UP ? 1 : 0)
  if (dx === 0 && dy === 0) return p
  const step = dx !== 0 && dy !== 0 ? DIAG_STEP : AXIS_STEP
  return {
    x: Math.min(b.maxX, Math.max(b.minX, p.x + dx * step)),
    y: Math.min(b.maxY, Math.max(b.minY, p.y + dy * step)),
  }
}

/**
 * 서버 쪽 이동 입력 대기열 (기획서 14장).
 * 한 틱에 한 스텝만 소비하고, 비어 있으면 그 틱은 움직이지 않는다. 밀린 입력을 몰아서 적용하지 않는다.
 */
export type InputQueue = {
  dirs: number[]
  /** dirs[0]의 seq. 비어 있으면 다음에 받을 seq */
  headSeq: number
  /** 마지막으로 소비했거나 버린 seq. 클라이언트는 여기까지의 입력을 지운다. */
  ack: number
  dropped: number
}

export const MAX_QUEUED_STEPS = 12

export function newInputQueue(): InputQueue {
  return { dirs: [], headSeq: 0, ack: -1, dropped: 0 }
}

/** 받은 묶음을 대기열에 넣는다. 이미 받은 seq는 버리고, 12스텝을 넘으면 가장 오래된 것부터 버린다. */
export function pushSteps(q: InputQueue, firstSeq: number, dirs: number[]): void {
  dirs.forEach((dir, i) => {
    const seq = firstSeq + i
    const expected = q.headSeq + q.dirs.length
    if (seq < expected) return
    if (seq > expected) {
      // 중간이 빠졌다. 빠진 스텝은 채우지 않는다.
      if (q.dirs.length === 0) q.headSeq = seq
      else return
    }
    q.dirs.push(dir & 15)
    if (q.dirs.length > MAX_QUEUED_STEPS) {
      q.dirs.shift()
      q.ack = q.headSeq
      q.headSeq++
      q.dropped++
    }
  })
}

/** 이번 틱에 쓸 방향. 대기열이 비었으면 null(이동 없음). */
export function popStep(q: InputQueue): number | null {
  const dir = q.dirs.shift()
  if (dir === undefined) return null
  q.ack = q.headSeq
  q.headSeq++
  return dir
}

export function clearSteps(q: InputQueue): void {
  if (q.dirs.length === 0) return
  q.headSeq += q.dirs.length
  q.ack = q.headSeq - 1
  q.dirs = []
}
