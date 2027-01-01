const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const artifact=fs.mkdtempSync(path.join(os.tmpdir(),'release-check-browser-'));
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const report={browser:browser.version(),rows:[]};
  try{
    for(const width of [320,390]){
      const context=await browser.newContext({viewport:{width,height:width===320?568:844},acceptDownloads:true,timezoneId:'Asia/Tokyo',hasTouch:true,isMobile:true});
      try{
        const page=await context.newPage(), errors=[], requests=[];
        page.on('pageerror',e=>errors.push(String(e)));
        page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url())});
        const url=pathToFileURL(path.join(__dirname,'index.html')).href;
        await page.goto(url);
        const legacy={game:'架空/テスト: A',judge:'fixture',feel:'synthetic observation (not real device)',items:{A9:{v:'fail',note:'未実機 fixture'}}};
        await page.evaluate(s=>localStorage.setItem('game-release-check-v1',JSON.stringify(s)),legacy);
        await page.reload();
        const state=()=>page.evaluate(()=>localStorage.getItem('game-release-check-v1'));
        const before=await state();
        assert.deepEqual(JSON.parse(before),legacy);
        assert.equal(await page.locator('#sections .item').count(),23);
        assert.match(await page.locator('#verdictBig').innerText(),/修正して再点検/);
        assert.ok((await page.locator('#downloadBtn').boundingBox()).height>=44);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
        await page.locator('#exportBtn').click();
        const expected=await page.locator('#out').inputValue();
        const dPromise=page.waitForEvent('download');
        await page.locator('#downloadBtn').tap();
        const d=await dPromise;
        const date=await page.evaluate(()=>{const n=new Date();return [n.getFullYear(),String(n.getMonth()+1).padStart(2,'0'),String(n.getDate()).padStart(2,'0')].join('-')});
        assert.equal(d.suggestedFilename(),'架空-テスト--A-'+date+'.md');
        const dest=path.join(artifact,width+'.md');
        await d.saveAs(dest);
        assert.equal(await d.failure(),null);
        assert.equal(fs.readFileSync(dest,'utf8'),expected);
        assert.equal(await state(),before);
        assert.match(await page.locator('#downloadStatus').innerText(),/ブラウザで確認/);
        await page.locator('#downloadBtn').scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(artifact,width+'-download.png')});
        await page.reload();
        assert.equal(await state(),before);
        await page.evaluate(()=>{URL.createObjectURL=()=>{throw new Error('fault control')};});
        await page.locator('#downloadBtn').tap();
        assert.match(await page.locator('#downloadStatus').innerText(),/コピーしてください/);
        assert.equal(await page.locator('#out').inputValue(),expected);
        assert.equal(await state(),before);
        assert.equal(await page.locator('#downloadBtn').isEnabled(),true);
        const allItems=await page.evaluate(()=>Object.fromEntries(SECTIONS.flatMap(sec=>sec.items.map(([code])=>[code,{v:"pass"}]))));
        for(const [a9,feel,expect,verdict] of [
          ["na","synthetic observation",/- A9 .*対象外不可/,/未判定/],
          ["pass","   ",/- A9 .*感想が未記入/,/未判定/],
          ["fail","synthetic observation",/なし（23項目すべて判定済み）/,/修正して再点検/],
          ["pass","synthetic observation",/なし（23項目すべて判定済み）/,/公開可/]
        ]){
          const fixture={game:"synthetic",judge:"fixture",feel,items:{...allItems,A9:{v:a9}}};
          await page.evaluate(s=>localStorage.setItem('game-release-check-v1',JSON.stringify(s)),fixture);
          await page.reload();
          await page.locator('#exportBtn').tap();
          const out=await page.locator('#out').inputValue();
          const remaining=out.split('## 残り（未判定）')[1].split('## 実機判定')[0];
          assert.match(remaining,expect);
          assert.match(await page.locator('#verdictBig').innerText(),verdict);
          assert.deepEqual(JSON.parse(await state()),fixture);
        }
        assert.equal(errors.length,0);
        assert.equal(requests.length,0);
        report.rows.push({width,checks:'legacy preserved,23 items,negative verdict,44px,width,real UTF-8 download filename/content,unchanged storage/reload,failure fallback,legacy NA/blank feel/fail/pass remaining summary,zero external requests/errors',status:'PASS',bytes:fs.statSync(dest).size});
      }finally{await context.close()}
    }
  }finally{await browser.close()}
  fs.writeFileSync(path.join(artifact,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({artifact,...report}));
})().catch(e=>{console.error(e);process.exitCode=1});