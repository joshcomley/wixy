// Paint the forest once per resize. Snow and the short burst of stars share the foreground.
export function createSky(sky: HTMLCanvasElement, stage: HTMLElement) {
  const landscape = document.createElement("canvas");
  const ctx = sky.getContext("2d");
  const c = landscape.getContext("2d");
  if (!ctx || !c) return null;
  let W = 0,
    H = 0,
    U = 1;
  const resize = () => {
    const scale = Math.min(2, devicePixelRatio);
    W = sky.clientWidth;
    H = sky.clientHeight;
    U = stage.clientWidth / 400;
    sky.width = landscape.width = W * scale;
    sky.height = landscape.height = H * scale;
    c.scale(scale, scale);
    let seed = 71;
    function rand() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    const halo = c.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, 230 * U);
    halo.addColorStop(0, "#ffd06b52");
    halo.addColorStop(1, "#ffdf8f00");
    c.fillStyle = halo;
    c.fillRect(0, 0, W, H);
    for (const [i, color] of ["#215060", "#123548", "#071e32"].entries()) {
      c.fillStyle = color;
      for (let x = -10; x < W + 30; ) {
        const edge = Math.min(1, Math.abs(x - W * 0.5) / (W * 0.49));
        const h = (0.12 + edge ** 2 * 0.39) * H * (0.33 + rand() * 0.67) * (1 + i * 0.21);
        const y = H * (0.8 + i * 0.087) + H * 0.12 * (1 - edge);
        c.fillRect(x - h * 0.028, y - h * 0.22, h * 0.056, h);
        for (let j = 0; j < 9; j++) {
          const a = h * (0.038 + j * 0.024) * (0.92 + rand() * 0.24),
            b = y - h + j * h * 0.1;
          c.beginPath();
          c.moveTo(x, b);
          for (const dir of [1, -1]) {
            c.quadraticCurveTo(x + dir * a * 0.57, b + h * 0.16, x + dir * a, b + h * 0.21);
            c.lineTo(x + dir * a * 0.47, b + h * 0.188);
            c.lineTo(x + dir * a * 0.6, b + h * 0.222);
            c.lineTo(x, b + h * 0.19);
            c.lineTo(x, b);
          }
          c.fill();
        }
        if (i === 2 && h > 110) {
          for (let k = 0; k < 18; k++) {
            const f = rand() * 0.68 + 0.24;
            c.save();
            c.fillStyle = "#ffdf94";
            c.shadowColor = "#ffb645";
            c.shadowBlur = 9;
            c.beginPath();
            c.arc(x + (0.5 - rand()) * 0.32 * f * h, y - h + f * h, rand() * 1.6 + 0.6, 0, 7);
            c.fill();
            c.restore();
          }
        }
        x += h * (0.13 + 0.2 * rand()) + 3;
      }
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  };
  const motes = Array.from({ length: 190 }, (): [number, number, number] => [
    Math.random(),
    Math.random(),
    Math.random(),
  ]);
  const sparks = motes.slice(0, 72);
  const star = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r * 0.7, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r * 0.7, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.fill();
  };
  const draw = (t: number, s: number) => {
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(landscape, 0, 0, W, H);
    for (const [a, b, c] of motes) {
      ctx.fillStyle = "#ddf5ff";
      ctx.globalAlpha = 0.18 + 0.72 * c;
      ctx.beginPath();
      ctx.arc(W * a + 8 * Math.sin(t + b * 19), (H * b + t * (4 + 15 * c)) % H, 0.35 + 1.35 * c, 0, 7);
      ctx.fill();
    }
    ctx.fillStyle = "#ffe69f";
    for (const [x, y, r] of [
      [-154, -103, 10],
      [145, -53, 8],
      [114, -139, 5],
      [-155, 48, 6],
      [137, 84, 12],
      [-83, 115, 6],
      [-103, -154, 4],
      [164, -119, 4],
      [-128, -30, 4],
    ] as const) {
      ctx.globalAlpha = 0.65 + 0.35 * Math.sin(x + t * 3);
      star(W / 2 + x * U, H / 2 + y * U, r * U);
    }
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(U, U);
    if (s > 0.74 && s < 2.36)
      for (const [a, b, c] of sparks) {
        const p = (s - 0.74 - c * 0.27) / 1.35;
        if (p <= 0 || p >= 1) continue;
        ctx.globalAlpha = Math.sin(Math.PI * p);
        const x = (a - 0.5) * (65 + 490 * p),
          y = 48 - (500 + 500 * b) * p + 770 * p * p;
        ctx.fillStyle = b > 0.4 ? "#ffe898" : "#fff";
        star(x, y, 2 + c * 6);
      }
    ctx.restore();
    ctx.globalAlpha = 1;
  };
  return { resize, draw };
}
