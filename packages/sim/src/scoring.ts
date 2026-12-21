/** 한 라운드에서 게임이 내놓는 순위. rank가 null이면 유효 기록 없음(0점)이다. */
export type Placement = { seat: number; rank: number | null; reason: string }

/**
 * 기획서 05장. 단독 순위 r의 점수는 2 × (N − r + 1).
 * 공동 순위는 차지한 순위들의 배점을 평균한다(연속한 짝수의 평균이라 항상 정수).
 * N은 경기 시작 인원으로 고정한다.
 */
export function scoreRound(placements: Placement[], n: number): Record<number, number> {
  const points: Record<number, number> = {}
  const byRank = new Map<number, number[]>()
  for (const p of placements) {
    points[p.seat] = 0
    if (p.rank === null) continue
    const list = byRank.get(p.rank) ?? []
    list.push(p.seat)
    byRank.set(p.rank, list)
  }
  for (const [rank, seats] of byRank) {
    let sum = 0
    for (let i = 0; i < seats.length; i++) sum += 2 * (n - (rank + i) + 1)
    const each = sum / seats.length
    for (const seat of seats) points[seat] = Math.max(0, each)
  }
  return points
}

/** 값이 작을수록 높은 순위. 같은 값은 공동 순위이고 다음 순위는 그만큼 건너뛴다. */
export function rankAscending(entries: { seat: number; value: number }[]): Map<number, number> {
  const sorted = [...entries].sort((a, b) => a.value - b.value)
  const ranks = new Map<number, number>()
  let prevValue: number | undefined
  let prevRank = 0
  sorted.forEach((e, i) => {
    const rank = prevValue !== undefined && e.value === prevValue ? prevRank : i + 1
    ranks.set(e.seat, rank)
    prevValue = e.value
    prevRank = rank
  })
  return ranks
}
