// Run with Node: node tests/test_ui.js. Exercise the actual inline viewer and
// queue handlers in a small DOM stub, without private assets or a browser/GPU.
const vm = require('node:vm');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../static/index.html'), 'utf8');
const block = (a,b) => html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
class Element {
  constructor(){
    const classes = new Set();
    this.classList = {
      add: k => classes.add(k), remove: k => classes.delete(k),
      toggle: (k, v) => v ? classes.add(k) : classes.delete(k),
      contains: k => classes.has(k)
    };
    this.dataset={}; this.style={}; this.children=[]; this.attrs={};
    this._elements={};
  }
  setAttribute(k,v){this.attrs[k]=v}
  getAttribute(k){return this.attrs[k]??null}
  removeAttribute(k){delete this.attrs[k]}
  replaceChildren(...els){this.children=els}
  appendChild(el){this.children.push(el)}
  addEventListener(){}
  querySelector(k){return this._elements[k]??=new Element()}
  set innerHTML(v){this._html=v;this.children=[]}
  get innerHTML(){return this._html}
}
const elements={};
const $=id=>elements[id]??=new Element();
const tabs=['live','qwen','rgb','edge'].map(view=>Object.assign(new Element(),{dataset:{view}}));
const document={
  createElement:()=>new Element(),
  activeElement:null,
  querySelectorAll:q=>q==='[data-view]'?tabs:[]
};
const ctx=vm.createContext({document,$,console,setTimeout,Date});
vm.runInContext(`
const ASSETS={B_left:{qwen:'original-qwen',rgb:'original-rgb',edge:'original-edge'}};
const shot={id:'test',name:'Test',p:[1,2,3],yaw:0,pitch:0,roll:0,hf:1,sx:0,sy:0,curtain:'closed',w:512,h:288,base:null};
const shots=[shot,{...shot,id:'unrendered'}];
let activeID='test',cam=shot,dirty=false,view='live',renderChoice=null,undoStack=[],tool='pan';
const quickHints={pan:'Pan'};
let queue=[
 {id:'job-preview',status:'Completed',shot,preset:'Qwen preview',dimensions:[512,288],finished:1,artifacts:['qwen.png','rgb.png','geometry_edges.png']},
 {id:'job-full',status:'Completed',shot,preset:'Production plate',dimensions:[2048,1152],finished:2,archived:true,artifacts:['qwen.png','rgb.png','geometry_edges.png']},
 {id:'job-other',status:'Completed',shot:{...shot,p:[4,5,6]},preset:'Production plate',dimensions:[2048,1152],finished:3,artifacts:['qwen.png']},
 {id:'job-staged',status:'Staged',shot,preset:'Qwen preview',dimensions:[512,288]}
];
function clone(x){return JSON.parse(JSON.stringify(x))}
function currentShot(){return shots.find(s=>s.id===activeID)}
function gcd(a,b){return b?gcd(b,a%b):a}
function num(s){return s.toFixed(1)}
function updateInputs(){} function resizeFrame(){} function drawPlan(){} function frameAim(){} function hydrate(){} function updateCounts(){}
function toast(){} function openJob(){} function copyError(){}
let saveCount=0;
function storeLocal(){saveCount++}
let writes=Promise.resolve(),saveError=null;
`+block('function matchingJobs(s)', 'function renderShots()')+
block('const presets=', 'let detailID=null;'),ctx);
const evaluate=code=>vm.runInContext(code,ctx);
evaluate("activate('test')");
assert.equal($('cachedImage').getAttribute('src'),'/artifacts/job-full/qwen.png');
assert.equal($('liveCanvas').style.visibility,'hidden');
assert.equal($('renderDims').textContent,'2048 × 1152');
assert.equal($('renderVersion').children.length,2);
assert.equal(tabs.find(x=>x.dataset.view==='qwen').classList.contains('active'),true);
$('renderVersion').onchange({target:{value:'job-preview'}});
assert.equal($('cachedImage').getAttribute('src'),'/artifacts/job-preview/qwen.png');
assert.equal($('renderDims').textContent,'512 × 288');
evaluate("view='rgb';renderChoice=null;refresh()");
assert.equal($('cachedImage').getAttribute('src'),'/artifacts/job-full/rgb.png');
evaluate("activate('unrendered')");
assert.equal($('cachedImage').classList.contains('hidden'),true);
assert.equal($('liveCanvas').style.visibility,'visible');
evaluate("activate('test');dirty=true;refresh()");
assert.equal($('cachedImage').classList.contains('hidden'),true);
assert.equal(tabs.find(x=>x.dataset.view==='live').classList.contains('active'),true);
evaluate("renderQueue()");
let row=$('qtable').children.at(-1);
assert.match(row.innerHTML,/1024 × 576/);
assert.match(row.innerHTML,/2048 × 1152/);
assert.match(row.innerHTML,/4096 × 2304/);
row.querySelector('[aria-label="Output resolution"]').onchange({target:{value:'1024'}});
assert.equal(evaluate("queue.at(-1).dimensions.join('x')"),'1024x576');
assert.equal(evaluate('saveCount'),1);
row=$('qtable').children.at(-1);
row.querySelector('[aria-label="Pipeline"]').onchange({target:{value:'Production plate'}});
assert.equal(evaluate("queue.at(-1).dimensions.join('x')"),'2048x1152');
assert.equal(evaluate('queue.at(-1).output'),'');
assert.match($('qtable').children[0].innerHTML,/Stage 2K/);
assert.doesNotMatch($('qtable').children[0].innerHTML,/aria-label="Output resolution"/);
console.log('Frame Studio UI regression checks passed.');
