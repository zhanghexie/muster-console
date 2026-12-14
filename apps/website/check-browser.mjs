// Run after build.mjs. An ephemeral loopback preview keeps production and
// any preview the author is using out of this test.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const root = fileURLToPath(new URL('.',import.meta.url));

// Sample actual composited styles at the same boundary in both directions.
async function scrollBoundary(page, fraction) {
  return page.evaluate(async fraction=>{
    const chapter = document.querySelector('#mail');
    const header = document.querySelector('header').offsetHeight;
    const top = chapter.getBoundingClientRect().top + scrollY;
    scrollTo({top:top - header - (innerHeight - header) * fraction,behavior:'instant'});
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const body = getComputedStyle(chapter.querySelector('.xfade-stack'));
    return {
      top:Math.round(chapter.getBoundingClientRect().top + scrollY),
      title:Number(getComputedStyle(chapter.querySelector('.tour-head')).opacity),
      incoming:Number(body.opacity),
      outgoing:Number(getComputedStyle(document.querySelector('#workbench .xfade-stack')).opacity),
      distance:new DOMMatrixReadOnly(body.transform === 'none' ? undefined : body.transform).m42,
    };
  },fraction);
}

const server = await preview({root,configFile:false,logLevel:'error',preview:{host:'127.0.0.1',port:0}});
let browser;
try {
  const base = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
  browser = await chromium.launch();
  for (const locale of ['zh','en']) {
    const page = await browser.newPage({viewport:{width:1440,height:940},reducedMotion:'no-preference'});
    page.setDefaultTimeout(5000);
    const errors = [], requests = [];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{ if (response.status() >= 400) errors.push(response.url()); });
    page.on('request',request=>{ if (request.url().endsWith('.mp4')) requests.push(request.url()); });
    await page.goto(base+(locale==='en'?'en/':''));
    assert.deepEqual(requests,[],'The homepage should not download videos before playback.');
    assert.equal(await page.locator('.chapters .cover').count(),6);
    assert.equal(await page.locator('.engines img').count(),6);
    for (const width of [1920,1440,1280,1211,1161,1024,900,768,390,320]) {
      await page.setViewportSize({width,height:840});
      assert.ok(await page.evaluate(()=>{
        const nav = document.querySelector('nav');
        const content = document.querySelectorAll('.route span,.copy,.engines li,.tabs,#experts');
        return document.documentElement.scrollWidth <= innerWidth
          && document.querySelector('.tools').getBoundingClientRect().right <= nav.getBoundingClientRect().right + 1
          && [...content].every(el=>el.scrollWidth <= el.clientWidth + 1);
      }),locale+' overflow at '+width);
    }
    await page.setViewportSize({width:locale==='zh'?1440:390,height:940});
    const early = await scrollBoundary(page,.72);
    const middle = await scrollBoundary(page,.49);
    const settled = await scrollBoundary(page,.24);
    assert.ok(early.incoming < middle.incoming && middle.incoming < middle.title);
    assert.ok(middle.outgoing < early.outgoing && settled.outgoing < middle.outgoing);
    assert.ok(early.distance > middle.distance && middle.distance > 0);
    assert.equal(settled.incoming,1);
    assert.equal(settled.distance,0);
    assert.equal(early.top,settled.top,'Scroll effects must not move layout anchors');
    assert.deepEqual(await scrollBoundary(page,.49),middle,'Reverse scrolling must retrace the transition');
    await page.locator('#mobile').evaluate(el=>el.scrollIntoView({behavior:'instant',block:'start'}));
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.phones a')).transform !== 'none');
    const handset = page.locator('.phones a').first();
    const resting = await handset.evaluate(el=>getComputedStyle(el).transform);
    await page.evaluate(()=>scrollBy({top: -innerHeight * .42,behavior:'instant'}));
    await page.waitForFunction(rest=>getComputedStyle(document.querySelector('.phones a')).transform !== rest,resting);
    await page.locator('#workbench').evaluate(el=>el.scrollIntoView({behavior:'instant'}));
    const stage = page.locator('#tab-stage');
    const moving = await page.locator('#tab-stage').evaluate(tab=>{
      tab.click();
      return document.querySelector('#workbench').getAnimations({subtree:true}).some(a=>a.transitionProperty==='opacity');
    });
    assert.ok(moving,'The scene must use the shared crossfade');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.phones a')).transform === 'none');
    const still = await scrollBoundary(page,.49);
    assert.equal(still.incoming,1);
    assert.equal(still.outgoing,1);
    assert.equal(still.distance,0);
    let clips = 0;
    for (const group of await page.locator('[data-tour]').all()) {
      await group.evaluate(el=>el.scrollIntoView({behavior:'instant'}));
      const initialHeight = (await group.boundingBox()).height;
      for (const tab of await group.locator('[role=tab]').all()) {
        await tab.click();
        const id = await tab.getAttribute('aria-controls');
        const visible = group.locator('.scene.is-shown');
        assert.equal(await visible.getAttribute('id'),id);
        assert.ok(Math.abs((await group.boundingBox()).height - initialHeight) < 1,'Layout moved for '+id);
        assert.equal(await group.evaluate(el=>el.getAnimations({subtree:true}).length),0,'Reduced motion for '+id);
        assert.ok(await group.locator('[inert] video').evaluateAll(list=>list.every(v=>v.paused)));
        const toggle = visible.locator('.clip-toggle');
        if (await toggle.count()) {
          assert.ok(await visible.locator('video').evaluate(v=>v.paused),'Reduced motion must prevent autoplay');
          await toggle.click();
          await page.waitForFunction(id=>{
            const video = document.getElementById(id).querySelector('video');
            return video.currentTime > 0 && !video.paused && !video.loop;
          },id);
          clips++;
        }
      }
    }
    const standalone = ['experts','browser','agent-browser'];
    for (const id of standalone) {
      const clip = page.locator('#'+id+' video');
      await clip.evaluate(v=>v.scrollIntoView({behavior:'instant',block:'center'}));
      assert.ok(await clip.evaluate(v=>v.paused),id+' ignores reduced motion');
      await page.locator('#'+id+' .clip-toggle').click();
      await page.waitForFunction(id=>{
        const v = document.getElementById(id).querySelector('video');
        return v.currentTime > 0 && !v.paused && !v.loop;
      },id);
      clips++;
    }
    assert.equal(clips,13);
    await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
    await page.emulateMedia({reducedMotion:'no-preference'});
    for (const group of await page.locator('[data-tour]').all()) {
      for (const tab of await group.locator('[role=tab]').all()) {
        const id = await tab.getAttribute('aria-controls');
        await tab.click();
        const clip = group.locator('.scene.is-shown video');
        if (!await clip.count()) continue;
        await clip.evaluate(v=>v.scrollIntoView({behavior:'instant',block:'center'}));
        await page.waitForFunction(id=>{
          const v=document.getElementById(id).querySelector('video');
          return v.currentTime > 0 && !v.paused && v.muted && v.loop;
        },id);
        assert.equal(await page.locator('video').evaluateAll(videos=>videos.filter(v=>!v.paused).length),1);
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        await page.waitForFunction(()=>[...document.querySelectorAll('video')].every(v=>v.paused));
      }
    }
    // These clips are consecutive sections, with no tab click to start playback.
    for (const id of standalone) {
      const clip = page.locator('#'+id+' video');
      await clip.evaluate(v=>v.scrollIntoView({behavior:'instant',block:'center'}));
      await page.waitForFunction(id=>{
        const v = document.getElementById(id).querySelector('video');
        return v.currentTime > 0 && !v.paused && v.muted && v.loop;
      },id);
      assert.equal(await page.locator('video').evaluateAll(list=>list.filter(v=>!v.paused).length),1);
    }
    await page.locator('.links [href="#workbench"]').click();
    await page.waitForFunction(()=>document.querySelector("#workbench").getBoundingClientRect().top < innerHeight * .28);
    await stage.click();
    await page.waitForFunction(()=>document.querySelector('header [hreflang]').hash==='#stage');
    await page.locator('header [hreflang]').click();
    await page.locator('#tab-stage[aria-selected=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'),locale==='en'?'zh-CN':'en');
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(locale, 'passed scroll transitions, chapter navigation, tab transitions, reduced motion, playback and language switching.');
  }
  const offline = await browser.newPage({javaScriptEnabled:false});
  await offline.goto(base);
  assert.equal(await offline.locator('.scene:visible').count(),await offline.locator('.tabs a').count());
  assert.equal(await offline.locator('.clip video[controls]:visible').count(),13);
  await offline.locator('#tab-stage').click();
  assert.ok(offline.url().endsWith('#stage'));
  console.log('Static navigation and playback controls passed without JavaScript.');
} finally {
  await browser?.close();
  await server.close();
}
