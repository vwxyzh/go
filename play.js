(() => {
  'use strict';

  const Go = window.Go;
  const byId = (id) => document.getElementById(id);
  const board = byId('board');
  const lines = byId('board-lines');
  const grid = byId('intersections');
  const form = byId('setup-form');
  const hint = byId('board-hint');
  const undoButton = byId('undo-button');
  const passButton = byId('pass-button');
  const scoringPanel = byId('scoring-panel');
  const rulesDialog = byId('rules-dialog');
  const files = 'ABCDEFGHJKLMNOPQRST';
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const storageKey = 'yijian-go-v1';
  const defaults = { size: 9, color: Go.BLACK, level: 'standard' };
  const colors = { [Go.BLACK]: '黑棋', [Go.WHITE]: '白棋' };
  const levels = { relaxed: '入门', standard: '标准' };
  const errors = {
    occupied: '这个点已有棋子，请换个位置。',
    suicide: '在这里落子没有气，不能下在这里。',
    ko: '不能让棋盘回到之前的局面，请换个位置。',
  };

  let { settings, game, phase, marked } = load() ?? {
    settings: defaults, game: new Go.Game(defaults.size), phase: 'play', marked: new Set(),
  };
  let cells = [];
  let cursor = 0;
  let computerTimer = null;

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      const config = saved?.settings;
      if (!Go.SIZES.includes(config?.size) || ![Go.BLACK, Go.WHITE].includes(config.color)
          || !Object.hasOwn(levels, config.level) || !Array.isArray(saved.moves)) return null;

      const restored = new Go.Game(config.size);
      for (const move of saved.moves) {
        if (!(move === null ? restored.pass() : restored.play(move)).ok) return null;
      }
      const restoredPhase = restored.ended ? (saved.phase === 'result' ? 'result' : 'review') : 'play';
      const restoredMarks = new Set();
      if (restored.ended && Array.isArray(saved.marked)) {
        for (const index of saved.marked) {
          if (!Number.isInteger(index)) continue;
          for (const stone of restored.stonesAt(index)) restoredMarks.add(stone);
        }
      }
      return { settings: config, game: restored, phase: restoredPhase, marked: restoredMarks };
    } catch {
      return null;
    }
  }

  function save() {
    try {
      const moves = game.history.slice(1).map(({ move }) => move.index);
      localStorage.setItem(storageKey, JSON.stringify({ settings, moves, phase, marked: [...marked] }));
    } catch {
      // A browser that blocks local storage can still play normally.
    }
  }

  function setText(id, value) {
    const node = byId(id);
    const text = String(value);
    if (node.textContent !== text) node.textContent = text;
  }

  function svg(name, attrs, text) {
    const element = document.createElementNS(svgNamespace, name);
    for (const [property, value] of Object.entries(attrs)) element.setAttribute(property, value);
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function coordinate(index) {
    return `${files[index % game.size]}${game.size - Math.floor(index / game.size)}`;
  }

  function buildBoard() {
    const { size } = game;
    const margin = 110;
    const far = 1000 - margin;
    const span = far - margin;
    const step = span / (size - 1);
    const axes = Array.from({ length: size }, (_, index) => margin + step * index);
    const gridPath = axes.slice(1, -1).map((axis) => `M${axis} ${margin}V${far}M${margin} ${axis}H${far}`).join('');
    const drawing = [
      svg('path', { class: 'grid-line', d: gridPath }),
      svg('rect', { class: 'grid-edge', x: margin, y: margin, width: span, height: span }),
    ];
    const corner = size === 9 ? 2 : 3;
    const opposite = size - 1 - corner;
    const middle = (size - 1) / 2;
    const stars = [[corner, corner], [corner, opposite], [opposite, corner], [opposite, opposite], [middle, middle]];
    if (size === 19) stars.push([middle, corner], [middle, opposite], [corner, middle], [opposite, middle]);
    for (const [x, y] of stars) {
      drawing.push(svg('circle', { class: 'grid-star', cx: axes[x], cy: axes[y], r: size === 19 ? 4.5 : 5.5 }));
    }
    for (let index = 0; index < size; index++) {
      const point = axes[index];
      const label = { class: 'grid-coordinate' };
      drawing.push(
        svg('text', { ...label, x: point, y: 54 }, files[index]),
        svg('text', { ...label, x: point, y: 946 }, files[index]),
        svg('text', { ...label, x: 54, y: point }, size - index),
        svg('text', { ...label, x: 946, y: point }, size - index),
      );
    }
    lines.replaceChildren(...drawing);
    board.style.setProperty('--size', size);
    board.style.setProperty('--grid-inset', `${(margin - step / 2) / 10}%`);
    grid.setAttribute('aria-label', `${size} 路棋盘`);

    cells = [];
    const rows = [];
    for (let row = 0; row < size; row++) {
      const rowNode = document.createElement('div');
      rowNode.className = 'grid-row';
      rowNode.setAttribute('role', 'row');
      for (let col = 0; col < size; col++) {
        const cell = document.createElement('div');
        cell.className = 'grid-cell';
        cell.setAttribute('role', 'gridcell');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'intersection';
        button.dataset.index = row * size + col;
        button.tabIndex = -1;
        cell.append(button);
        rowNode.append(cell);
        cells.push(button);
      }
      rows.push(rowNode);
    }
    grid.replaceChildren(...rows);
    cursor = middle * size + middle;
    cells[cursor].tabIndex = 0;
  }

  function setCursor(index) {
    if (index === cursor) return;
    cells[cursor].tabIndex = -1;
    cells[index].tabIndex = 0;
    cursor = index;
  }

  function setHint(text, error = false) {
    setText('board-hint', text);
    hint.classList.toggle('is-error', error);
  }

  function canUndo() {
    return game.history.some(({ move }) => move?.color === settings.color);
  }

  function isHumanTurn() {
    return phase === 'play' && game.toPlay === settings.color;
  }

  function resultText(score) {
    if (!score.winner) return '双方平局。';
    return `${score.winner === settings.color ? '你赢了' : '电脑获胜'}，领先 ${score.margin} 分。`;
  }

  function render() {
    const playing = phase === 'play';
    const reviewing = phase === 'review';
    const human = settings.color;
    const computer = 3 - human;
    const humanTurn = isHumanTurn();
    const thinking = playing && !humanTurn;
    const { move, captures } = game.last;
    const score = playing ? null : Go.score(game, marked);
    const turnStone = byId('turn-stone');

    board.dataset.mode = humanTurn ? 'play' : reviewing ? 'review' : 'idle';
    board.dataset.color = human;
    if (playing) turnStone.dataset.stone = game.toPlay;
    else delete turnStone.dataset.stone;
    turnStone.toggleAttribute('data-thinking', thinking);

    if (thinking) {
      setText('turn-heading', '电脑思考中');
      setText('turn-detail', `${colors[computer]} · ${levels[settings.level]}`);
      setHint('电脑落子后轮到你');
    } else if (humanTurn) {
      setText('turn-heading', '轮到你了');
      setText('turn-detail', game.turns === 0 ? '你执黑，先落子'
        : move?.index === null ? '电脑停了一手' : `你执${colors[human]}，请选择落点`);
      setHint('点击交叉点落子');
    } else {
      setText('turn-heading', reviewing ? '终局计分' : '对局结束');
      setText('turn-detail', reviewing ? '双方已停一手' : resultText(score));
      setHint(reviewing ? '点选棋子标记死子' : '可调整计分或开始新局');
    }

    setText('board-size', `${game.size} 路`);
    setText('move-count', playing ? `第 ${game.turns + 1} 手` : `共 ${game.turns} 手`);
    setText('last-move', move ? `上手：${colors[move.color]} ${move.index === null ? '停一手' : coordinate(move.index)}` : '暂无落子');
    setText('match-state', playing ? '进行中' : reviewing ? '计分中' : '已结束');
    byId('match-state').toggleAttribute('data-complete', !playing);
    byId('human-player').classList.toggle('is-current', humanTurn);
    byId('computer-player').classList.toggle('is-current', thinking);
    byId('human-stone').dataset.stone = human;
    byId('computer-stone').dataset.stone = computer;
    setText('human-color', `${colors[human]} · ${human === Go.BLACK ? '先行' : '后行'}`);
    setText('computer-color', `${colors[computer]} · ${levels[settings.level]}`);
    setText('human-captures', captures[human]);
    setText('computer-captures', captures[computer]);
    undoButton.disabled = !canUndo();
    passButton.disabled = !humanTurn;

    for (let index = 0; index < cells.length; index++) {
      const cell = cells[index];
      const stone = game.board[index];
      const dead = marked.has(index);
      const owner = score?.owners[index];
      if (stone) cell.dataset.stone = stone;
      else delete cell.dataset.stone;
      if (!stone && owner) cell.dataset.territory = owner;
      else delete cell.dataset.territory;
      cell.toggleAttribute('data-dead', dead);
      cell.toggleAttribute('data-last', move?.index === index);
      const label = `${coordinate(index)}，${stone ? colors[stone] : owner ? `${colors[owner]}地` : '空点'}${dead ? '，死子' : ''}`;
      if (cell.getAttribute('aria-label') !== label) cell.setAttribute('aria-label', label);
      cell.setAttribute('aria-disabled', !(humanTurn || (reviewing && stone)));
    }

    scoringPanel.hidden = playing;
    if (!score) return;
    setText('score-heading', reviewing ? '终局计分' : '对局结果');
    setText('score-intro', reviewing ? '在棋盘上点选棋子，标记或取消标记整串死子。' : resultText(score));
    setText('black-total', score.black.total);
    setText('white-total', score.white.total);
    setText('black-breakdown', `活子 ${score.black.stones} + 地 ${score.black.territory}`);
    setText('white-breakdown', `活子 ${score.white.stones} + 地 ${score.white.territory} + 贴 ${Go.KOMI}`);
    setText('score-note', `死子 ${marked.size} 颗 · 中立点 ${score.neutral} 个`);
    setText('score-button', reviewing ? '确认结果' : '调整死子');
  }

  function cancelComputer() {
    clearTimeout(computerTimer);
    computerTimer = null;
  }

  function scheduleComputer() {
    if (computerTimer !== null || phase !== 'play' || isHumanTurn()) return;
    const current = game;
    computerTimer = setTimeout(() => {
      computerTimer = null;
      if (game !== current || phase !== 'play' || isHumanTurn()) return;
      const choice = Go.chooseMove(game, settings.level);
      if (choice === null) game.pass();
      else game.play(choice);
      commit();
    }, 280);
  }

  function commit() {
    if (phase === 'play' && game.ended) phase = 'review';
    render();
    save();
    scheduleComputer();
  }

  grid.addEventListener('focusin', ({ target }) => {
    if (target.classList.contains('intersection')) setCursor(Number(target.dataset.index));
  });

  grid.addEventListener('keydown', (event) => {
    if (!event.target.classList.contains('intersection')) return;
    const { size } = game;
    let row = Math.floor(cursor / size);
    let col = cursor % size;
    switch (event.key) {
      case 'ArrowLeft': col = Math.max(0, col - 1); break;
      case 'ArrowRight': col = Math.min(size - 1, col + 1); break;
      case 'ArrowUp': row = Math.max(0, row - 1); break;
      case 'ArrowDown': row = Math.min(size - 1, row + 1); break;
      case 'Home': col = 0; if (event.ctrlKey) row = 0; break;
      case 'End': col = size - 1; if (event.ctrlKey) row = size - 1; break;
      default: return;
    }
    event.preventDefault();
    setCursor(row * size + col);
    cells[cursor].focus({ preventScroll: true });
  });

  grid.addEventListener('click', (event) => {
    const cell = event.target.closest('.intersection');
    if (!cell) return;
    const index = Number(cell.dataset.index);
    setCursor(index);

    if (phase === 'review' && game.board[index]) {
      const remove = marked.has(index);
      for (const stone of game.stonesAt(index)) {
        if (remove) marked.delete(stone);
        else marked.add(stone);
      }
      commit();
    } else if (isHumanTurn()) {
      const move = game.play(index);
      if (move.ok) commit();
      else setHint(errors[move.reason] ?? '不能在这个点落子。', true);
    }
  });

  undoButton.addEventListener('click', () => {
    if (!canUndo()) return;
    cancelComputer();
    let removed;
    do {
      removed = game.undo();
    } while (removed.color !== settings.color);
    marked.clear();
    phase = 'play';
    commit();
  });

  passButton.addEventListener('click', () => {
    if (!isHumanTurn()) return;
    game.pass();
    commit();
  });

  byId('resume-button').addEventListener('click', () => {
    if (phase === 'play') return;
    game.undo();
    game.undo();
    marked.clear();
    phase = 'play';
    commit();
  });

  byId('score-button').addEventListener('click', () => {
    if (phase === 'play') return;
    phase = phase === 'review' ? 'result' : 'review';
    commit();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const values = new FormData(form);
    settings = { size: Number(values.get('size')), color: Number(values.get('color')), level: values.get('level') };
    cancelComputer();
    game = new Go.Game(settings.size);
    phase = 'play';
    marked.clear();
    buildBoard();
    commit();
  });

  byId('rules-button').addEventListener('click', () => rulesDialog.showModal());

  form.elements.namedItem('size').value = String(settings.size);
  form.elements.namedItem('level').value = settings.level;
  form.elements.namedItem('color').value = String(settings.color);
  buildBoard();
  commit();
})();
