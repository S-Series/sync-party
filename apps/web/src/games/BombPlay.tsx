import { BOMB_FUSE_MS, type BombView } from '@sync-party/games'
import { useEffect, useRef, useState } from 'react'
import { useRawKeys } from '../input'
import type { GamePlayProps } from './registry'

const REJECT_TEXT: Record<string, string> = {
  NOT_OWNER: '그 사이 폭탄이 다른 사람에게 넘어갔어요.',
  VERSION_MISMATCH: '그 사이 폭탄이 다른 사람에게 넘어갔어요.',
  STALE_BOMB: '그 폭탄은 이미 터졌어요.',
  COOLDOWN: '받은 직후 0.4초 동안은 넘길 수 없어요.',
  BAD_TARGET: '그 자리로는 보낼 수 없어요.',
}

export function BombPlay({ connection, snap, cr, participating }: GamePlayProps) {
  const round = cr.room.round!
  const view = round.game as BombView
  const bomb = view.bomb
  const me = cr.you.seat
  const mine = bomb?.owner === me
  const alive = view.alive.includes(me)
  const fuseRef = useRef<HTMLDivElement>(null)
  const coolRef = useRef<HTMLSpanElement>(null)
  /** 전송 대기 중인 전달의 대상(폭탄 ID와 버전까지 같을 때만 유효) */
  const [pending, setPending] = useState<{ bombId: number; version: number; target: number } | null>(null)
  const waiting = !!pending && !!bomb && pending.bombId === bomb.bombId && pending.version === bomb.version
  const rejected = snap.lastError?.forType === 'game.input' ? snap.lastError.code : null

  // 서버가 거절했으면 대기 표시를 푼다.
  useEffect(() => {
    if (rejected) setPending(null)
  }, [rejected])

  // 퓨즈와 쿨타임은 서버 시각 기준으로 프레임마다 직접 그린다.
  useEffect(() => {
    if (!bomb || round.startAtMs === null) return
    let raf = 0
    const frame = () => {
      const now = connection.serverNow()
      if (now !== null) {
        const rel = now - round.startAtMs!
        const left = Math.max(0, bomb.explodeAtMs - rel)
        if (fuseRef.current) {
          fuseRef.current.style.setProperty('--fuse', String(Math.min(1, left / BOMB_FUSE_MS)))
          fuseRef.current.dataset.label = (left / 1000).toFixed(1)
        }
        if (coolRef.current) {
          const cool = Math.max(0, bomb.canPassAtMs - rel)
          coolRef.current.textContent = cool > 0 ? `넘기기까지 ${(cool / 1000).toFixed(1)}초` : '넘길 수 있어요'
        }
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [bomb?.bombId, bomb?.version, bomb?.explodeAtMs, bomb?.canPassAtMs, connection, round.startAtMs])

  const pass = (target: number) => {
    if (!bomb || !mine || waiting) return
    if (target === me || !view.alive.includes(target) || view.disconnected.includes(target)) return
    connection.clearError()
    setPending({ bombId: bomb.bombId, version: bomb.version, target })
    // 버전을 함께 보내므로 같은 순간의 두 요청 중 하나만 반영된다.
    connection.sendGameInput({ kind: 'pass', bombId: bomb.bombId, version: bomb.version, targetSeat: target })
  }
  const keysOn = useRawKeys(participating && alive && mine, (key) => {
    if (/^[1-8]$/.test(key)) pass(Number(key))
  })

  const seats = round.participants ?? []
  const last = view.last
  return (
    <div className="bomb">
      <div className="bomb-ring" data-testid="bomb-ring">
        <div className="bomb-core" ref={fuseRef} data-label="">
          <span className="bomb-icon" aria-hidden="true">
            ●
          </span>
        </div>
        {seats.map((seat, i) => {
          const angle = (i / seats.length) * Math.PI * 2 - Math.PI / 2
          const out = !view.alive.includes(seat)
          const holder = bomb?.owner === seat
          const canTarget = mine && !waiting && !out && seat !== me && !view.disconnected.includes(seat)
          return (
            <button
              key={seat}
              className={['bomb-seat', holder ? 'holder' : '', out ? 'out' : '', seat === me ? 'me' : ''].join(' ')}
              style={{ left: `${50 + Math.cos(angle) * 40}%`, top: `${50 + Math.sin(angle) * 40}%` }}
              data-testid={`bomb-seat-${seat}`}
              data-holder={holder}
              disabled={!canTarget}
              onClick={() => pass(seat)}
            >
              <strong>{seat}</strong>
              <small>{out ? '✕ 탈락' : holder ? '폭탄!' : seat === me ? '나' : ''}</small>
            </button>
          )
        })}
      </div>
      <p className="big" data-testid="bomb-state">
        {!alive
          ? '탈락했어요. 관전 중…'
          : mine
            ? waiting
              ? `${pending!.target}번에게 보내는 중…`
              : keysOn
                ? '폭탄을 들고 있어요! 숫자 키나 클릭으로 넘기세요'
                : '폭탄을 들고 있어요! 넘길 자리를 클릭하세요'
            : `${bomb?.owner ?? '-'}번이 폭탄을 들고 있어요`}
      </p>
      {mine && <span className="muted" ref={coolRef} />}
      {rejected && <p className="notice">{REJECT_TEXT[rejected] ?? `전달 실패 (${rejected})`}</p>}
      <p className="muted bomb-log" data-testid="bomb-log">
        {bomb && `폭탄 #${bomb.bombId} · 버전 ${bomb.version}`}
        {last?.kind === 'pass' && ` · ${last.from}→${last.to} (${Math.round(last.atMs)}ms)`}
        {last?.kind === 'explode' && ` · ${last.seat}번 폭발 (${last.atMs}ms)`}
      </p>
    </div>
  )
}
