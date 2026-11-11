# CLAUDE.md

Simple Ian's Chess: a static, no-build chess webapp (HTML/CSS/JS only) hosted on
GitHub Pages. The human plays against a negamax + alpha-beta engine that runs in a
Web Worker. Repo: `git@github.com:iandevpro/simple-ian-chess.git`.

## Hard constraints

- **GitHub Pages = static files only.** No build step, no bundler, no npm runtime
  dependencies, no server code, no custom response headers. That rules out
  `SharedArrayBuffer`/COOP+COEP-based threading unless a `coi-serviceworker` hack is
  added (discussed, deliberately not done).
- **Everything loads locally.** `js/chess.min.js` (chess.js **0.10.3**, BSD-2-Clause)
  is committed; do not switch back to a CDN and do not upgrade chess.js casually. The
  engine relies on the 0.10.x API (`in_check()`, `in_checkmate()`, `game_over()`,
  `moves({verbose:true})`, `san` ending in `#`, `board()`), which changed in 1.x.
- **Cache busting:** on every release bump `ENGINE_VERSION` in `js/app.js` and the
  `?v=` tags in `index.html` (css, chess.min.js, app.js) together. The worker reuses
  its own `?v=` for its `importScripts`. Without this, browsers keep running a stale
  `engine.worker.js` (GitHub Pages sends `max-age=600`, and workers survive hard
  refreshes), which showed up as "deployed version is slow / plays different moves".
- The page must be served over HTTP (the worker needs a real origin):
  `python3 -m http.server 8000`, then open `http://localhost:8000/`. Hard-refresh
  (Ctrl/Cmd+Shift+R) after JS changes; stale cached JS has caused false bug reports.
- Verify JS with `node --check js/<file>.js` and `node tests/run.js` (Node is not
  installed on the user's machine; the browser runner at `/tests/` works too).

## Layout

```
index.html              page shell, controls, credits/licenses section
css/styles.css          all styling (board is pure CSS, no board image)
js/app.js               UI: board render, input, animation, captured trays, PGN
js/engine.worker.js     Web Worker: protocol, book lookup, iterative deepening, abort
js/search.js            negamax/alpha-beta on the fast board (worker + Node tests)
js/movegen.js           0x88 typed-array board, move generator, make/unmake, perft
js/polyglot.js          Polyglot .bin parser, Zobrist hashing, move decoding
js/random64.js          the 781-value Polyglot Random64 table (BigInt literals)
js/chess.min.js         chess.js 0.10.3: UI/SAN/PGN in app.js, book lookup in the worker
tests/                  perft, correctness checks, old-vs-new equivalence, benchmark
                        (`node tests/run.js` = perft + extra, ~2 min; `equiv`/`bench` slow)
assets/pieces/*.svg     piece icons, file names wP..bK (lichess "staunty" set)
assets/book/gm2001.bin  opening book, auto-fetched on page load
```

`importScripts('chess.min.js')` etc. in the worker resolve relative to the worker
file, i.e. `js/`. Do not prefix them with `js/`.

## Engine (js/engine.worker.js, js/search.js, js/movegen.js)

- Port of the user's reference Python: material eval (P100 N320 B330 R500 Q900),
  `CHECKMATE = 99999`, `DRAW = 0`, negamax with alpha-beta, move ordering = MVV-LVA
  captures (plus mate-first at the root only). Default depth 4 ply; UI allows 1-100.
- Iterative deepening (depth 1..N) so an abort can return the best move found so far.
- **The search does not use chess.js.** `movegen.js` is a 0x88 `Int8Array` board with
  int-encoded moves (`from | to<<7 | promo<<14 | flags<<17`) in a preallocated
  per-ply buffer (`ply*STRIDE`), pseudo-legal gen + make/isAttacked/unmake legality,
  and material / Pawns Rush / piece counts maintained incrementally in make/unmake.
  `insufficientMaterial()` mirrors chess.js 0.10.3 exactly.
- Behavior must stay identical to the original chess.js search (kept in
  `tests/legacy-search.js`): `node tests/run.js equiv` checks root scores match.
  Any movegen change must pass `node tests/run.js perft`.
- Performance rules (do not undo):
  - Leaves (depth 0) only call `hasLegalMove()` for mate/stalemate detection, not a
    full legal generation.
  - Root moves are searched with window (-inf, -bestScore); identical result to a
    full window because a move replaces the best only on strictly greater score.
  - **Root tie-breaks must match v1.** Equal-score root moves go to the first in
    root order, and movegen's a1-first scan differs from chess.js's a8-first scan
    (v2 first shipped playing 1...a6 instead of v1's 1...Nc6). The worker passes
    `rootOrder: Search.chessJsRootOrder(chess)` (one chess.js call per search) so
    the chosen move is identical to v1; the equivalence tests check move + score.
  - No allocation in the hot path (no arrays/objects per node, insertion sort).
  - No repetition detection inside the search (none in the reference either).
- **"Pawns Rush" option:** when the checkbox is on, `pawnRush` is sent in the `go`
  message and the leaf eval adds +10 cp per rank a pawn has advanced from its start
  rank (white: rank-2, black: 7-rank), symmetric for both colors. Off by default.
- Worker protocol: `loadBook`, `unloadBook`, `go {fen, depth, useBook, pawnRush}`,
  `abort` in; `ready`, `bookLoaded`, `bookError`, `info`, `bestmove` out.
- Abort: between root moves the worker yields with `setTimeout(0)` (a macrotask;
  `await Promise.resolve()` never lets the `abort` message in), throttled to once per
  25 ms because browsers clamp nested timers. Granularity is one root move's subtree.

## Opening book (js/polyglot.js)

- Standard Polyglot `.bin` (16-byte big-endian entries). Hash verified against the
  three official test vectors (start position, after e2e4, and an en-passant case).
- Polyglot piece index: **black = even, white = odd** (`type*2 + (white ? 1 : 0)`).
  Getting this backwards silently produces wrong hashes (no matches).
- En-passant is only hashed when a pawn of the side to move could actually capture.
- Castling is encoded king-takes-rook (e1h1, e1a1, e8h8, e8a8); `decodeMove()`
  maps these to e1g1 / e1c1 / e8g8 / e8c8.
- Only include `promotion` in move objects for real promotions; do not default to
  `'q'` for ordinary moves.
- Book move choice is weighted-random. Gated by the "Use openings book" checkbox and
  the book actually being loaded (auto-fetch of `assets/book/gm2001.bin`, or the file
  picker).

## UI (js/app.js, index.html, css/styles.css)

- **Input is one pointer pipeline** (`pointerdown`/`pointermove`/`pointerup` on the
  board, 4px drag threshold) handling both click-to-move and drag-and-drop. Do not
  add native `click` handlers on squares as well: the synthesized click toggles the
  selection back off. Piece images and coordinate labels use `pointer-events: none`.
- **`[hidden]` gotcha:** `.modal-backdrop` sets `display:flex`, which overrides the
  `hidden` attribute. `.modal-backdrop[hidden] { display:none !important; }` must
  stay, otherwise an invisible full-screen overlay swallows all clicks.
- Square colors: `isLight = (fileIdx + rank) % 2 === 0` with `fileIdx` a=0..h=7,
  `rank` 1..8, so a1 is dark.
- Move animation is a FLIP-style slide (`MOVE_ANIMATION_MS = 220`, ease-out),
  applied to both human and computer moves, including the rook on castling.
- King highlight: orange (`highlight-check`) for check, red
  (`highlight-checkmate`) only for checkmate.
- Captured-piece trays above/below the board, computed from piece counts vs. the
  starting set (values Q9 R5 B3 N3 P1); a `+N` badge appears next to the side that is
  ahead. Trays swap with "Flip board".
- PGN export is two icon buttons (Copy PGN / Download PGN) with tooltips shown
  above on hover. Copy uses `navigator.clipboard` with an `execCommand` fallback.
- Product name is **"Simple Ian's Chess"** (title, header, PGN headers). The checkbox
  label is "Pawns Rush (encourage computer to move Pawns)".

## Licensing and credits (important)

- Piece SVGs are lichess "staunty" by sadsnake1, **CC BY-NC-SA 4.0**
  (non-commercial, share-alike). chess.js is BSD-2-Clause. The book is described as
  free by michaeldv/donna_opening_books. Because of the pieces, the repo as a whole
  should be CC BY-NC-SA 4.0 (or dual-licensed with the SVGs called out), and **no
  commercial use**. There is no LICENSE file yet; adding one is an open item.
- The "History, quotes, licenses." section at the bottom of `index.html` is
  author-written content. Keep its wording; the user's quote ("Chess is brutal",
  said Marcus) is attribution, not prose to rewrite. Add credits there, do not
  remove existing ones.

## Open items / ideas (paused by the user, not started)

1. Verify the abort fix in a browser at depth ~8+ (move played promptly, `(aborted)`).
2. Faster search, in this order of payoff: transposition table (Zobrist, reuse
   the polyglot hashing approach) and better ordering (previous iteration's best move
   first, killers/history); root-splitting across
   `navigator.hardwareConcurrency` workers; WASM port of the generator (needs a local
   emcc/rust toolchain, output committed as a static `.wasm`). Shared-memory
   threading needs COOP/COEP, which GitHub Pages cannot send.
3. Add a `LICENSE`/`NOTICE` reflecting the licensing section above.
4. Add the Polyglot hash vectors to `tests/`.

## Working style notes

- Keep changes minimal and match the existing no-framework, vanilla-JS style.
- Run `node --check` on edited JS files; for CSS, check brace balance.
- Prefer root-cause fixes. Several earlier "obvious" causes here (selection race,
  CDN) were not the real problem, so inspect in DevTools before guessing.
