// Run after windows/build.ps1 or prepare.ps1. Uses only a temporary in-memory account.
const path = require('node:path');
const dist = path.resolve(__dirname, '../windows/dist/chat');
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
(async () => {
  const { createStore } = await import('../server/storage.mjs');
  const store = createStore(':memory:', Buffer.alloc(32));
  const a = store.createAccount({
    email: 'tester@example.test',
    displayName: 'test',
    passwordHash: '-',
    role: 'owner',
  });
  const whale = store.community.saveWhale(a.id, { name: 'Test', persona: '' });
  const { createModelWorker } = await import('../server/community-model.mjs');
  const endpoint = 'https://example.test/v1/chat/completions';
  store.community.saveModel(a.id, { endpoint, apiKey: 'fixture', model: 'mock' });
  const worker = createModelWorker(store, { endpoints: new Set([endpoint]) }, async () => 'Test：今天也摸到我的小呆毛啦！');
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 950, height: 600 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.setDefaultTimeout(13000);
    await page.exposeFunction('bridge', (raw) => {
      const q = JSON.parse(raw);
      return q.type === 'ready'
        ? { type: 'configuration', studio: true, pack: null }
        : worker.studio(whale.id, a.id, 0, q);
    });
    await page.addInitScript(() => {
      window.WhaleNestHost = { emit: async (raw) => window.whaleNestReceive(await window.bridge(raw)) };
    });
    await page.goto(pathToFileURL(dist + '/whale_nest.html').href);
    const click = (label) => page.getByRole('button', { name: label, exact: true }).first().click();
    const wait = (ms) => page.waitForTimeout(ms);
    const shot = async (name) => {
      await wait(260);
      await page.screenshot({ path: dist + '/' + name + '.png' });
    };
    await page.waitForSelector('#floor .item');
    await shot('first');
    const pet = await page.locator('#character').boundingBox();
    await page.mouse.click(pet.x + pet.width / 2, pet.y + pet.height / 3);
    await page.waitForFunction(() => document.querySelector('#says').textContent === '今天也摸到我的小呆毛啦！');
    await shot('poke');
    await click('小睡');
    await wait(120);
    await click('小睡');
    await shot('walk');
    await page.waitForSelector('#pet[data-act=sleep]');
    await shot('bed');

    await click('装修');
    await page.waitForSelector('#palette button');
    await click('床');
    await click('收起');
    assert.equal(await page.locator('#pet').isVisible(), false);
    await click('取消');
    await page.waitForSelector('#pet[data-act=sleep]');
    await click('起身');
    await click('装修');
    await click('书桌');
    const width = await page.locator('[data-key=cup]').evaluate((el) => el.style.width);
    await click('缩小');
    assert.match(await page.locator('#studioState').textContent(), /90%/);
    assert.equal(await page.locator('[data-key=cup]').evaluate((el) => el.style.width), width);
    await click('取消');
    await page.waitForSelector('#actions button');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const interaction = async (key, action) => {
      await page.locator('[data-key=' + key + ']').evaluate((e) => e.click());
      if (key === 'wardrobe') await click('星月睡衣');
      await page.waitForSelector('#pet[data-act=' + action + ']', { timeout: 26000 });
      const sheet = await page.locator('#character').getAttribute('data-sheet');
      if (['drink', 'read', 'write', 'play'].includes(action)) {
        assert.equal(sheet, ['write', 'play'].includes(action) ? 'lap' : 'quiet');
        assert.equal(await page.locator('#held svg').count(), 0);
      } else assert.ok(sheet === 'moon' || (['water', 'eat'].includes(action) && sheet === 'actions'));
      assert.equal(await page.locator('#character .sprite').count(), 1);
      assert.equal(await page.locator('#character .body').evaluate((el) => getComputedStyle(el).clipPath), 'none');
      if (action === 'water') assert.equal(await page.locator('#held .drops').count(), 1);
      if (['drink', 'read'].includes(action)) assert.equal(await page.locator('[data-key=' + key + ']').count(), 0);
      console.log('pass', action);
      await shot('action-' + action);
    };
    for (const [key, action] of Object.entries({
      wardrobe: 'dress',
      chair: 'sit',
      plant: 'water',
      rug: 'play',
      table: 'write',
      book: 'read',
      lamp: 'light',
      cup: 'drink',
      bowl: 'eat',
      bed: 'sleep',
    }))
      await interaction(key, action);
    const pack = JSON.parse(require('fs').readFileSync(path.join(__dirname, '../examples/moonlit-nest.json')));
    pack.actions = { stand: pack.actions.stand };
    await page.evaluate((pack) => window.whaleNestReceive({ type: 'pack', pack }), pack);
    await click('起身');
    await page.locator('[data-key=book]').evaluate((e) => e.click());
    await page.waitForSelector('#pet.custom[data-act=read]', { timeout: 26000 });
    assert.equal(await page.locator('#character').getAttribute('data-sheet'), 'pack');
    assert.equal(await page.locator('#held svg').count(), 0);
    assert.equal(await page.locator('[data-key=book]').count(), 1);
    assert.ok(
      await page
        .locator('#pet .body')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundImage.includes('data:image')),
    );
    await shot('old-pack');
    console.log('custom pass');
    await page.evaluate(() => window.whaleNestReceive({ type: 'pack', pack: null }));
    await click('起身');
    await click('装修');
    await click('床');
    await shot('editing');
    await page.setViewportSize({ width: 390, height: 722 });
    await shot('phone');
    await click('收起');
    await click('保存');
    await click('小睡');
    await page.waitForSelector('#says:not([hidden])');
    assert.match(await page.locator('#says').textContent(), /床/);
    assert.notEqual(await page.locator('#pet').getAttribute('data-act'), 'sleep');
    await shot('missing');
    assert.deepEqual(errors, []);
    console.log('layout pass');
  } finally {
    await worker.stop();
    await browser.close();
    store.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
