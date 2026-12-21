import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { GAME_UIS, gameUi, type GameUi } from '../games/registry'
import { KeyScopeContext } from '../input'
import { GameConnection, defaultWsUrl, type Latency, type Snapshot } from '../net/connection'
import { RoomScreen, useRemaining } from '../screens'

/** 기획서 24장의 지연 프로필(추가 상향 / 하향 ms). 방향별 변동은 아직 넣지 않았다. */
const PROFILES: { id: string; label: string; latency: Latency }[] = [
  { id: 'L0', label: 'L0 · 0 / 0', latency: { upMs: 0, downMs: 0 } },
  { id: 'L1', label: 'L1 · 25 / 25', latency: { upMs: 25, downMs: 25 } },
  { id: 'L2', label: 'L2 · 50 / 50', latency: { upMs: 50, downMs: 50 } },
  { id: 'L3', label: 'L3 · 100 / 100', latency: { upMs: 100, downMs: 100 } },
  { id: 'L4', label: 'L4 · 10 / 90', latency: { upMs: 10, downMs: 90 } },
  { id: 'L5', label: 'L5 · 90 / 10', latency: { upMs: 90, downMs: 10 } },
]

export function DevPage() {
  const gameId = location.pathname.replace(/^\/dev\/?/, '').split('/')[0] || null
  const ui = gameUi(gameId ?? undefined)
  return (
    <div className="app">
      <header className="topbar">
        <span className="logo">
          <a href="/">Sync Party</a> · <a href="/dev">/dev</a>
          {ui && ` · ${ui.title}`}
        </span>
        <span className="muted">게임 시스템 시험장</span>
      </header>
      {ui?.ready ? <Lab ui={ui} /> : <GameList unknown={gameId !== null && !ui ? gameId : null} />}
    </div>
  )
}

function GameList({ unknown }: { unknown: string | null }) {
  return (
    <main className="dev-list">
      {unknown && <p className="notice danger">‘{unknown}’ 게임은 등록표에 없어요.</p>}
      <p className="muted">
        게임을 고르면 한 탭 안에서 가상 참가자 여러 명이 같은 방에 들어가 그 게임만 바로 돌려요. 참가자마다 지연을 따로 줄 수
        있고, 주고받은 메시지와 방 사건 순번을 볼 수 있어요.
      </p>
      <ul className="game-cards">
        {GAME_UIS.map((g) => (
          <li key={g.id} className={g.ready ? 'game-card' : 'game-card off'}>
            {g.ready ? (
              <a href={`/dev/${g.id}`} data-testid={`dev-game-${g.id}`}>
                <strong>{g.title}</strong>
              </a>
            ) : (
              <strong>{g.title}</strong>
            )}
            <span>{g.syncTopic}</span>
            <small>{g.ready ? `/dev/${g.id}` : '준비 중'}</small>
          </li>
        ))}
      </ul>
    </main>
  )
}

function until(conn: GameConnection, check: (s: Snapshot) => boolean, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (check(conn.getSnapshot())) return resolve()
    const timer = setTimeout(() => {
      off()
      reject(new Error('timeout'))
    }, timeoutMs)
    const off = conn.subscribe(() => {
      if (check(conn.getSnapshot())) {
        clearTimeout(timer)
        off()
        resolve()
      }
    })
  })
}

/** 모두 준비하고 방장이 지정한 게임으로 경기를 시작한다. */
async function readyAndStart(conns: GameConnection[], gameId: string) {
  const live = conns.filter((c) => c.getSnapshot().room)
  for (const c of live) c.send('room.ready', { ready: true })
  const any = live[0]
  if (!any) return
  await until(any, (s) => !!s.room && s.room.room.seats.every((x) => x.ready))
  const hostSeat = any.getSnapshot().room!.room.hostSeat
  const host = live.find((c) => c.getSnapshot().room?.you.seat === hostSeat)
  host?.send('match.start', { games: [gameId] })
}

function Lab({ ui }: { ui: GameUi }) {
  const [count, setCount] = useState(2)
  const [fast, setFast] = useState(true)
  const [autoAck, setAutoAck] = useState(true)
  const [run, setRun] = useState(0)
  const [conns, setConns] = useState<GameConnection[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const list = Array.from({ length: count }, () => new GameConnection(defaultWsUrl()))
    setConns(list)
    setError(null)
    ;(async () => {
      const [first, ...rest] = list
      await until(first!, (s) => s.status === 'open')
      if (cancelled) return
      first!.send('room.create', { nickname: 'P1', fast })
      await until(first!, (s) => !!s.room)
      const code = first!.getSnapshot().room!.room.code
      for (const [i, c] of rest.entries()) {
        await until(c, (s) => s.status === 'open')
        if (cancelled) return
        c.send('room.join', { nickname: `P${i + 2}`, code })
        await until(c, (s) => !!s.room)
      }
      await until(first!, (s) => s.room?.room.seats.length === count)
      if (!cancelled) await readyAndStart(list, ui.id)
    })().catch((e: unknown) => {
      if (!cancelled) setError(`자동 진행이 멈췄어요: ${e instanceof Error ? e.message : String(e)}. 서버가 개발 모드인지 확인해 주세요.`)
    })
    return () => {
      cancelled = true
      for (const c of list) c.dispose()
    }
    // 참가자 수·빠른 진행·다시 시작이 바뀔 때만 새 방을 만든다.
  }, [count, fast, run, ui.id])

  const rematch = async () => {
    const live = conns.filter((c) => c.getSnapshot().room)
    const any = live[0]
    if (!any) return
    const room = any.getSnapshot().room!.room
    if (room.phase === 'FINAL') {
      live.find((c) => c.getSnapshot().room?.you.seat === room.hostSeat)?.send('match.return')
      await until(any, (s) => s.room?.room.phase === 'LOBBY')
    }
    if (any.getSnapshot().room?.room.phase === 'LOBBY') await readyAndStart(conns, ui.id)
  }

  return (
    <main className="lab">
      <section className="lab-controls">
        <label>
          참가자
          <select data-testid="lab-count" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n}명
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} /> 빠른 진행 (단계 대기 1/4)
        </label>
        <label className="check">
          <input type="checkbox" checked={autoAck} onChange={(e) => setAutoAck(e.target.checked)} /> 안내 자동 확인
        </label>
        <button data-testid="lab-rematch" onClick={() => void rematch()}>
          같은 방에서 재경기
        </button>
        <button data-testid="lab-restart" onClick={() => setRun((n) => n + 1)}>
          새 방으로 다시 시작
        </button>
        <span className="muted">입력: 숫자 키 1~{count} = 해당 참가자</span>
      </section>
      <p className="muted lab-topic">검증 주제 · {ui.syncTopic}</p>
      {error && <p className="notice danger">{error}</p>}
      <Consistency conns={conns} />
      <div className="panels">
        {conns.map((c, i) => (
          <Panel key={`${run}-${count}-${i}`} index={i} connection={c} autoAck={autoAck} />
        ))}
      </div>
    </main>
  )
}

function useSnapshots(conns: GameConnection[]): Snapshot[] {
  const [, bump] = useState(0)
  useEffect(() => {
    const offs = conns.map((c) => c.subscribe(() => bump((n) => n + 1)))
    return () => offs.forEach((off) => off())
  }, [conns])
  return conns.map((c) => c.getSnapshot())
}

/** 참가자들이 지금 같은 것을 보고 있는지 한 줄로 비교한다. */
function Consistency({ conns }: { conns: GameConnection[] }) {
  const snaps = useSnapshots(conns)
  const rooms = snaps.map((s) => s.room?.room).filter((r) => r !== undefined)
  if (rooms.length === 0) return null
  const same = (values: unknown[]) => new Set(values.map((v) => JSON.stringify(v ?? null))).size <= 1
  const items: [string, boolean, string][] = [
    ['방 사건 순번(rev)', same(rooms.map((r) => r.rev)), rooms.map((r) => r.rev).join(' · ')],
    ['단계', same(rooms.map((r) => r.phase)), rooms.map((r) => r.phase).join(' · ')],
    [
      '서버 시작 시각',
      same(rooms.map((r) => r.round?.startAtMs)),
      rooms.map((r) => r.round?.startAtMs?.toFixed(3) ?? '–').join(' · '),
    ],
    ['누적 점수표', same(rooms.map((r) => r.match?.totals)), rooms.map((r) => JSON.stringify(r.match?.totals ?? {})).join(' · ')],
  ]
  return (
    <ul className="consistency" data-testid="consistency">
      {items.map(([label, ok, detail]) => (
        <li key={label} className={ok ? 'same' : 'diff'} data-ok={ok} title={detail}>
          {ok ? '일치' : '불일치'} · {label}
        </li>
      ))}
    </ul>
  )
}

function Panel({ index, connection, autoAck }: { index: number; connection: GameConnection; autoAck: boolean }) {
  const snap = useSyncExternalStore(connection.subscribe, connection.getSnapshot)
  const [latency, setLatencyState] = useState<Latency>({ upMs: 0, downMs: 0 })
  const [showState, setShowState] = useState(false)
  const cr = snap.room
  const room = cr?.room
  const scope = useMemo(
    () => ({ only: String(index + 1), move: (['wasd', 'arrows', 'ijkl', 'tfgh'] as const)[index] ?? null }),
    [index],
  )
  const untilStart = useRemaining(connection, room?.round?.startAtMs ?? null)

  const setLatency = (next: Latency) => {
    setLatencyState(next)
    connection.setLatency(next)
  }

  // 안내 자동 확인: 라운드마다 한 번만 보낸다.
  const roundId = room?.phase === 'INTRO' ? room.round?.roundId : undefined
  const acked = !!cr && !!room?.round?.acked.includes(cr.you.seat)
  useEffect(() => {
    if (autoAck && roundId && !acked) connection.send('intro.ack', {}, { roundId })
  }, [autoAck, roundId, acked, connection])

  const t = snap.traffic
  const profile = PROFILES.find((p) => p.latency.upMs === latency.upMs && p.latency.downMs === latency.downMs)

  return (
    <article className="panel" data-testid={`panel-${index + 1}`}>
      <header>
        <strong>
          P{index + 1}
          {cr && ` · 좌석 ${cr.you.seat}`}
          {cr && room?.hostSeat === cr.you.seat && ' ★'}
        </strong>
        <span className={`link ${snap.status}`}>{snap.status}</span>
      </header>

      <div className="latency">
        <select
          aria-label="지연 프로필"
          data-testid={`latency-${index + 1}`}
          value={profile?.id ?? 'custom'}
          onChange={(e) => {
            const p = PROFILES.find((x) => x.id === e.target.value)
            if (p) setLatency(p.latency)
          }}
        >
          {PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          {!profile && <option value="custom">직접 입력</option>}
        </select>
        <label>
          상향
          <input type="number" min={0} max={2000} value={latency.upMs} onChange={(e) => setLatency({ ...latency, upMs: Number(e.target.value) || 0 })} />
        </label>
        <label>
          하향
          <input type="number" min={0} max={2000} value={latency.downMs} onChange={(e) => setLatency({ ...latency, downMs: Number(e.target.value) || 0 })} />
        </label>
        <span className="muted">ms</span>
      </div>

      <div className="panel-screen">
        {cr ? (
          <KeyScopeContext.Provider value={scope}>
            <RoomScreen connection={connection} snap={snap} cr={cr} />
          </KeyScopeContext.Provider>
        ) : (
          <p className="muted">{snap.closedReason ?? '방에 들어가는 중…'}</p>
        )}
      </div>

      <dl className="facts">
        <dt>단계 / rev</dt>
        <dd data-testid={`rev-${index + 1}`}>{room ? `${room.phase} / ${room.rev}` : '–'}</dd>
        <dt>RTT · 오프셋</dt>
        <dd data-testid={`rtt-${index + 1}`}>
          {snap.clock ? `${snap.clock.rttMs.toFixed(1)}ms · ${snap.clock.offsetMs.toFixed(1)}ms` : '동기화 중'}
        </dd>
        <dt>서버 시작 시각</dt>
        <dd>{room?.round?.startAtMs != null ? room.round.startAtMs.toFixed(3) : '–'}</dd>
        <dt>시작까지 (내 시계로 환산)</dt>
        <dd>{untilStart !== null ? `${untilStart.toFixed(0)}ms` : '–'}</dd>
        <dt>보냄</dt>
        <dd>
          {t.sentCount}건 · {t.sentBytes.toLocaleString()}B
        </dd>
        <dt>받음</dt>
        <dd data-testid={`recv-${index + 1}`}>
          {t.recvCount}건 · {t.recvBytes.toLocaleString()}B
        </dd>
        <dt>사건 적용 / 중복 / 공백</dt>
        <dd data-testid={`stats-${index + 1}`}>{cr ? `${cr.stats.applied} / ${cr.stats.duplicates} / ${cr.stats.gaps}` : '–'}</dd>
      </dl>

      <div className="faults">
        <button data-testid={`drop-${index + 1}`} title="다음 방 사건 한 건을 버려 순번 공백과 복구를 본다" onClick={() => connection.dropNextEvent()}>
          다음 사건 버리기
        </button>
        <button data-testid={`replay-${index + 1}`} title="마지막 결과 메시지를 한 번 더 넣어 점수가 늘지 않는지 본다" onClick={() => connection.replayLastResult()}>
          결과 다시 넣기
        </button>
        <button title="소켓을 끊어 다른 참가자 화면의 이탈 처리를 본다" onClick={() => connection.dropConnection()}>
          연결 끊기
        </button>
        <button onClick={() => setShowState((v) => !v)}>{showState ? '상태 숨기기' : '상태 JSON'}</button>
      </div>

      {showState && <pre className="state-json">{JSON.stringify(room ?? null, null, 1)}</pre>}

      <ol className="traffic" data-testid={`traffic-${index + 1}`}>
        {[...t.recent]
          .reverse()
          .slice(0, 14)
          .map((e) => (
            <li key={e.n} className={e.dir}>
              <span>{e.dir === 'out' ? '↑' : '↓'}</span>
              <span className="type">{e.type}</span>
              <span className="detail">{e.detail}</span>
              <span className="bytes">{e.bytes}B</span>
            </li>
          ))}
      </ol>
    </article>
  )
}
