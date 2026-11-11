/**
 * Chess engine worker.
 *
 * Runs a negamax + alpha-beta search (ported from the reference Python
 * implementation) off the main thread, with iterative deepening so the
 * "abort and move now" button can interrupt a long search and still return the
 * best move found so far.
 *
 * The search itself lives in search.js and runs on the fast typed-array board
 * in movegen.js. chess.js is only used here for the opening-book lookup.
 *
 * Protocol (postMessage):
 *   -> {type:'loadBook', buffer: ArrayBuffer}
 *   -> {type:'unloadBook'}
 *   -> {type:'go', fen, depth, useBook, pawnRush}
 *   -> {type:'abort'}
 *   <- {type:'ready'}
 *   <- {type:'bookLoaded', count}
 *   <- {type:'bookError', message}
 *   <- {type:'info', depth, move, score, nodes, elapsedMs}   (progress per completed depth)
 *   <- {type:'bestmove', move, score, depth, nodes, elapsedMs, aborted, fromBook}
 */

// Reuse this worker's own cache-busting query (e.g. "?v=2", set in app.js) so
// the imported files are fetched fresh whenever the version is bumped.
const VERSION_QUERY = self.location.search;
importScripts('chess.min.js' + VERSION_QUERY);
importScripts('random64.js' + VERSION_QUERY);
importScripts('polyglot.js' + VERSION_QUERY);
importScripts('movegen.js' + VERSION_QUERY);
importScripts('search.js' + VERSION_QUERY);

let book = null;
let aborted = false;

// The search is synchronous inside each root move, so an incoming 'abort'
// message can only be delivered when we give the event loop a real task
// boundary. `await Promise.resolve()` is not enough: it only drains the
// microtask queue, so the message event never runs mid-search. A setTimeout(0)
// does let it in, but browsers clamp nested timers to ~4ms, so we only yield
// once at least YIELD_INTERVAL_MS has passed since the last yield.
const YIELD_INTERVAL_MS = 25;
let lastYield = 0;

function maybeYield() {
  const now = performance.now();
  if (now - lastYield < YIELD_INTERVAL_MS) return null;
  return new Promise(resolve => setTimeout(() => {
    lastYield = performance.now();
    resolve();
  }, 0));
}

async function findBestMove(fen, targetDepth, useBook, pawnRush) {
  aborted = false;
  const start = performance.now();
  lastYield = start;

  const chess = new Chess(fen);
  if (useBook && book) {
    const bookMoves = PolyglotBook.findMoves(book, chess);
    if (bookMoves.length > 0) {
      const chosen = PolyglotBook.weightedChoice(bookMoves);
      postMessage({
        type: 'bestmove',
        move: chosen,
        score: null,
        depth: 0,
        nodes: 0,
        elapsedMs: performance.now() - start,
        aborted: false,
        fromBook: true,
      });
      return;
    }
  }

  const board = new MoveGen.Board();
  board.loadFen(fen);
  Search.reset({ pawnRush });
  const searchOpts = {
    isAborted: () => aborted,
    yieldFn: maybeYield,
    // Same root move order as v1, so equal-score ties pick the same move.
    rootOrder: Search.chessJsRootOrder(chess),
  };

  let lastResult = null;
  let lastDepth = 0;
  for (let d = 1; d <= targetDepth; d++) {
    const result = await Search.findBestMoveAtDepth(board, d, searchOpts);
    // As before, a depth cut short by abort still reports the best root move
    // among those it finished searching.
    if (result.move !== null) {
      lastResult = result;
      lastDepth = d;
      postMessage({
        type: 'info',
        depth: d,
        move: MoveGen.moveToObj(result.move),
        score: result.score,
        nodes: Search.nodes(),
        elapsedMs: performance.now() - start,
      });
    }
    if (aborted) break;
    const p = maybeYield();
    if (p) await p;
    if (aborted) break;
  }

  postMessage({
    type: 'bestmove',
    move: lastResult ? MoveGen.moveToObj(lastResult.move) : null,
    score: lastResult ? lastResult.score : null,
    depth: lastDepth,
    nodes: Search.nodes(),
    elapsedMs: performance.now() - start,
    aborted,
    fromBook: false,
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'loadBook': {
      try {
        book = PolyglotBook.parseBook(msg.buffer);
        postMessage({ type: 'bookLoaded', count: book.count });
      } catch (err) {
        book = null;
        postMessage({ type: 'bookError', message: String(err && err.message || err) });
      }
      break;
    }
    case 'unloadBook': {
      book = null;
      break;
    }
    case 'go': {
      findBestMove(msg.fen, msg.depth, msg.useBook, msg.pawnRush);
      break;
    }
    case 'abort': {
      aborted = true;
      break;
    }
    default:
      break;
  }
};

postMessage({ type: 'ready' });
