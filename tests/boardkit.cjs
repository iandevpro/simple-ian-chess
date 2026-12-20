const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const ctx = vm.createContext({ console, setTimeout, clearTimeout, setInterval, clearInterval, performance });
ctx.window = ctx;
const elements = {};
ctx.document = { getElementById: id => elements[id] ||= {}, documentElement: {}, addEventListener() {} };
for (const file of ['js/chess.min.js','vendor/boardkit/boardkit.js','js/boardkit-game.js'])
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, {filename:file});
let actions, view;
Object.assign(ctx.Boardkit, {
  createBoardChip(config) {
    actions = config.actions;
    return { update(input) { view = input; return ctx.Boardkit.chipView(input); }, close() {} };
  },
  createGearButton() {}, applyTheme() {}, localStore: ctx.Boardkit.memoryStore
});
// Keep protocol timing intact while shortening large simulated setups.
const createSim = ctx.Boardkit.createMoveSim;
ctx.Boardkit.createMoveSim = opts => createSim({ ...opts, moveMs: 60 });
const wait = async fn => {
  for (let i=0; i<400; i++) {
    if (fn()) return;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw Error('Timeout: '+fn+' '+view.engineState+' '+elements.boardNote.textContent);
};
// Use the real app handlers, with a deterministic worker reply and no browser.
function element() {
  return { dataset: {}, classList: {remove(){},add(){}}, addEventListener(k,f){this[k]=f;},
    appendChild(){}, querySelectorAll(){return [];}, querySelector(){return null;} };
}
ctx.document.createElement = element;
ctx.document.getElementById = id => elements[id] ||= element();
ctx.fetch = async () => ({ok:false});
let worker;
const requests = [];
ctx.Worker = class {
  constructor() { worker = this; }
  postMessage(msg) { if (msg.type === 'go') requests.push(msg); }
};
ctx.document.getElementById('promoModal').hidden = true;
ctx.document.getElementById('humanColor').value = 'w';
vm.runInContext(fs.readFileSync('js/app.js','utf8'),ctx,{filename:'js/app.js'});
async function test() {
  const initial = elements.fenInput.value;
  await actions.connect('sim');
  const synced = () => ctx.Boardkit.format(ctx.boardSim.getPlacement()) ===
    elements.fenInput.value.split(' ')[0] && view.engineState === 'inSync';
  try {
    await wait(synced);
    ctx.boardSim.hand('e2','e4');
    await wait(() => requests.length === 1);
    assert.equal(requests[0].fen, elements.fenInput.value);
    assert.match(requests[0].fen,/4P3.* b /);
    worker.onmessage({data:{type:'bestmove',move:{from:'e7',to:'e5'},fromBook:true}});
    await wait(synced);
    assert.match(elements.fenInput.value,/4p3\/4P3.* w /);
    elements.undoBtn.click();
    assert.equal(elements.fenInput.value,initial);
    await wait(synced);
    elements.fenInput.value = '7k/P7/8/8/8/8/8/4K3 w - - 0 1';
    elements.loadFenBtn.click();
    await wait(synced);
    ctx.boardSim.hand('a7','a8','R');
    await wait(() => requests.length === 2);
    assert.match(requests[1].fen,/^R6k.* b /);
    elements.newGameBtn.click();
    worker.onmessage({data:{type:'bestmove',move:{from:'e2',to:'e4'},fromBook:true}});
    assert.equal(elements.fenInput.value,initial);
    await wait(synced);
    assert.equal(elements.fenInput.value,initial);
    console.log('Boardkit hand move, engine reply, undo, FEN, promotion and reset passed');
  } finally { await actions.disconnect(); }
}
test().catch(e=>{ console.error(e); process.exitCode=1; });
