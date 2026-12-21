/**
 * 시간 원천. 서버 규칙은 실제 시계를 직접 읽지 않고 이 인터페이스만 쓴다.
 * 테스트와 실험에서는 VirtualClock으로 바꿔 같은 입력을 즉시 재생한다.
 */
export interface Clock {
  /** 단조 증가하는 밀리초. 원점은 구현마다 다르다. */
  now(): number
  setTimeout(fn: () => void, delayMs: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

export type TimerHandle = { readonly id: number }

export class RealClock implements Clock {
  private nextId = 1
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>()

  now(): number {
    return performance.now()
  }

  setTimeout(fn: () => void, delayMs: number): TimerHandle {
    const id = this.nextId++
    const t = setTimeout(() => {
      this.timers.delete(id)
      fn()
    }, Math.max(0, delayMs))
    this.timers.set(id, t)
    return { id }
  }

  clearTimeout(handle: TimerHandle): void {
    const t = this.timers.get(handle.id)
    if (t !== undefined) {
      clearTimeout(t)
      this.timers.delete(handle.id)
    }
  }
}

type VirtualTimer = { id: number; at: number; order: number; fn: () => void }

/** 기다리지 않는 시계. advance()가 만료 시각 순서(같으면 등록 순서)로 타이머를 실행한다. */
export class VirtualClock implements Clock {
  private nowMs: number
  private nextId = 1
  private order = 0
  private timers: VirtualTimer[] = []

  constructor(startMs = 0) {
    this.nowMs = startMs
  }

  now(): number {
    return this.nowMs
  }

  setTimeout(fn: () => void, delayMs: number): TimerHandle {
    const id = this.nextId++
    this.timers.push({ id, at: this.nowMs + Math.max(0, delayMs), order: this.order++, fn })
    return { id }
  }

  clearTimeout(handle: TimerHandle): void {
    this.timers = this.timers.filter((t) => t.id !== handle.id)
  }

  get pendingTimers(): number {
    return this.timers.length
  }

  /** 시각을 ms만큼 진행한다. 그 사이 만료되는 타이머는 각자의 만료 시각에 실행된다. */
  advance(ms: number): void {
    const target = this.nowMs + ms
    for (;;) {
      let next: VirtualTimer | undefined
      for (const t of this.timers) {
        if (t.at > target) continue
        if (!next || t.at < next.at || (t.at === next.at && t.order < next.order)) next = t
      }
      if (!next) break
      this.timers = this.timers.filter((t) => t !== next)
      this.nowMs = Math.max(this.nowMs, next.at)
      next.fn()
    }
    this.nowMs = target
  }
}
