/**
 * Negamax + alpha-beta search on the fast MoveGen board.
 *
 * Shared by the Web Worker (importScripts) and the Node test scripts (require).
 * Same evaluation and terminal rules as the original chess.js-based search:
 * material (P100 N320 B330 R500 Q900, optional Pawns Rush), CHECKMATE = 99999,
 * DRAW = 0 for stalemate and insufficient material, no repetition checks.
 */

const Search = (() => {
  const MG = typeof MoveGen !== 'undefined' ? MoveGen : require('./movegen.js');

  const CHECKMATE = 99999;
  const DRAW = 0;
  const STRIDE = MG.STRIDE;
  const VALUE = MG.PIECE_VALUE;
  const F_EP = MG.F_EP;

  // Ordering scores, parallel to board.moves.
  const scores = new Int32Array(MG.MAX_PLY * STRIDE);

  let nodeCount = 0;
  let pawnRush = false;

  function reset(options) {
    nodeCount = 0;
    pawnRush = !!(options && options.pawnRush);
  }

  function nodes() {
    return nodeCount;
  }

  /** MVV-LVA score (10 * victim - attacker), 0 for quiet moves. */
  function captureScore(board, m) {
    if ((m >>> 17) & F_EP) return 10 * VALUE[1] - VALUE[1];
    const victim = board.sq[(m >> 7) & 127];
    if (!victim) return 0;
    return 10 * VALUE[victim & 7] - VALUE[board.sq[m & 127] & 7];
  }

  /** Stable insertion sort of moves[start..end) by scores[], descending. */
  function sortMoves(board, start, end) {
    const mv = board.moves;
    for (let i = start + 1; i < end; i++) {
      const m = mv[i], s = scores[i];
      let j = i - 1;
      while (j >= start && scores[j] < s) {
        mv[j + 1] = mv[j];
        scores[j + 1] = scores[j];
        j--;
      }
      mv[j + 1] = m;
      scores[j + 1] = s;
    }
  }

  function negamax(board, depth, alpha, beta, ply) {
    nodeCount++;
    const start = ply * STRIDE;

    if (depth === 0) {
      // A leaf only needs to know whether any legal move exists (mate/stalemate
      // detection), not the full list.
      if (!board.hasLegalMove(start)) return board.inCheck() ? -CHECKMATE : DRAW;
      if (board.insufficientMaterial()) return DRAW;
      return board.evaluate(pawnRush);
    }

    const end = board.generateLegal(start);
    if (end === start) return board.inCheck() ? -CHECKMATE : DRAW;
    if (board.insufficientMaterial()) return DRAW;

    const mv = board.moves;
    for (let i = start; i < end; i++) scores[i] = captureScore(board, mv[i]);
    sortMoves(board, start, end);

    let best = -Infinity;
    for (let i = start; i < end; i++) {
      const m = mv[i];
      board.make(m);
      const score = -negamax(board, depth - 1, -beta, -alpha, ply + 1);
      board.unmake(m);

      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  }

  /**
   * Root search at a fixed depth. Returns {move (int or null), score}.
   *
   * opts.isAborted(): checked after each root move.
   * opts.yieldFn():   called after each root move; may return a Promise to await
   *                   (the worker uses this to let an 'abort' message arrive).
   *
   * Root moves are ordered mate-first, then MVV-LVA (same as the original). Each
   * root move is searched with window (-inf, -bestScore): this returns exactly
   * the same best move and score as a full-window search, because a move only
   * replaces the best when its score is strictly greater.
   */
  async function findBestMoveAtDepth(board, depth, opts) {
    const isAborted = opts && opts.isAborted;
    const yieldFn = opts && opts.yieldFn;
    const rootOrder = opts && opts.rootOrder;
    const mv = board.moves;
    const start = 0;
    const end = board.generateLegal(start);

    if (rootOrder) {
      // Exact root order supplied (see chessJsRootOrder): earlier = higher score.
      const rank = new Map();
      for (let i = 0; i < rootOrder.length; i++) rank.set(rootOrder[i], rootOrder.length - i);
      for (let i = start; i < end; i++) scores[i] = rank.get(moveKey(mv[i])) || 0;
    } else {
      for (let i = start; i < end; i++) {
        const m = mv[i];
        board.make(m);
        const mate = board.inCheck() && !board.hasLegalMove(STRIDE);
        board.unmake(m);
        scores[i] = mate ? CHECKMATE : captureScore(board, m);
      }
    }
    sortMoves(board, start, end);

    let bestMove = null;
    let bestScore = -Infinity;
    for (let i = start; i < end; i++) {
      const m = mv[i];
      board.make(m);
      const score = -negamax(board, depth - 1, -Infinity, -bestScore, 1);
      board.unmake(m);

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }

      if (yieldFn) {
        const p = yieldFn();
        if (p) await p;
      }
      if (isAborted && isAborted()) break;
    }

    return { move: bestMove, score: bestScore };
  }

  function moveKey(m) {
    const o = MG.moveToObj(m);
    return o.from + o.to + (o.promotion || '');
  }

  /**
   * Root move order of the original (v1) engine, as "e2e4"/"e7e8q" keys:
   * chess.js generation order (a8..h1 scan), stable-sorted mate-first then
   * MVV-LVA. Ties at the root go to the first move in this order, so passing
   * it as opts.rootOrder makes the new search pick the same move as v1.
   * Takes a chess.js 0.10.3 instance; called once per search, not per node.
   */
  function chessJsRootOrder(chess) {
    const VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
    return chess.moves({ verbose: true })
      .map(m => {
        let s = 0;
        if (m.san.charAt(m.san.length - 1) === '#') s = CHECKMATE;
        else if (m.captured) s = 10 * VALUES[m.captured] - VALUES[m.piece];
        return { key: m.from + m.to + (m.promotion || ''), s };
      })
      .sort((a, b) => b.s - a.s)
      .map(x => x.key);
  }

  return { reset, nodes, findBestMoveAtDepth, chessJsRootOrder, CHECKMATE, DRAW };
})();

if (typeof module !== 'undefined') module.exports = Search;
