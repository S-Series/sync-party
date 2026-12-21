import { TILE_CELL, TILE_COLS, type TilesView } from '@sync-party/games'
import * as THREE from 'three'
import type { RenderState } from '../net/moveClient'
import { SEAT_COLORS } from './seatColors'

/**
 * 와르르 발판의 3D 화면. 2D 화면과 똑같이 판정 좌표(월드 단위)를 받아 그리기만 한다.
 * 물리도 충돌도 없다. 높이와 낙하 연출은 틱에서 계산한 표현일 뿐 판정에 쓰이지 않는다.
 */
export type Tiles3D = {
  render: (state: RenderState<TilesView>, extra: { showServer: boolean }) => void
  dispose: () => void
}

/** 월드 100단위(한 칸)를 3D 길이 1로 본다. 판의 중심이 원점이다. */
const toScene = (v: number) => v / TILE_CELL - TILE_COLS / 2
const TILE_H = 0.3
const FALL_TICKS = 50

const COLOR_BASE = [new THREE.Color('#2b3c72'), new THREE.Color('#32447f')] as const
const COLOR_WARN = new THREE.Color('#ffd56a')
const COLOR_LAST = new THREE.Color('#ff746d')

function labelSprite(text: string): THREE.Sprite {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const ctx = c.getContext('2d')!
  ctx.font = 'bold 40px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 6
  ctx.strokeStyle = '#0c1326'
  ctx.strokeText(text, 32, 34)
  ctx.fillStyle = '#f4f7ff'
  ctx.fillText(text, 32, 34)
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }))
  sprite.scale.set(0.55, 0.55, 1)
  sprite.position.y = 1.15
  return sprite
}

export function createTiles3D(canvas: HTMLCanvasElement): Tiles3D {
  // WebGL을 못 쓰는 환경이면 여기서 예외가 나고, 호출한 쪽이 2D로 되돌린다.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#0c1326')

  // 고정 시점. 화면의 위쪽이 판의 위쪽(-z)이라 이동 키 방향이 2D와 같다.
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 60)
  camera.position.set(0, 10.4, 7.7)
  camera.lookAt(0, 0, 0.2)

  scene.add(new THREE.AmbientLight(0xffffff, 1.1))
  const sun = new THREE.DirectionalLight(0xffffff, 1.6)
  sun.position.set(3, 8, 4)
  scene.add(sun)

  const disposables: { dispose: () => void }[] = []
  const tileGeo = new THREE.BoxGeometry(0.94, TILE_H, 0.94)
  disposables.push(tileGeo)
  const tiles: { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; base: THREE.Color }[] = []
  for (let c = 0; c < TILE_COLS * TILE_COLS; c++) {
    const col = c % TILE_COLS
    const row = Math.floor(c / TILE_COLS)
    const base = COLOR_BASE[(col + row) % 2]!
    const mat = new THREE.MeshStandardMaterial({ color: base.clone(), roughness: 0.75, transparent: true })
    const mesh = new THREE.Mesh(tileGeo, mat)
    mesh.position.set(col + 0.5 - TILE_COLS / 2, -TILE_H / 2, row + 0.5 - TILE_COLS / 2)
    scene.add(mesh)
    tiles.push({ mesh, mat, base })
    disposables.push(mat)
  }

  const bodyGeo = new THREE.CapsuleGeometry(0.2, 0.3, 4, 12)
  const ringGeo = new THREE.RingGeometry(0.27, 0.34, 28)
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xf4f7ff, side: THREE.DoubleSide })
  const ghostMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.6 })
  disposables.push(bodyGeo, ringGeo, ringMat, ghostMat)
  const ghost = new THREE.Mesh(ringGeo, ghostMat)
  ghost.rotation.x = -Math.PI / 2
  ghost.visible = false
  scene.add(ghost)

  type Avatar = { group: THREE.Group; lastX: number; lastZ: number }
  const avatars = new Map<number, Avatar>()
  const avatarFor = (seat: number, self: boolean): Avatar => {
    let a = avatars.get(seat)
    if (a) return a
    const group = new THREE.Group()
    const mat = new THREE.MeshStandardMaterial({ color: SEAT_COLORS[(seat - 1) % SEAT_COLORS.length], roughness: 0.45 })
    const body = new THREE.Mesh(bodyGeo, mat)
    body.position.y = 0.35
    group.add(body)
    const label = labelSprite(self ? '나' : String(seat))
    group.add(label)
    disposables.push(mat, label.material, label.material.map!)
    if (self) {
      const ring = new THREE.Mesh(ringGeo, ringMat)
      ring.rotation.x = -Math.PI / 2
      ring.position.y = 0.02
      group.add(ring)
    }
    scene.add(group)
    a = { group, lastX: 0, lastZ: 0 }
    avatars.set(seat, a)
    return a
  }

  const tmp = new THREE.Color()
  let lastW = 0
  let lastH = 0

  const render: Tiles3D['render'] = (state, extra) => {
    // 표시 크기가 바뀌면 그리기 버퍼를 맞춘다.
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (w > 0 && h > 0 && (w !== lastW || h !== lastH)) {
      lastW = w
      lastH = h
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const view = state.view
    const tick = state.serverTick ?? view?.tick ?? 0
    const pattern = view?.pattern ?? null
    for (let c = 0; c < tiles.length; c++) {
      const t = tiles[c]!
      const marked = pattern?.cells.includes(c) ?? false
      // 꺼지는 틱은 미리 공개된 값이라 동기화된 서버 시각으로 바꿔 그린다(2D와 같은 기준).
      const gone = marked && (view!.gone || tick >= pattern!.endTick)
      if (gone) {
        const since = Math.max(0, tick - pattern!.endTick)
        const k = Math.min(1, since / FALL_TICKS)
        t.mesh.visible = k < 1
        t.mesh.position.y = -TILE_H / 2 - k * k * 5
        t.mat.opacity = 1 - k
        t.mat.color.copy(COLOR_LAST)
      } else {
        t.mesh.visible = true
        t.mat.opacity = 1
        if (marked) {
          // 주의: 남은 시간이 줄수록 붉어지고 살짝 가라앉으며 떤다.
          const left = Math.max(0, Math.min(1, (pattern!.endTick - tick) / (pattern!.endTick - pattern!.startTick)))
          t.mat.color.copy(tmp.copy(COLOR_LAST).lerp(COLOR_WARN, left))
          t.mesh.position.y = -TILE_H / 2 - (1 - left) * 0.08 + Math.sin(tick * 0.9 + c) * 0.012 * (1 - left)
        } else {
          t.mat.color.copy(t.base)
          t.mesh.position.y = -TILE_H / 2
        }
      }
    }

    for (const p of state.players) {
      const a = avatarFor(p.seat, p.self)
      if (p.alive) {
        a.lastX = toScene(p.x)
        a.lastZ = toScene(p.y)
        a.group.visible = true
        a.group.position.set(a.lastX, 0, a.lastZ)
      } else {
        // 탈락: 서버가 알려 준 탈락 틱부터 마지막 위치에서 떨어지는 연출만 한다.
        const out = view?.eliminated.find((e) => e.seat === p.seat)
        const since = out ? tick - out.tick : FALL_TICKS
        const k = Math.max(0, Math.min(1, since / FALL_TICKS))
        a.group.visible = k < 1
        a.group.position.set(a.lastX || toScene(p.x), -k * k * 5, a.lastZ || toScene(p.y))
      }
    }
    ghost.visible = extra.showServer && !!state.serverSelf
    if (state.serverSelf) ghost.position.set(toScene(state.serverSelf.x), 0.04, toScene(state.serverSelf.y))

    renderer.render(scene, camera)
  }

  return {
    render,
    dispose: () => {
      for (const d of disposables) d.dispose()
      renderer.dispose()
    },
  }
}
