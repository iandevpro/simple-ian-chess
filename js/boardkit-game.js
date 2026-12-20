// chess.js owns the game. Boardkit owns the physical position and robot.
function connectIanBoard({ game, side, canMove, play, markWrong }) {
  const BK = Boardkit;
  const mount = document.getElementById('boardControls');
  const note = document.getElementById('boardNote');
  const settings = BK.createSettingsStore({ stores: [BK.localStore('boardkit:settings')] });
  const log = BK.createEventLog({ header: () => ["Simple Ian's Chess", game.fen()] });
  let engine, driver, status, connecting = false, etaUntil = 0;
  const options = s => ({ ...BK.engineSettings(s), reply: 'off' });

  function update() {
    const engineState = engine?.getState() || 'idle';
    const bar = BK.barState(chip.update({ status, engineState, connecting,
      etaUntil: engineState === 'robotBusy' ? etaUntil : 0 }));
    syncButton.hidden = !bar['board.sync'].visible;
    stopButton.hidden = !bar['board.stop'].visible;
    document.getElementById('boardTurn').hidden = !(status?.connected && engine.isTurned());
  }

  function publish() {
    if (!status?.connected || connecting) return;
    engine.setSide(side());
    engine.setExpected(game.fen(), { checkmate: game.in_checkmate(), mode: game.turn() === side() && !game.game_over() ? 'play' : 'follow' });
    update();
  }

  // The driver compares entire positions, including rook moves and captured pawns.
  const rules = {
    legal(fen) {
      if (!canMove() || fen !== game.fen()) return [];
      const copy = new Chess(fen);
      return copy.moves({ verbose: true }).map(move => {
        copy.move(move);
        const fenAfter = copy.fen();
        copy.undo();
        return { from: move.from, to: move.to, promo: move.promotion, san: move.san, fenAfter };
      });
    }
  };

  function judge(move, { expected }) {
    if (!canMove() || expected.fen !== game.fen()) return { verdict: 'unknown' };
    return { verdict: play(move.from, move.to, move.promo) ? 'right' : 'wrong' };
  }

  function warn(message) {
    note.textContent = message;
    note.hidden = !message;
    if (message) log.add('app', message);
  }

  async function connect(kind) {
    if (connecting || status?.connected) return;
    engine?.destroy();
    connecting = true;
    warn('');
    update();
    try {
      const transport = kind === 'sim'
        ? BK.createMoveSim({ clock: BK.realClock, placement: BK.START, moveMs: 1000 })
        : BK.createWebBluetoothTransport();
      window.boardSim = kind === 'sim' ? transport : null;
      driver = (kind === 'go' ? BK.createGoDriver : BK.createMoveDriver)({ transport, ...BK.driverOptions(settings.get()) });
      const current = engine = BK.createSyncEngine({ driver, rules, app: { judge },
        clock: BK.realClock, settings: options(settings.get()) });
      BK.attachBoardLog({ log, engine, driver });
      engine.on('status', s => {
        if (current !== engine) return;
        status = s;
        if (!s.connected) { warn(''); window.boardSim = null; }
        update();
      });
      engine.on('wrongSquares', squares => { if (current === engine) markWrong(squares); });
      engine.on('state', update);
      engine.on('robotStart', e => { etaUntil = Date.now() + e.etaMs; update(); });
      engine.on('robotEnd', e => settings.save({ board: { secPerSquare: e.secPerSquare } }));
      engine.on('sync', () => warn(''));
      engine.on('error', e => warn(e.error?.message || e.reason || String(e)));
      engine.on('unfit', () => warn('This position needs more pieces than the board has.'));
      engine.on('unstable', e => warn('Centre the piece on ' + e.square + '.'));
      await engine.connect();
      status = driver.getStatus();
      chip.close();
    } catch (error) {
      warn(error.message || 'Board connection failed.');
      status = null;
      engine?.destroy();
      engine = driver = null;
      window.boardSim = null;
    } finally {
      connecting = false;
      update();
    }
    publish();
  }

  const actions = {
    connect, disconnect: () => driver?.disconnect('user'),
    sync: () => engine?.sync(), stop: () => engine?.stop(), refresh: () => driver?.refreshStatus()
  };
  const chip = BK.createBoardChip({
    mount, settings, log, actions, unavailable: !BK.webBluetoothAvailable(),
    hideFields: ['board.reply', 'board.replyDelayMs', 'board.wrongMove', 'board.wrongMoveDelayMs'],
    connectKinds: [
      { id: 'real', label: 'Chessnut Move (Bluetooth)', needsBluetooth: true }, { id: 'go', label: 'Chessnut Go (Bluetooth)', needsBluetooth: true },
      { id: 'sim', label: 'Simulated Move' }
    ]
  });
  BK.createGearButton({ mount, settings });
  const syncButton = document.getElementById('boardSync');
  const stopButton = document.getElementById('boardStop');
  syncButton.onclick = actions.sync;
  stopButton.onclick = actions.stop;
  BK.bindKeys(document, {
    'board.panel': () => chip.toggle(), 'board.sync': actions.sync, 'board.stop': actions.stop
  }, { keymap: BK.createKeymap(settings.get().keys),
    active: id => id === 'board.panel' || (!!status?.connected && (id !== 'board.stop' || status.busy)) });

  function apply(s) {
    BK.applyTheme(document.documentElement, s.theme);
    engine?.setSettings(options(s));
    update();
  }
  settings.subscribe(apply);
  settings.load().then(result => apply(result.settings));
  update();
  return { publish };
}
