// 독립된 브라우저 컨텍스트 두 개로 한 방에서 경기 두 번(더미 라운드 네 번)을 끝까지 돌린다.
// 사용법: 서버를 먼저 띄운 뒤  node tools/e2e/two-browsers.mjs [URL]
//   npm run build && npm start        (다른 터미널)
//   npm run e2e:browser
// 설치된 Chrome을 쓴다. 다른 경로면 CHROME_PATH 환경 변수로 지정한다.
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const base = process.argv[2] ?? 'http://localhost:8787'
const outDir = join(dirname(fileURLToPath(import.meta.url)), 'out')
mkdirSync(outDir, { recursive: true })

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
)
const failures = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures.push(name)
}

async function open(nickname, code) {
  // 컨텍스트를 따로 만들어 저장소와 연결이 서로 독립된 참가자가 되게 한다.
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  const page = await context.newPage()
  await page.goto(`${base}/?dev`)
  await page.getByTestId('nickname').fill(nickname)
  if (code) await page.getByTestId('code').fill(code)
  await page.getByTestId('enter').click()
  await page.getByTestId('room-code').waitFor()
  return page
}

const table = (page) => page.getByTestId('score-table').innerText()
const shot = (page, name) => page.screenshot({ path: join(outDir, `${name}.png`) })

try {
  const a = await open('소라')
  const code = (await a.getByTestId('room-code').locator('strong').innerText()).trim()
  const b = await open('여울', code)
  console.log(`room ${code}`)
  await a.getByTestId('seat-2').getByText('여울').waitFor()
  await shot(a, '01-lobby-host')

  // 준비 전 시작: 이유를 보여 주고 대기실에 머문다.
  await a.getByTestId('ready').click()
  await a.getByTestId('start').click()
  const reason = await a.getByTestId('lobby-error').innerText()
  check('준비 안 된 사람이 있으면 시작 불가', reason.includes('여울'), reason)

  for (let matchNo = 1; matchNo <= 2; matchNo++) {
    if (matchNo > 1) await a.getByTestId('ready').click()
    await b.getByTestId('ready').click()
    await a.getByTestId('seat-2').getByText('준비 완료').waitFor()
    await a.getByTestId('start').click()

    for (let round = 1; round <= 2; round++) {
      await a.getByTestId('intro-state').waitFor()
      await b.getByTestId('intro-state').waitFor()
      await a.keyboard.press('Space')
      await b.keyboard.press('Space')
      await a.getByTestId('countdown').waitFor({ timeout: 15_000 })
      await b.getByTestId('countdown').waitFor()
      const [sa, sb] = await Promise.all([
        a.getByTestId('dev-start-at').innerText(),
        b.getByTestId('dev-start-at').innerText(),
      ])
      check(`경기 ${matchNo} 라운드 ${round}: 두 창의 서버 시작 시각이 같다`, sa === sb && sa !== '–', `${sa} / ${sb}`)
      if (matchNo === 1 && round === 1) await Promise.all([shot(a, '02-countdown-a'), shot(b, '02-countdown-b')])

      // 시작 전에 누른 키는 반영되지 않아야 한다.
      await b.keyboard.press('KeyX')
      await a.getByText('지금!').waitFor({ timeout: 10_000 })
      await b.getByText('지금!').waitFor()
      // 라운드마다 먼저 누르는 사람을 바꾼다.
      const [first, second] = round === 1 ? [b, a] : [a, b]
      await first.keyboard.press('Space')
      await first.keyboard.press('Space') // 두 번째 입력은 기록을 바꾸지 않는다.
      await second.getByText('✓').first().waitFor()
      await second.keyboard.press('Enter')
      await a.getByTestId('score-table').waitFor()
      await b.getByTestId('score-table').waitFor()
      await a.getByTestId(`total-1`).waitFor()
      const [ta, tb] = [await table(a), await table(b)]
      check(`경기 ${matchNo} 라운드 ${round}: 두 창의 결과표가 일치한다`, ta === tb, ta.replace(/\s+/g, ' '))
      if (matchNo === 1 && round === 1) await Promise.all([shot(a, '03-round-result-a'), shot(b, '03-round-result-b')])
      if (round === 2) break
      await a.getByTestId('intro-state').waitFor({ timeout: 15_000 })
    }

    await a.getByTestId('final-title').waitFor({ timeout: 15_000 })
    await b.getByTestId('final-title').waitFor()
    const totals = await Promise.all([1, 2].map((s) => a.getByTestId(`total-${s}`).innerText()))
    check(`경기 ${matchNo}: 한 번씩 이겨 6:6 (점수가 중복으로 더해지지 않음)`, totals.join(':') === '6:6', totals.join(':'))
    check(`경기 ${matchNo}: 최종 결과표가 일치한다`, (await table(a)) === (await table(b)))
    await Promise.all([shot(a, `04-final-match${matchNo}-a`), shot(b, `04-final-match${matchNo}-b`)])
    await a.getByTestId('return').click()
    await Promise.all([a.getByTestId('ready').waitFor(), b.getByTestId('ready').waitFor()])
  }

  const [ra, rb] = await Promise.all([a.getByTestId('dev-rev').innerText(), b.getByTestId('dev-rev').innerText()])
  check('끝난 뒤 두 창의 방 사건 순번(rev)이 같다', ra === rb, `${ra} / ${rb}`)
} catch (err) {
  console.error(err)
  failures.push('exception')
} finally {
  await browser.close()
}

console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
