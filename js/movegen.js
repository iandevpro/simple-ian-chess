/**
 * Fast move generator for the engine's search path.
 *
 * chess.js stays in charge of the UI, SAN, PGN and the opening book; this file
 * exists only so the search does not pay for chess.js's per-move SAN building
 * and object allocation at every node.
 *
 * Design:
 *  - 0x88 board in an Int8Array(128): square = rank*16 + file, a1 = 0, h8 = 119.
 *    `sq & 0x88` is non-zero for any off-board square (including negatives).
 *  - Pieces: 1..6 = white P N B R Q K, 9..14 = black (bit 8 = black), 0 = empty.
 *  - Moves are ints: from | to<<7 | promo<<14 | flags<<17. Moves for search ply
 *    N live in board.moves[N*STRIDE ...], so generation allocates nothing.
 *  - Legality: pseudo-legal generation, then make / "is my king attacked" / unmake.
 *  - Material, the Pawns Rush bonus, and the piece counts used for
 *    insufficient-material detection are kept incrementally in make/unmake.
 */

const MoveGen = (() => {
  const PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const BLACK = 8; // color bit on a piece code

  const F_CAPTURE = 1, F_EP = 2, F_DOUBLE = 4, F_CASTLE = 8;

  const MAX_PLY = 128;  // UI allows depth up to 100
  const STRIDE = 256;   // move slots per ply (max legal moves in chess is 218)
  const UNDO_SIZE = 1024;

  // Same values as the reference engine (king = 0 so MVV-LVA matches chess.js ordering).
  const PIECE_VALUE = [0, 100, 320, 330, 500, 900, 0, 0];
  const PAWN_RUSH_BONUS_PER_RANK = 10;

  const KNIGHT_OFF = [33, 31, 18, 14, -14, -18, -31, -33];
  const KING_OFF = [1, -1, 16, -16, 17, 15, -15, -17];
  const DIAG_OFF = [17, 15, -15, -17];
  const ORTH_OFF = [1, -1, 16, -16];

  // White-positive material per piece code.
  const PSCORE = new Int32Array(16);
  for (let t = 1; t <= 6; t++) {
    PSCORE[t] = PIECE_VALUE[t];
    PSCORE[t | BLACK] = -PIECE_VALUE[t];
  }

  // White-positive Pawns Rush bonus, indexed piece*128 + square.
  // White: ranks advanced from rank 2; black: ranks advanced from rank 7.
  const RUSH = new Int32Array(16 * 128);
  for (let s = 0; s < 128; s++) {
    if (s & 0x88) continue;
    const r = s >> 4; // 0 = rank 1
    RUSH[PAWN * 128 + s] = (r - 1) * PAWN_RUSH_BONUS_PER_RANK;
    RUSH[(PAWN | BLACK) * 128 + s] = -(6 - r) * PAWN_RUSH_BONUS_PER_RANK;
  }

  // Square color parity (only "same color as each other" matters).
  const LIGHT = new Uint8Array(128);
  for (let s = 0; s < 128; s++) LIGHT[s] = ((s >> 4) + (s & 7)) & 1;

  // Castling rights: 1 = white O-O, 2 = white O-O-O, 4 = black O-O, 8 = black O-O-O.
  // A move from or to one of these squares clears the matching rights.
  const CASTLE_MASK = new Int32Array(128).fill(15);
  CASTLE_MASK[0x04] = 15 & ~3;  // e1
  CASTLE_MASK[0x07] = 15 & ~1;  // h1
  CASTLE_MASK[0x00] = 15 & ~2;  // a1
  CASTLE_MASK[0x74] = 15 & ~12; // e8
  CASTLE_MASK[0x77] = 15 & ~4;  // h8
  CASTLE_MASK[0x70] = 15 & ~8;  // a8

  const FILES = 'abcdefgh';
  const PROMO_CHARS = ' pnbrqk';
  const FEN_PIECES = { P: 1, N: 2, B: 3, R: 4, Q: 5, K: 6, p: 9, n: 10, b: 11, r: 12, q: 13, k: 14 };

  function squareName(s) {
    return FILES[s & 7] + ((s >> 4) + 1);
  }

  function squareFromName(name) {
    return (name.charCodeAt(1) - 49) * 16 + (name.charCodeAt(0) - 97);
  }

  /** Int move -> {from, to[, promotion]} in the shape chess.js accepts. */
  function moveToObj(m) {
    const promo = (m >> 14) & 7;
    const obj = { from: squareName(m & 127), to: squareName((m >> 7) & 127) };
    if (promo) obj.promotion = PROMO_CHARS[promo];
    return obj;
  }

  class Board {
    constructor() {
      this.sq = new Int8Array(128);
      this.side = 0;       // 0 = white to move, 1 = black
      this.castle = 0;
      this.ep = -1;
      this.kingSq = new Int32Array(2);
      this.material = 0;   // white-positive
      this.rush = 0;       // white-positive Pawns Rush bonus
      this.counts = new Int32Array(16);
      this.lightBishops = 0;
      this.moves = new Int32Array(MAX_PLY * STRIDE);
      this.undoCap = new Int32Array(UNDO_SIZE);
      this.undoCastle = new Int32Array(UNDO_SIZE);
      this.undoEp = new Int32Array(UNDO_SIZE);
      this.hply = 0;
    }

    loadFen(fen) {
      this.sq.fill(0);
      this.counts.fill(0);
      this.material = 0;
      this.rush = 0;
      this.lightBishops = 0;
      this.hply = 0;

      const parts = fen.trim().split(/\s+/);
      const rows = parts[0].split('/');
      for (let row = 0; row < 8; row++) {
        const rank = 7 - row;
        let file = 0;
        for (const ch of rows[row]) {
          if (ch >= '1' && ch <= '8') {
            file += ch.charCodeAt(0) - 48;
          } else {
            this._put(FEN_PIECES[ch], rank * 16 + file);
            file++;
          }
        }
      }
      this.side = parts[1] === 'b' ? 1 : 0;
      const c = parts[2] || '-';
      this.castle = (c.includes('K') ? 1 : 0) | (c.includes('Q') ? 2 : 0) |
                    (c.includes('k') ? 4 : 0) | (c.includes('q') ? 8 : 0);
      this.ep = parts[3] && parts[3] !== '-' ? squareFromName(parts[3]) : -1;
    }

    // --- incremental piece placement -------------------------------------

    _put(p, s) {
      this.sq[s] = p;
      this.material += PSCORE[p];
      this.counts[p]++;
      const t = p & 7;
      if (t === PAWN) this.rush += RUSH[p * 128 + s];
      else if (t === BISHOP) this.lightBishops += LIGHT[s];
      else if (t === KING) this.kingSq[p >> 3] = s;
    }

    _take(s) {
      const p = this.sq[s];
      this.sq[s] = 0;
      this.material -= PSCORE[p];
      this.counts[p]--;
      const t = p & 7;
      if (t === PAWN) this.rush -= RUSH[p * 128 + s];
      else if (t === BISHOP) this.lightBishops -= LIGHT[s];
      return p;
    }

    // --- make / unmake ----------------------------------------------------

    make(m) {
      const from = m & 127, to = (m >> 7) & 127, promo = (m >> 14) & 7, flags = m >>> 17;
      const h = this.hply++;
      this.undoCastle[h] = this.castle;
      this.undoEp[h] = this.ep;

      let cap = 0;
      if (flags & F_EP) cap = this._take(this.side === 0 ? to - 16 : to + 16);
      else if (this.sq[to]) cap = this._take(to);
      this.undoCap[h] = cap;

      let p = this._take(from);
      if (promo) p = promo | (p & BLACK);
      this._put(p, to);

      if (flags & F_CASTLE) {
        if (to === from + 2) this._put(this._take(to + 1), to - 1); // O-O: h -> f
        else this._put(this._take(to - 2), to + 1);                 // O-O-O: a -> d
      }

      this.castle &= CASTLE_MASK[from] & CASTLE_MASK[to];
      this.ep = (flags & F_DOUBLE) ? (from + to) >> 1 : -1;
      this.side ^= 1;
    }

    unmake(m) {
      const from = m & 127, to = (m >> 7) & 127, promo = (m >> 14) & 7, flags = m >>> 17;
      const h = --this.hply;
      this.side ^= 1;

      if (flags & F_CASTLE) {
        if (to === from + 2) this._put(this._take(to - 1), to + 1);
        else this._put(this._take(to + 1), to - 2);
      }

      let p = this._take(to);
      if (promo) p = PAWN | (p & BLACK);
      this._put(p, from);

      const cap = this.undoCap[h];
      if (cap) {
        if (flags & F_EP) this._put(cap, this.side === 0 ? to - 16 : to + 16);
        else this._put(cap, to);
      }

      this.castle = this.undoCastle[h];
      this.ep = this.undoEp[h];
    }

    // --- attacks ----------------------------------------------------------

    /** Is square s attacked by color `by` (0 = white, 1 = black)? */
    isAttacked(s, by) {
      const sq = this.sq;
      const cb = by ? BLACK : 0;
      let t;

      if (by === 0) {
        t = s - 15; if (!(t & 0x88) && sq[t] === PAWN) return true;
        t = s - 17; if (!(t & 0x88) && sq[t] === PAWN) return true;
      } else {
        t = s + 15; if (!(t & 0x88) && sq[t] === (PAWN | BLACK)) return true;
        t = s + 17; if (!(t & 0x88) && sq[t] === (PAWN | BLACK)) return true;
      }

      const knight = KNIGHT | cb;
      for (let i = 0; i < 8; i++) {
        t = s + KNIGHT_OFF[i];
        if (!(t & 0x88) && sq[t] === knight) return true;
      }
      const king = KING | cb;
      for (let i = 0; i < 8; i++) {
        t = s + KING_OFF[i];
        if (!(t & 0x88) && sq[t] === king) return true;
      }

      const bishop = BISHOP | cb, rook = ROOK | cb, queen = QUEEN | cb;
      for (let i = 0; i < 4; i++) {
        const d = DIAG_OFF[i];
        t = s + d;
        while (!(t & 0x88)) {
          const p = sq[t];
          if (p) {
            if (p === bishop || p === queen) return true;
            break;
          }
          t += d;
        }
      }
      for (let i = 0; i < 4; i++) {
        const d = ORTH_OFF[i];
        t = s + d;
        while (!(t & 0x88)) {
          const p = sq[t];
          if (p) {
            if (p === rook || p === queen) return true;
            break;
          }
          t += d;
        }
      }
      return false;
    }

    inCheck() {
      return this.isAttacked(this.kingSq[this.side], this.side ^ 1);
    }

    // --- generation -------------------------------------------------------

    /** Writes pseudo-legal moves into this.moves[start..]; returns the end index. */
    generatePseudo(start) {
      const sq = this.sq, mv = this.moves, us = this.side;
      const cb = us ? BLACK : 0;
      const them = us ^ 1;
      let n = start;

      for (let s = 0; s < 128; s++) {
        if (s & 0x88) { s += 7; continue; }
        const p = sq[s];
        if (!p || (p & BLACK) !== cb) continue;

        switch (p & 7) {
          case PAWN: {
            const dir = us ? -16 : 16;
            const promoRank = us ? 0 : 7;
            const startRank = us ? 6 : 1;
            let t = s + dir;
            if (!sq[t]) {
              if ((t >> 4) === promoRank) {
                n = addPromotions(mv, n, s, t, 0);
              } else {
                mv[n++] = s | (t << 7);
                const t2 = t + dir;
                if ((s >> 4) === startRank && !sq[t2]) mv[n++] = s | (t2 << 7) | (F_DOUBLE << 17);
              }
            }
            for (let side = -1; side <= 1; side += 2) {
              t = s + dir + side;
              if (t & 0x88) continue;
              const q = sq[t];
              if (q && (q & BLACK) !== cb) {
                if ((t >> 4) === promoRank) n = addPromotions(mv, n, s, t, F_CAPTURE);
                else mv[n++] = s | (t << 7) | (F_CAPTURE << 17);
              } else if (t === this.ep) {
                mv[n++] = s | (t << 7) | ((F_EP | F_CAPTURE) << 17);
              }
            }
            break;
          }
          case KNIGHT:
            n = this._genSteps(s, KNIGHT_OFF, cb, n);
            break;
          case KING:
            n = this._genSteps(s, KING_OFF, cb, n);
            break;
          case BISHOP:
            n = this._genRays(s, DIAG_OFF, cb, n);
            break;
          case ROOK:
            n = this._genRays(s, ORTH_OFF, cb, n);
            break;
          case QUEEN:
            n = this._genRays(s, DIAG_OFF, cb, n);
            n = this._genRays(s, ORTH_OFF, cb, n);
            break;
        }
      }

      // Castling (mirrors chess.js: path empty, king not in check, transit and
      // destination squares not attacked).
      const castle = this.castle;
      if (us === 0) {
        if (sq[0x04] === KING) {
          if ((castle & 1) && !sq[0x05] && !sq[0x06] &&
              !this.isAttacked(0x04, them) && !this.isAttacked(0x05, them) && !this.isAttacked(0x06, them)) {
            mv[n++] = 0x04 | (0x06 << 7) | (F_CASTLE << 17);
          }
          if ((castle & 2) && !sq[0x03] && !sq[0x02] && !sq[0x01] &&
              !this.isAttacked(0x04, them) && !this.isAttacked(0x03, them) && !this.isAttacked(0x02, them)) {
            mv[n++] = 0x04 | (0x02 << 7) | (F_CASTLE << 17);
          }
        }
      } else if (sq[0x74] === (KING | BLACK)) {
        if ((castle & 4) && !sq[0x75] && !sq[0x76] &&
            !this.isAttacked(0x74, them) && !this.isAttacked(0x75, them) && !this.isAttacked(0x76, them)) {
          mv[n++] = 0x74 | (0x76 << 7) | (F_CASTLE << 17);
        }
        if ((castle & 8) && !sq[0x73] && !sq[0x72] && !sq[0x71] &&
            !this.isAttacked(0x74, them) && !this.isAttacked(0x73, them) && !this.isAttacked(0x72, them)) {
          mv[n++] = 0x74 | (0x72 << 7) | (F_CASTLE << 17);
        }
      }

      return n;
    }

    _genSteps(s, offsets, cb, n) {
      const sq = this.sq, mv = this.moves;
      for (let i = 0; i < 8; i++) {
        const t = s + offsets[i];
        if (t & 0x88) continue;
        const q = sq[t];
        if (!q) mv[n++] = s | (t << 7);
        else if ((q & BLACK) !== cb) mv[n++] = s | (t << 7) | (F_CAPTURE << 17);
      }
      return n;
    }

    _genRays(s, offsets, cb, n) {
      const sq = this.sq, mv = this.moves;
      for (let i = 0; i < 4; i++) {
        const d = offsets[i];
        let t = s + d;
        while (!(t & 0x88)) {
          const q = sq[t];
          if (!q) {
            mv[n++] = s | (t << 7);
          } else {
            if ((q & BLACK) !== cb) mv[n++] = s | (t << 7) | (F_CAPTURE << 17);
            break;
          }
          t += d;
        }
      }
      return n;
    }

    /** Writes legal moves into this.moves[start..]; returns the end index. */
    generateLegal(start) {
      const mv = this.moves;
      const end = this.generatePseudo(start);
      let n = start;
      for (let i = start; i < end; i++) {
        const m = mv[i];
        this.make(m);
        // After make, `side` is the opponent; the mover's king must be safe.
        if (!this.isAttacked(this.kingSq[this.side ^ 1], this.side)) mv[n++] = m;
        this.unmake(m);
      }
      return n;
    }

    /** True if the side to move has at least one legal move (uses moves[start..] as scratch). */
    hasLegalMove(start) {
      const mv = this.moves;
      const end = this.generatePseudo(start);
      for (let i = start; i < end; i++) {
        const m = mv[i];
        this.make(m);
        const legal = !this.isAttacked(this.kingSq[this.side ^ 1], this.side);
        this.unmake(m);
        if (legal) return true;
      }
      return false;
    }

    // --- evaluation helpers -----------------------------------------------

    /** Material (+ optional Pawns Rush) from the side to move's point of view. */
    evaluate(pawnRush) {
      const s = pawnRush ? this.material + this.rush : this.material;
      return this.side === 0 ? s : -s;
    }

    /** Same rules as chess.js 0.10.3 insufficient_material(). */
    insufficientMaterial() {
      const c = this.counts;
      const knights = c[KNIGHT] + c[KNIGHT | BLACK];
      const bishops = c[BISHOP] + c[BISHOP | BLACK];
      const others = c[PAWN] + c[PAWN | BLACK] + c[ROOK] + c[ROOK | BLACK] + c[QUEEN] + c[QUEEN | BLACK];
      const total = knights + bishops + others; // excluding the two kings
      if (total === 0) return true;
      if (total === 1 && (bishops === 1 || knights === 1)) return true;
      if (total === bishops && (this.lightBishops === 0 || this.lightBishops === bishops)) return true;
      return false;
    }

    // --- testing ----------------------------------------------------------

    perft(depth, ply = 0) {
      const start = ply * STRIDE;
      const end = this.generateLegal(start);
      if (depth <= 1) return depth === 1 ? end - start : 1;
      let nodes = 0;
      for (let i = start; i < end; i++) {
        const m = this.moves[i];
        this.make(m);
        nodes += this.perft(depth - 1, ply + 1);
        this.unmake(m);
      }
      return nodes;
    }
  }

  function addPromotions(mv, n, from, to, flags) {
    const base = from | (to << 7) | (flags << 17);
    mv[n++] = base | (QUEEN << 14);
    mv[n++] = base | (ROOK << 14);
    mv[n++] = base | (BISHOP << 14);
    mv[n++] = base | (KNIGHT << 14);
    return n;
  }

  return {
    Board, moveToObj, squareName,
    MAX_PLY, STRIDE, PIECE_VALUE,
    F_CAPTURE, F_EP, F_DOUBLE, F_CASTLE,
  };
})();

if (typeof module !== 'undefined') module.exports = MoveGen;
