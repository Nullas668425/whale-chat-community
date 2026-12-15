// Tests the embedded studio with the same route timing that the room server sends.
// Set WALK_PREVIEW=1 to record browser frames as a GIF (requires sharp).
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const dist = path.resolve(__dirname, '../windows/dist/chat');

(async () => {
  const { newLife, defaults } = await import('../server/nest-engine.mjs');
  const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 850 }, reducedMotion: 'no-preference' });
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.addInitScript(() => {
      let clock = 0, tick, sync;
      performance.now = () => clock;
      window.requestAnimationFrame = (fn) => { tick = fn; };
      window.WhaleNestHost = { emit(raw) {
        const q = JSON.parse(raw);
        if (q.type === 'ready') window.whaleNestReceive({ type: 'configuration', studio: true, pack: null });
        else sync = q;
      } };
      window.moveToTime = (ms) => {
        clock = ms;
        tick(clock);
        const actor = document.querySelector('#character');
        return [actor.dataset.sheet, actor.dataset.frame, actor.dataset.facing, actor.dataset.pose,
          actor.querySelector('.body').style.backgroundPosition, actor.style.transform];
      };
      window.receiveRoom = (room) => window.whaleNestReceive({ ...room, id: sync.id, type: 'studio' });
    });
    const url = pathToFileURL(path.join(dist, 'whale_nest.html')).href;
    const layout = defaults().filter(f => ['rug','bed','wardrobe','plant'].includes(f.kind));
    const visit = async (outfit, route, carry = false) => {
      const life = newLife(0);
      life.outfit = outfit;
      const steps = route.map(([x,y,t]) => ({x,y,t}));
      const end = steps.at(-1).t;
      life.task = { steps, id: carry ? 'bowl' : 'rug', action: carry ? 'eat' : 'play',
        edge: end, arrive: end, until: end + 3000, done: false, ...(carry ? { seat:'chair', pickup: 0 } : {}) };
      await page.goto(url);
      await page.evaluate(room => window.receiveRoom(room), { layout: carry ? defaults() : layout,
        owner: true, life, now: 0, revision: 1, paused: false });
    };
    const sample = (ms) => page.evaluate(t => window.moveToTime(t), ms);
    const route = [[230,445,0],[640,445,5330]];
    for (const outfit of [0,1,2]) {
      await visit(outfit,route);
      const poses = new Set();
      for (let t=20;t<2000;t+=25) {
        const [sheet,frame,facing,pose,pos] = await sample(t);
        assert.equal(pose, 'walk');
        assert.equal(facing, 'right');
        assert.equal(sheet, 'side' + outfit);
        assert.equal(pos, '');
        poses.add(sheet+frame);
      }
      assert.equal(poses.size, 8);
      await page.waitForFunction(() => {
        const canvas = document.querySelector('#character canvas');
        return canvas.getContext('2d').getImageData(200, 130, 1, 1).data[3] > 200;
      }, null, { polling: 50, timeout: 3000 });
      // Inspect rendered pixels, including the boundary between the two atlas rows.
      // Every walking pose must reach the same floor without exposing another row.
      const contacts = await page.evaluate(() => {
        const canvas = document.querySelector('#character canvas');
        const ctx = canvas.getContext('2d');
        const result = {};
        for (let ms = 2050; ms < 3450; ms += 25) {
          const [,frame] = window.moveToTime(ms);
          if (result[frame]) continue;
          const data = ctx.getImageData(0,0,400,400).data;
          let bottom = 0;
          for (let i = 3; i < data.length; i += 4) if (data[i] > 135) bottom = Math.floor(i / 1600);
          result[frame] = bottom;
        }
        return Object.values(result);
      });
      assert.equal(contacts.length, 8);
      assert.ok(contacts.every(y => y >= 386 && y <= 391), contacts.join(','));
      const stop = await sample(5400);
      assert.equal(stop[3], 'sit');
      assert.equal(stop[5], '');
      await visit(outfit,route,true);
      assert.equal((await sample(350))[0],'serve');
      await visit(outfit, [[360,260,0],[360,455,2900]], true);
      assert.equal((await sample(400))[0], 'bring');
    }
    await visit(0,[[530,490,0],[330,490,1200],[330,280,2460],[330,445,3450]]);
    assert.equal((await sample(500))[2],'left');
    assert.equal((await sample(1550))[0],'back');
    assert.equal((await sample(2900))[0],'front');
    await page.emulateMedia({reducedMotion:'reduce'});
    const still = await sample(3100);
    assert.equal(still[0],'daily');
    assert.equal(still[5],'');
    await page.emulateMedia({reducedMotion:'no-preference'});
    console.log('Three outfits, walking cycle, arrival, carrying, turns and reduced motion passed.');
    if (process.env.WALK_PREVIEW) {
      const sharp = require('sharp');
      const frames = [];
      const clip = {x:193, y:372, width:700, height:265};
      for(const outfit of [0,1,2]) {
        await visit(outfit, outfit===1 ? [[640,445,0],[230,445,5330]] : route);
        for (let t=0;t<5330;t+=50) {
          await sample(t);
          const shot = await page.screenshot({clip});
          frames.push(await sharp(shot).removeAlpha().raw().toBuffer());
        }
      }
      await sharp(Buffer.concat(frames), {raw:{width:clip.width,height:clip.height*frames.length,channels:3,pageHeight:clip.height}})
        .gif({delay:50,loop:0,effort:4}).toFile(path.join(dist,'walking.gif'));
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
