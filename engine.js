(function (root) {
  'use strict';

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const KOMI = 7.5;
  const SIZES = Object.freeze([9, 13, 19]);
  const opponent = (color) => 3 - color;

  function makeNeighbors(size) {
    return Array.from({ length: size * size }, (_, index) => {
      const row = Math.floor(index / size);
      const col = index % size;
      const points = [];
      if (row > 0) points.push(index - size);
      if (row < size - 1) points.push(index + size);
      if (col > 0) points.push(index - 1);
      if (col < size - 1) points.push(index + 1);
      return points;
    });
  }

  function groupAt(board, neighbors, index) {
    const color = board[index];
    const stones = [index];
    const queued = new Set(stones);
    const liberties = new Set();

    for (const stone of stones) {
      for (const next of neighbors[stone]) {
        if (board[next] === EMPTY) {
          liberties.add(next);
        } else if (board[next] === color && !queued.has(next)) {
          queued.add(next);
          stones.push(next);
        }
      }
    }
    return { stones, liberties };
  }

  function tryMove(board, neighbors, seen, index, color) {
    if (!Number.isInteger(index) || index < 0 || index >= board.length) {
      return { ok: false, reason: 'bounds' };
    }
    if (board[index] !== EMPTY) return { ok: false, reason: 'occupied' };

    const next = board.slice();
    next[index] = color;
    const captured = [];
    const checked = new Set();

    for (const point of neighbors[index]) {
      if (next[point] !== opponent(color) || checked.has(point)) continue;
      const group = groupAt(next, neighbors, point);
      for (const stone of group.stones) {
        checked.add(stone);
        if (group.liberties.size === 0) {
          next[stone] = EMPTY;
          captured.push(stone);
        }
      }
    }

    const group = groupAt(next, neighbors, index);
    if (group.liberties.size === 0) return { ok: false, reason: 'suicide' };
    const key = next.join('');
    if (seen.has(key)) return { ok: false, reason: 'ko' };

    return { ok: true, board: next, captured, key, group };
  }

  class Game {
    constructor(size = 9) {
      if (!SIZES.includes(size)) throw new RangeError('Unsupported board size');
      this.size = size;
      this.neighbors = makeNeighbors(size);
      const board = new Uint8Array(size * size);
      this.history = [{ board, move: null, toPlay: BLACK, passes: 0, captures: [0, 0, 0] }];
      this.seen = new Set([board.join('')]);
    }

    get last() { return this.history[this.history.length - 1]; }
    get board() { return this.last.board; }
    get toPlay() { return this.last.toPlay; }
    get ended() { return this.last.passes >= 2; }
    get turns() { return this.history.length - 1; }

    play(index) {
      if (this.ended) return { ok: false, reason: 'finished' };
      const color = this.toPlay;
      const result = tryMove(this.board, this.neighbors, this.seen, index, color);
      if (!result.ok) return result;

      const captures = this.last.captures.slice();
      captures[color] += result.captured.length;
      this.history.push({
        board: result.board,
        move: { index, color },
        toPlay: opponent(color),
        passes: 0,
        captures,
        key: result.key,
      });
      this.seen.add(result.key);
      return result;
    }

    pass() {
      if (this.ended) return { ok: false, reason: 'finished' };
      const { board, toPlay, passes, captures } = this.last;
      this.history.push({
        board,
        move: { index: null, color: toPlay },
        toPlay: opponent(toPlay),
        passes: passes + 1,
        captures,
      });
      return { ok: true };
    }

    undo() {
      if (this.turns === 0) return null;
      const { move, key } = this.history.pop();
      if (key !== undefined) this.seen.delete(key);
      return move;
    }

    stonesAt(index) {
      if (!this.board[index]) return [];
      return groupAt(this.board, this.neighbors, index).stones;
    }
  }

  function findArea(board, neighbors) {
    const owners = new Uint8Array(board.length);
    const sizes = new Uint16Array(board.length);
    const visited = new Uint8Array(board.length);
    const stones = [0, 0, 0];
    const territory = [0, 0, 0];

    for (let index = 0; index < board.length; index++) {
      if (board[index] !== EMPTY) {
        stones[board[index]]++;
      } else if (!visited[index]) {
        const region = [index];
        visited[index] = 1;
        let border = EMPTY;
        for (const point of region) {
          for (const next of neighbors[point]) {
            if (board[next] !== EMPTY) {
              border |= board[next];
            } else if (!visited[next]) {
              visited[next] = 1;
              region.push(next);
            }
          }
        }

        const owner = border === BLACK || border === WHITE ? border : EMPTY;
        territory[owner] += region.length;
        for (const point of region) {
          owners[point] = owner;
          sizes[point] = region.length;
        }
      }
    }
    return { owners, sizes, stones, territory };
  }

  function score(game, dead = [], komi = KOMI) {
    const board = game.board.slice();
    for (const index of dead) board[index] = EMPTY;
    const { owners, stones, territory } = findArea(board, game.neighbors);
    const black = { stones: stones[BLACK], territory: territory[BLACK], total: stones[BLACK] + territory[BLACK] };
    const white = { stones: stones[WHITE], territory: territory[WHITE], total: stones[WHITE] + territory[WHITE] + komi };
    const difference = black.total - white.total;
    return {
      black, white, owners, neutral: territory[EMPTY],
      winner: difference === 0 ? EMPTY : difference > 0 ? BLACK : WHITE,
      margin: Math.abs(difference),
    };
  }

  function indexGroups(board, neighbors) {
    const groups = Array(board.length);
    for (let index = 0; index < board.length; index++) {
      if (board[index] === EMPTY || groups[index]) continue;
      const group = groupAt(board, neighbors, index);
      for (const stone of group.stones) groups[stone] = group;
    }
    return groups;
  }

  function isEye(board, neighbors, size, index, color) {
    if (!neighbors[index].every((point) => board[point] === color)) return false;
    const row = Math.floor(index / size);
    const col = index % size;
    let diagonalCount = 0;
    let friendly = 0;
    for (const dy of [-1, 1]) {
      for (const dx of [-1, 1]) {
        const y = row + dy;
        const x = col + dx;
        if (y < 0 || x < 0 || y >= size || x >= size) continue;
        diagonalCount++;
        if (board[y * size + x] === color) friendly++;
      }
    }
    return friendly >= Math.min(diagonalCount, 3);
  }

  function localStones(board, size, row, col, color) {
    let friendly = 0;
    let hostile = 0;
    for (let y = Math.max(0, row - 3); y <= Math.min(size - 1, row + 3); y++) {
      for (let x = Math.max(0, col - 3); x <= Math.min(size - 1, col + 3); x++) {
        const distance = Math.abs(y - row) + Math.abs(x - col);
        const stone = board[y * size + x];
        if (distance === 0 || distance > 3 || !stone) continue;
        const weight = 0.55 * (4 - distance);
        if (stone === color) friendly += weight;
        else hostile += weight;
      }
    }
    return { friendly, hostile };
  }

  function chooseMove(game, level = 'standard', random = Math.random) {
    if (game.ended) return null;
    // Answer a second request to end play with a pass, not another cleanup move.
    if (game.last.move?.index === null && game.history[game.history.length - 3]?.move?.index === null) {
      return null;
    }

    const { board, neighbors, seen, size, toPlay: color } = game;
    const area = findArea(board, neighbors);
    const groups = indexGroups(board, neighbors);
    const opening = Math.max(0, 1 - game.turns / (size * 1.5));
    const idealLine = size === 9 ? 2 : 3;
    const relaxed = level === 'relaxed';
    let bestValue = -Infinity;
    let best = null;

    for (let index = 0; index < board.length; index++) {
      if (board[index] !== EMPTY || isEye(board, neighbors, size, index, color)) continue;
      const move = tryMove(board, neighbors, seen, index, color);
      if (!move.ok) continue;
      const liberties = move.group.liberties.size;
      const taken = move.captured.length;
      let saved = 0;
      let threatened = 0;
      let linked = 0;

      for (const group of new Set(neighbors[index].map((point) => groups[point]))) {
        if (!group) continue;
        if (board[group.stones[0]] === color) {
          linked++;
          if (group.liberties.size === 1 && liberties > 1) saved += group.stones.length;
        } else if (group.liberties.size === 2) {
          threatened += group.stones.length;
        }
      }

      const row = Math.floor(index / size);
      const col = index % size;
      const fromOuterRow = Math.min(row, size - 1 - row);
      const fromOuterCol = Math.min(col, size - 1 - col);
      const line = Math.min(fromOuterRow, fromOuterCol);
      const { friendly, hostile } = localStones(board, size, row, col, color);
      let value = 1 + Math.min(liberties, 6) * 0.44
        + Math.min(hostile, 3) * 0.85 + Math.min(friendly, 2) * 0.48
        - Math.max(0, friendly - 3) * 0.65 - (line === 0 ? 1.5 : line === 1 ? 0.45 : 0)
        + Math.max(0, linked - 1) * 0.9;
      value += opening * (4.8 - Math.abs(line - idealLine) * 1.65
        - Math.max(0, idealLine - line) * 0.7 - Math.abs(fromOuterRow + fromOuterCol - idealLine * 2) * 0.5
        - friendly * 0.85 - hostile * 0.45);
      value += taken ? 9 + Math.min(taken, 25) * 6 : 0;
      value += saved ? (relaxed ? 4 : 8) + Math.min(saved, 18) * (relaxed ? 1.9 : 3.5) : 0;
      value += Math.min(threatened, 5) * (relaxed ? 0.7 : 1.45);

      if (area.owners[index] === color && !taken && !saved) {
        if (area.sizes[index] <= 7) value -= 11;
        else if (area.sizes[index] <= 14) value -= 5.5;
      } else if (area.owners[index] === opponent(color) && area.sizes[index] <= 6 && !taken) {
        value -= 6;
      }
      if (liberties === 1) {
        const [lastLiberty] = move.group.liberties;
        const reply = tryMove(move.board, neighbors, seen, lastLiberty, opponent(color));
        if (reply.ok) value -= 9 + reply.captured.length * 6;
        else value -= 1.5;
      }

      if (value <= 0) continue;
      const ranked = value + (random() - 0.5) * (relaxed ? 7 : 0.95);
      if (ranked > bestValue) {
        bestValue = ranked;
        best = index;
      }
    }
    return best;
  }

  const Go = Object.freeze({ EMPTY, BLACK, WHITE, KOMI, SIZES, Game, score, chooseMove });
  if (typeof module === 'object' && module.exports) module.exports = Go;
  else root.Go = Go;
})(globalThis);
