import type { ClientRoom } from '@sync-party/protocol'
import type { ReactNode } from 'react'
import { useGameKey, useKeyHint } from '../input'
import type { GameConnection, Snapshot } from '../net/connection'
import { BombPlay } from './BombPlay'
import type { BombView, StarfallView, TilesView } from '@sync-party/games'
import { StarfallPlay } from './StarfallPlay'
import { TilesPlay } from './TilesPlay'
import { ReactionCompare, ReactionPlay } from './ReactionPlay'
import type { ReactionView } from '@sync-party/games'

export type GamePlayProps = { connection: GameConnection; snap: Snapshot; cr: ClientRoom; participating: boolean }

/** 화면 쪽 게임 등록표. 서버의 packages/games 등록표와 id가 같아야 한다. */
export type GameUi = {
  id: string
  title: string
  /** 이 게임이 검증하는 동기화 주제 */
  syncTopic: string
  /** 아직 구현 전이면 false */
  ready: boolean
  intro: (keyHint: string) => string
  /** PLAY 단계의 화면과 입력 */
  Play?: (props: GamePlayProps) => ReactNode
  /** 결과 화면에 붙일 기록 표시 */
  record?: (detail: unknown, seat: number) => string
  /** 라운드 결과 화면 아래에 붙일 게임별 상세 */
  ResultExtra?: (props: { cr: ClientRoom; detail: unknown }) => ReactNode
}

type DummyView = { pressed: number[]; times: Record<number, number> }

function DummyPlay({ connection, cr, participating }: GamePlayProps) {
  const game = (cr.room.round?.game ?? { pressed: [], times: {} }) as DummyView
  const pressed = game.pressed.includes(cr.you.seat)
  const hint = useKeyHint()
  const press = () => connection.sendGameInput({ kind: 'press' })
  // 이른 입력은 서버도 거절한다. 화면은 서버가 PLAY를 알린 뒤에만 입력을 보낸다.
  useGameKey(participating && !pressed, press)
  if (!participating) return <p className="big">이번 라운드는 관전 중이에요</p>
  return pressed ? (
    <p className="huge ok" data-testid="play-state">
      눌렀어요!
    </p>
  ) : (
    <>
      <p className="huge go" data-testid="play-state">
        지금!
      </p>
      <button className="primary" data-testid="press" onClick={press}>
        누르기 ({hint})
      </button>
    </>
  )
}

export const GAME_UIS: GameUi[] = [
  {
    id: 'dummy',
    title: '더미 라운드',
    syncTopic: '방 사건 순번, 서버 시작 시각, 결과 한 번만 기록',
    ready: true,
    intro: (key) => `「지금!」이 뜨면 ${key}를 한 번 누르세요. 서버에 먼저 도착한 순서로 순위가 정해져요.`,
    Play: DummyPlay,
    record: (view, seat) => {
      const ms = (view as DummyView | null)?.times?.[seat]
      return ms === undefined ? '' : `${ms.toFixed(1)}ms`
    },
  },
  {
    id: 'reaction',
    title: '번쩍!',
    syncTopic: '시간 판정: 수신 순서 · 편도 추정 · 로컬 경과 비교 (실험 R)',
    ready: true,
    intro: (key) =>
      `도형이 별로 바뀌며 「지금!」이 뜨면 ${key}를 누르세요. 다섯 번 중 세 번 이상 성공해야 순위가 생기고, 다섯 기록의 중앙값으로 겨뤄요. 신호 전에 누르면 그 시도는 1,000ms예요.`,
    Play: ReactionPlay,
    record: (view, seat) => {
      const row = (view as ReactionView | null)?.summary?.find((r) => r.seat === seat)
      return row ? `중앙값 ${row.median.C}ms · 성공 ${row.successes}/5` : ''
    },
    ResultExtra: ReactionCompare,
  },
  {
    id: 'bomb',
    title: '폭탄 배송',
    syncTopic: '소유권과 사건 순서, 중복 요청 (실험 B)',
    ready: true,
    intro: () =>
      '폭탄은 5초마다 터지고, 그 순간 들고 있던 사람이 탈락해요. 들고 있을 때 숫자 키(좌석 번호)나 클릭으로 다른 사람에게 넘기세요. 받은 직후 0.4초 동안은 다시 넘길 수 없어요.',
    Play: BombPlay,
    record: (detail, seat) => {
      const out = (detail as BombView | null)?.eliminated.find((e) => e.seat === seat)
      return out ? `${(out.atMs / 1000).toFixed(0)}초에 폭발` : '끝까지 생존'
    },
  },
  {
    id: 'tiles',
    title: '와르르 발판',
    syncTopic: '이동 예측과 서버 보정 (실험 F)',
    ready: true,
    intro: () =>
      'WASD나 방향키로 움직여요. 황색 테두리가 줄어드는 칸은 곧 사라져요. 캐릭터 가운데 점이 있는 칸이 판정 기준이에요. 40초 동안 떨어지지 않으면 살아남아요.',
    Play: TilesPlay,
    record: (detail, seat) => {
      const out = (detail as TilesView | null)?.eliminated.find((e) => e.seat === seat)
      return out ? `${(out.tick / 60).toFixed(1)}초에 낙하` : '끝까지 생존'
    },
  },
  {
    id: 'starfall',
    title: '별비 피하기',
    syncTopic: '시드 재현과 전송량 (실험 S)',
    ready: true,
    intro: () =>
      'WASD나 방향키로 움직여 떨어지는 별을 피하세요. 위쪽의 황색 표시는 곧 별이 생기는 자리예요. 처음 2초는 무적이고, 한 번 맞으면 탈락이에요.',
    Play: StarfallPlay,
    record: (detail, seat) => {
      const out = (detail as StarfallView | null)?.eliminated.find((e) => e.seat === seat)
      return out ? `${(out.tick / 60).toFixed(1)}초에 별 #${out.starId} 피격` : '끝까지 생존'
    },
  },
]

export function gameUi(id: string | undefined): GameUi | undefined {
  return GAME_UIS.find((g) => g.id === id)
}
