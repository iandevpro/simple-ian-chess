/**
 * Tests and benchmark for the fast move generator / search.
 * Runs in Node (tests/run.js) or in a browser (tests/index.html).
 *
 * Every function takes a `log(line)` callback and returns true on success.
 */

const TestSuite = (() => {
  const isNode = typeof module !== 'undefined' && typeof require !== 'undefined' && typeof window === 'undefined';
  const ChessCtor = isNode ? require('../js/chess.min.js').Chess : Chess;
  const MG = isNode ? require('../js/movegen.js') : MoveGen;
  const S = isNode ? require('../js/search.js') : Search;
  const Legacy = isNode ? require('./legacy-search.js') : LegacySearch;
  const Polyglot = isNode ? loadPolyglotForNode() : PolyglotBook;

  // random64.js declares a plain global (no module.exports); evaluate it as a
  // script and publish the table on globalThis, where polyglot.js looks it up.
  function loadPolyglotForNode() {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const src = fs.readFileSync(path.join(__dirname, '../js/random64.js'), 'utf8');
    vm.runInThisContext(src + '\n;globalThis.POLYGLOT_RANDOM64 = POLYGLOT_RANDOM64;');
    return require('../js/polyglot.js');
  }

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const tick = () => new Promise(r => setTimeout(r, 0)); // lets the browser repaint the log

  // Reference counts from https://www.chessprogramming.org/Perft_Results
  const PERFT_POSITIONS = [
    { name: 'start', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      counts: [20, 400, 8902, 197281, 4865609] },
    { name: 'kiwipete', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
      counts: [48, 2039, 97862, 4085603] },
    { name: 'pos3', fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
      counts: [14, 191, 2812, 43238, 674624] },
    { name: 'pos4', fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
      counts: [6, 264, 9467, 422333] },
    { name: 'pos5', fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8',
      counts: [44, 1486, 62379, 2103487] },
    { name: 'pos6', fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10',
      counts: [46, 2079, 89890, 3894594] },
  ];

  // Positions for the old-vs-new search comparison. `deep: true` also runs depth 4.
  const SEARCH_POSITIONS = [
    { name: 'start', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', deep: true },
    { name: 'italian', fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', deep: true },
    { name: 'kiwipete', fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1' },
    { name: 'hanging queen', fen: 'rnb1kbnr/pppp1ppp/8/4p1q1/4P3/3P4/PPP2PPP/RNBQKBNR w KQkq - 1 3', deep: true },
    { name: 'scholar mate-in-1', fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', deep: true },
    { name: 'back-rank mate-in-1', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', deep: true },
    { name: 'mate-in-2', fen: 'r2qkb1r/pp2nppp/3p4/2pNN1B1/2BnP3/3P4/PPP2PPP/R2bK2R w KQkq - 1 10' },
    { name: 'stalemate trap', fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1', deep: true },
    { name: 'promotion race', fen: '8/P6k/8/8/8/8/6Kp/8 w - - 0 1', deep: true },
    { name: 'underpromotion', fen: '8/5P1k/8/8/8/8/8/K7 w - - 0 1', deep: true },
    { name: 'en passant', fen: 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', deep: true },
    { name: 'KB vs K', fen: '8/8/4k3/8/8/2B5/4K3/8 w - - 0 1', deep: true },
    { name: 'KBB same color', fen: '8/8/4k3/8/3b4/2B5/4K3/8 w - - 0 1', deep: true },
    { name: 'castling both sides', fen: 'r3k2r/pppqbppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQBPPP/R3K2R w KQkq - 6 8' },
    { name: 'endgame pawns', fen: '8/pp3k2/2p5/3p1p2/3P1P2/2P5/PP3K2/8 w - - 0 30', deep: true },
  ];

  const moveKeyOf = (m) => {
    if (m === null) return 'none';
    const o = MG.moveToObj(m);
    return o.from + o.to + (o.promotion || '');
  };
  const legacyKey = (m) => (m ? m.from + m.to + (m.promotion || '') : 'none');

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomPositions(count, seed) {
    const rand = mulberry32(seed);
    const fens = [];
    while (fens.length < count) {
      const chess = new ChessCtor();
      const plies = 4 + Math.floor(rand() * 60);
      for (let i = 0; i < plies; i++) {
        const moves = chess.moves();
        if (moves.length === 0) break;
        chess.move(moves[Math.floor(rand() * moves.length)]);
      }
      if (!chess.game_over()) fens.push(chess.fen());
    }
    return fens;
  }

  async function runPerft(log, opts) {
    const maxNodes = (opts && opts.maxNodes) || 5000000;
    let ok = true;
    const board = new MG.Board();
    log('== Perft: reference positions ==');
    for (const pos of PERFT_POSITIONS) {
      board.loadFen(pos.fen);
      for (let d = 1; d <= pos.counts.length; d++) {
        const expected = pos.counts[d - 1];
        if (expected > maxNodes) break;
        const t0 = now();
        const got = board.perft(d);
        const ms = now() - t0;
        const pass = got === expected;
        if (!pass) ok = false;
        log(`${pass ? 'PASS' : 'FAIL'} ${pos.name} d${d}: ${got}${pass ? '' : ' (expected ' + expected + ')'}  ${ms.toFixed(0)}ms`);
        await tick();
      }
    }

    log('== Perft: random positions vs chess.js (d1-3) ==');
    const fens = randomPositions(20, 12345);
    let passed = 0;
    for (const fen of fens) {
      board.loadFen(fen);
      const ref = new ChessCtor(fen);
      for (let d = 1; d <= 3; d++) {
        const got = board.perft(d);
        const expected = ref.perft(d);
        if (got !== expected) {
          ok = false;
          log(`FAIL ${fen} d${d}: ${got} (chess.js ${expected})`);
          break;
        }
        if (d === 3) passed++;
      }
      await tick();
    }
    log(`${passed}/${fens.length} random positions match chess.js`);
    return ok;
  }

  async function runEquivalence(log) {
    let ok = true;
    log('== Search equivalence: old (chess.js) vs new, same move and score ==');
    for (const pos of SEARCH_POSITIONS) {
      const maxDepth = pos.deep ? 4 : 3;
      for (const pawnRush of [false, true]) {
        for (let d = 1; d <= maxDepth; d++) {
          const old = Legacy.search(pos.fen, d, pawnRush);
          const board = new MG.Board();
          board.loadFen(pos.fen);
          S.reset({ pawnRush });
          const res = await S.findBestMoveAtDepth(board, d, { rootOrder: S.chessJsRootOrder(new ChessCtor(pos.fen)) });
          const newKey = moveKeyOf(res.move), oldKey = legacyKey(old.move);
          const pass = res.score === old.score && newKey === oldKey;
          if (!pass) {
            ok = false;
            log(`FAIL ${pos.name} d${d} rush=${pawnRush}: new ${newKey} ${res.score}, old ${oldKey} ${old.score}`);
          }
        }
      }
      log(`${ok ? 'ok  ' : '... '} ${pos.name} (d1-${maxDepth}, rush off/on)`);
      await tick();
    }
    log(ok ? 'All root scores match.' : 'MISMATCHES FOUND');
    return ok;
  }

  async function runBench(log) {
    log('== Benchmark ==');
    const fmt = (n) => Math.round(n).toLocaleString('en-US');

    // Pure move generation: perft on the start position.
    {
      const fen = PERFT_POSITIONS[0].fen;
      const ref = new ChessCtor(fen);
      let t0 = now();
      const n1 = ref.perft(4);
      const oldMs = now() - t0;
      const board = new MG.Board();
      board.loadFen(fen);
      t0 = now();
      const n2 = board.perft(4);
      const newMs = now() - t0;
      log(`perft(4) start: chess.js ${oldMs.toFixed(0)}ms, movegen ${newMs.toFixed(0)}ms ` +
          `(${n1 === n2 ? 'same count' : 'COUNT MISMATCH'}) -> ${(oldMs / newMs).toFixed(1)}x`);
      await tick();
    }

    const benchPositions = [SEARCH_POSITIONS[0], SEARCH_POSITIONS[1], SEARCH_POSITIONS[2], SEARCH_POSITIONS[13]];
    for (const pos of benchPositions) {
      const t0 = now();
      const old = Legacy.search(pos.fen, 4, false);
      const oldMs = now() - t0;
      log(`${pos.name}: old d4 ${oldMs.toFixed(0)}ms, ${fmt(old.nodes)} nodes, ${fmt(old.nodes / oldMs * 1000)} nps`);
      await tick();
      for (const d of [4, 5, 6]) {
        const board = new MG.Board();
        board.loadFen(pos.fen);
        S.reset({ pawnRush: false });
        const t1 = now();
        const res = await S.findBestMoveAtDepth(board, d);
        const ms = now() - t1;
        const extra = d === 4 ? `, ${(oldMs / ms).toFixed(1)}x faster than old` +
          (res.score === old.score ? '' : ' (SCORE MISMATCH)') : '';
        log(`${pos.name}: new d${d} ${ms.toFixed(0)}ms, ${fmt(S.nodes())} nodes, ${fmt(S.nodes() / ms * 1000)} nps${extra}`);
        await tick();
      }
    }
    return true;
  }


  // ---------------------------------------------------------------------------
  // Extra correctness tests
  // ---------------------------------------------------------------------------

  /** Positions sampled along random games (every `every` plies, up to 300 plies). */
  function sampledGamePositions(count, seed, every) {
    const rand = mulberry32(seed);
    const fens = [];
    while (fens.length < count) {
      const chess = new ChessCtor();
      for (let ply = 0; ply < 300 && fens.length < count; ply++) {
        if (ply % every === 0) fens.push(chess.fen());
        const moves = chess.moves();
        if (moves.length === 0) break;
        chess.move(moves[Math.floor(rand() * moves.length)]);
      }
    }
    return fens;
  }

  /** Sparse random endgames (kings + 0-3 pieces) to exercise insufficient material. */
  function sparsePositions(count, seed) {
    const rand = mulberry32(seed);
    const pool = 'NBBNbbnPpRrQq';
    const fens = [];
    while (fens.length < count) {
      const grid = new Array(64).fill('');
      const place = (ch, noBackRank) => {
        for (;;) {
          const i = Math.floor(rand() * 64), r = i >> 3;
          if (grid[i] || (noBackRank && (r === 0 || r === 7))) continue;
          grid[i] = ch;
          return i;
        }
      };
      const wk = place('K'), bk = place('k');
      if (Math.abs((wk >> 3) - (bk >> 3)) <= 1 && Math.abs((wk & 7) - (bk & 7)) <= 1) continue;
      const extra = Math.floor(rand() * 4);
      for (let i = 0; i < extra; i++) {
        const ch = pool[Math.floor(rand() * pool.length)];
        place(ch, ch === 'P' || ch === 'p');
      }
      let placement = '';
      for (let r = 7; r >= 0; r--) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const ch = grid[r * 8 + f];
          if (!ch) { empty++; continue; }
          if (empty) { placement += empty; empty = 0; }
          placement += ch;
        }
        if (empty) placement += empty;
        if (r) placement += '/';
      }
      const side = rand() < 0.5 ? 'w' : 'b';
      const other = side === 'w' ? 'b' : 'w';
      // The side NOT to move must not be in check.
      if (new ChessCtor(placement + ' ' + other + ' - - 0 1').in_check()) continue;
      fens.push(placement + ' ' + side + ' - - 0 1');
    }
    return fens;
  }

  /** Recomputes all incrementally-maintained board state from the raw squares. */
  function checkIncremental(board) {
    let material = 0, rush = 0, lightBishops = 0;
    const counts = new Array(16).fill(0);
    const kings = [-1, -1];
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) continue;
      const p = board.sq[s];
      if (!p) continue;
      const t = p & 7, black = (p & 8) !== 0, r = s >> 4;
      counts[p]++;
      material += black ? -MG.PIECE_VALUE[t] : MG.PIECE_VALUE[t];
      if (t === 1) rush += black ? -(6 - r) * 10 : (r - 1) * 10;
      if (t === 3) lightBishops += ((s >> 4) + (s & 7)) & 1;
      if (t === 6) kings[black ? 1 : 0] = s;
    }
    if (material !== board.material) return 'material ' + board.material + ' != ' + material;
    if (rush !== board.rush) return 'rush ' + board.rush + ' != ' + rush;
    if (lightBishops !== board.lightBishops) return 'lightBishops ' + board.lightBishops + ' != ' + lightBishops;
    for (let p = 0; p < 16; p++) {
      if (counts[p] !== board.counts[p]) return 'counts[' + p + '] ' + board.counts[p] + ' != ' + counts[p];
    }
    if (kings[0] !== board.kingSq[0] || kings[1] !== board.kingSq[1]) {
      return 'kingSq ' + board.kingSq[0] + ',' + board.kingSq[1] + ' != ' + kings;
    }
    return null;
  }

  function snapshot(board) {
    return { sq: Array.from(board.sq).join(','), side: board.side, castle: board.castle, ep: board.ep, hply: board.hply };
  }

  function sameSnapshot(a, b) {
    return a.sq === b.sq && a.side === b.side && a.castle === b.castle && a.ep === b.ep && a.hply === b.hply;
  }

  function uci(m) {
    const o = MG.moveToObj(m);
    return o.from + o.to + (o.promotion || '');
  }

  /** Test 1: incremental state is right at every node, unmake restores exactly. */
  async function runIncremental(log) {
    log('== 1. Incremental state + make/unmake round trip ==');
    const positions = PERFT_POSITIONS.map(p => ({ name: p.name, fen: p.fen }))
      .concat(sampledGamePositions(30, 777, 9).map((fen, i) => ({ name: 'random' + i, fen })));
    const DEPTH = 3;
    let ok = true, nodes = 0;
    const board = new MG.Board();

    function walk(depth, ply) {
      nodes++;
      const err = checkIncremental(board);
      if (err) return err;
      if (depth === 0) return null;
      const start = ply * MG.STRIDE;
      const end = board.generateLegal(start);
      for (let i = start; i < end; i++) {
        const m = board.moves[i];
        const before = snapshot(board);
        board.make(m);
        const e = walk(depth - 1, ply + 1);
        if (e) return uci(m) + ' -> ' + e;
        board.unmake(m);
        if (!sameSnapshot(before, snapshot(board))) return 'unmake of ' + uci(m) + ' did not restore the board';
      }
      return null;
    }

    for (const pos of positions) {
      board.loadFen(pos.fen);
      const err = walk(DEPTH, 0);
      if (err) { ok = false; log('FAIL ' + pos.name + ' (' + pos.fen + '): ' + err); }
      await tick();
    }
    log((ok ? 'PASS' : 'FAIL') + ' ' + positions.length + ' positions to depth ' + DEPTH + ', ' +
        nodes.toLocaleString('en-US') + ' nodes checked');
    return ok;
  }

  /** Test 2: legal move set, check, insufficient material, eval vs chess.js / original eval. */
  async function runRandomCompare(log) {
    log('== 2. Random positions vs chess.js (moves, check, insufficient material, eval) ==');
    // Random play rarely reaches these, so they are listed explicitly.
    const EDGE_CASES = [
      'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', // checkmated (fool's mate)
      '6k1/5ppp/8/8/8/8/5PPP/3r2K1 w - - 0 1',                         // checkmated (back rank)
      '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',                                // stalemate
      '8/8/8/8/8/5k2/5p2/5K2 w - - 0 1',                               // stalemate (pawn)
      '4k3/8/8/8/8/3n4/4r3/4K3 w - - 0 1',                             // double check
      'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3', // en passant available
      'rnbqkbnr/pppp1ppp/8/8/3Pp3/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 2',  // en passant for black
      '8/8/8/KPp4r/8/8/8/7k w - c6 0 1',                               // en passant illegal (rank pin)
      '8/8/8/8/k1pP3Q/8/8/7K b - d3 0 1',                              // en passant illegal (rank pin, black)
      '8/8/3k4/8/2pP4/8/8/3RK3 b - d3 0 1',                            // en passant pawn is pinned? (file)
      'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',                          // all castles
      'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1',
      'r3k2r/8/8/8/8/5q2/8/R3K2R w KQkq - 0 1',                        // O-O through attacked f1
      'r3k2r/8/8/8/8/3q4/8/R3K2R w KQkq - 0 1',                        // O-O-O through attacked d1
      'r3k2r/8/8/8/8/1q6/8/R3K2R w KQkq - 0 1',                        // b1 attacked: O-O-O still legal
      'r3k2r/8/8/8/4r3/8/8/R3K2R w KQkq - 0 1',                        // in check: no castling
      'rn2k2r/8/8/8/8/8/8/R3K2R b KQk - 0 1',                          // queenside path blocked
      'r3k3/1P6/8/8/8/8/8/4K3 w q - 0 1',                              // promotion + capture-promotion
      '4k3/8/8/8/8/8/1p6/R3K3 b Q - 0 1',                              // black promotions incl. capture
      '8/8/4k3/8/8/2B5/4K3/8 w - - 0 1',                               // KB v K
      '8/8/4k3/8/3b4/2B5/4K3/8 w - - 0 1',                             // KB v KB same color
      '8/8/4k3/8/4b3/2B5/4K3/8 w - - 0 1',                             // KB v KB opposite color
      '8/8/4k3/8/8/2N5/4K3/8 w - - 0 1',                               // KN v K
      '8/8/4k3/8/8/2NN4/4K3/8 w - - 0 1',                              // KNN v K (not insufficient in chess.js)
    ];
    const fens = EDGE_CASES.concat(sampledGamePositions(1000, 4242, 7), sparsePositions(300, 999));
    const board = new MG.Board();
    let ok = true, failures = 0, insufficientSeen = 0, checksSeen = 0, noMoves = 0, promoSeen = 0, epSeen = 0;
    for (const fen of fens) {
      const chess = new ChessCtor(fen);
      board.loadFen(fen);
      const problems = [];

      const end = board.generateLegal(0);
      const ours = [];
      for (let i = 0; i < end; i++) ours.push(uci(board.moves[i]));
      const verbose = chess.moves({ verbose: true });
      const theirs = verbose.map(m => m.from + m.to + (m.promotion || ''));
      if (verbose.some(m => m.promotion)) promoSeen++;
      if (verbose.some(m => m.flags.includes('e'))) epSeen++;
      ours.sort(); theirs.sort();
      if (ours.join(' ') !== theirs.join(' ')) {
        const extra = ours.filter(x => !theirs.includes(x)), missing = theirs.filter(x => !ours.includes(x));
        problems.push('moves differ: extra [' + extra + '] missing [' + missing + ']');
      }
      if (theirs.length === 0) noMoves++;

      const check = chess.in_check();
      if (check) checksSeen++;
      if (board.inCheck() !== check) problems.push('inCheck ' + board.inCheck() + ' vs ' + check);
      if (board.hasLegalMove(MG.STRIDE) !== (theirs.length > 0)) problems.push('hasLegalMove disagrees');

      const insuff = chess.insufficient_material();
      if (insuff) insufficientSeen++;
      if (board.insufficientMaterial() !== insuff) {
        problems.push('insufficientMaterial ' + board.insufficientMaterial() + ' vs ' + insuff);
      }

      for (const rush of [false, true]) {
        const a = board.evaluate(rush), b = Legacy.evaluateFen(fen, rush);
        if (a !== b) problems.push('evaluate(rush=' + rush + ') ' + a + ' vs ' + b);
      }

      if (problems.length) {
        ok = false;
        if (++failures <= 10) log('FAIL ' + fen + ': ' + problems.join('; '));
      }
    }
    await tick();
    log((ok ? 'PASS' : 'FAIL') + ' ' + fens.length + ' positions (' + checksSeen + ' in check, ' + noMoves +
        ' with no legal move, ' + insufficientSeen + ' insufficient material, ' + promoSeen +
        ' with promotions, ' + epSeen + ' with en passant)' + (failures ? ', ' + failures + ' failing' : ''));
    return ok;
  }

  /** Test 3: self-play; every engine move must be accepted by chess.js exactly as sent. */
  async function runSelfPlay(log) {
    log('== 3. Self-play through chess.js (depth 2, random openings) ==');
    const rand = mulberry32(2024);
    const GAMES = 12;
    let ok = true, totalMoves = 0;
    const kinds = { castle: 0, ep: 0, promotion: 0, capture: 0 };
    for (let g = 0; g < GAMES && ok; g++) {
      const chess = new ChessCtor();
      const randomPlies = 2 + Math.floor(rand() * 8);
      const pawnRush = g % 2 === 1;
      let ply = 0;
      while (!chess.game_over() && ply < 300) {
        let obj;
        let byEngine = false;
        if (ply < randomPlies) {
          const moves = chess.moves({ verbose: true });
          const m = moves[Math.floor(rand() * moves.length)];
          obj = m.promotion ? { from: m.from, to: m.to, promotion: m.promotion } : { from: m.from, to: m.to };
        } else {
          const board = new MG.Board();
          board.loadFen(chess.fen()); // same as the worker: fresh board from the FEN each move
          S.reset({ pawnRush });
          const res = await S.findBestMoveAtDepth(board, 2);
          if (res.move === null) { ok = false; log('FAIL game ' + g + ': engine returned no move in ' + chess.fen()); break; }
          obj = MG.moveToObj(res.move);
          byEngine = true;
          totalMoves++;
        }
        const fenBefore = chess.fen();
        const played = chess.move(obj);
        if (!played) { ok = false; log('FAIL game ' + g + ': chess.js rejected ' + JSON.stringify(obj) + ' in ' + fenBefore); break; }
        if ((played.promotion || undefined) !== obj.promotion) {
          ok = false; log('FAIL game ' + g + ': promotion mismatch ' + JSON.stringify(obj) + ' -> ' + played.san); break;
        }
        if (byEngine) {
          if (played.flags.includes('k') || played.flags.includes('q')) kinds.castle++;
          if (played.flags.includes('e')) kinds.ep++;
          if (played.flags.includes('p')) kinds.promotion++;
          if (played.captured) kinds.capture++;
        }
        ply++;
      }
      await tick();
    }
    log((ok ? 'PASS' : 'FAIL') + ' ' + GAMES + ' games, ' + totalMoves + ' engine moves accepted (engine played: castles ' +
        kinds.castle + ', en passant ' + kinds.ep + ', promotions ' + kinds.promotion + ', captures ' + kinds.capture + ')');
    return ok;
  }

  /** Test 4: old vs new root score on random positions, depths 1-3. */
  async function runRandomEquivalence(log) {
    log('== 4. Search equivalence on random positions (d1-3): same move and score ==');
    const fens = sampledGamePositions(40, 31337, 11).concat(sparsePositions(10, 4711));
    let ok = true, compared = 0;
    for (let i = 0; i < fens.length; i++) {
      const fen = fens[i];
      if (new ChessCtor(fen).moves().length === 0) continue;
      const pawnRush = i % 2 === 1;
      for (let d = 1; d <= 3; d++) {
        const old = Legacy.search(fen, d, pawnRush);
        const board = new MG.Board();
        board.loadFen(fen);
        S.reset({ pawnRush });
        const res = await S.findBestMoveAtDepth(board, d, { rootOrder: S.chessJsRootOrder(new ChessCtor(fen)) });
        compared++;
        const newKey = moveKeyOf(res.move), oldKey = legacyKey(old.move);
        if (res.score !== old.score || newKey !== oldKey) {
          ok = false;
          log('FAIL ' + fen + ' d' + d + ' rush=' + pawnRush + ': new ' + newKey + ' ' + res.score +
              ', old ' + oldKey + ' ' + old.score);
        }
      }
      await tick();
    }
    log((ok ? 'PASS' : 'FAIL') + ' ' + compared + ' searches compared');
    return ok;
  }

  /** Test 5: official Polyglot Zobrist test vectors. */
  async function runPolyglot(log) {
    log('== 5. Polyglot hash test vectors ==');
    const VECTORS = [
      [[], '463b96181691fc9c'],
      [['e2e4'], '823c9b50fd114196'],
      [['e2e4', 'd7d5'], '0756b94461c50fb0'],
      [['e2e4', 'd7d5', 'e4e5'], '662fafb965db29d4'],
      [['e2e4', 'd7d5', 'e4e5', 'f7f5'], '22a48b5a8e47ff78'],
      [['e2e4', 'd7d5', 'e4e5', 'f7f5', 'e1e2'], '652a607ca3f242c1'],
      [['e2e4', 'd7d5', 'e4e5', 'f7f5', 'e1e2', 'e8f7'], '00fdd303c946bdd9'],
      [['a2a4', 'b7b5', 'h2h4', 'b5b4', 'c2c4'], '3c8123ea7b067637'],
      [['a2a4', 'b7b5', 'h2h4', 'b5b4', 'c2c4', 'b4c3', 'a1a3'], '5c3f9b829b279560'],
    ];
    let ok = true;
    for (const [moves, expected] of VECTORS) {
      const chess = new ChessCtor();
      for (const m of moves) chess.move({ from: m.slice(0, 2), to: m.slice(2, 4) });
      const got = Polyglot.zobristHash(chess).toString(16).padStart(16, '0');
      const pass = got === expected;
      if (!pass) ok = false;
      log((pass ? 'PASS' : 'FAIL') + ' ' + (moves.join(' ') || 'start') + ': ' + got + (pass ? '' : ' (expected ' + expected + ')'));
    }
    return ok;
  }

  async function runExtra(log) {
    let ok = true;
    for (const t of [runIncremental, runRandomCompare, runSelfPlay, runRandomEquivalence, runPolyglot]) {
      const t0 = now();
      const pass = await t(log);
      log('   (' + ((now() - t0) / 1000).toFixed(1) + 's)');
      ok = pass && ok;
    }
    return ok;
  }

  return { runPerft, runEquivalence, runBench, runExtra,
           runIncremental, runRandomCompare, runSelfPlay, runRandomEquivalence, runPolyglot };
})();

if (typeof module !== 'undefined') module.exports = TestSuite;
