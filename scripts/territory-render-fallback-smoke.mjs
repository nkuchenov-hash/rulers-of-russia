import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.TERRITORY_SMOKE_URL ?? 'http://127.0.0.1:4173/rulers-of-russia/territory/';
const url = new URL(base);
url.searchParams.set('details','1');
url.searchParams.set('year', '1988');
url.searchParams.set('month', '7');
const browser = await chromium.launch({headless:true,args:['--disable-webgl']});

try {
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  const response = await page.goto(url.href, {waitUntil:'domcontentloaded'});
  assert.ok(response?.ok());
  const flat = page.locator('canvas[data-territory-flat-map]');
  const loadedMonth = month => page.waitForFunction(
    month => document.querySelector('canvas[data-territory-flat-map]')?.dataset.historyMonth === month,
    month,
    {timeout:20000},
  );

  await loadedMonth('1988-07');
  assert.equal(await page.locator('main aside').getAttribute('data-history-loaded-month'), '1988-07');
  assert.equal(await page.getByLabel('Показать глобус').count(), 0);
  await page.waitForFunction(() => {
    const image = document.querySelector('canvas[data-territory-flat-map]');
    const context = image?.getContext('2d');
    if (!context) return false;
    const {data} = context.getImageData(image.width / 2 - 5, image.height / 2 - 5, 10, 10);
    return data.some((value, index) => index % 4 !== 3 && value > 35);
  });

  await page.locator('select[aria-label="Месяц"]').selectOption('8');
  await loadedMonth('1988-08');
  assert.equal(new URL(page.url()).searchParams.get('month'), '8');
  await page.reload({waitUntil:'domcontentloaded'});
  await loadedMonth('1988-08');
  assert.equal(await page.locator('select[aria-label="Месяц"]').inputValue(), '8');
  assert.ok(await flat.isVisible());
  // Both the normal compact payload and the compatibility URL can fail.
  // A dated archive must still retain the month selected by the user.
  await page.route('**/data/history-core/generated/month-index*.json', route =>
    route.fulfill({status:503,body:'Intentional month-index failure'}));
  const archive = new URL(base);
  archive.searchParams.set('details','1');
  archive.searchParams.set('year', '882');
  archive.searchParams.set('month', '7');
  await page.goto(archive.href,{waitUntil:'domcontentloaded'});
  await loadedMonth('0882-07');
  const source = page.locator('main aside').getByText('Архивная реконструкция за 882–883 гг.', {exact:false});
  assert.equal(await source.count(), 1);

  console.log('WebGL fallback drew the flat map, preserved the selected historical month and restored it after reload.');
} finally {
  await browser.close();
}
