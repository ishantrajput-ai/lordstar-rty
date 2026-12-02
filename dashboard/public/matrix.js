// Pixel-matrix backdrop: a field of squares that thins out toward the top, drawn once on a canvas.
// A few cells twinkle slowly. It costs almost nothing: the field is static, the twinkle touches ~10 cells
// every ~half second, and it stops when the tab is hidden or the user prefers reduced motion.
// (The GPU is shared with the local model, so this is deliberately not a heavy animation.)

const CELL = 21;
const GAP = 4;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pure and deterministic, so it can be tested: returns [{c, r, a}] cells; density grows toward the last row. */
export function buildField(cols, rows, seed = 7) {
  const rand = mulberry32(seed);
  const cells = [];
  for (let r = 0; r < rows; r++) {
    const density = Math.pow((r + 1) / rows, 1.9);
    for (let c = 0; c < cols; c++) {
      if (rand() > density * 0.96) continue;
      const bright = rand() < 0.055 * (0.4 + density);
      const a = bright ? 0.72 + rand() * 0.2 : Math.pow(rand(), 2.2) * 0.5 * (0.35 + density) + 0.03;
      cells.push({ c, r, a });
    }
  }
  return cells;
}

function start(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let cells = [];
  const rand = mulberry32(99);

  const paint = cell => {
    ctx.clearRect(cell.c * CELL, cell.r * CELL, CELL, CELL);
    ctx.fillStyle = `rgba(255,255,255,${cell.a.toFixed(3)})`;
    ctx.fillRect(cell.c * CELL, cell.r * CELL, CELL - GAP, CELL - GAP);
  };

  function layout() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cells = buildField(Math.ceil(w / CELL), Math.ceil(h / CELL));
    cells.forEach(paint);
  }

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 150);
  });
  layout();

  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (still) return;
  setInterval(() => {
    if (document.hidden || !cells.length) return;
    for (let i = 0; i < 10; i++) {
      const cell = cells[Math.floor(rand() * cells.length)];
      cell.a = rand() < 0.14 ? 0.75 + rand() * 0.2 : Math.pow(rand(), 2.2) * 0.5 + 0.03;
      paint(cell);
    }
  }, 480);
}

if (typeof document !== 'undefined') {
  const canvas = document.querySelector('canvas.matrix');
  if (canvas) start(canvas);
}
