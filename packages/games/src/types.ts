import type { Placement } from '@sync-party/sim'

/** 라운드 기준 시각. nowMs는 PLAY 시작(서버가 예약한 시작 시각)부터의 경과 밀리초다. */
export type Step = { tick: number; nowMs: number }

export type InputOutcome<S> =
  | { ok: true; state: S }
  | { ok: false; state: S; code: string }

/**
 * 기획서 18장의 게임 계약. 게임은 실제 시계, 소켓, 방장, 점수판을 모른다.
 * 호스트(방)는 input 전에 advance로 그 시각까지의 만료 사건을 먼저 처리한다.
 */
export interface Game<S, V> {
  readonly id: string
  /** PLAY 제한 시간(ms). 호스트가 이 시각에 advance를 한 번 더 부른다. */
  readonly limitMs: number
  init(seats: number[], seed: number): S
  /** cmd는 검증 전 값이다. 형식이 틀리면 BAD_PAYLOAD로 거절한다. */
  input(s: S, actor: number, cmd: unknown, at: Step): InputOutcome<S>
  /** 변한 것이 없으면 같은 객체를 그대로 돌려준다. 호스트는 이것으로 전송 여부를 정한다. */
  advance(s: S, to: Step): S
  /** 다음으로 advance가 필요한 시각(라운드 기준 ms). 없으면 null. 호스트가 이 시각에 타이머를 건다. */
  nextWakeMs(s: S): number | null
  /**
   * 고정 틱 게임이면 초당 틱 수. 호스트가 틱 루프를 돌리며 advance에 목표 틱을 넘기고,
   * 3틱마다 view를 위치 스냅샷으로 보낸다. 이 경우 nextWakeMs는 쓰지 않는다.
   */
  readonly tickHz?: number
  /** 참가자의 연결 상태가 바뀌었다. 필요한 게임만 구현한다. */
  presence?(s: S, seat: number, connected: boolean, at: Step): S
  /** viewer에게 보내도 되는 정보만 고른다. */
  view(s: S, viewer: number | null): V
  /** 진행 중이면 null. */
  result(s: S): Placement[] | null
}
