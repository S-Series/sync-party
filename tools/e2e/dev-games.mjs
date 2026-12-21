// /dev 시험장에서 폭탄 배송, 와르르 발판, 별비 피하기를 한 번씩 돌려 본다.
// 사용법: 서버를 개발 모드로 띄운 뒤  node tools/e2e/dev-games.mjs [URL]
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = process.argv[2] ?? 'http://localhost:8787'
const outDir = join(dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(outDir, { recursive: true })

// GPU가 없는 환경에서도 3D 화면(WebGL)을 소프트웨어로 그리게 한다.
const args = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args } : { channel: 'chrome', args },
)
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } })
  page.on('pageerror', (e) => {
    console.error('pageerror', e.message)
    failures.push('pageerror')
  })
  const p1 = page.getByTestId('panel-1')
  const p2 = page.getByTestId('panel-2')
  const panels = [p1, p2]
  const allSame = async () =>
    (await page.getByTestId('consistency').locator('li').evaluateAll((els) => els.map((e) => e.dataset.ok))).every((v) => v === 'true')
  const totals = async (panel) => `${await panel.getByTestId('total-1').innerText()}:${await panel.getByTestId('total-2').innerText()}`
  const settle = async () => {
    await p1.getByTestId('final-title').waitFor({ timeout: 60_000 })
    await p2.getByTestId('final-title').waitFor()
    await page.waitForTimeout(300)
  }

  // ---- 폭탄 배송 ----
  await page.goto(`${base}/dev/bomb`)
  await p1.getByTestId('bomb-ring').waitFor({ timeout: 15_000 })
  await p2.getByTestId('bomb-ring').waitFor()
  const holderOf = async (panel) => ((await panel.getByTestId('bomb-seat-1').getAttribute('data-holder')) === 'true' ? 1 : 2)
  const first = await holderOf(p1)
  const other = first === 1 ? 2 : 1
  check('폭탄: 두 화면이 같은 소유자를 본다', (await holderOf(p2)) === first, `${first}번`)
  // 소유자 화면에서 상대 자리를 눌러 넘긴다(받은 직후 0.4초는 버튼이 눌려도 서버가 거절한다).
  await page.waitForTimeout(600)
  await panels[first - 1].getByTestId(`bomb-seat-${other}`).click()
  await panels[other - 1].locator(`[data-testid="bomb-seat-${other}"][data-holder="true"]`).waitFor({ timeout: 3_000 })
  await panels[first - 1].locator(`[data-testid="bomb-seat-${other}"][data-holder="true"]`).waitFor({ timeout: 3_000 })
  const log = await p1.getByTestId('bomb-log').innerText()
  check('폭탄: 넘기면 두 화면 모두 새 소유자와 버전 1을 본다', /버전 1/.test(log), log)
  await page.screenshot({ path: join(outDir, 'dev-bomb-play.png') })
  await settle()
  const expectTotals = other === 1 ? '2:4' : '4:2'
  check('폭탄: 터질 때 들고 있던 사람이 2위', (await totals(p1)) === expectTotals, `${await totals(p1)} · 마지막 소유자 ${other}번`)
  check('폭탄: 끝나면 두 패널이 일치한다', await allSame())

  // ---- 와르르 발판 ----
  await page.goto(`${base}/dev/tiles`)
  await p1.getByTestId('tiles-canvas').waitFor({ timeout: 15_000 })
  await p2.getByTestId('tiles-canvas').waitFor()
  await p1.getByTestId('opt-bot').check()
  await p2.getByTestId('opt-bot').check()
  await page.getByTestId('latency-2').selectOption('L3')
  await p2.getByTestId('opt-predict').uncheck()
  const tap = async (keys) => {
    for (const k of keys) await page.keyboard.down(k)
    await page.waitForTimeout(120)
    for (const k of keys) await page.keyboard.up(k)
    await page.waitForTimeout(380)
  }
  const firstMove = async (panel) => {
    const text = await panel.getByTestId('first-move').innerText()
    const m = /^(\d+)ms \/ (\d+)ms · (\d+)회/.exec(text)
    return m ? { p50: Number(m[1]), p95: Number(m[2]), n: Number(m[3]), text } : { p50: NaN, p95: NaN, n: 0, text }
  }
  for (let i = 0; i < 5; i++) await tap(i % 2 ? ['KeyA', 'ArrowLeft'] : ['KeyD', 'ArrowRight'])
  await page.waitForTimeout(700)
  const m1 = await firstMove(p1)
  const off = await firstMove(p2)
  check('발판: 지연 없는 P1(예측 켬)은 입력 직후 프레임에 움직인다', m1.n >= 3 && m1.p50 <= 50, m1.text)
  check('발판: 지연 100/100ms인 P2가 예측을 끄면 첫 반응이 왕복 지연만큼 늦다', off.n >= 3 && off.p50 >= 180, off.text)
  await p2.getByTestId('opt-predict').check()
  for (let i = 0; i < 5; i++) await tap(i % 2 ? ['ArrowLeft'] : ['ArrowRight'])
  await page.waitForTimeout(700)
  const on = await firstMove(p2)
  const corr = await p2.getByTestId('corrections').innerText()
  check('발판: 같은 지연에서 예측을 켜면 첫 반응이 프레임 단위로 줄어든다', on.n >= 3 && on.p50 <= 50, `${on.text} · 보정 ${corr}`)
  // 3D 화면: 그리는 방식만 바꾼다. 같은 판에서 P1은 3D, P2는 2D로 본다.
  await p1.getByTestId('view-3d').check()
  const shown3d = await p1.getByTestId('tiles-canvas-3d').waitFor({ timeout: 10_000 }).then(() => true, () => false)
  await page.waitForTimeout(500)
  check('발판: 3D 화면으로 바꿔도 같은 판이 그대로 진행된다', shown3d && (await p1.getByTestId('first-move').isVisible()))
  await page.screenshot({ path: join(outDir, 'dev-tiles-play.png') })
  // 봇을 끄면 발판이 꺼질 때 탈락해 라운드가 끝난다.
  await p1.getByTestId('opt-bot').uncheck()
  await settle()
  check('발판: 끝나면 두 패널이 일치한다', await allSame(), await totals(p1))

  // ---- 별비 피하기 ----
  await page.goto(`${base}/dev/starfall`)
  await p1.getByTestId('starfall-canvas').waitFor({ timeout: 15_000 })
  await p2.getByTestId('starfall-canvas').waitFor()
  await p1.getByTestId('opt-bot').check()
  await p2.getByTestId('opt-bot').check()
  await p1.getByTestId('mode-A').check()
  await page.waitForTimeout(6_000)
  const perMsg = async (panel) => Number(/건당 ([\d,]+)B/.exec(await panel.getByTestId('snapshot-bytes').innerText())?.[1].replace(',', '') ?? NaN)
  const a = await perMsg(p1)
  const c = await perMsg(p2)
  check('별비: 시드형(C) 스냅샷이 좌표형(A)보다 작다', c < a, `A 건당 ${a}B / C 건당 ${c}B (이번 한 판, 6초 시점)`)
  const checks = await p2.getByTestId('star-checks').innerText()
  const [okCount, badCount] = checks.split('/').map((v) => parseInt(v, 10))
  check('별비: 시드로 다시 만든 별이 서버 검증값과 일치한다', okCount >= 3 && badCount === 0, checks)
  await page.screenshot({ path: join(outDir, 'dev-starfall-play.png') })
  await p2.getByTestId('opt-corrupt').check()
  await p2.getByText('좌표형으로 전환됨').waitFor({ timeout: 6_000 })
  check('별비: 시드를 어긋내면 검증 두 번 불일치 뒤 그 사람만 좌표형으로 바뀐다', (await p2.getByTestId('mode-A').isChecked()) && (await p2.getByTestId('star-checks').innerText()).includes('전환'), await p2.getByTestId('star-checks').innerText())
  await p1.getByTestId('opt-bot').uncheck()
  await p2.getByTestId('opt-bot').uncheck()
  await settle()
  check('별비: 끝나면 두 패널이 일치한다', await allSame(), await totals(p1))
  await page.screenshot({ path: join(outDir, 'dev-starfall-final.png'), fullPage: true })
} catch (err) {
  console.error(err)
  failures.push('exception')
} finally {
  await browser.close()
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
