import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
class El {
  constructor(){this.children=[];this.style={};this.dataset={};}
  set innerHTML(v){this.children=[];}
  querySelector(){return new El();}
  appendChild(c){this.children.push(c);}
  addEventListener(k,f){this[k]=f;}
  setAttribute(){}
  click(){this.clicked=true;}
  remove(){}
}
let fail=false,saved=null;
const els=new Map(), created=[];
const document={body:new El(),getElementById(id){if(!els.has(id))els.set(id,new El());return els.get(id);},createElement(){const e=new El();created.push(e);return e;}};
class FakeDate extends Date {
  constructor(){super('2026-12-23T15:30:00Z');}
  getFullYear(){return 2026;}
  getMonth(){return 11;}
  getDate(){return 24;}
}
const storage={getItem(){return saved;},setItem(k,v){if(fail)throw Error('quota');saved=v;}};
let blobParts=null,revoked=null,failDownload=false;
class FakeBlob{constructor(parts){blobParts=parts;}}
const FakeURL={createObjectURL(){if(failDownload)throw Error('download');return 'blob:fake';},revokeObjectURL(u){revoked=u;}};
const ctx=vm.createContext({document,localStorage:storage,Date:FakeDate,Blob:FakeBlob,URL:FakeURL,setTimeout:f=>f()});
const run=s=>vm.runInContext(s,ctx);
run(src);
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/);
run('for(const [code] of SECTIONS[0].items) state.items[code]={v:"pass"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // A9 pass but no physical observation
els.get('feel').input({target:{value:'   '}});
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // whitespace is not an observation
els.get('feel').input({target:{value:'Synthetic observation for regression fixture only'}});
assert.match(els.get('verdictBig').textContent,/\u516c\u958b\u53ef/);
run('state.items.A9={v:"na"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // legacy NA cannot pass
assert.equal(els.get('sections').children[10].children[0].children.length,2);
run('state.items.A9={v:"pass"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u516c\u958b\u53ef/);
assert.match(run('markdown()'),/2026-12-24/);
const remainingSection=run('markdown()').split('## 残り（未判定）')[1].split('## 実機判定')[0];
assert.match(remainingSection,/- B1 /);
assert.match(remainingSection,/- C6 /);
assert.doesNotMatch(remainingSection,/- A1 /);
// Exercise complete records and legacy states through the exact export path.
const remaining=()=>run('markdown()').split('## 残り（未判定）')[1].split('## 実機判定')[0];
run('for(const sec of SECTIONS) for(const [code] of sec.items) state.items[code]={v:"pass"};save();render()');
assert.match(remaining(),/なし（23項目すべて判定済み）/);
run('state.items.A9={v:"na"};save();render()');
assert.match(remaining(),/- A9 .*対象外不可/);
assert.doesNotMatch(remaining(),/23項目すべて判定済み/);
assert.match(els.get('verdictBig').textContent,/未判定/);
run('state.items.A9={v:"pass"};state.feel="  ";save();render()');
assert.match(remaining(),/- A9 .*感想が未記入/);
assert.match(els.get('verdictBig').textContent,/未判定/);
run('state.items.A9={v:"fail"};save();render()');
assert.doesNotMatch(remaining(),/- A9 /);
assert.match(els.get('verdictBig').textContent,/修正して再点検/);
run('state.items.A9={v:"pass"};state.feel="Synthetic observation for regression fixture only";state.items.B1={v:"unset"};state.items.C6={v:"legacy-invalid"};save();render()');
assert.match(remaining(),/- B1 /);
assert.match(remaining(),/- C6 /);
run('state.items.B1={v:"na"};state.items.C6={v:"fail"};save();render()');
assert.doesNotMatch(remaining(),/- B1 /);
assert.doesNotMatch(remaining(),/- C6 /);
assert.match(remaining(),/なし（23項目すべて判定済み）/);
fail=true;
const a9=els.get('sections').children[10]; // A9 after the two headings
a9.children[0].children[1].onclick();
assert.match(els.get('verdictBig').textContent,/\u4fee\u6b63/);
assert.ok(els.get('storageStatus').textContent);
assert.match(run('markdown()'),/\u4fee\u6b63/);
fail=false;
run('save()');
assert.equal(els.get('storageStatus').textContent,'');
assert.equal(JSON.parse(saved).items.A9.v,'fail');
run('state.game="a/b:c d";save()');
els.get('downloadBtn').onclick();
const anchor=created.at(-1);
assert.equal(anchor.download,'a-b-c-d-2026-12-24.md');
assert.equal(anchor.href,'blob:fake');
assert.equal(anchor.clicked,true);
assert.match(blobParts[0],/\u516c\u958b\u524d\u30c1\u30a7\u30c3\u30af\u8a18\u9332/);
assert.equal(revoked,'blob:fake');
assert.equal(blobParts[0],els.get('out').value);
assert.equal(blobParts[0],run('markdown()'));
assert.equal(JSON.parse(saved).items.A9.v,'fail');
assert.equal(els.get('downloadBtn').disabled,false);
assert.match(els.get('downloadStatus').textContent,/ブラウザで確認/);
run('state.game=""');
assert.equal(run('downloadName()'),'game-release-check-2026-12-24.md');
failDownload=true;
els.get('downloadBtn').onclick();
assert.match(els.get('downloadStatus').textContent,/コピーしてください/);
assert.equal(els.get('out').value,run('markdown()'));
assert.equal(els.get('downloadBtn').disabled,false);
console.log('43 assertions PASS: initial, A9 missing/whitespace/legacy NA, A9 no NA option, explicit observation, JST date, remaining-unjudged list in Markdown, failed storage verdict, warning, Markdown, recovery, persistence and .md download (sanitized filename, blob content, click, revoke)');
