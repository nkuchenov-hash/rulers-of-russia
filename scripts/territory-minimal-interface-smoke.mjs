import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import fs from 'node:fs/promises';

const base = new URL(process.env.TERRITORY_SMOKE_URL || 'http://127.0.0.1:4173/rulers-of-russia/territory/');
base.searchParams.delete('details');
base.searchParams.set('year','1556');
base.searchParams.set('month','12');
const out = 'tmp/territory-minimal-screenshots';
await fs.mkdir(out,{recursive:true});
const browser = await chromium.launch({headless:true,args:['--use-gl=swiftshader','--enable-webgl','--ignore-gpu-blocklist']});
const assertMonth = (page,month) => page.waitForFunction(expected => {
  const aside=document.querySelector('main aside');
  return aside?.dataset.historyLoadedMonth===expected && aside.getAttribute('aria-busy')==='false';
},month,{timeout:45000});
const metrics = page => page.evaluate(() => {
  const main=document.querySelector('main[data-territory-view="minimal"]');
  const canvas=main?.querySelector('canvas[data-territory-globe],canvas[data-territory-flat-map]');
  const timeline=main?.querySelector('section[class*="timeline"]');
  const visible = el => !!el && el.getClientRects().length>0 && getComputedStyle(el).visibility!=='hidden';
  const visibleControls=[...main.querySelectorAll('button,select,header,aside,[data-territory-labels],.territory-flat-watermark,.territory-flat-provenance-details')].filter(visible);
  return {viewport:{w:innerWidth,h:innerHeight},documentWidth:document.documentElement.scrollWidth,
    main:main.getBoundingClientRect().toJSON(),canvas:canvas?.getBoundingClientRect().toJSON(),
    timeline:timeline?.getBoundingClientRect().toJSON(),controls:visibleControls.map(x=>x.getAttribute('aria-label')||x.tagName)};
});
try {
  for (const viewport of [{width:360,height:640},{width:390,height:844},{width:844,height:390}]) {
    const page=await browser.newPage({viewport,deviceScaleFactor:1,hasTouch:true,isMobile:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(String(e)));
    try {
      assert.ok((await page.goto(base.href,{waitUntil:'domcontentloaded'}))?.ok());
      await assertMonth(page,'1556-12');
      await page.waitForFunction(()=>Number(document.querySelector('canvas[data-territory-globe]')?.dataset.territoryRenderCount||0)>1,null,{timeout:20000});
      const year=page.locator('[data-territory-year-input]');
      assert.equal(await year.inputValue(),'1556');
      assert.ok(await year.isVisible());
      const m=await metrics(page);
      assert.equal(m.controls.length,0,JSON.stringify(m));
      assert.ok(m.documentWidth<=viewport.width+1,JSON.stringify(m));
      assert.ok(m.canvas && m.canvas.width>=viewport.width-1 && m.canvas.height>=m.main.height-1,JSON.stringify(m));
      assert.ok(m.timeline.height<=100 && m.timeline.bottom>=m.main.bottom-1,JSON.stringify(m));
      await page.screenshot({path:out+'/'+viewport.width+'x'+viewport.height+'.png'});
      await year.fill('1867');
      await year.press('Enter');
      await assertMonth(page,'1867-12');
      assert.equal(new URL(page.url()).searchParams.get('year'),'1867');
      assert.equal(await year.inputValue(),'1867');
      await page.reload({waitUntil:'domcontentloaded'});
      await assertMonth(page,'1867-12');
      assert.equal(await year.inputValue(),'1867');
      assert.deepEqual(errors,[]);
      console.log('Minimal mobile layout, year entry and reload passed:',JSON.stringify(m));
    } finally {await page.close();}
  }
  const desktop=await browser.newPage({viewport:{width:1440,height:900}});
  try {
    assert.ok((await desktop.goto(base.href,{waitUntil:'domcontentloaded'}))?.ok());
    await assertMonth(desktop,'1556-12');
    const m=await metrics(desktop);
    assert.ok(m.canvas.width>=1439&&m.canvas.height>=m.main.height-1,JSON.stringify(m));
    assert.ok(m.timeline.height<=120,JSON.stringify(m));
    assert.ok(await desktop.getByRole('button',{name:'Показать плоскую карту'}).isVisible());
    assert.equal(await desktop.locator('[data-territory-year-input]').isVisible(),false);
    await desktop.screenshot({path:out+'/1440x900.png'});
    console.log('Desktop full-bleed map passed:',JSON.stringify(m));
  } finally {await desktop.close();}
} finally {await browser.close();}
const fallback=await chromium.launch({headless:true,args:['--disable-webgl']});
try {
  const page=await fallback.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  assert.ok((await page.goto(base.href,{waitUntil:'domcontentloaded'}))?.ok());
  await page.waitForFunction(()=>document.querySelector('canvas[data-territory-flat-map]')?.dataset.historyMonth==='1556-12',null,{timeout:45000});
  const m=await metrics(page);
  assert.equal(m.controls.length,0,JSON.stringify(m));
  assert.ok(m.canvas.height>=m.main.height-1,JSON.stringify(m));
  await page.screenshot({path:out+'/390x844-flat-fallback.png'});
  const year=page.locator('[data-territory-year-input]');
  await year.fill('1988');await year.press('Enter');
  await page.waitForFunction(()=>document.querySelector('canvas[data-territory-flat-map]')?.dataset.historyMonth==='1988-12',null,{timeout:45000});
  console.log('Minimal mobile flat fallback passed.');
} finally {await fallback.close();}
