// 화면 테스트. 빌드된 앱(next build 이후)을 가짜 Supabase env 로 띄우고, 합성 세션 쿠키로 로그인한 / 를 연다.
// /api/dashboard 는 브라우저에서 합성 응답(dashboard-fixture.mjs)으로 가로채고, 시계는 FIXTURE_NOW 로 고정한다.
// 검사: 무세션 / → /login, 구조 탭(섹션·SVG·넘침·짝·겹침·잘림), 다섯 탭 대표 문구·가로 넘침, DOM 뼈대 기준선 비교,
// 데이터 경계 검사(①~⑦: 조회 실패·401·지연, 상태·할 일·메모 쓰기와 중복 방지), api 인증·로그·수신·항목 검사.
// 스크린샷(커밋별 비교 대상 목록은 expected.mjs): 탭 진입 화면 tab-<id>-<폭>.png(구조 탭 포함), 상태 화면 state-*-390.png.
// 하나라도 실패하면 exit 1.
// 기준선 갱신: npm run screens:baseline (= SCREENS_UPDATE_BASELINE=1, 화면 마크업을 일부러 바꿀 때만)
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {chromium, webkit, expect} from '@playwright/test';
import {createInterface} from 'node:readline';
import {checkApiAuth, fakeAppEnv, startFakeSupabase, validSessionCookie} from './api-auth.mjs';
import {checkApiLogs} from './api-log.mjs';
import {checkApiIngest} from './api-ingest.mjs';
import {checkApiItems} from './api-items.mjs';
import {dashboardSnapshot, FIXTURE_DAY, FIXTURE_NEWS_CATEGORY, FIXTURE_NEWS_CATEGORY_B, FIXTURE_NOW, FIXTURE_PREVIOUS_DAY, FIXTURE_TEXT, memoSearchItems, taskBItem} from './dashboard-fixture.mjs';
import {firstDomDifference} from './dom-skeleton.mjs';
import {annotateCardCancellations} from '../../lib/card-cancel.ts';

const PORT = process.env.PORT || '3100';
const SCREENS_DIR = process.env.SCREENS_DIR || '.screens';
const BASE = `http://127.0.0.1:${PORT}`;
const VIEWPORTS = [[360, 800], [390, 844], [430, 932]];
const BASELINE_PATH = 'scripts/screens/dom-baseline.json';
const BASELINE_WIDTH = 390;
const UPDATE_BASELINE = process.env.SCREENS_UPDATE_BASELINE === '1';
/** 하단 탭: [id, 버튼 글자] */
const TABS = [['home', '홈'], ['finance', '금융'], ['news', '뉴스'], ['benefits', '혜택'], ['journal', '기록']];

if (!existsSync(chromium.executablePath())) {
  console.error('chromium 이 없습니다. npx playwright install chromium 을 먼저 실행하세요');
  process.exit(1);
}
if (!existsSync('.next')) {
  console.error('빌드 결과(.next)가 없습니다. npm run build 를 먼저 실행하세요');
  process.exit(1);
}

mkdirSync(SCREENS_DIR, {recursive: true});
// 가짜 Supabase 서버와 가짜 env 는 next start 전에 준비해 자식 프로세스에 넘긴다.
const fake = await startFakeSupabase();
// 서버 출력(stdout·stderr)은 화면에 내보내지 않고 줄 단위로 serverLogs 에 모은다(api 로그 검사용).
const server = spawn('npx', ['next', 'start', '-p', PORT], {stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: {...process.env, ...fakeAppEnv(fake.url)}});
const serverLogs = [];
for (const stream of [server.stdout, server.stderr]) createInterface({input: stream, crlfDelay: Infinity}).on('line', line => serverLogs.push(line));
const stop = () => { try { process.kill(-server.pid, 'SIGKILL'); } catch {} };
process.on('exit', stop);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(1); });

async function waitReady() {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try { if ((await fetch(`${BASE}/login`)).status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('/login 이 60초 안에 200 을 주지 않았습니다');
}

/** 합성 세션 쿠키·고정 시계·합성 /api/dashboard 를 갖춘 새 페이지 */
async function sessionPage(browser, w, h) {
  const context = await browser.newContext({viewport: {width: w, height: h}});
  const raw = validSessionCookie(fake.url);
  const eq = raw.indexOf('=');
  await context.addCookies([{name: raw.slice(0, eq), value: raw.slice(eq + 1), url: BASE}]);
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await page.route('**/api/dashboard', route => route.request().method() === 'GET'
    ? route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(dashboardSnapshot())})
    : route.continue());
  return {context, page};
}

/** / 를 열고 로그인 화면이 아니며 홈 탭에 합성 할 일이 보이는지 확인 → 문제 목록 */
async function openDashboard(page) {
  await page.goto(`${BASE}/`, {waitUntil: 'networkidle'});
  if (new URL(page.url()).pathname === '/login') return ['합성 세션 / 가 /login 으로 이동'];
  try { await page.locator('main', {hasText: FIXTURE_TEXT.task}).first().waitFor({state: 'visible', timeout: 15_000}); }
  catch { return [`홈 탭에 '${FIXTURE_TEXT.task}' 없음`]; }
  return [];
}

const clickTab = (page, label) => page.locator('nav.bottom button', {hasText: label}).click();
/**
 * 비교용 스크린샷. 같은 코드를 두 번 찍어도 같도록 CSS 애니메이션·전환을 멈추고(animations: 'disabled')
 * 입력 커서를 숨긴다(caret: 'hide'). 시계는 sessionPage·boundaryPage 의 setFixedTime 으로 고정돼 있다.
 */
const shot = (page, filename) => page.mouse.move(0, 0).then(() => page.screenshot({path: join(SCREENS_DIR, filename), fullPage: true, animations: 'disabled', caret: 'hide'}));
const overflow = page => page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: window.innerWidth}));

/** 기존 구조 탭 검사 → 문제 목록 */
/** 계산된 스타일 검사(새 디자인 바탕): body·카드·하단 탭·선택 탭·SVG 아이콘, 옛 탭 글자 대비 */
async function checkComputedStyles(page) {
  await clickTab(page, '홈');
  const r = await page.evaluate(() => {
    const cs = el => getComputedStyle(el);
    const card = document.querySelector('.shell.uiV2 .panel') || document.querySelector('.shell.uiV2 .metric');
    const nav = document.querySelector('nav.bottom');
    const active = nav && nav.querySelector('button.active');
    return {
      body: cs(document.body).backgroundColor,
      card: card ? {shadow: cs(card).boxShadow, image: cs(card).backgroundImage, border: cs(card).borderTopColor} : null,
      nav: nav ? {bg: cs(nav).backgroundColor, shadow: cs(nav).boxShadow} : null,
      activeColor: active ? cs(active).color : null,
      svgs: nav ? nav.querySelectorAll('button svg').length : 0,
    };
  });
  const errs = [];
  if (r.body !== 'rgb(255, 255, 255)') errs.push(`body 배경 ${r.body}`);
  if (!r.card) errs.push('홈 카드 없음');
  else {
    if (r.card.shadow !== 'none') errs.push(`카드 box-shadow ${r.card.shadow}`);
    if (r.card.image !== 'none') errs.push(`카드 background-image ${r.card.image}`);
    if (r.card.border !== 'rgb(235, 235, 235)') errs.push(`카드 테두리 ${r.card.border}`);
  }
  if (!r.nav) errs.push('nav.bottom 없음');
  else {
    if (r.nav.bg !== 'rgb(11, 11, 12)') errs.push(`하단 탭 배경 ${r.nav.bg}`);
    if (r.nav.shadow !== 'none') errs.push(`하단 탭 box-shadow ${r.nav.shadow}`);
  }
  if (r.activeColor !== 'rgb(255, 255, 255)') errs.push(`선택 탭 글자 ${r.activeColor}`);
  if (r.svgs !== 6) errs.push(`하단 탭 svg ${r.svgs}개 (기대 6)`);
  // 옛 탭 글자 대비(뉴스 상세·기록 달력·혜택 포인트 줄): 4.5:1 이상
  for (const [id, label] of [['news', '뉴스'], ['benefits', '혜택'], ['journal', '기록']]) {
    await clickTab(page, label);
    const low = await page.evaluate(() => {
      const parse = c => { const m = c.match(/[\d.]+/g).map(Number); return {c: m.slice(0, 3), a: m.length > 3 ? m[3] : 1}; };
      const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bgOf = el => { for (let e = el; e; e = e.parentElement) { const p = parse(getComputedStyle(e).backgroundColor); if (p.a > 0.5) return p.c; } return [255, 255, 255]; };
      const out = [];
      for (const el of document.querySelectorAll('.newsDetail *, .journalCalendar *, .pointRow, .pointRow *, .pointSummary *, .calendarAgendaEntry *, .applicationItem *')) {
        if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        const box = el.getBoundingClientRect(); if (!box.width || !box.height) continue;
        const [hi, lo] = [lum(parse(getComputedStyle(el).color).c), lum(bgOf(el))].sort((x, y) => y - x);
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < 4.5) out.push(`${el.className || el.tagName} ${ratio.toFixed(2)}`);
      }
      return out.slice(0, 5);
    });
    if (low.length) errs.push(`${id} 탭 글자 대비 4.5 미만: ${low.join(', ')}`);
  }
  errs.push(...await checkDesignSpec(page));
  return errs;
}

/** 디자인 사양(docs/DESIGN_V2.md) 계산값 대조: 탭 6개 그림자·그라데이션·글꼴, 금융 할부·단계색·요일색, 혜택 증감색, 홈 합계, 구조 탭 색 */
async function checkDesignSpec(page) {
  const errs = [];
  const RGB = {text: 'rgb(11, 11, 12)', border: 'rgb(235, 235, 235)', accent: 'rgb(43, 89, 195)', accentDark: 'rgb(31, 68, 160)',
    installment: 'rgb(154, 106, 30)', low: 'rgb(78, 139, 110)', mid: 'rgb(192, 138, 43)', high: 'rgb(196, 81, 58)',
    sun: 'rgb(196, 81, 58)', sat: 'rgb(59, 110, 168)', white: 'rgb(255, 255, 255)'};
  for (const [id, label] of [['home', '홈'], ['finance', '금융'], ['news', '뉴스'], ['benefits', '혜택'], ['journal', '기록'], ['architecture', '구조']]) {
    await clickTab(page, label);
    if (id === 'architecture') await page.locator('section.archSection').first().waitFor();
    const r = await page.evaluate(() => {
      const shell = document.querySelector('.shell.uiTheme');
      const bad = [];
      for (const el of [shell, ...shell.querySelectorAll('*')]) {
        const cs = getComputedStyle(el);
        if (cs.boxShadow !== 'none') bad.push(`${el.className?.baseVal ?? el.className} box-shadow`);
        if (/gradient\(/.test(cs.backgroundImage)) bad.push(`${el.className?.baseVal ?? el.className} gradient`);
      }
      const cards = [...shell.querySelectorAll('main .panel')].map(el => getComputedStyle(el));
      const s = getComputedStyle(shell);
      return {bad: bad.slice(0, 5), font: s.fontFamily, numeric: s.fontVariantNumeric, bg: s.backgroundColor,
        cards: cards.filter(c => c.borderTopColor !== 'rgb(235, 235, 235)' || c.borderTopLeftRadius !== '16px' || c.backgroundColor !== 'rgb(255, 255, 255)').length,
        headerLine: getComputedStyle(shell.querySelector('header.top')).borderBottomColor};
    });
    if (r.bad.length) errs.push(`${id} 그림자·그라데이션: ${r.bad.join(', ')}`);
    if (!/^"?Pretendard/.test(r.font)) errs.push(`${id} 글꼴 ${r.font}`);
    if (!r.numeric.includes('tabular-nums')) errs.push(`${id} 숫자 ${r.numeric}`);
    if (r.bg !== RGB.white) errs.push(`${id} 셸 배경 ${r.bg}`);
    if (r.cards) errs.push(`${id} 카드 ${r.cards}개가 흰 바탕·#EBEBEB 테두리·16px 반경 아님`);
    if (r.headerLine !== RGB.border) errs.push(`${id} 상단 구분선 ${r.headerLine}`);
  }
  const styles = (selector, props) => page.locator(selector).evaluateAll((list, props) =>
    list.map(el => Object.fromEntries(props.map(p => [p, getComputedStyle(el)[p]]))), props);

  await clickTab(page, '홈');
  const split = await page.locator('.homeCycleSplit').textContent();
  if (!/^\(일시불 .+ · 할부 .+\)$/.test(split ?? '')) errs.push(`홈 주기 합계 아래 '(일시불 X · 할부 Y)' 아님: ${split}`);
  if (await page.locator('main').getByText(/오늘 일정|정산 받을 돈/).count()) errs.push('홈에 오늘 일정·정산 받을 돈 카드가 있음');
  if (!await page.locator('.taskPanel .taskDeleteButton').count()) errs.push('홈 할 일 삭제 버튼 없음');

  await clickTab(page, '금융');
  const labels = await styles('.financeInstallment, .dailyInstallment', ['fontSize', 'color']);
  if (!labels.length) errs.push('금융 할부 표기 없음');
  for (const l of labels) if (l.fontSize !== '10px' || l.color !== RGB.installment) errs.push(`할부 표기 ${l.fontSize} ${l.color}`);
  for (const tier of ['low', 'mid', 'high']) {
    for (const c of await styles(`.financeCalendar .${tier}`, ['color'])) if (c.color !== RGB[tier]) errs.push(`달력 ${tier} ${c.color}`);
  }
  for (const [cls, want] of [['sunday', RGB.sun], ['saturday', RGB.sat]]) {
    const list = await styles(`.financeCalendarGrid .${cls}`, ['color']);
    if (!list.length || list.some(c => c.color !== want)) errs.push(`달력 ${cls} 색 ${list.map(c => c.color).join(',')}`);
  }

  await clickTab(page, '혜택');
  for (const [cls, want] of [['deltaUp', RGB.accentDark], ['deltaDown', RGB.high]]) {
    for (const c of await styles(`.pointsPanel .${cls}`, ['color'])) if (c.color !== want) errs.push(`혜택 ${cls} ${c.color}`);
  }

  await clickTab(page, '구조');
  await page.locator('section.archSection').first().waitFor();
  const fill = async selector => (await styles(selector, ['fill', 'stroke']))[0];
  const plain = await fill('.archBox.plain rect'), accent = await fill('.archBox.accent rect'), deep = await fill('.archBox.deep rect');
  if (plain?.fill !== RGB.white || plain?.stroke !== RGB.border) errs.push(`구조 상자 ${JSON.stringify(plain)}`);
  if (accent?.fill !== RGB.accent) errs.push(`구조 강조 상자 ${JSON.stringify(accent)}`);
  if (deep?.fill !== RGB.text) errs.push(`구조 진한 상자 ${JSON.stringify(deep)}`);
  return errs;
}

async function checkArchitecture(page, label) {
  await clickTab(page, '구조');
  await page.locator('section.archSection').first().waitFor();
  const heads = await page.locator('.archKicker').allTextContents();
  const missing = [];
  for (let i = 1; i <= 9; i++) {
    const no = String(i).padStart(2, '0');
    if (!heads.some(t => t.trim().startsWith(no + ' ·'))) missing.push(no);
  }
  const svgs = await page.locator('main.archScreen svg[role="img"]').count();
  const {sw, iw} = await overflow(page);
  const check = await page.evaluate(PAIRS => {
    const out = {pairs: [], overlaps: [], clipped: []};
    const sections = [...document.querySelectorAll('section.archSection')];
    // 짝 검사: 번호가 밀린 섹션이 원래 내용 컴포넌트를 그대로 갖고 있는지
    for (const [head, text] of PAIRS) {
      const sec = sections.find(s => s.querySelector('.archKicker')?.textContent.trim() === head);
      if (!sec || !sec.textContent.includes(text)) out.pairs.push(`${head} 섹션에 '${text}' 없음`);
    }
    // 목표 구조 SVG: 상자 글자가 자기 rect 안, 서로 다른 상자 rect 끼리 겹치지 않음
    const target = sections.find(s => s.querySelector('.archKicker')?.textContent.trim().endsWith('목표 구조'));
    const svg = target?.querySelector('svg[role="img"]');
    const boxes = svg ? [...svg.querySelectorAll('g.archBox')] : [];
    if (!boxes.length) out.overlaps.push('목표 구조 SVG 상자 없음');
    const rects = boxes.map(g => {
      const r = g.querySelector('rect');
      const v = n => Number(r.getAttribute(n));
      return {x: v('x'), y: v('y'), w: v('width'), h: v('height'), name: g.textContent};
    });
    boxes.forEach((g, i) => {
      const r = rects[i];
      for (const t of g.querySelectorAll('text')) {
        const b = t.getBBox();
        if (b.x < r.x || b.y < r.y || b.x + b.width > r.x + r.w || b.y + b.height > r.y + r.h)
          out.overlaps.push(`'${t.textContent}' 글자가 상자 밖`);
      }
    });
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        out.overlaps.push(`상자 겹침: ${a.name} / ${b.name}`);
    }
    // 패널(overflow hidden) 안에서 잘림 없음
    for (const el of document.querySelectorAll('main.archScreen .archTable, main.archScreen .archBody'))
      if (el.scrollWidth > el.clientWidth) out.clipped.push(`${el.className} ${el.scrollWidth}>${el.clientWidth}`);
    return out;
  }, [['00 · 수집 일정', '대시보드 반영'], ['02 · 요약', '피클AI 수집기가 모은 카드'], ['07 · API', '/api/ingest']]);
  await shot(page, `tab-architecture-${page.viewportSize().width}.png`);
  const errs = [];
  if (missing.length) errs.push(`섹션 머리 누락: ${missing.join(',')}`);
  if (svgs < 3) errs.push(`SVG ${svgs}개 (3개 이상 필요)`);
  if (sw > iw) errs.push(`가로 넘침 scrollWidth ${sw} > innerWidth ${iw}`);
  if (check.pairs.length) errs.push(`짝 불일치: ${check.pairs.join(', ')}`);
  if (check.overlaps.length) errs.push(`목표 구조 겹침: ${check.overlaps.join(', ')}`);
  if (check.clipped.length) errs.push(`패널 안 잘림: ${check.clipped.join(', ')}`);
  return errs;
}

const visible = async (locator, timeout = 5_000) => {
  try { await locator.first().waitFor({state: 'visible', timeout}); return true; } catch { return false; }
};

/**
 * clickTab 직후 탭 진입 초기 상태 확인(실패 시 throw): 하단 탭 선택 버튼 활성, networkidle, 탭 대표 요소 보임.
 * 금융: .dailyChart·.financeCalendar 가 보이고 aria-pressed='true' 날짜 버튼이 하나이며 진입 기본값(FIXTURE_DAY) 그대로.
 * 뉴스: 분류 펼치기 버튼이 보이고 기사 목록(.newsListButton)이 아직 없음.
 */
async function checkTabEntry(page, id, tabLabel) {
  await expect(page.locator('nav.bottom button.active', {hasText: tabLabel})).toBeVisible();
  await page.waitForLoadState('networkidle');
  const main = page.locator('div.shell.uiV2 > main');
  if (id === 'home') await expect(main.locator('.taskPanel', {hasText: FIXTURE_TEXT.task})).toBeVisible();
  else if (id === 'finance') {
    await expect(main.locator('.dailyChart')).toBeVisible();
    await expect(main.locator('.financeCalendar')).toBeVisible();
    const pressed = main.locator('.financeCalendar [aria-pressed="true"]');
    await expect(pressed).toHaveCount(1);
    await expect(pressed).toHaveAttribute('data-date', FIXTURE_DAY);
  } else if (id === 'news') {
    await expect(main.locator(`.newsCategoryToggle[aria-label="${FIXTURE_NEWS_CATEGORY} 카테고리 펼치기"]`)).toBeVisible();
    await expect(main.locator('.newsListButton')).toHaveCount(0);
  } else if (id === 'benefits') await expect(main.locator('.pointRow', {hasText: FIXTURE_TEXT.points})).toBeVisible();
  else if (id === 'journal') await expect(main.locator('.journalCalendar')).toBeVisible();
  else throw new Error(`알 수 없는 탭 ${id}`);
}

/** 탭 하나의 대표 합성 문구 검사 → 문제 목록 */
async function checkTabContent(page, id) {
  const main = page.locator('div.shell.uiV2 > main');
  if (id === 'home') return await visible(main.locator('.taskPanel', {hasText: FIXTURE_TEXT.task})) ? [] : [`'${FIXTURE_TEXT.task}' 없음`];
  if (id === 'finance') {
    const chart = main.locator('.dailyChart');
    const cycle = main.locator('.financeCycle');
    const details = main.locator('.dailyDetails');
    const calendar = main.locator('.financeCalendar');
    const [, m, d] = FIXTURE_DAY.split('-').map(Number);
    const nextDay = new Date(Date.parse(FIXTURE_DAY) + 86_400_000).toISOString().slice(0, 10);
    const paymentDay = calendar.locator(`[data-date="${FIXTURE_DAY}"]`);
    const unconfirmedDay = calendar.locator(`[data-date="${nextDay}"]`);
    const formatWon = amount => `${amount.toLocaleString('ko-KR')}원`;
    // 일 합계 = 일시불 12000 + 3개월 할부 30000 의 월 납부액 10000
    const lumpAmount = formatWon(22000);

    await expect(chart).toBeVisible();
    expect(await chart.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const paths = await chart.locator('path.dailyLine').evaluateAll(lines => lines.map(line => line.getAttribute('d')));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const coordinates = [...path.matchAll(/(?:M|C) ([^MC]+)/g)]
        .flatMap(([, values]) => values.trim().split(/\s+/).map(Number).filter((_, i) => i % 2 === 0));
      expect(coordinates.length).toBeGreaterThan(1);
      expect(coordinates.every((x, i) => Number.isFinite(x) && (i === 0 || x > coordinates[i - 1]))).toBe(true);
    }
    await expect(cycle).toContainText('결제 예정');
    await expect(cycle.getByRole('heading', {name: '이번 결제 주기 예상액', exact: true})).toBeVisible();
    await expect(cycle.locator('.financeCycleTotal')).toHaveText(formatWon(37000));
    await expect(cycle.locator('.financeCycleSplit')).toContainText(`할부 ${formatWon(10000)}`);
    await expect(cycle.getByText('지난 주기 등록 내역 없음', {exact: true})).toBeVisible();
    await expect(cycle.getByText('지난 주기 비교 없음', {exact: true})).toBeVisible();
    await expect(cycle.locator('progress')).toHaveCount(0);
    const hit = chart.getByRole('button', {name: `${m}월 ${d}일, 지출 ${lumpAmount}`, exact: true});
    await chart.getByRole('button', {name: `${m}월 1일, 지출 0원`, exact: true}).click();
    await expect(details.locator('.dailyDetailsTotal')).toHaveText('0원');
    await hit.click();
    await expect(chart.locator('.dailyMarker')).toHaveCount(1);
    await expect(chart.locator('.dailyTooltip text')).toHaveText(`${d}일 · 2.2만`);
    await expect(hit).toHaveAttribute('aria-pressed', 'true');
    await expect(paymentDay).toHaveAttribute('aria-pressed', 'true');
    await expect(paymentDay.locator('.financeCalendarAmount')).toHaveText('2.2만');
    await expect(details.locator('.dailyDetailsTotal')).toHaveText(lumpAmount);
    const rows = details.locator('.dailyTransactionWrap');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(FIXTURE_TEXT.merchant);
    await expect(rows.last()).toContainText(FIXTURE_TEXT.installment);
    await expect(rows.first().locator('.dailyInstallment')).toHaveText('(일시불)');
    await expect(rows.last().locator('.dailyInstallment')).toHaveText(`(할부 3개월) · 일 합계 ${formatWon(10000)}`);

    await unconfirmedDay.click();
    await expect(unconfirmedDay).toHaveAttribute('aria-pressed', 'true');
    await expect(unconfirmedDay.locator('.financeCalendarAmount')).toHaveCount(0);
    await expect(chart.locator('.dailyPoint')).toHaveCount(0);
    await expect(details.locator('.dailyDetailsTotal')).toHaveText('미확인');
    await expect(details.getByText('수집 확인 전')).toBeVisible();
    await expect(rows).toHaveCount(0);
    await paymentDay.click();
    await expect(hit).toHaveAttribute('aria-pressed', 'true');
    await expect(details.locator('.dailyDetailsTotal')).toHaveText(lumpAmount);
    return [];
  }
  if (id === 'news') {
    const toggle = main.locator(`.newsCategoryToggle[aria-label="${FIXTURE_NEWS_CATEGORY} 카테고리 펼치기"]`);
    if (!await visible(toggle)) return [`'${FIXTURE_NEWS_CATEGORY}' 카테고리 펼치기 버튼 없음`];
    const article = main.locator('.newsListButton', {hasText: FIXTURE_TEXT.news});
    const errs = [];
    if (await article.count()) errs.push('분류를 펼치기 전에 기사 목록이 그려짐');
    await toggle.click();
    const opened = main.locator(`.newsCategoryToggle[aria-label="${FIXTURE_NEWS_CATEGORY} 카테고리 접기"]`);
    if (await opened.getAttribute('aria-expanded').catch(() => null) !== 'true') errs.push("펼친 뒤 aria-expanded 가 'true' 가 아님");
    if (!await visible(article)) errs.push(`.newsListButton 에 '${FIXTURE_TEXT.news}' 없음`);
    return errs;
  }
  if (id === 'benefits') {
    const errs = [];
    if (!await visible(main.locator('.pointRow', {hasText: FIXTURE_TEXT.points}))) errs.push(`'${FIXTURE_TEXT.points}' 포인트 항목 없음`);
    const delta = (await main.locator('.pointSummaryDelta').textContent().catch(() => '')) ?? '';
    if (!delta.includes('어제보다 +500P')) errs.push(`'(어제보다 +500P)' 없음: ${delta}`); // pii-allow
    for (const label of ['대기', '합격', '불합격']) if (!await visible(main.locator('.applicationCounts span', {hasText: new RegExp(`^${label}$`)}))) errs.push(`신청 숫자 칸 '${label}' 없음`);
    return errs;
  }
  if (id === 'journal') {
    const errs = [];
    if (!await visible(page.locator('.calendarAgendaEntry', {hasText: FIXTURE_TEXT.event}))) errs.push(`기록 일정 '${FIXTURE_TEXT.event}' 없음`);
    const dots = await page.locator(`.journalCalendar [data-date="${FIXTURE_DAY}"] .journalDot`).evaluateAll(list => list.map(x => x.getAttribute('data-kind')));
    for (const kind of ['event', 'task', 'news', 'point']) if (!dots.includes(kind)) errs.push(`${FIXTURE_DAY} 종류 점 '${kind}' 없음 (${dots.join(',')})`);
    if (!await visible(page.locator('.journalLegend'))) errs.push('기록 달력 범례 없음');
    return errs;
  }
  return [`알 수 없는 탭 ${id}`];
}

/** .shell.uiV2(없으면 body) 아래 요소 트리 {tag, className, children}. 글자·style·좌표·path d 는 넣지 않는다. */
const domSkeleton = page => page.evaluate(() => {
  const walk = el => ({tag: el.tagName.toLowerCase(), className: el.getAttribute('class') ?? '', children: [...el.children].map(walk)});
  return walk(document.querySelector('.shell.uiV2') ?? document.body);
});

// ── 데이터 경계 검사(390 폭). 각 검사는 새 페이지에서 /api/dashboard·/api/items 를 가로채 합성 응답만 쓴다. ──
const TASK_B = '합성할일B';
const MEMO_A = '합성메모A';
const fixtureItem = title => dashboardSnapshot().items.find(x => x.title === title);
const previousDraft = '합성메모초안C';
const financeDay = (page, date) => page.locator(`.financeCalendar [data-date="${date}"]`);
const dayMemoArea = (page, title) => page.getByRole('textbox', {name: title + ' 결제 메모', exact: true});
const memoButton = (section, title, action) => section.getByRole('button', {name: title + ' 메모 ' + action, exact: true});
const monthly = page => page.locator('.financeMonthly');
const monthlyRow = (page, title) => monthly(page).locator('.financeTransaction', {hasText: title});
async function openPreviousDayMemo(page) {
  await clickTab(page, '금융');
  await page.getByRole('button', {name: '이전 달'}).click();
  await expect(page.locator('.financeCalendar [aria-pressed="true"]')).toHaveCount(0);
  await financeDay(page, FIXTURE_PREVIOUS_DAY).click();
  await expect(page.locator('.dailyDetailsTotal')).toHaveText('8,000원');
  await page.getByRole('button', {name: FIXTURE_TEXT.previousMerchant + ' 메모 수정', exact: true}).click();
  const area = dayMemoArea(page, FIXTURE_TEXT.previousMerchant);
  await area.fill(previousDraft);
  return area;
}

/** 합성할일B: 할 일 추가 성공 응답·두 번째 할 일 */
const taskB = taskBItem;
const json = (status, body) => ({status, contentType: 'application/json', body: JSON.stringify(body)});
/** 풀릴 때까지 기다리는 문 (지연 route 용) */
function gate() { let open; const wait = new Promise(r => { open = r; }); return {wait, open}; }

/**
 * 경계 검사용 페이지. dashboard(route) 와 items(route, request) 를 직접 넘긴다(기본 합성 응답 route 없음).
 * items 요청은 method·본문을 itemsLog 에 쌓는다.
 */
async function boundaryPage(browser, {dashboard, items}) {
  const context = await browser.newContext({viewport: {width: BASELINE_WIDTH, height: 844}});
  const raw = validSessionCookie(fake.url);
  const eq = raw.indexOf('=');
  await context.addCookies([{name: raw.slice(0, eq), value: raw.slice(eq + 1), url: BASE}]);
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  const itemsLog = [];
  await page.route('**/api/dashboard', route => route.request().method() === 'GET'
    ? dashboard(route) : route.fulfill(json(405, {error: 'Method not allowed'})));
  await page.route('**/api/items', async route => {
    const req = route.request();
    let body = null;
    try { body = req.postDataJSON(); } catch {}
    const entry = {method: req.method(), body};
    itemsLog.push(entry);
    if (items) return items(route, entry);
    return route.fulfill(json(500, {error: '합성 오류'}));
  });
  return {context, page, itemsLog};
}
const okDashboard = (extra = []) => route => route.fulfill(json(200, (s => ({...s, items: [...s.items, ...extra]}))(dashboardSnapshot())));
const errorBox = page => page.locator('aside.error');
const taskPanel = page => page.locator('.taskPanel');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 한 경계 검사: fn(page, itemsLog, ctx) → 문제 목록. 결과를 PASS/FAIL 로 출력 */
async function boundary(browser, name, routes, fn) {
  const {context, page, itemsLog} = await boundaryPage(browser, routes);
  try {
    const errs = await fn(page, itemsLog);
    if (errs.length) fail(name, errs); else console.log(`PASS ${name}`);
  } catch (e) { fail(name, [e.message.split('\n')[0]]); }
  finally { await context.close(); }
}

async function captureFinanceState(page, filename) {
  // 고정 하단 탭이 펼친 거래를 가리지 않도록 화면 끝에서 전체 페이지를 촬영한다.
  await page.evaluate(() => window.scrollTo({top: document.body.scrollHeight, behavior: 'instant'}));
  await shot(page, filename);
}

async function checkTabInteractions(browser) {
  const run = (name, check) => boundary(browser, name, {dashboard: okDashboard()}, async page => {
    const errs = await openDashboard(page);
    if (errs.length) return errs;
    await check(page);
    return [];
  });
  const detail = page => page.locator('article.newsDetail');
  const category = page => page.locator('.newsCategoryToggle', {hasText: FIXTURE_NEWS_CATEGORY});
  const article = page => page.locator('.newsListButton', {hasText: FIXTURE_TEXT.news});
  const openHomeNews = async page => {
    await page.locator('.homeNewsPanel button.homeNewsAll').click();
    await expect(category(page)).toBeVisible();
    await expect(detail(page)).toHaveCount(0);
    await expect(category(page)).toHaveAttribute('aria-expanded', 'false');
    await category(page).click();
    await expect(category(page)).toHaveAttribute('aria-expanded', 'true');
    await article(page).click();
    await expect(detail(page).getByRole('heading', {name: FIXTURE_TEXT.news, exact: true})).toBeVisible();
  };

  await run('금융 월별 진행 주기 기본 펼침·할부 표기', async page => {
    await clickTab(page, '금융');
    const section = monthly(page);
    const toggles = section.locator('.financeGroupToggle');
    await expect(toggles).toHaveCount(6);
    await expect(toggles.first()).toHaveAttribute('aria-expanded', 'true');
    await expect(toggles.first()).toContainText('(할부 10,000원)'); // pii-allow 합성 금액 (3개월 할부의 이번 회차분)
    await expect(monthlyRow(page, FIXTURE_TEXT.installment).locator('.financeInstallment')).toHaveText('(할부 3개월)');
    await expect(monthlyRow(page, FIXTURE_TEXT.undatedMerchant)).toHaveCount(0);
    await captureFinanceState(page, 'finance-monthly-open-390.png');
  });

  // 결제 취소: /api/dashboard 와 같은 annotateCardCancellations 로 묶은 합성 거래(전체 취소 1쌍, 원래 결제 없는 취소 1건).
  const cancelBase = {description: null, currency: 'KRW', status: 'confirmed', category: '합성지출분류C', source: '합성카드A', due_date: null, url: null, updated_at: `${FIXTURE_DAY}T10:00:00+09:00`, event_date: FIXTURE_DAY};
  const cancelItems = annotateCardCancellations([
    {...cancelBase, id: '00000000-0000-4000-8000-000000000931', kind: 'transaction', title: '합성가맹점G', amount: 7000, metadata: {source_system: 'samsungcard_sms', payment_type: '일시불', approved_at: `${FIXTURE_DAY}T08:00:00+09:00`}},
    {...cancelBase, id: '00000000-0000-4000-8000-000000000932', kind: 'transaction', title: '(주)합성가맹점G', amount: -7000, metadata: {source_system: 'samsungcard_sms', sms_type: 'cancel', payment_type: '일시불', approved_at: `${FIXTURE_DAY}T11:00:00+09:00`}},
    {...cancelBase, id: '00000000-0000-4000-8000-000000000933', kind: 'transaction', title: '합성가맹점H', amount: -2000, metadata: {source_system: 'samsungcard_sms', sms_type: 'cancel', payment_type: '일시불', approved_at: `${FIXTURE_DAY}T11:30:00+09:00`}},
  ]);
  await boundary(browser, '금융 결제 취소: 원래 결제와 묶어 일 합계에서 빼고, 못 찾은 취소는 음수로 센다', {dashboard: okDashboard(cancelItems)}, async page => {
    const errs = await openDashboard(page);
    if (errs.length) return errs;
    await clickTab(page, '금융');
    const details = page.locator('.dailyDetails');
    // 22,000(기존) + 7,000 − 7,000(묶인 취소, 합계 제외) − 2,000(원래 결제 없는 취소) = 20,000
    await expect(details.locator('.dailyDetailsTotal')).toHaveText('20,000원'); // pii-allow 합성 금액
    const row = title => details.locator('.dailyTransactionWrap').filter({has: page.getByText(title, {exact: true})});
    await expect(row('합성가맹점G').locator('.dailyInstallment')).toHaveText('(일시불) · 취소됨, 합계 제외');
    const [, m, d] = FIXTURE_DAY.split('-').map(Number);
    await expect(row('(주)합성가맹점G').locator('.dailyInstallment')).toHaveText(`(일시불) · ${m}.${d} 결제 취소, 합계 제외`);
    await expect(row('(주)합성가맹점G')).toContainText('-7,000원'); // pii-allow 합성 금액
    await expect(row('합성가맹점H').locator('.dailyInstallment')).toHaveText('(일시불) · 취소');
    await expect(page.locator(`.financeCalendar [data-date="${FIXTURE_DAY}"] .financeCalendarAmount`)).toHaveText('2만');
    await details.scrollIntoViewIfNeeded();
    await shot(page, 'finance-cancel-390.png');
    return [];
  });

  await run('금융 카테고리 부모 금액·하위 항목·날짜 없는 거래', async page => {
    await clickTab(page, '금융');
    const section = page.locator('.financeCategories');
    const toggle = section.getByRole('button', {name: /합성지출분류A/});
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toContainText('5건');
    await expect(toggle).toContainText('60,000원'); // pii-allow 합성 금액
    await toggle.click();
    const aggregate = section.locator('.financeTransaction', {hasText: FIXTURE_TEXT.aggregateMerchant});
    const subItems = aggregate.locator('.financeSubItems li');
    await expect(subItems).toHaveText([/합성하위항목A.*2026-11-11 · 09:10.*6,000원/, /합성하위항목B.*2026-11-11 · 09:20.*9,000원/]);
    const undated = section.locator('.financeTransaction', {hasText: FIXTURE_TEXT.undatedMerchant});
    await expect(undated).toContainText('날짜 없음 · 합성카드A');
    const add = memoButton(undated, FIXTURE_TEXT.undatedMerchant, '추가');
    await expect(add).toBeVisible();
    await captureFinanceState(page, 'state-finance-category-open-390.png');
    await add.click();
    await expect(undated.getByRole('textbox')).toBeEditable();
  });

  // 완료 체크 응답: 실제 서버처럼 그 거래의 metadata.memo_done 만 바뀐 행을 돌려준다.
  const memoRows = [...memoSearchItems(), ...dashboardSnapshot().items];
  const memoDashboard = route => route.fulfill(json(200, {...dashboardSnapshot(), items: memoRows}));
  const saveDone = (route, {body}) => {
    const row = memoRows.find(x => x.id === body?.id);
    return route.fulfill(row && body.action === 'memo_done' ? json(200, {item: {...row, metadata: {...row.metadata, memo_done: body.done}}}) : json(500, {}));
  };
  await boundary(browser, '금융 메모 검색 완료 체크·풀기, 결과에서 지난달 20일 선택', {dashboard: memoDashboard, items: saveDone}, async (page, log) => {
    const errs = await openDashboard(page);
    if (errs.length) return errs;
    await clickTab(page, '금융');
    const section = page.locator('.financeMemoSearch');
    await section.getByRole('searchbox', {name: '메모 검색'}).fill('정산');
    const names = section.locator('.financeTransactionRow > :nth-child(2) > strong');
    const before = ['합성가맹점I', '합성가맹점J', '합성가맹점K', FIXTURE_TEXT.previousMerchant];
    await expect(section.getByRole('status')).toHaveText('"정산" 메모 4건 중 4건 남음 · 남은 금액 78,000원'); // pii-allow 합성 금액
    await expect(names).toHaveText(before);
    const result = section.getByRole('button', {name: /합성정산메모B 정산/});
    await expect(result).toBeVisible();
    await captureFinanceState(page, 'finance-memo-search-390.png');
    const check = section.getByRole('checkbox', {name: '합성가맹점J 완료 체크', exact: true});
    await check.click();
    await expect(section.getByRole('status')).toHaveText('"정산" 메모 4건 중 3건 남음 · 남은 금액 58,000원'); // pii-allow 합성 금액
    await expect(names).toHaveText(['합성가맹점I', '합성가맹점K', FIXTURE_TEXT.previousMerchant, '합성가맹점J']);
    await expect(check).toBeChecked();
    await expect(check).not.toHaveAttribute('aria-busy');
    await captureFinanceState(page, 'finance-memo-search-done-390.png');
    await check.click();
    await expect(section.getByRole('status')).toHaveText('"정산" 메모 4건 중 4건 남음 · 남은 금액 78,000원'); // pii-allow 합성 금액
    await expect(names).toHaveText(before);
    expect(log.map(x => x.body.done)).toEqual([true, false]);
    await result.click();
    await expect(page.locator('.dailyMonthNav strong')).toHaveText('2026.10');
    await expect(financeDay(page, FIXTURE_PREVIOUS_DAY)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.dailyChart [aria-pressed="true"]')).toHaveAttribute('aria-label', '10월 20일, 지출 8,000원');
    await expect(page.locator('.dailyDetails h2')).toHaveText('10월 20일 거래내역');
    const row = section.locator('.financeTransaction', {hasText: FIXTURE_TEXT.previousMerchant});
    await memoButton(row, FIXTURE_TEXT.previousMerchant, '수정').click();
    await expect(row.getByRole('textbox')).toHaveValue('합성정산메모B 정산');
    return [];
  });

  const doneGate = gate();
  await boundary(browser, '금융 완료 체크 저장 중 또 눌러도 PATCH 1번, 500 → 되돌림·오류', {dashboard: memoDashboard, items: async route => { await doneGate.wait; await route.fulfill(json(500, {error: '합성 오류'})); }}, async (page, log) => {
    const errs = await openDashboard(page);
    if (errs.length) return errs;
    await clickTab(page, '금융');
    const section = page.locator('.financeMemoSearch');
    await section.getByRole('button', {name: '정산', exact: true}).click();
    const check = section.getByRole('checkbox', {name: '합성가맹점J 완료 체크', exact: true});
    await check.click();
    await expect(check).toBeChecked();
    await check.click();
    await expect(check).toBeChecked();
    doneGate.open();
    await expect(errorBox(page)).toContainText('완료 체크를 저장하지 못했습니다. 다시 시도해 주세요.');
    await expect(check).not.toBeChecked();
    await expect(section.locator('.financeTransaction').nth(1)).toContainText('합성가맹점J');
    await expect(section.getByRole('status')).toHaveText('"정산" 메모 4건 중 4건 남음 · 남은 금액 78,000원'); // pii-allow 합성 금액
    expect(log.length).toBe(1);
    return [];
  });

  await run('금융 메모 초안 유지', async page => {
    await clickTab(page, '금융');
    await financeDay(page, FIXTURE_DAY).click();
    await memoButton(page.locator('.dailyDetails'), FIXTURE_TEXT.merchant, '추가').click();
    const draft = dayMemoArea(page, FIXTURE_TEXT.merchant);
    await draft.fill('합성메모초안A');
    await clickTab(page, '홈');
    await clickTab(page, '금융');
    await expect(draft).toHaveValue('합성메모초안A');
  });

  await run('금융 다른 달 그날 내역 초안 유지', async page => {
    const area = await openPreviousDayMemo(page);
    await clickTab(page, '홈');
    await clickTab(page, '금융');
    await expect(page.locator('.dailyMonthNav strong')).toHaveText('2026.10');
    await expect(financeDay(page, FIXTURE_PREVIOUS_DAY)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.dailyDetails h2')).toHaveText('10월 20일 거래내역');
    await expect(area).toHaveValue(previousDraft);
    await page.getByRole('button', {name: '다음 달'}).click();
    await page.getByRole('button', {name: '이전 달'}).click();
    await expect(page.locator('.financeCalendar [aria-pressed="true"]')).toHaveCount(0);
    await financeDay(page, FIXTURE_PREVIOUS_DAY).click();
    await expect(area).toHaveValue(previousDraft);
  });

  await run('홈 뉴스 카드 → 목록 → 분류 펼침 → 상세', openHomeNews);

  await run('금융 달력 FIXTURE_DAY 선택 → 일별 상세 (state-finance-day)', async page => {
    await clickTab(page, '금융');
    const day = financeDay(page, FIXTURE_DAY);
    await day.click();
    await expect(day).toHaveAttribute('aria-pressed', 'true');
    const details = page.locator('.dailyDetails');
    // 일별 합계 = 일시불 + 할부 월 납부액(3개월 할부 30000 → 10000)
    await expect(details.locator('.dailyDetailsTotal')).toHaveText(`${(22000).toLocaleString('ko-KR')}원`); // pii-allow 합성 금액
    const rows = details.locator('.dailyTransactionWrap');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toBeVisible();
    await expect(rows.last()).toBeVisible();
    await captureFinanceState(page, 'state-finance-day-390.png');
  });

  await run('뉴스 기사 상세 (state-news-detail)', async page => {
    await clickTab(page, '뉴스');
    await category(page).click();
    await expect(category(page)).toHaveAttribute('aria-expanded', 'true');
    await article(page).click();
    await expect(detail(page).getByRole('heading', {name: FIXTURE_TEXT.news, exact: true})).toBeVisible();
    await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
    await shot(page, 'state-news-detail-390.png');
  });

  await run('기록 달력 날짜 선택 (state-journal-day)', async page => {
    await clickTab(page, '기록');
    const [y, m] = FIXTURE_DAY.split('-');
    const day = page.locator(`.journalCalendar [data-date="${y}-${m}-05"]`);
    await day.click();
    await expect(day).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.calendarAgendaHeading h2')).toContainText(`${Number(m)}월 5일`);
    await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
    await shot(page, 'state-journal-day-390.png');
  });

  await run('혜택 포인트 제공처 줄 펼침 → 증감·사유', async page => {
    await clickTab(page, '혜택');
    const row = page.locator('.pointRow', {hasText: FIXTURE_TEXT.points});
    const head = row.locator('button.pointRowHead');
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(row.locator('.pointDetail')).toHaveCount(0);
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(row.locator('.pointIncreaseReason')).toContainText('+700P');
    await expect(row.locator('.pointIncreaseReason')).toContainText('합성적립사유A');
    await expect(row.locator('.pointDecreaseReason')).toContainText('−200P');
    await expect(row.locator('.pointDecreaseReason')).toContainText('합성사용사유A');
    await expect(row.locator('.pointLogDate')).toHaveText(FIXTURE_DAY.replace(/-/g, '.'));
    await page.evaluate(() => window.scrollTo({top: 0, behavior: 'instant'}));
    await shot(page, 'benefits-points-open-390.png');
    await clickTab(page, '홈');
    await clickTab(page, '혜택');
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
  });

  const pointB = {...fixtureItem(FIXTURE_TEXT.points), id: '00000000-0000-4000-8000-000000000920', title: '합성포인트B', source: '합성포인트B', amount: 100, metadata: {provider: '합성포인트B'}};
  await boundary(browser, '혜택 전일 잔액 없는 포인트 → 어제 잔액 데이터 없음 · 증감 없는 줄은 펼침 버튼 없음', {dashboard: okDashboard([pointB])}, async page => {
    const errs = await openDashboard(page);
    if (errs.length) return errs;
    await clickTab(page, '혜택');
    await expect(page.locator('.pointSummaryDelta')).toHaveText('(어제 잔액 데이터 없음)');
    await expect(page.locator('.pointSummaryDelta')).not.toContainText('어제보다');
    const plain = page.locator('.pointRow', {hasText: '합성포인트B'});
    await expect(plain).toBeVisible();
    await expect(plain.locator('button')).toHaveCount(0);
    await expect(plain.locator('small').first()).toHaveText('전일 데이터 없음');
    await expect(page.locator('.pointRow', {hasText: FIXTURE_TEXT.points}).locator('button.pointRowHead')).toHaveCount(1);
    return [];
  });

  await run('기록 달력 FIXTURE_DAY 종류 점 4가지', async page => {
    await clickTab(page, '기록');
    const dots = page.locator(`.journalCalendar [data-date="${FIXTURE_DAY}"] .journalDot`);
    await expect(dots).toHaveCount(4);
    for (const kind of ['event', 'task', 'news', 'point']) await expect(dots.and(page.locator(`[data-kind="${kind}"]`))).toHaveCount(1);
    await expect(page.locator('.journalLegend span')).toHaveText(['일정', '할 일', '뉴스', '포인트']);
  });

  await run('기록 뉴스 검색 결과 → 바로 상세', async page => {
    await clickTab(page, '기록');
    await page.getByRole('searchbox', {name: '통합 기록 검색'}).fill(FIXTURE_TEXT.news);
    await page.locator('.calendarSearchResult', {hasText: FIXTURE_TEXT.news}).click();
    await expect(detail(page).getByRole('heading', {name: FIXTURE_TEXT.news, exact: true})).toBeVisible();
  });

  await run('뉴스 상세 → 홈 → 뉴스 목록·분류 펼침 유지', async page => {
    await openHomeNews(page);
    await clickTab(page, '홈');
    await clickTab(page, '뉴스');
    await expect(detail(page)).toHaveCount(0);
    await expect(category(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(article(page)).toBeVisible();
  });

  await run('홈 뉴스 항목 → 바로 상세', async page => {
    const items = page.locator('.homeNewsPanel button.homeNewsItem');
    await expect(items).toHaveCount(2);
    await items.filter({hasText: FIXTURE_TEXT.news}).click();
    await expect(detail(page).getByRole('heading', {name: FIXTURE_TEXT.news, exact: true})).toBeVisible();
  });

  await run('뉴스 칩 전환 → 그 분류만 · 전체로 돌아옴', async page => {
    await clickTab(page, '뉴스');
    const chips = page.locator('.newsChips button.newsChip');
    const panels = page.locator('.newsCategoryPanel');
    const chip = name => chips.filter({hasText: new RegExp(`^${name}$`)});
    await expect(chips).toHaveText(['전체', FIXTURE_NEWS_CATEGORY, FIXTURE_NEWS_CATEGORY_B]);
    await expect(chip('전체')).toHaveAttribute('aria-pressed', 'true');
    await expect(panels).toHaveCount(2);
    await chip(FIXTURE_NEWS_CATEGORY_B).click();
    await expect(chip(FIXTURE_NEWS_CATEGORY_B)).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('전체')).toHaveAttribute('aria-pressed', 'false');
    await expect(panels).toHaveCount(1);
    await expect(panels.locator('.newsCategoryName')).toHaveText(FIXTURE_NEWS_CATEGORY_B);
    await chip('전체').click();
    await expect(chip('전체')).toHaveAttribute('aria-pressed', 'true');
    await expect(panels.locator('.newsCategoryName')).toHaveText([FIXTURE_NEWS_CATEGORY, FIXTURE_NEWS_CATEGORY_B]);
  });

  await run('홈 결제 주기 카드 금액 = 금융 탭 카드 금액', async page => {
    const home = page.locator('button.homeCycleCard .homeCycleTotal');
    await expect(home).toHaveText(`${(37000).toLocaleString('ko-KR')}원`);
    const amount = await home.textContent();
    await page.locator('button.homeCycleCard').click();
    await expect(page.locator('nav.bottom button.active')).toHaveText('금융');
    await expect(page.locator('.financeCycle .financeCycleTotal')).toHaveText(amount);
  });

  await run('기록 탭 옛 안내 문구 없음', async page => {
    await clickTab(page, '기록');
    const note = page.locator('p.calendarDemoNote');
    await expect(note).toBeVisible();
    await expect(note).not.toContainText(/가상 데이터|실제 데이터 저장은 아직 연결되지 않았어|🧪/);
  });
}

async function checkDataBoundaries(browser) {
  // ① 첫 조회 200 → 수동 새로고침 500: 오류 + '마지막 조회값 유지 중', 합성할일A 유지
  // ①-2 같은 상황에서 형식이 틀린 200(isDashboardSnapshot 실패)
  for (const [name, bad, message, overwritten] of [
    ['경계 ① 새로고침 500 → 마지막 스냅샷 유지', route => route.fulfill(json(500, {error: '합성 오류'})), '데이터 조회에 실패했습니다'],
    ['경계 ①-2 새로고침 형식 틀린 200 → 마지막 스냅샷 유지', route => route.fulfill(json(200, {items: '합성형식오류A'})), '불완전한 조회 응답입니다'],
    ['경계 ①-3 새로고침 배열 상태 200 → 마지막 스냅샷 유지', route => {
      const s = dashboardSnapshot();
      route.fulfill(json(200, {...s, syncHealth: {...s.syncHealth, transactions: {...s.syncHealth.transactions, state: ['current']}}, items: [taskBItem()]}));
    }, '불완전한 조회 응답입니다', TASK_B],
    ['경계 ①-4 새로고침 시각 키 누락 200 → 마지막 스냅샷 유지', route => {
      route.fulfill(json(200, {...dashboardSnapshot(), updates: {}, items: [taskBItem()]}));
    }, '불완전한 조회 응답입니다', TASK_B],
  ]) {
    let calls = 0;
    await boundary(browser, name, {dashboard: route => (++calls === 1 ? okDashboard() : bad)(route)}, async page => {
      const open = await openDashboard(page);
      if (open.length) return open;
      await page.locator('button.refreshButton').click();
      const errs = [];
      if (!await visible(errorBox(page).filter({hasText: '마지막 조회값 유지 중'}).filter({hasText: message}))) errs.push(`'${message} · 마지막 조회값 유지 중' 안 보임`);
      if (!await visible(taskPanel(page).filter({hasText: FIXTURE_TEXT.task}))) errs.push(`'${FIXTURE_TEXT.task}' 사라짐`);
      if (overwritten && await visible(taskPanel(page).filter({hasText: overwritten}))) errs.push(`'${overwritten}' 가 반영됨(응답이 화면을 덮어씀)`);
      if (calls < 2) errs.push(`새로고침 요청 없음 (조회 ${calls}번)`);
      return errs;
    });
  }

  // ② PATCH 500 → 체크 되돌림 + '상태 저장에 실패했습니다'
  await boundary(browser, '경계 ② 상태 PATCH 500 → 체크 되돌림·오류', {dashboard: okDashboard()}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const check = taskPanel(page).locator(`button.check[aria-label^="${FIXTURE_TEXT.task} "]`);
    await check.click();
    const errs = [];
    if (!await visible(errorBox(page).filter({hasText: '상태 저장에 실패했습니다'}))) errs.push("'상태 저장에 실패했습니다' 안 보임");
    if ((await check.getAttribute('class')).split(' ').includes('checked')) errs.push('체크가 되돌아가지 않음');
    if (await check.getAttribute('aria-label') !== `${FIXTURE_TEXT.task} 완료 표시`) errs.push('aria-label 이 원래대로가 아님');
    const patch = log.filter(x => x.method === 'PATCH');
    if (patch.length !== 1 || !same(patch[0].body, {action: 'status', id: fixtureItem(FIXTURE_TEXT.task).id, status: 'done'})) errs.push(`PATCH 본문 ${JSON.stringify(patch.map(x => x.body))}`);
    return errs;
  });

  // ③ /api/dashboard 401 → /login
  await boundary(browser, '경계 ③ 조회 401 → /login', {dashboard: route => route.fulfill(json(401, {error: 'Unauthorized'}))}, async page => {
    await page.goto(`${BASE}/`);
    try { await page.waitForURL(url => new URL(url).pathname === '/login', {timeout: 15_000}); return []; }
    catch { return [`${new URL(page.url()).pathname} 에 머묾 (기대 /login)`]; }
  });

  // ④ 조회 응답 전에도 구조 탭은 열린다
  {
    const g = gate();
    await boundary(browser, '경계 ④ 응답 전 구조 탭', {dashboard: async route => { await g.wait; await okDashboard()(route).catch(() => {}); }}, async page => {
      await page.goto(`${BASE}/`, {waitUntil: 'domcontentloaded'});
      const errs = [];
      if (!await visible(page.locator('.loading'), 15_000)) errs.push('로딩 화면이 아님');
      await clickTab(page, '구조');
      if (!await visible(page.locator('section.archSection'))) errs.push('section.archSection 안 보임');
      g.open();
      return errs;
    });
    g.open();
  }

  // ⑤ 할 일 추가: 본문 {title}, 201 + {item} → 목록 반영·입력 비움 / 500 → 입력 유지·오류
  const addTask = async page => {
    await page.locator('button.taskOpenButton').click();
    const input = page.locator('input[aria-label="새 할 일"]');
    await input.fill(TASK_B);
    await page.locator('form.taskAddForm button[type="submit"]').click();
    return input;
  };
  await boundary(browser, '경계 ⑤ 할 일 추가 201 → 목록 반영·입력 비움', {dashboard: okDashboard(), items: (route, e) => route.fulfill(e.method === 'POST' ? json(201, {item: taskB()}) : json(500, {}))}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const input = await addTask(page);
    const errs = [];
    if (!await visible(taskPanel(page).locator('.listitem', {hasText: TASK_B}))) errs.push(`목록에 '${TASK_B}' 없음`);
    if (await input.count()) errs.push('추가 뒤 입력 폼이 닫히지 않음');
    await page.locator('button.taskOpenButton').click();
    if (await input.inputValue() !== '') errs.push('다시 연 입력이 비어 있지 않음');
    const post = log.filter(x => x.method === 'POST');
    if (post.length !== 1 || !same(post[0].body, {title: TASK_B})) errs.push(`POST 본문 ${JSON.stringify(post.map(x => x.body))}`);
    return errs;
  });
  await boundary(browser, '경계 ⑤ 할 일 추가 500 → 입력 유지·오류', {dashboard: okDashboard()}, async page => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const input = await addTask(page);
    const errs = [];
    if (!await visible(errorBox(page).filter({hasText: '할 일을 추가하지 못했습니다'}))) errs.push('추가 실패 오류 안 보임');
    if (await input.inputValue().catch(() => null) !== TASK_B) errs.push('입력이 남지 않음');
    if (await taskPanel(page).locator('.listitem', {hasText: TASK_B}).count()) errs.push(`실패했는데 '${TASK_B}' 가 목록에 있음`);
    return errs;
  });

  // ⑤-2 POST 지연 중 반복 제출(Enter·저장 버튼·requestSubmit) → POST 1건
  {
    const g = gate();
    await boundary(browser, '경계 ⑤-2 지연 중 반복 제출 → POST 1건', {dashboard: okDashboard(), items: async (route, e) => { await g.wait; await route.fulfill(e.method === 'POST' ? json(201, {item: taskB()}) : json(500, {})).catch(() => {}); }}, async (page, log) => {
      const open = await openDashboard(page);
      if (open.length) return open;
      const input = await addTask(page);
      for (let i = 0; i < 3; i++) {
        await input.press('Enter').catch(() => {});
        await page.locator('form.taskAddForm button[type="submit"]').click({force: true, timeout: 1_000}).catch(() => {});
        await page.evaluate(() => document.querySelector('form.taskAddForm')?.requestSubmit()).catch(() => {});
      }
      await sleep(300);
      const during = log.filter(x => x.method === 'POST').length;
      g.open();
      const errs = [];
      if (!await visible(taskPanel(page).locator('.listitem', {hasText: TASK_B}))) errs.push(`목록에 '${TASK_B}' 없음`);
      await sleep(300);
      const total = log.filter(x => x.method === 'POST').length;
      if (during !== 1 || total !== 1) errs.push(`POST ${total}건 (지연 중 ${during}건, 기대 1건)`);
      else console.log(`  가로챈 POST ${total}건`);
      return errs;
    });
    g.open();
  }

  // ⑥ 할 일 삭제: 본문 {id}, 200 → 사라짐 / 500 → 남음
  const taskA = fixtureItem(FIXTURE_TEXT.task);
  const deleteButton = (page, title) => taskPanel(page).locator(`button.taskDeleteButton[aria-label="${title} 삭제"]`);
  await boundary(browser, '경계 ⑥ 할 일 삭제 200 → 목록에서 사라짐', {dashboard: okDashboard(), items: (route, e) => route.fulfill(e.method === 'DELETE' ? json(200, {deleted: true}) : json(500, {}))}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    await deleteButton(page, FIXTURE_TEXT.task).click();
    const errs = [];
    try { await taskPanel(page).locator('.listitem', {hasText: FIXTURE_TEXT.task}).waitFor({state: 'detached', timeout: 5_000}); }
    catch { errs.push(`'${FIXTURE_TEXT.task}' 가 남음`); }
    const del = log.filter(x => x.method === 'DELETE');
    if (del.length !== 1 || !same(del[0].body, {id: taskA.id})) errs.push(`DELETE 본문 ${JSON.stringify(del.map(x => x.body))}`);
    return errs;
  });
  await boundary(browser, '홈 할 일 삭제 버튼 aria-label·선 SVG ✕ → DELETE 본문', {dashboard: okDashboard(), items: (route, e) => route.fulfill(e.method === 'DELETE' ? json(200, {deleted: true}) : json(500, {}))}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const errs = [];
    const button = page.getByRole('button', {name: `${FIXTURE_TEXT.task} 삭제`, exact: true});
    if (!await visible(button)) return [`aria-label '${FIXTURE_TEXT.task} 삭제' 버튼 없음`];
    const shape = await button.evaluate(el => ({text: el.textContent.trim(), svg: el.querySelectorAll('svg path').length, fill: el.querySelector('svg')?.getAttribute('fill')}));
    if (shape.text !== '' || shape.svg !== 1 || shape.fill !== 'none') errs.push(`삭제 버튼 모양 ${JSON.stringify(shape)}`);
    await button.click();
    try { await button.waitFor({state: 'detached', timeout: 5_000}); } catch { errs.push(`'${FIXTURE_TEXT.task}' 가 남음`); }
    const del = log.filter(x => x.method === 'DELETE');
    if (del.length !== 1 || !same(del[0].body, {id: taskA.id})) errs.push(`DELETE 본문 ${JSON.stringify(del.map(x => x.body))}`);
    return errs;
  });
  await boundary(browser, '경계 ⑥ 할 일 삭제 500 → 남음', {dashboard: okDashboard()}, async page => {
    const open = await openDashboard(page);
    if (open.length) return open;
    await deleteButton(page, FIXTURE_TEXT.task).click();
    const errs = [];
    if (!await visible(errorBox(page).filter({hasText: '할 일을 삭제하지 못했습니다'}))) errs.push('삭제 실패 오류 안 보임');
    if (!await visible(taskPanel(page).locator('.listitem', {hasText: FIXTURE_TEXT.task}))) errs.push(`'${FIXTURE_TEXT.task}' 가 사라짐`);
    return errs;
  });

  // ⑥-2 DELETE 지연 중 같은 항목·다른 할 일 삭제 반복 → DELETE 1건
  {
    const g = gate();
    await boundary(browser, '경계 ⑥-2 지연 중 반복 삭제 → DELETE 1건', {dashboard: okDashboard([taskB()]), items: async (route, e) => { await g.wait; await route.fulfill(e.method === 'DELETE' ? json(200, {deleted: true}) : json(500, {})).catch(() => {}); }}, async (page, log) => {
      const open = await openDashboard(page);
      if (open.length) return open;
      if (!await visible(deleteButton(page, TASK_B))) return [`두 번째 할 일 '${TASK_B}' 없음`];
      await deleteButton(page, FIXTURE_TEXT.task).click();
      for (let i = 0; i < 3; i++) {
        await deleteButton(page, FIXTURE_TEXT.task).click({force: true, timeout: 1_000}).catch(() => {});
        await deleteButton(page, TASK_B).click({timeout: 1_000}).catch(() => {});
      }
      await sleep(300);
      const during = log.filter(x => x.method === 'DELETE').length;
      g.open();
      const errs = [];
      try { await taskPanel(page).locator('.listitem', {hasText: FIXTURE_TEXT.task}).waitFor({state: 'detached', timeout: 5_000}); }
      catch { errs.push(`'${FIXTURE_TEXT.task}' 가 남음`); }
      await sleep(300);
      const del = log.filter(x => x.method === 'DELETE');
      if (during !== 1 || del.length !== 1) errs.push(`DELETE ${del.length}건 (지연 중 ${during}건, 기대 1건)`);
      else if (!same(del[0].body, {id: taskA.id})) errs.push(`DELETE 본문 ${JSON.stringify(del[0].body)}`);
      else console.log(`  가로챈 DELETE ${del.length}건`);
      if (!await visible(taskPanel(page).locator('.listitem', {hasText: TASK_B}))) errs.push(`'${TASK_B}' 가 사라짐`);
      return errs;
    });
    g.open();
  }

  // ⑨ 조회·저장 순서 경합: 조회 중 쓰기가 시작·끝나면 그 응답은 버리고, 쓰기가 다 끝난 뒤 다시 조회한다.
  //    GET 횟수는 dashboard route 안의 calls 로 세고, 목표값까지 최대 5초 폴링한다.
  const waitCalls = async (get, n, ms = 5_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (get() >= n) return get() === n; await sleep(50); }
    return false;
  };
  const rowsOf = (page, title) => taskPanel(page).locator('.listitem', {hasText: title});
  const doneNotice = page => page.getByText('DB 조회 완료');
  /** 'DB 조회 완료' 가 검사 시점 사이에 잠깐 나왔다 사라져도 잡도록 페이지 안에서 한 번이라도 나왔는지 기록한다. */
  const watchNotice = async page => {
    try {
      await page.evaluate(() => {
        window.__doneNoticeSeen = false;
        const check = () => { if ((document.body?.textContent ?? '').includes('DB 조회 완료')) window.__doneNoticeSeen = true; };
        new MutationObserver(check).observe(document.body, {childList: true, subtree: true, characterData: true});
        check();
      });
      return [];
    } catch (e) { return [`'DB 조회 완료' 알림 감시 설치 실패: ${e.message}`]; }
  };
  /** 지금 보이거나, 감시 시작 뒤 한 번이라도 나왔으면 실패. 감시 결과를 못 읽으면 통과로 치지 않는다. */
  const noNotice = async (page, when) => {
    if (await doneNotice(page).count()) return [`${when}: 'DB 조회 완료' 알림이 나옴(버려야 할 응답이 반영됨)`];
    const seen = await page.evaluate(() => window.__doneNoticeSeen).catch(() => undefined);
    if (seen === true) return [`${when}: 'DB 조회 완료' 알림이 한 번 나왔다 사라짐(버려야 할 응답이 반영됨)`];
    if (seen !== false) return [`${when}: 'DB 조회 완료' 알림 감시 결과를 읽지 못함`];
    return [];
  };
  const archivedB = route => route.fulfill(json(200, (s => ({...s, items: [...s.items, {...taskB(), status: 'archived'}]}))(dashboardSnapshot())));
  const okPost = (route, e) => route.fulfill(e.method === 'POST' ? json(201, {item: taskB()}) : json(500, {}));
  /** 1번째 GET=first, 2번째=g2 뒤 second, 3번째 이후=g3 뒤 third (gate 가 없으면 바로) */
  const staged = (counter, first, [g2, second], [g3, third]) => async route => {
    const n = counter.inc();
    if (n === 1) return first(route);
    if (n === 2) { if (g2) await g2.wait; return second(route).catch(() => {}); }
    if (g3) await g3.wait;
    return third(route).catch(() => {});
  };
  const counter = () => { const c = {calls: 0, inc: () => ++c.calls}; return c; };

  // ⑨-1 조회 중 할 일 추가 → 늦은 이전 응답이 새 할 일을 지우지 않음
  {
    const g2 = gate(), g3 = gate(), c = counter();
    await boundary(browser, '경계 ⑨-1 조회 중 할 일 추가 → 늦은 이전 응답이 새 할 일을 지우지 않음', {dashboard: staged(c, okDashboard(), [g2, okDashboard()], [g3, okDashboard([taskB()])]), items: okPost}, async page => {
      const open = await openDashboard(page);
      if (open.length) return open;
      const watch = await watchNotice(page);
      if (watch.length) return watch;
      await page.locator('button.refreshButton').click();
      if (!await waitCalls(() => c.calls, 2)) return [`새로고침 GET 없음 (조회 ${c.calls}번)`];
      await addTask(page);
      const errs = [];
      if (!await visible(rowsOf(page, TASK_B))) return [`추가한 '${TASK_B}' 가 안 보임`];
      g2.open();
      if (!await waitCalls(() => c.calls, 3)) errs.push(`재조회 GET 3번째가 없음 (조회 ${c.calls}번)`);
      await sleep(300);
      const during = await rowsOf(page, TASK_B).count();
      if (during !== 1) errs.push(`재조회 응답 전 '${TASK_B}' ${during}줄 (기대 1줄, 이전 응답이 덮음)`);
      errs.push(...await noNotice(page, '재조회 응답 전'));
      g3.open();
      await sleep(500);
      const after = await rowsOf(page, TASK_B).count();
      if (after !== 1) errs.push(`재조회 반영 뒤 '${TASK_B}' ${after}줄 (기대 1줄)`);
      if (c.calls !== 3) errs.push(`GET ${c.calls}번 (기대 정확히 3번)`);
      errs.push(...await noNotice(page, '재조회 반영 뒤'));
      return errs;
    });
    g2.open(); g3.open();
  }

  // ⑨-2 조회 중 할 일 삭제 → 늦은 이전 응답이 삭제한 할 일을 되살리지 않음
  {
    const g2 = gate(), g3 = gate(), c = counter();
    await boundary(browser, '경계 ⑨-2 조회 중 할 일 삭제 → 늦은 이전 응답이 삭제한 할 일을 되살리지 않음', {dashboard: staged(c, okDashboard([taskB()]), [g2, okDashboard([taskB()])], [g3, archivedB]), items: (route, e) => route.fulfill(e.method === 'DELETE' ? json(200, {deleted: true}) : json(500, {}))}, async (page, log) => {
      const open = await openDashboard(page);
      if (open.length) return open;
      if (!await visible(deleteButton(page, TASK_B))) return [`두 번째 할 일 '${TASK_B}' 없음`];
      const watch = await watchNotice(page);
      if (watch.length) return watch;
      await page.locator('button.refreshButton').click();
      if (!await waitCalls(() => c.calls, 2)) return [`새로고침 GET 없음 (조회 ${c.calls}번)`];
      await deleteButton(page, TASK_B).click();
      try { await rowsOf(page, TASK_B).waitFor({state: 'detached', timeout: 5_000}); }
      catch { return [`삭제한 '${TASK_B}' 가 남음`]; }
      const errs = [];
      g2.open();
      if (!await waitCalls(() => c.calls, 3)) errs.push(`재조회 GET 3번째가 없음 (조회 ${c.calls}번)`);
      await sleep(300);
      if (await rowsOf(page, TASK_B).count()) errs.push(`재조회 응답 전 '${TASK_B}' 가 되살아남(이전 응답이 덮음)`);
      errs.push(...await noNotice(page, '재조회 응답 전'));
      g3.open();
      await sleep(500);
      if (await rowsOf(page, TASK_B).count()) errs.push(`재조회 반영 뒤 '${TASK_B}' 가 보임`);
      if (c.calls !== 3) errs.push(`GET ${c.calls}번 (기대 정확히 3번)`);
      errs.push(...await noNotice(page, '재조회 반영 뒤'));
      const del = log.filter(x => x.method === 'DELETE');
      if (del.length !== 1 || !same(del[0].body, {id: taskB().id})) errs.push(`DELETE 본문 ${JSON.stringify(del.map(x => x.body))}`);
      return errs;
    });
    g2.open(); g3.open();
  }

  // ⑨-3 저장 진행 중 이전 GET 도착 → 저장이 끝난 뒤 재조회 정확히 1회
  {
    const gw = gate(), c = counter();
    await boundary(browser, '경계 ⑨-3 저장 진행 중 이전 GET 도착 → 저장이 끝난 뒤 재조회 정확히 1회', {dashboard: staged(c, okDashboard(), [null, okDashboard()], [null, okDashboard([taskB()])]), items: async (route, e) => { await gw.wait; await okPost(route, e).catch(() => {}); }}, async (page, log) => {
      const open = await openDashboard(page);
      if (open.length) return open;
      const watch = await watchNotice(page);
      if (watch.length) return watch;
      await addTask(page);
      if (!await waitCalls(() => log.filter(x => x.method === 'POST').length, 1)) return ['POST 요청이 안 감'];
      await page.locator('button.refreshButton').click();
      const errs = [];
      if (!await waitCalls(() => c.calls, 2)) return [`새로고침 GET 없음 (조회 ${c.calls}번)`];
      await sleep(300);
      if (c.calls !== 2) errs.push(`쓰기 완료 전 GET ${c.calls}번 (기대 2번, 재조회 0회)`);
      errs.push(...await noNotice(page, '쓰기 완료 전'));
      gw.open();
      if (!await visible(rowsOf(page, TASK_B))) errs.push(`저장 뒤 '${TASK_B}' 안 보임`);
      if (!await waitCalls(() => c.calls, 3)) errs.push(`쓰기 완료 뒤 재조회 없음 (조회 ${c.calls}번)`);
      await sleep(500);
      if (c.calls !== 3) errs.push(`GET ${c.calls}번 (기대 정확히 3번, 재조회 1회)`);
      const rows = await rowsOf(page, TASK_B).count();
      if (rows !== 1) errs.push(`'${TASK_B}' ${rows}줄 (기대 1줄)`);
      errs.push(...await noNotice(page, '재조회 반영 뒤'));
      return errs;
    });
    gw.open();
  }

  // ⑨-4 저장 실패 뒤 재조회가 성공해도 오류 안내·복원 상태 유지
  {
    const g2 = gate(), c = counter();
    await boundary(browser, '경계 ⑨-4 저장 실패 뒤 재조회가 성공해도 오류 안내·복원 상태 유지', {dashboard: staged(c, okDashboard(), [g2, okDashboard()], [null, okDashboard()]), items: (route, e) => route.fulfill(e.method === 'PATCH' ? json(500, {error: '합성 오류'}) : json(500, {}))}, async (page, log) => {
      const open = await openDashboard(page);
      if (open.length) return open;
      const watch = await watchNotice(page);
      if (watch.length) return watch;
      await page.locator('button.refreshButton').click();
      if (!await waitCalls(() => c.calls, 2)) return [`새로고침 GET 없음 (조회 ${c.calls}번)`];
      const check = taskPanel(page).locator(`button.check[aria-label^="${FIXTURE_TEXT.task} "]`);
      await check.click();
      const failed = () => errorBox(page).filter({hasText: '상태 저장에 실패했습니다'});
      const checked = async () => (await check.getAttribute('class')).split(' ').includes('checked');
      if (!await visible(failed())) return ["'상태 저장에 실패했습니다' 안 보임"];
      try { await page.waitForFunction(label => !document.querySelector(`.taskPanel button.check[aria-label^="${label} "]`)?.classList.contains('checked'), FIXTURE_TEXT.task, {timeout: 5_000}); }
      catch { return ['체크가 되돌아가지 않음']; }
      const errs = [...await noNotice(page, '이전 응답 도착 전')];
      g2.open();
      if (!await waitCalls(() => c.calls, 3)) errs.push(`재조회 GET 3번째가 없음 (조회 ${c.calls}번)`);
      await sleep(500);
      if (c.calls !== 3) errs.push(`GET ${c.calls}번 (기대 정확히 3번)`);
      errs.push(...await noNotice(page, '재조회 반영 뒤'));
      if (!await failed().isVisible()) errs.push("재조회 성공 뒤 '상태 저장에 실패했습니다' 가 사라짐");
      if (await checked()) errs.push('재조회 뒤 체크가 checked 로 돌아옴');
      const patch = log.filter(x => x.method === 'PATCH');
      if (patch.length !== 1) errs.push(`PATCH ${patch.length}건 (기대 1건)`);
      return errs;
    });
    g2.open();
  }

  // ⑦ 거래 메모 PATCH: 본문 {action:'memo', id, memo}, 200 + {item} → 편집창 닫힘·메모 표시 / 500 → 초안 유지·오류
  const merchant = fixtureItem(FIXTURE_TEXT.merchant);
  const memoRequest = {action: 'memo', id: merchant.id, memo: MEMO_A};
  const editMemo = async page => {
    await clickTab(page, '금융');
    const row = monthlyRow(page, FIXTURE_TEXT.merchant);
    await memoButton(row, FIXTURE_TEXT.merchant, '추가').click();
    const area = row.getByRole('textbox', {name: FIXTURE_TEXT.merchant + ' 메모', exact: true});
    await area.fill(MEMO_A);
    await row.locator('.dailyMemoSave').click();
    return area;
  };
  const memoBody = log => { const p = log.filter(x => x.method === 'PATCH'); return p.length === 1 && same(p[0].body, memoRequest) ? [] : [`PATCH 본문 ${JSON.stringify(p.map(x => x.body))}`]; };
  await boundary(browser, '경계 ⑦ 메모 PATCH 200 → 편집창 닫힘·합성메모A 표시', {dashboard: okDashboard(), items: (route, e) => route.fulfill(e.method === 'PATCH' && same(e.body, memoRequest) ? json(200, {item: {...merchant, metadata: {...merchant.metadata, memo: MEMO_A}}}) : json(500, {}))}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const area = await editMemo(page);
    const errs = [...memoBody(log)];
    try { await area.waitFor({state: 'detached', timeout: 5_000}); } catch { errs.push('편집창이 닫히지 않음'); }
    if (!await visible(monthlyRow(page, FIXTURE_TEXT.merchant).locator('.financeSavedMemo', {hasText: MEMO_A}))) errs.push(`저장된 메모 '${MEMO_A}' 안 보임`);
    if (await errorBox(page).count()) errs.push(`오류 표시: ${await errorBox(page).first().textContent()}`);
    return errs;
  });
  await boundary(browser, '경계 ⑦ 메모 PATCH 500 → 초안 유지·오류', {dashboard: okDashboard()}, async (page, log) => {
    const open = await openDashboard(page);
    if (open.length) return open;
    const area = await editMemo(page);
    const errs = [];
    if (!await visible(errorBox(page).filter({hasText: '거래 메모를 저장하지 못했습니다'}))) errs.push("'거래 메모를 저장하지 못했습니다' 안 보임");
    await expect(monthlyRow(page, FIXTURE_TEXT.merchant).getByRole('alert')).toContainText('메모 저장에 실패했습니다');
    errs.push(...memoBody(log));
    if (await area.inputValue().catch(() => null) !== MEMO_A) errs.push(`입력란에 '${MEMO_A}' 초안이 남지 않음`);
    return errs;
  });

  const delayedMerchant = fixtureItem(FIXTURE_TEXT.previousMerchant);
  const delayedRequest = {action: 'memo', id: delayedMerchant.id, memo: previousDraft};
  const daySave = page => page.locator('.dailyMemoSave');
  const openPreviousCycle = page => monthly(page).getByRole('button', {name: /11월 결제/}).click();
  const checkDelayedMemo = async (name, changeEditor) => {
    const response = gate();
    await boundary(browser, name, {
      dashboard: okDashboard(),
      items: async (route, entry) => {
        await response.wait;
        const item = {...delayedMerchant, metadata: {...delayedMerchant.metadata, memo: previousDraft}};
        await route.fulfill(entry.method === 'PATCH' && same(entry.body, delayedRequest)
          ? json(200, {item}) : json(500, {}));
      },
    }, async (page, log) => {
      try {
        const open = await openDashboard(page);
        if (open.length) return open;
        const area = await openPreviousDayMemo(page);
        const save = daySave(page);
        // 같은 렌더 안에서 두 번 클릭해 비동기 요청 진입도 중복 차단되는지 검사한다.
        await save.evaluate(button => { button.click(); button.click(); });
        await expect(save).toBeDisabled();
        const verifyEditor = await changeEditor(page, area);
        const pendingResponse = page.waitForResponse(res => res.url().endsWith('/api/items') && res.request().method() === 'PATCH');
        response.open();
        expect((await pendingResponse).status()).toBe(200);
        await verifyEditor();
        expect(log.filter(entry => entry.method === 'PATCH').map(entry => entry.body)).toEqual([delayedRequest]);
        return [];
      } finally {
        response.open();
      }
    });
  };

  await checkDelayedMemo('금융 메모 중복 클릭 PATCH 1회 · 늦은 응답 뒤 다른 거래 편집 유지', async page => {
    await page.getByRole('button', {name: '다음 달'}).click();
    await financeDay(page, FIXTURE_DAY).click();
    await memoButton(page.locator('.dailyDetails'), FIXTURE_TEXT.installment, '추가').click();
    const other = dayMemoArea(page, FIXTURE_TEXT.installment);
    await other.fill('합성메모초안D');
    return async () => {
      // 저장된 값이 화면에 반영된 뒤에도 다른 편집창이 남아 있어야 한다.
      await openPreviousCycle(page);
      await expect(monthlyRow(page, FIXTURE_TEXT.previousMerchant).locator('.financeSavedMemo')).toHaveText(previousDraft);
      await expect(other).toHaveValue('합성메모초안D');
    };
  });
  await checkDelayedMemo('금융 늦은 응답 뒤 같은 거래 새 초안 유지', async (page, area) => {
    await area.fill('합성메모초안E');
    return async () => {
      await expect(daySave(page)).toBeEnabled();
      await expect(area).toHaveValue('합성메모초안E');
    };
  });
  await checkDelayedMemo('금융 늦은 응답 뒤 같은 거래 월별 펼침 재열기 유지', async page => {
    await page.locator('.dailyMemoEditor').getByRole('button', {name: '취소'}).click();
    await openPreviousCycle(page);
    const entry = monthlyRow(page, FIXTURE_TEXT.previousMerchant);
    await memoButton(entry, FIXTURE_TEXT.previousMerchant, '수정').click();
    const area = entry.getByRole('textbox');
    // 같은 초안을 입력해 편집 세션까지 일치해야 닫히는지 검사한다.
    await area.fill(previousDraft);
    await expect(entry.locator('.dailyMemoSave')).toBeDisabled();
    await expect(page.locator('.dailyDetails .dailyMemoEditor')).toHaveCount(0);
    return async () => {
      await expect(entry.locator('.dailyMemoSave')).toBeEnabled();
      await expect(area).toHaveValue(previousDraft);
    };
  });
}

const problems = [];
const fail =(name, errs) => { problems.push(...errs.map(e => `${name}: ${e}`)); console.log(`FAIL ${name} ${errs.join('; ')}`); };
let browser;
try {
  await waitReady();
  browser = await chromium.launch();

  // 쿠키 없는 새 컨텍스트로 / → /login
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${BASE}/`, {waitUntil: 'networkidle'});
      const path = new URL(page.url()).pathname;
      if (path === '/login') console.log('PASS 무세션 / → /login');
      else fail('무세션 /', [`${path} 에 머묾 (기대 /login)`]);
    } catch (e) { fail('무세션 /', [e.message.split('\n')[0]]); }
    finally { await context.close(); }
  }

  // 지운 데모 경로는 404
  try {
    const res = await fetch(`${BASE}/demo`, {redirect: 'manual'});
    if (res.status === 404) console.log('PASS GET /demo 404');
    else fail('GET /demo', [`상태 ${res.status} (기대 404)`]);
  } catch (e) { fail('GET /demo', [e.message.split('\n')[0]]); }

  for (const [w, h] of VIEWPORTS) {
    const label = `${w}x${h}`;
    const {context, page} = await sessionPage(browser, w, h);
    try {
      const open = await openDashboard(page);
      if (open.length) { fail(`합성 세션 / ${label}`, open); continue; }
      console.log(`PASS 합성 세션 / ${label}`);
      const arch = await checkArchitecture(page, label);
      if (arch.length) fail(label, arch); else console.log(`PASS ${label}`);
      for (const [id, tabLabel] of TABS) {
        const name = `탭 ${id} ${label}`;
        try {
          await clickTab(page, tabLabel);
          // 탭 진입 초기 상태를 확인하고 먼저 찍은 다음(상호작용 전 화면), 대표 문구 검사(클릭·펼치기 포함)와 가로 넘침 검사를 한다.
          await checkTabEntry(page, id, tabLabel);
          await shot(page, `tab-${id}-${w}.png`);
          const errs = await checkTabContent(page, id);
          const {sw, iw} = await overflow(page);
          if (sw > iw) errs.push(`가로 넘침 scrollWidth ${sw} > innerWidth ${iw}`);
          if (errs.length) fail(name, errs); else console.log(`PASS ${name} 대표 문구·가로 넘침`);
        } catch (e) { fail(name, [e.message.split('\n')[0]]); }
      }
      try {
        const errs = await checkComputedStyles(page);
        if (errs.length) fail(`계산된 스타일 ${label}`, errs); else console.log(`PASS 계산된 스타일 ${label}`);
      } catch (e) { fail(`계산된 스타일 ${label}`, [e.message.split('\n')[0]]); }
    } catch (e) {
      fail(label, [e.message.split('\n')[0]]);
    } finally { await context.close(); }
  }

  // DOM 뼈대: 390 폭 새 페이지에서 각 탭 첫 화면(분류 펼치기 등 상호작용 전)
  {
    const {context, page} = await sessionPage(browser, BASELINE_WIDTH, 844);
    try {
      const open = await openDashboard(page);
      if (open.length) throw new Error(open.join('; '));
      const current = {};
      for (const [id, tabLabel] of TABS) {
        await clickTab(page, tabLabel);
        await page.locator('nav.bottom button.active', {hasText: tabLabel}).waitFor();
        await page.waitForLoadState('networkidle');
        current[id] = await domSkeleton(page);
      }
      if (UPDATE_BASELINE) {
        writeFileSync(BASELINE_PATH, JSON.stringify(current, null, 1) + '\n');
        console.log(`기준선 기록 ${BASELINE_PATH}`);
      } else if (!existsSync(BASELINE_PATH)) {
        fail('DOM 뼈대 비교', [`${BASELINE_PATH} 없음 (npm run screens:baseline 으로 먼저 기록)`]);
      } else {
        const diff = firstDomDifference(JSON.parse(readFileSync(BASELINE_PATH, 'utf8')), current, TABS.map(([id]) => id));
        if (diff) fail('DOM 뼈대 비교', [diff]); else console.log('PASS DOM 뼈대 비교');
      }
    } catch (e) { fail('DOM 뼈대 비교', [e.message.split('\n')[0]]); }
    finally { await context.close(); }
  }

  await checkTabInteractions(browser);
  await checkDataBoundaries(browser);

  // 엔진 2.141.0: 아이폰은 사파리 엔진이라 탭 첫 화면을 사파리(WebKit) 390·360으로도 찍는다(tab-<id>-webkit-<폭>.png).
  // 비교 목록(expected.mjs)에는 넣지 않는다. 크롬 390은 위의 tab-<id>-390.png.
  {
    let wk = null;
    try { wk = await webkit.launch(); }
    catch (e) { fail('사파리(WebKit)', [`띄우지 못함(npx playwright install --with-deps chromium webkit 필요): ${e.message.split('\n')[0]}`]); }
    if (wk) {
      try {
        for (const w of [390, 360]) {
          const {context, page} = await sessionPage(wk, w, 844);
          try {
            const open = await openDashboard(page);
            if (open.length) { fail(`사파리 ${w}`, open); continue; }
            for (const [id, tabLabel] of TABS) {
              const name = `사파리 탭 ${id} ${w}`;
              try {
                await clickTab(page, tabLabel);
                await checkTabEntry(page, id, tabLabel);
                await shot(page, `tab-${id}-webkit-${w}.png`);
                const {sw, iw} = await overflow(page);
                if (sw > iw) fail(name, [`가로 넘침 scrollWidth ${sw} > innerWidth ${iw}`]); else console.log(`PASS ${name}`);
              } catch (e) { fail(name, [e.message.split('\n')[0]]); }
            }
          } finally { await context.close(); }
        }
      } finally { await wk.close(); }
    }
  }

  const api =await checkApiAuth(BASE, fake);
  if (api.problems.length) fail('api 인증 검사', [`${api.problems.length}건`]);
  else console.log(`PASS api 인증 검사 ${api.results.length}건`);
  const logCheck = await checkApiLogs(BASE, fake, serverLogs);
  if (logCheck.problems.length) fail('api 로그 검사', [`${logCheck.problems.length}건`]);
  else console.log(`PASS api 로그 검사 ${logCheck.results.length}건`);
  const ingestCheck = await checkApiIngest(BASE, fake);
  const kResults = ingestCheck.results.filter(result => result.id === 'k');
  const ingestErrors = [];
  if (ingestCheck.problems.length) ingestErrors.push(`판정 오류 ${ingestCheck.problems.length}건`);
  if (kResults.length !== 1) ingestErrors.push(`k 결과 ${kResults.length}건 (기대 1)`);
  else if (kResults[0].errs.length) ingestErrors.push(`k 판정 오류 ${kResults[0].errs.length}건`);
  if (ingestErrors.length) fail('api 수신 검사', ingestErrors);
  else console.log(`PASS api 수신 검사 ${ingestCheck.results.length}건`);
  const itemsCheck = await checkApiItems(BASE, fake);
  if (itemsCheck.problems.length) fail('api 항목 검사', [`${itemsCheck.problems.length}건`]);
  else console.log(`PASS api 항목 검사 ${itemsCheck.results.length}건`);
} catch (e) {
  problems.push(e.message);
  console.error(e.message);
} finally {
  if (browser) await browser.close();
  stop();
  await fake.close();
}
process.exit(problems.length ? 1 : 0);
