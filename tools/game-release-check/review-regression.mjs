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
}
let fail=false,saved=null;
const els=new Map(), document={getElementById(id){if(!els.has(id))els.set(id,new El());return els.get(id);},createElement(){return new El();}};
class FakeDate extends Date {
  constructor(){super('2026-12-23T15:30:00Z');}
  getFullYear(){return 2026;}
  getMonth(){return 11;}
  getDate(){return 24;}
}
const storage={getItem(){return saved;},setItem(k,v){if(fail)throw Error('quota');saved=v;}};
const ctx=vm.createContext({document,localStorage:storage,Date:FakeDate});
const run=s=>vm.runInContext(s,ctx);
run(src);
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/);
assert.match(els.get('progressText').textContent,/10/);
assert.match(els.get('nextBtn').textContent,/A1/);
run('for(const [code] of SECTIONS[0].items) state.items[code]={v:"pass"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // A9 pass but no physical observation
assert.match(els.get('progressText').textContent,/1/); // only A9 observation remains
assert.ok(els.get('nextBtn').textContent.length>0);
els.get('feel').input({target:{value:'   '}});
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // whitespace is not an observation
els.get('feel').input({target:{value:'Synthetic observation for regression fixture only'}});
assert.match(els.get('verdictBig').textContent,/\u516c\u958b\u53ef/);
assert.ok(els.get('progressText').textContent.length>0);
run('state.items.A9={v:"na"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u672a\u5224\u5b9a/); // legacy NA cannot pass
assert.equal(els.get('sections').children[10].children[0].children.length,2);
run('state.items.A9={v:"pass"};save();render()');
assert.match(els.get('verdictBig').textContent,/\u516c\u958b\u53ef/);
assert.match(run('markdown()'),/2026-12-24/);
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
console.log('17 assertions PASS: progress bar, initial, A9 missing/whitespace/legacy NA, A9 no NA option, explicit observation, JST date, failed storage verdict, warning, Markdown, recovery and persistence');
