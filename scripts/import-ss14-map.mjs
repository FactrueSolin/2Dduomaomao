/**
 * Imports the SS14 Saltern station map (MIT) into shared/src/maps/saltern.ts.
 *
 * Source format (map format 7, verified against current master — NOT the old
 * wiki "Map Format" page): tilemap ids -> names; tile data lives in the grid
 * entity's MapGrid component chunks ("x,y" keys, 16x16 tiles, version 7 =
 * uint16 LE tile id + 5 metadata bytes per tile). Walls/doors are entities
 * with Transform tile coordinates, grouped under top-level `proto:` entries.
 *
 * Run: node scripts/import-ss14-map.mjs [path-to-yml]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';

const SRC = process.argv[2] ?? 'scripts/data/saltern.yml';
const OUT = 'shared/src/maps/saltern.ts';
const CHUNK = 16;
const BYTES_PER_TILE = 7;

// 0 = wall/void, 1 = floor, 2 = maintenance tunnel floor.
// Walls come from wall ENTITIES (marked below), not from plating tiles:
// open wall gaps without an airlock entity sit on plating and must stay
// walkable, otherwise rooms get sealed shut.
const classify = (name) => {
  if (name.startsWith('FloorTechMaint')) return 2;
  if (name.startsWith('Floor')) return 1;
  if (name.startsWith('Plating') || name === 'Underplating') return 1;
  return 0; // Space, Lattice, ...
};

const doc = YAML.parse(readFileSync(SRC, 'utf8'));
const tileNames = doc.tilemap;
const gridUid = doc.grids[0];

let chunks = null;
const doors = [];
const walls = [];
for (const group of doc.entities ?? []) {
  for (const ent of group.entities ?? []) {
    const comps = ent.components ?? [];
    const mg = comps.find((c) => c.type === 'MapGrid');
    if (mg) chunks = mg.chunks;
    const tr = comps.find((c) => c.type === 'Transform');
    if (!tr || tr.parent !== gridUid || tr.pos === undefined) continue;
    const [x, y] = String(tr.pos).split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (/^(Airlock|Firelock|Windoor|Door)/.test(group.proto)) doors.push([x, y]);
    else if (/^Wall(Solid|Reinforced)/.test(group.proto)) walls.push([x, y]);
  }
}
if (!chunks) throw new Error('MapGrid component not found');

// --- decode chunks into a tile-class map -----------------------------------
const cells = new Map();
let minCx = Infinity, maxCx = -Infinity, minCy = Infinity, maxCy = -Infinity;
for (const ch of Object.values(chunks)) {
  const [cx, cy] = String(ch.ind).split(',').map(Number);
  minCx = Math.min(minCx, cx); maxCx = Math.max(maxCx, cx);
  minCy = Math.min(minCy, cy); maxCy = Math.max(maxCy, cy);
  if (ch.version !== 7) throw new Error(`unsupported chunk version ${ch.version}`);
  const buf = Buffer.from(ch.tiles, 'base64');
  for (let i = 0; i < CHUNK * CHUNK; i++) {
    const id = buf.readUInt16LE(i * BYTES_PER_TILE);
    const tx = cx * CHUNK + (i % CHUNK);
    const ty = cy * CHUNK + Math.floor(i / CHUNK);
    cells.set(`${tx},${ty}`, classify(tileNames[id] ?? 'Space'));
  }
}
const cols = (maxCx - minCx + 1) * CHUNK;
const rows = (maxCy - minCy + 1) * CHUNK;
const grid = new Uint8Array(cols * rows); // 0 = wall by default
const at = (tx, ty) => [tx - minCx * CHUNK, ty - minCy * CHUNK];
for (const [key, cls] of cells) {
  const [tx, ty] = key.split(',').map(Number);
  const [gx, gy] = at(tx, ty);
  grid[gy * cols + gx] = cls;
}

// --- walls are entities standing on tiles; doors must carve openings -------
let wallMarks = 0;
for (const [x, y] of walls) {
  const [gx, gy] = at(Math.floor(x), Math.floor(y));
  if (gx >= 0 && gx < cols && gy >= 0 && gy < rows && grid[gy * cols + gx] !== 0) {
    grid[gy * cols + gx] = 0;
    wallMarks++;
  }
}
let doorCarves = 0;
for (const [x, y] of doors) {
  const [gx, gy] = at(Math.floor(x), Math.floor(y));
  if (gx >= 0 && gx < cols && gy >= 0 && gy < rows && grid[gy * cols + gx] === 0) {
    grid[gy * cols + gx] = 1;
    doorCarves++;
  }
}

// --- connectivity -----------------------------------------------------------
const isFloor = (i) => grid[i] !== 0;
const components = [];
const seen = new Uint8Array(cols * rows);
for (let start = 0; start < grid.length; start++) {
  if (!isFloor(start) || seen[start]) continue;
  const queue = [start];
  seen[start] = 1;
  const members = [];
  while (queue.length) {
    const i = queue.pop();
    members.push(i);
    const x = i % cols, y = Math.floor(i / cols);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (isFloor(ni) && !seen[ni]) { seen[ni] = 1; queue.push(ni); }
    }
  }
  components.push(members);
}
components.sort((a, b) => b.length - a.length);
const main = components[0];
const mainSet = new Set(main);

// Unreachable pockets (sealed closets, solar-panel plating strips outside the
// hull) would render as fake walkable floor; fold them into wall.
let pruned = 0;
for (const comp of components.slice(1)) {
  if (comp.length >= 20) continue;
  for (const i of comp) {
    grid[i] = 0;
    pruned++;
  }
}
let floorTotal = 0;
for (const v of grid) if (v !== 0) floorTotal++;

// --- spawns: seeker near the hub centroid, hiders spread by farthest-point --
const centerOf = (i) => [(i % cols) + 0.5, Math.floor(i / cols) + 0.5];
let cx = 0, cy = 0;
for (const i of main) { cx += i % cols; cy += Math.floor(i / cols); }
cx /= main.length; cy /= main.length;
const normalFloor = main.filter((i) => grid[i] === 1);
const dist2 = (i, x, y) => {
  const [px, py] = centerOf(i);
  return (px - x) ** 2 + (py - y) ** 2;
};
let seeker = normalFloor[0];
for (const i of normalFloor) if (dist2(i, cx, cy) < dist2(seeker, cx, cy)) seeker = i;
const hiders = [];
const chosen = [seeker];
for (let k = 0; k < 5; k++) {
  let best = -1, bestScore = -1;
  for (const i of normalFloor) {
    let minD = Infinity;
    for (const c of chosen) minD = Math.min(minD, dist2(i, ...centerOf(c)));
    if (minD > bestScore) { bestScore = minD; best = i; }
  }
  hiders.push(best);
  chosen.push(best);
}
const tileOf = (i) => [i % cols, Math.floor(i / cols)];
const spawns = { seeker: tileOf(seeker), hiders: hiders.map(tileOf) };

// --- report -----------------------------------------------------------------
const counts = [0, 0, 0];
for (const v of grid) counts[v]++;
console.log(`bounds: ${cols}x${rows} tiles (chunks ${minCx},${minCy} .. ${maxCx},${maxCy})`);
console.log(`tiles: wall=${counts[0]} floor=${counts[1]} maint=${counts[2]}`);
console.log(`entities: doors=${doors.length} (carved ${doorCarves}), walls=${walls.length} (marked ${wallMarks})`);
console.log(`components: ${components.length}, sizes: ${components.slice(0, 6).map((c) => c.length).join(', ')}`);
console.log(`pruned unreachable tiles: ${pruned}`);
for (const comp of components.slice(1, 4)) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of comp) {
    x0 = Math.min(x0, i % cols); x1 = Math.max(x1, i % cols);
    y0 = Math.min(y0, Math.floor(i / cols)); y1 = Math.max(y1, Math.floor(i / cols));
  }
  console.log(`  stray component bbox: x ${x0}..${x1}, y ${y0}..${y1}`);
}
console.log(`main coverage: ${(main.length / floorTotal * 100).toFixed(1)}% of floor`);
console.log('spawns:', JSON.stringify(spawns));
for (const h of hiders) {
  if (!mainSet.has(h)) throw new Error('hider spawn outside main component');
}
if (main.length / floorTotal < 0.9) {
  throw new Error('main component covers <90% of floor — door carving insufficient');
}

// --- emit -------------------------------------------------------------------
const b64 = Buffer.from(grid).toString('base64');
const header = `// Generated by scripts/import-ss14-map.mjs — DO NOT EDIT BY HAND.
// Map layout data derived from space-wizards/space-station-14
// Resources/Maps/saltern.yml, MIT License (c) Space Wizards Federation
// contributors. See LICENSE-SS14-MAP.md and README.md for attribution.
// Grid values: 0 = wall/void, 1 = floor, 2 = maintenance tunnel floor.
`;
const body = `export const SALTERN = {
  tile: 20,
  cols: ${cols},
  rows: ${rows},
  grid: '${b64}',
  spawns: ${JSON.stringify(spawns)},
} as const;
`;
writeFileSync(OUT, header + body);
console.log(`wrote ${OUT} (${(b64.length / 1024).toFixed(0)} KiB base64)`);
