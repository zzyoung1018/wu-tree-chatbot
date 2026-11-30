// Run against backend/tests/browser_app.py. TEST_BASE_URL may include a deployment prefix.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || (existsSync(systemChrome) ? systemChrome : undefined),
});
const url = process.env.TEST_BASE_URL || 'http://127.0.0.1:8123/';
const errors = [];

async function checkMobileOpening() {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  const intro = page.locator('dialog.opening');
  const key = 'tree-chat-opening-seen';
  const image = '**/ink-juniper-mobile*.webp';
  let releaseApp, releaseImage;
  const appPending = new Promise(resolve => { releaseApp = resolve; });
  const imagePending = new Promise(resolve => { releaseImage = resolve; });
  try {
    await page.route('**/assets/index-*.js', async route => { await appPending; await route.continue(); });
    await page.route(image, async route => { await imagePending; await route.continue(); });
    await page.goto(url, { waitUntil: 'commit' });
    await expect(intro.getByRole('button')).toBeVisible();
    // The old opening expired after 1.6 s, before this image or the chat could paint.
    await page.waitForTimeout(2000);
    await expect(intro).toBeVisible();
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
    releaseImage();
    await expect(intro).toHaveClass(/is-painted/);
    expect(await intro.locator('img').evaluate(img => img.currentSrc)).toContain('ink-juniper-mobile');
    await expect(intro).toHaveCount(0);
    await expect(page.locator('.app-shell')).toHaveCount(0);
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe('seen');
    releaseApp();
    await expect(page.locator('.welcome')).toBeVisible();

    await page.unroute(image);
    await page.route(image, route => route.abort());
    await page.evaluate(k => localStorage.removeItem(k), key);
    await page.reload();
    await expect(page.locator('.welcome')).toBeVisible();
    await expect(intro).toHaveCount(0);
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();

    await page.unroute(image);
    await page.evaluate(k => localStorage.setItem(k, '1'), key);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await intro.getByRole('button', { name: '跳过开场' }).tap();
    await expect(intro).toHaveCount(0);
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe('seen');
    await page.reload();
    await expect(page.locator('.welcome')).toBeVisible();
    await expect(intro).toHaveCount(0);
  } finally {
    releaseApp();
    releaseImage();
    await context.close();
  }
}

async function checkReading(width, height, reducedMotion) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion, hasTouch: phone });
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const title = page.locator('.story-reading h1');
    const caption = page.locator('.showcase-caption strong');
    const paper = page.locator('#source-panel');
    const passage = paper.locator('.original-text').first();
    const composer = page.locator('.composer textarea');
    const welcome = page.locator('.welcome');
    const expectWelcome = async (lang = 'zh') => {
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue('');
      await expect(welcome.locator('h1')).toHaveText(lang === 'en'
        ? /^A tree,\s*a story of Wuzhong\.$/ : /^一棵树，\s*一段吴中往事。$/);
      await expect(welcome.locator('.eyebrow, .intro')).toHaveCount(0);
      await expect(welcome.locator('.starter-title')).toHaveText(lang === 'en'
        ? 'Start with a question' : '从一个问题开始');
      await expect(welcome.locator('.suggestions button')).toHaveCount(3);
      await expect(button(lang === 'en' ? 'Discover a random tree' : '随机探索一棵树')).toBeVisible();
      await expect(paper.locator('.evidence-empty h2')).toHaveText(lang === 'en'
        ? 'A passage. A source.' : '一页原文，一份依据。');
      await expect(paper).toBeVisible();
      await expect(paper.locator('.source-detail, .tree-detail, .evidence-tabs')).toHaveCount(0);
    };
    const automaticRequests = [];
    const trackRequest = request => {
      const path = new URL(request.url()).pathname;
      if (path.includes('/api/entries/') || (path.endsWith('/api/conversations') && request.method() === 'POST'))
        automaticRequests.push(path);
    };

    page.on('request', trackRequest);
    await page.goto(url);
    const intro = page.locator('dialog.opening');
    if (!phone) {
      await expect(intro).toBeVisible();
      await expect(intro).toHaveCount(0, { timeout: 5000 });
      await page.reload();
    }
    await expect(intro).toHaveCount(0);
    await expectWelcome();
    expect(automaticRequests).toEqual([]);
    page.off('request', trackRequest);
    await page.locator('.showcase-story').click();
    await expect(title).toHaveText('清奇古怪');
    await expect(caption).toHaveText('圆柏');
    await expect(paper).toBeVisible();
    await expect(paper.locator('.page-label')).toHaveText('《树碑立传》第92页');
    const firstPassage = await passage.textContent();
    await composer.fill('读树时保留这行草稿');

    if (phone) {
      await expect(button('继续自动换树')).toBeVisible();
      await button('下一棵树').tap();
    } else {
      await page.mouse.move(width - 1, 1);
      // During the live blend, both loaded photos must occupy exactly the same rectangle.
      await page.waitForFunction(() => {
        const frame = document.querySelector('.showcase-frame.is-changing');
        if (!frame) return false;
        const first = frame.querySelector('.current-photo');
        const next = frame.querySelector('.next-photo');
        const alpha = Number(getComputedStyle(next).opacity);
        const a = first.getBoundingClientRect(), b = next.getBoundingClientRect();
        return first.naturalWidth > 0 && next.naturalWidth > 0 && alpha > 0 && alpha < 1 &&
          a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
      }, undefined, { timeout: 12000 });
    }
    await expect(caption).toHaveText('石楠');
    if (!phone) await button('暂停自动换树').click();
    await expect(button('继续自动换树')).toBeVisible();
    await expect(title).toHaveText('清奇古怪');
    await expect(passage).toHaveText(firstPassage);
    await expect(composer).toHaveValue('读树时保留这行草稿');

    await page.locator('.showcase-story').click();
    await expect(title).toHaveText('石楠');
    await expect(paper.locator('.page-label')).toHaveText('《树碑立传》第94页');
    const segments = paper.getByRole('combobox', { name: '选择原文段落' });
    await segments.selectOption({ index: 2 });
    await expect(paper.locator('.page-label')).toHaveText('《树碑立传》第95页');
    const selected = await passage.textContent();
    const main = page.locator('.workspace');
    const initialWidth = (await main.boundingBox()).width;
    await button('关闭原文面板').click();
    await expect(paper).toBeHidden();
    if (!phone) expect((await main.boundingBox()).width).toBeGreaterThan(initialWidth);
    await button('打开原文出处').click();
    await expect(paper).toBeVisible();
    await expect(passage).toHaveText(selected);
    await expect(composer).toHaveValue('读树时保留这行草稿');
    await button('收起古树照片').click();
    await expect(caption).toHaveCount(0);
    await button('展开古树照片').click();
    await expect(caption).toHaveText('石楠');

    // While the deterministic answer is in flight, reading another story must keep the
    // reader on their chosen tree. Returning to chat reveals the finished answer.
    await composer.fill('正常完成');
    await button('发送问题').click();
    await expect(button('停止回答')).toBeEnabled();
    await page.locator('.showcase-story').click();
    await expect(title).toHaveText('石楠');
    await expect(composer).toBeEnabled({ timeout: 12000 });
    await expect(caption).toHaveText('石楠');
    await expect(title).toHaveText('石楠');
    await button('返回问答').click();
    await expect(page.locator('.answer-body')).toContainText('1500');
    await page.locator('.citation').first().click();
    await expect(paper.locator('.page-label')).toHaveText('《树碑立传》第76页');

    page.on('request', trackRequest);
    await composer.fill('上一段对话的草稿');
    if (phone) await button('打开对话导航').click();
    const toolbarOrDrawer = page.locator(phone ? '.sidebar' : '.topbar');
    await toolbarOrDrawer.getByRole('button', { name: '开启新的对话' }).click();
    await expectWelcome();
    await expect(composer).toBeFocused();
    await button('EN').click();
    await expectWelcome('en');
    await page.reload();
    await expect(caption).toHaveText('Chinese Juniper');
    await expectWelcome('en');
    await button('Next tree').click();
    await expect(caption).toHaveText('Chinese Photinia');
    await expectWelcome('en');
    expect(automaticRequests).toEqual([]);
    page.off('request', trackRequest);
    await page.locator('.showcase-story').click();
    await expect(paper.locator('.page-label')).toHaveText('Book of Ancient Trees, p. 94');
    await button('Back to chat').click();
    await expectWelcome('en');
    await button('Discover a random tree').click();
    await expect(paper.locator('.tree-detail h2')).toBeVisible();
    await expect(paper.locator('.evidence-empty')).toHaveCount(0);
    await page.locator('.topbar').getByRole('button', { name: 'New conversation' }).click();
    await expectWelcome('en');
    await welcome.locator('.suggestions button').first().click();
    await expect(page.locator('.user-bubble')).toHaveText('How old is the Dragon Juniper at Sanguan Hall?');
    await expect(page.locator('.answer-body')).toContainText('1,500');
    await expect(paper.locator('.page-label')).toHaveText('Book of Ancient Trees, p. 76');
    await expect(composer).toBeEnabled();
    await button('中').click();
    await button('打开对话导航').click();
    const history = page.getByRole('dialog', { name: '历史对话' });
    await expect(history).toBeVisible();
    await expect(page.locator('.history-shade')).toHaveCSS('backdrop-filter', /blur\(/);
    await expect(main).toHaveAttribute('inert', '');
    await history.locator('.history-item > button').filter({ hasText: '正常完成' }).click();
    await expect(history).toHaveCount(0);
    await expect(page.locator('.user-bubble')).toHaveText('正常完成');
    await expect(paper.locator('.page-label')).toHaveText('《树碑立传》第76页');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    console.log('阅读、照片切换、原文与对话历史通过', width);
  } finally {
    await context.close();
  }
}

try {
  await checkMobileOpening();
  await checkReading(1440, 960, 'no-preference');
  await checkReading(390, 844, 'reduce');
  expect(errors).toEqual([]);
} finally {
  await browser.close();
}
