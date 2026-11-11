/**
 * The original chess.js-based search (synchronous copy), kept only as a
 * reference for the equivalence test and the benchmark.
 */

const LegacySearch = (() => {
  const ChessCtor = typeof Chess !== 'undefined' ? Chess : require('../js/chess.min.js').Chess;

  const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
  const CHECKMATE = 99999;
  const DRAW = 0;
  let pawnRushEnabled = false;
  let nodeCount = 0;

  function materialScore(chess) {
    let score = 0;
    const board = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = board[r][f];
        if (!piece) continue;
        const value = PIECE_VALUES[piece.type];
        score += piece.color === 'w' ? value : -value;
        if (pawnRushEnabled && piece.type === 'p') {
          const rank = 8 - r;
          const advanced = piece.color === 'w' ? rank - 2 : 7 - rank;
          const bonus = advanced * 10;
          score += piece.color === 'w' ? bonus : -bonus;
        }
      }
    }
    return chess.turn() === 'w' ? score : -score;
  }

  function moveScore(move) {
    if (move.san && move.san.charAt(move.san.length - 1) === '#') return CHECKMATE;
    if (move.captured) return 10 * PIECE_VALUES[move.captured] - PIECE_VALUES[move.piece];
    return 0;
  }

  function orderMoves(rawMoves) {
    return rawMoves.map(m => ({ m, s: moveScore(m) })).sort((a, b) => b.s - a.s).map(x => x.m);
  }

  function negamax(chess, depth, alpha, beta) {
    nodeCount++;
    const rawMoves = chess.moves({ verbose: true });
    if (rawMoves.length === 0) return chess.in_check() ? -CHECKMATE : DRAW;
    if (chess.insufficient_material()) return DRAW;
    if (depth === 0) return materialScore(chess);
    let best = -Infinity;
    for (const move of orderMoves(rawMoves)) {
      chess.move(move);
      const score = -negamax(chess, depth - 1, -beta, -alpha);
      chess.undo();
      if (score > best) best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }
    return best;
  }

  function search(fen, depth, pawnRush) {
    const chess = new ChessCtor(fen);
    pawnRushEnabled = !!pawnRush;
    nodeCount = 0;
    let bestMove = null;
    let bestScore = -Infinity;
    for (const move of orderMoves(chess.moves({ verbose: true }))) {
      chess.move(move);
      const score = -negamax(chess, depth - 1, -Infinity, Infinity);
      chess.undo();
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
    }
    return { move: bestMove, score: bestScore, nodes: nodeCount };
  }

  /** The original leaf evaluation, for direct comparison with the new incremental one. */
  function evaluateFen(fen, pawnRush) {
    pawnRushEnabled = !!pawnRush;
    return materialScore(new ChessCtor(fen));
  }

  return { search, evaluateFen };
})();

if (typeof module !== 'undefined') module.exports = LegacySearch;
