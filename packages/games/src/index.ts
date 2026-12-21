import { bombGame } from './bomb'
import { dummyGame } from './dummy'
import { reactionGame } from './reaction'
import { starfallGame } from './starfall'
import { tilesGame } from './tiles'
import type { Game } from './types'

export * from './types'
export * from './dummy'
export * from './reaction'
export * from './bomb'
export * from './moveShared'
export * from './tiles'
export * from './starfall'

/** 게임 등록표. 새 게임은 여기에 추가한다. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const GAMES: Record<string, Game<any, unknown>> = {
  [dummyGame.id]: dummyGame,
  [reactionGame.id]: reactionGame,
  [bombGame.id]: bombGame,
  [tilesGame.id]: tilesGame,
  [starfallGame.id]: starfallGame,
}

/** 한 경기의 게임 순서. 게임이 붙을 때마다 여기에 추가한다. */
export const DEFAULT_GAME_ORDER: string[] = ['reaction', 'bomb', 'tiles', 'starfall']
