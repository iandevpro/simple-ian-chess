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
const wrong = new Set();
function element() {
  const el = { dataset: {}, classList: {
    remove: name => { if (name === 'physical-wrong') wrong.delete(el.dataset.square); },
    add: name => { if (name === 'physical-wrong') wrong.add(el.dataset.square); }
  }, addEventListener(k,f){this[k]=f;},
    appendChild(){}, querySelectorAll(){return [];}, querySelector(){return null;} };
  return el;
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
async function testGo() {
  const BK = ctx.Boardkit;
  const html = fs.readFileSync('index.html', 'utf8');
  for (const path of ['vendor/boardkit/boardkit.js', 'vendor/boardkit/chip.css', 'js/boardkit-game.js'])
    assert.ok(html.includes(path + '?v=' + BK.BOARDKIT_VERSION + '"'), 'Refresh cache key for ' + path);
  let report, reply;
  const writes = [];
  BK.createWebBluetoothTransport = () => ({
    connect: async () => ({ name: 'Chessnut GO' }),
    onBoard(cb) { report = cb; }, onResponse(cb) { reply = cb; },
    onClose() {}, close() {}, write(bytes) { writes.push([...bytes]); }
  });
  await actions.connect('go');
  try {
    reply(Uint8Array.of(42, 2, 79, 0));
    const empty = new Uint8Array(36);
    empty.set([1, 34]);
    report(empty);
    await wait(() => view.engineState === 'mismatch');
    assert.equal(view.status.battery, 79);
    assert.equal(BK.chipView(view).manual, true);
    assert.equal(elements.boardSync.hidden, true);
    assert.deepEqual(writes.at(-1), [10, 8, 255, 255, 0, 0, 0, 0, 255, 255]);
    const placement = new Uint8Array(empty);
    placement[32] = 1; // d1, low nibble, black queen
    report(placement);
    await wait(() => wrong.has('d1'));
    assert.deepEqual([...wrong], ['d1']);
    placement[32] = 11; // white queen
    report(placement);
    await wait(() => !wrong.size);
    const mate = '7k/6Q1/5K2/8/8/8/8/8 b - - 0 1';
    elements.fenInput.value = mate;
    elements.loadFenBtn.click();
    const finalBoard = new Uint8Array(empty);
    finalBoard.set(BK.encodeBoardBytes(BK.parse(mate)), 2);
    report(finalBoard);
    await wait(() => view.engineState === 'inSync' && writes.at(-1)[9] === 32);
    await wait(() => writes.at(-1)[3] === 112);
    console.log('Checkmate launched a rocket on c1 and burst around c6');
    elements.newGameBtn.click();
    console.log('Wrong queen on d1 highlighted and cleared after correction');
    console.log('Go manual mode, battery, hidden Set board toolbar action and 32 setup LEDs passed');
  } finally { await actions.disconnect(); }
}
async function test() {
  await testGo();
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
