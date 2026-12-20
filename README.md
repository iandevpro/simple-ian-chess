# Simple Ian's Chess

A small, self-contained (HTML/CSS/JS only) chess webapp for GitHub Pages, playing
against a negamax + alpha-beta engine with iterative deepening, an abort-and-move-now
button, and optional Polyglot opening-book support.

**v2 (2026-11-10): much faster computer moves.** The search now runs on its own
plain-JS move generator instead of chess.js, and searches several hundred times
more positions per second. Depth 4 replies that took 5-30 seconds now take
milliseconds, and the engine still picks exactly the same moves as v1 (see
[Speed](#speed-v2)).

**v3 (2026-12-19): support of Chessnut Move board via boardkit.**.
(see [Boardkit and Chessnut Move](#boardkit)).

## Running it

To preview locally: `python3 -m http.server 8000` from inside this folder, then
open `http://localhost:8000/`.

For GitHub Pages: push this folder's contents to your repo (root, or a `docs/`
folder, or a dedicated branch — whichever you point Pages at) and enable Pages in
the repo settings. No build step, no other dependencies to install.

When releasing a new version, bump `ENGINE_VERSION` in `js/app.js` and the `?v=`
tags in `index.html` together. Otherwise browsers can keep running a cached copy of
the old engine for a while after the deploy.

## Boardkit and Chessnut Move
(and Chessnut Go)
Open the page in Chrome or Edge on localhost or HTTPS. Use the chip above
the board to connect a Chessnut Move over Bluetooth. Connecting sends the
current game position to the board. Keep the board clear while it moves.
Play on screen or by hand. The engine's replies, Undo, New game and FEN
loads update the physical board. Set board restores the current position.
Use STOP to halt motion. The settings gear changes the color theme.
Choose Play as Black before New game for a computer opening move.
Flip board changes the display. The board panel controls physical orientation.

For a hardware-free check, connect Simulated Move at the starting position,
wait for sync and run `window.boardSim.hand('e2','e4')` in the browser console.
Run `node tests/boardkit.cjs` from this folder to test the app with the
protocol simulator, stub controls and a deterministic worker reply.

The local Boardkit files are generated. From this folder use
`node ../boardkit/tools/sync-into.mjs .` to update or append `--check`
to verify. Deploy vendor/boardkit along with the other static files.

## What's here

```
index.html
css/styles.css
js/chess.min.js          - chess.js 0.10.3 (UI legality, SAN, PGN, opening-book lookup)
js/app.js                - UI: board rendering, input, move list, controls
js/engine.worker.js      - Web Worker: runs the search off the main thread, book, abort
js/search.js             - negamax/alpha-beta search (v2)
js/movegen.js            - fast typed-array board + move generator used by the search (v2)
js/polyglot.js           - Polyglot opening-book parser + Zobrist hashing
js/random64.js           - the standard 781-value Polyglot random table
tests/                   - correctness tests + benchmark (Node or browser, see below)
assets/pieces/*.svg      - 12 piece icons (wP.svg ... bK.svg)
assets/board/            - (empty - the board is drawn with CSS)
assets/book/             - put a .bin opening book here (see below)
```

The engine is a JavaScript port of a reference Python negamax/alpha-beta
implementation: same evaluation function (material count +
checkmate/stalemate/insufficient-material handling, plus an optional "Pawns Rush"
positional bonus for advanced pawns), same move ordering (checkmate moves first,
then MVV-LVA on captures; since v2 the checkmate-first step is only done at the
root, where it decides which move is played), same alpha-beta pruning. It adds iterative deepening
(depth 1, 2, 3, ... up to the requested depth) so that pressing **"Abort computer
thinking and move now"** always has a valid best-move-so-far to fall back on.

[chess.js](https://github.com/jhlywa/chess.js) 0.10.3 handles the game itself
(legal moves for the player, SAN, FEN, PGN, game-over detection) and the
opening-book lookup. Since v2, the search does not use chess.js: it runs on
`js/movegen.js`, a purpose-built board that is checked against chess.js by the
tests. See the in-page "History, quotes, licenses" section at the bottom of
`index.html` for the full background and attribution.

## Speed (v2)

v1 asked chess.js for the move list at every position it searched. chess.js
builds the move notation (e.g. `Nf3+`) for every move, which means playing each
move, generating all replies to see if it gives check or mate, and taking it
back, and it creates new objects for every move. That made the search crawl at
about 1,000-2,500 positions per second.

v2 searches on `js/movegen.js` instead:

- the board is a 128-byte typed array (the "0x88" layout), and moves are plain
  integers stored in preallocated buffers, so the search creates no objects;
- material, the Pawns Rush bonus and piece counts are updated as each move is made
  and undone, so evaluating a position is instant;
- at the last ply of the search it only checks whether *any* legal move exists
  (for checkmate/stalemate) instead of listing them all;
- at the root, moves that cannot beat the best so far are searched with a narrower
  window, which gives exactly the same result with less work.

Measured in Node 22 (same machine, depth 4, opening book off):

| Position | v1 | v2 | |
|---|---|---|---|
| Starting position | 4.9 s | 3 ms | ~1,700x |
| Italian Game (Black to move) | 32 s | 13 ms | ~2,400x |
| Search speed | 1,300-2,500 positions/s | 0.5-1.1 million positions/s | |

Depth 6 now takes about 0.3-0.5 s in those positions. Raw move generation
(`perft`) is about 5.5x faster than chess.js; the rest of the gain comes from
dropping chess.js's per-move overhead and from the search changes above.

v2 plays **exactly the same moves as v1**: same evaluation, same scores, and ties
between equally good moves are broken in v1's order. The tests below check that on
hundreds of positions.

## Opening book

`js/polyglot.js` is a complete implementation of the Polyglot `.bin` format
(Zobrist hashing verified against all three official test vectors from the format
spec, including the en-passant and castling-encoding edge cases). This copy ships
with `assets/book/gm2001.bin`, which the app loads automatically on startup. To use
a different book instead:

1. Get any other Polyglot `.bin` book (e.g. another one from
   [https://github.com/michaeldv/donna_opening_books/](https://github.com/michaeldv/donna_opening_books/) ).
2. Either replace `assets/book/gm2001.bin` with it, or just use the **file picker**
   under "Opening book" in the UI — that works with any Polyglot `.bin` file, no
   redeploy needed.
3. Tick "Use openings book". While ticked and a book is loaded, the engine plays
   book moves (weighted-random by the book's own weights) whenever the current
   position is in the book, and falls back to search otherwise.

## Tests

```
node tests/run.js          # perft + correctness checks, ~2 minutes
node tests/run.js equiv    # v1 vs v2 on hand-picked positions (slow, ~7 minutes)
node tests/run.js bench    # v1 vs v2 timing (slow)
```

Or serve the folder and open `http://localhost:8000/tests/` for the same tests as
buttons. They cover:

- **perft** move counts on the six standard reference positions, plus random
  positions compared with chess.js;
- the incrementally updated material/piece counts at every node, and that undoing
  a move restores the board exactly;
- legal moves, check, insufficient material and evaluation compared with chess.js
  on 1,300+ random and edge-case positions (mate, stalemate, en passant, castling
  through check, promotions);
- self-play games where chess.js validates every engine move;
- v1 vs v2 search: same move and same score;
- the official Polyglot hash test vectors.

## Notes on the engine / abort behavior

Because JavaScript is single-threaded, an in-progress synchronous search can't be
interrupted *instantly* — the worker can only check for an abort message between
discrete steps. This app yields to the browser's event loop (and checks the abort
flag) **between root-level candidate moves**, and **between iterative-deepening
depths**, so in practice "abort and move now" responds within a fraction of a
second unless a single root move's own subtree is itself taking unusually long
(rare, since alpha-beta pruning cuts most branches quickly). v2 also fixes a v1
bug where the yield did not actually let the abort message through, so abort only
took effect once the search had finished. Whatever the best move found so far
is at that point is what gets played — never an illegal or null move, unless no
move had been evaluated yet at all (in which case the request just runs to
completion).

## Licensing

This project bundles pieces under three different licenses, so there isn't one
single license that can cover the whole repo — see "History, quotes, licenses" in
`index.html` for the exact sources. In short:

- **The chess piece SVGs** (`assets/pieces/`) are lichess's "staunty" set, by
  **sadsnake1**, under **CC BY-NC-SA 4.0** (Attribution-NonCommercial-ShareAlike) -
  [https://creativecommons.org/licenses/by-nc-sa/4.0/](https://creativecommons.org/licenses/by-nc-sa/4.0/)
- **chess.js** (`js/chess.min.js`) is **BSD-2-Clause** (permissive) -
[https://github.com/jhlywa/chess.js/tree/master?tab=BSD-2-Clause-1-ov-file](https://github.com/jhlywa/chess.js/tree/master?tab=BSD-2-Clause-1-ov-file)
- **The Polyglot opening book** (`assets/book/gm2001.bin`, included) is described as
  free by its author, but check [https://github.com/michaeldv/donna_opening_books/](https://github.com/michaeldv/donna_opening_books/)
  for the exact terms before relying on that for anything beyond personal use.
- **Everything else** (the HTML/CSS/JS written for this project - `index.html`,
  `css/styles.css`, `js/app.js`, `js/engine.worker.js`, `js/search.js`,
  `js/movegen.js`, `js/polyglot.js`, `js/random64.js`, `tests/`) not yet covered by any free/permissive license.
