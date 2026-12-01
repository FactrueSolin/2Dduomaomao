import { PNG } from 'pngjs';
import {
  COLS,
  ROWS,
  WORLD_H,
  WORLD_W,
  RULES,
  isMaintTile,
  isWallTile,
  drawSpawns,
} from '@hideseek/shared';

/**
 * Renders the whole map to a PNG for visual inspection (GET /debug/map.png).
 * Spawns are rolled randomly per round, so the markers show ONE fresh sample
 * draw (red = seeker, green = hiders, full room) re-rolled on every render.
 */
export function renderMapPng(scale = 10): Buffer {
  const width = COLS * scale;
  const height = ROWS * scale;
  const png = new PNG({ width, height });

  const wall = [30, 41, 59];
  const floor = [241, 245, 249];
  const floorLine = [226, 232, 240];
  const maint = [253, 230, 138];

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const col = Math.floor(px / scale);
      const row = Math.floor(py / scale);
      const isWall = isWallTile(col, row);
      let rgb = isWall ? wall : isMaintTile(col, row) ? maint : floor;
      if (!isWall && (px % scale === 0 || py % scale === 0)) {
        rgb = floorLine;
      }
      const idx = (py * width + px) * 4;
      png.data[idx] = rgb[0];
      png.data[idx + 1] = rgb[1];
      png.data[idx + 2] = rgb[2];
      png.data[idx + 3] = 255;
    }
  }

  const dot = (x: number, y: number, r: number, rgb: number[]) => {
    for (let py = Math.max(0, Math.floor(y - r)); py <= Math.min(height - 1, Math.ceil(y + r)); py++) {
      for (let px = Math.max(0, Math.floor(x - r)); px <= Math.min(width - 1, Math.ceil(x + r)); px++) {
        if ((px - x) ** 2 + (py - y) ** 2 <= r * r) {
          const idx = (py * width + px) * 4;
          png.data[idx] = rgb[0];
          png.data[idx + 1] = rgb[1];
          png.data[idx + 2] = rgb[2];
          png.data[idx + 3] = 255;
        }
      }
    }
  };

  const toPx = (p: { x: number; y: number }) => ({
    x: (p.x / WORLD_W) * width,
    y: (p.y / WORLD_H) * height,
  });
  const spawns = drawSpawns(RULES.maxHiders);
  const s = toPx(spawns.seeker);
  dot(s.x, s.y, scale * 0.3, [239, 68, 68]);
  for (const h of spawns.hiders) {
    const p = toPx(h);
    dot(p.x, p.y, scale * 0.3, [16, 185, 129]);
  }

  return PNG.sync.write(png);
}
