/**
 * 기획서 16장의 공유 난수. xorshift32: 왼쪽 13, 논리 오른쪽 17, 왼쪽 5.
 * 0 시드는 허용하지 않는다(0이면 1로 바꾼다). 판정에 쓰는 난수는 이 파일 하나만 쓴다.
 */
export function xorshift32(state: number): number {
  let x = state >>> 0 || 1
  x ^= x << 13
  x >>>= 0
  x ^= x >>> 17
  x ^= x << 5
  return x >>> 0
}

export class Rng {
  private state: number
  constructor(seed: number) {
    this.state = seed >>> 0 || 1
  }
  /** 다음 32비트 부호 없는 정수 */
  next(): number {
    this.state = xorshift32(this.state)
    return this.state
  }
  /** 0 이상 n 미만의 정수 */
  int(n: number): number {
    return this.next() % n
  }
}
