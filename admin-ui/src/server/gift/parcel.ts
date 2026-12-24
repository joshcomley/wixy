// The four side panels turn around their own bottom edges in an orthographic projection.
// t is the idle clock in seconds and s is elapsed time since the tap (zero while wrapped).
export function createParcel(root: ShadowRoot) {
  const $ = (id: string) => root.getElementById(id)!;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  function ease(x: number) {
    x = clamp(x);
    return x * x * (3 - 2 * x);
  }
  function tf(node: Element, s: string) {
    node.setAttribute("transform", s);
  }
  // A fixed seed keeps the same marker strokes on both screens and on replay.
  let penSeed = 231;
  function random() {
    penSeed = (penSeed * 16807) % 2147483647;
    return penSeed / 2147483647;
  }
  function marker(id: string, paper: string, ink: string, angle: number) {
    let strokes = "";
    for (let y = -6; y < 220; y += 4 + random() * 3.6) {
      const width = 4.2 + random() * 4.6;
      const dark = 0.48 + random() * 0.46;
      const d = 3 + random() * 13;
      strokes += `<path d="M-10 ${y} Q51 ${y - d} 95 ${y + 1} T227 ${y - 3}" stroke="${ink}" stroke-opacity="${dark}" stroke-width="${width}"/>`;
      if (random() > 0.48)
        strokes += `<path d="M${random() * 115} ${y - 2}l${70 * random() + 13} ${random() * 5 - 3}" stroke="#fff4d3" stroke-opacity=".36" stroke-width="1.35"/>`;
    }
    $("pens").insertAdjacentHTML(
      "beforeend",
      `<pattern id="${id}" width="210" height="210" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})"><rect width="210" height="210" fill="${paper}"/><g fill="none" stroke-linecap="round" opacity="${id === "yellow" ? 1 : 0.16}">${strokes}</g></pattern>`,
    );
  }
  marker("red", "#f75d57", "#ee393c", -51);
  marker("pink", "#ff8073", "#ff5c50", -29);
  marker("wine", "#d7424a", "#c22536", -63);
  marker("yellow", "#fff6ac", "#ffbd20", -47);
  marker("paper", "#ffdeb0", "#ffc986", -43);
  // Project each side around its bottom edge, back faces first.
  const faces = (
    [
      [-120, 80, 68, -45, -123, -19, 0.045],
      [-52, 35, 172, 27, 49, -32, 0],
      [52, 107, 68, -45, 123, 19, 0.09],
      [-120, 80, 172, 27, -49, 32, 0.135],
    ] as const
  ).map(([x, y, dx, dy, px, py, delay], i) => {
    const node = root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "g");
    const w = i % 2 === 0 ? 94 : 172;
    const panel = `M-1-122 Q${w * 0.3}-119 ${w * 0.53}-123 L${w + 1}-125 Q${w - 2}-70 ${w + 1} 1 Q${w * 0.65}-2 ${w * 0.43} 1 L-2 2 Q2-49-1-122Z`;
    const bandPath = `M${w / 2 - 17}-123 q22 2 35-1 l-2 53 4 72 q-18-3-37 0 l1-41 -3-31Z`;
    node.innerHTML = `<path d="${panel}" fill="url(#${w === 94 ? "wine" : "red"})"/>
 <path stroke-width="1.6" fill="none" d="M3-118l-1 23 M6-3l18 1 M${w - 4}-30l3 35"/>
 <path stroke="none" d="M0-118L${w}-119v12Q65-103 0-113Z" fill="#6e2435"/>
 <path d="${bandPath}" fill="url(#yellow)"/>
 <path d="${panel}" fill="url(#paper)" stroke-width="3.6"/>`;
    $("walls").append(node);
    const shadow = node.children[2] as SVGPathElement;
    const ribbon = node.children[3] as SVGPathElement;
    const inside = node.children[4] as SVGPathElement;
    return (s: number) => {
      const a = (ease((s - 0.73 - delay) / 0.56) * Math.PI) / 2;
      const u = (-px * Math.sin(a)) / 124,
        v = Math.cos(a) - (py * Math.sin(a)) / 124;
      tf(node, `matrix(${dx / w} ${dy / w} ${u} ${v} ${x} ${y})`);
      inside.style.opacity = i < 2 || v * dx < u * dy ? "1" : "0";
      shadow.style.opacity = String(0.4 * (1 - ease((s - 0.32) / 0.2)));
      tf(
        ribbon,
        `translate(${(i === 2 ? 1 : -1) * 108 * ease((s - 0.16) / 0.46)} ${60 * ease((s - 0.16) / 0.46)}) rotate(${(i === 2 ? 1 : -1) * 75 * ease((s - 0.16) / 0.46)} ${w / 2} 0)`,
      );
      ribbon.style.opacity = String(1 - ease((s - 0.35) / 0.23));
    };
  });
  $("walls").insertAdjacentHTML(
    "afterbegin",
    '<path d="M-120 80 52 107 120 62-52 35Z" fill="url(#paper)" stroke="#31222a"/>',
  );
  return function animateBox(t: number, s: number) {
    $("rays").style.opacity = String((0.6 + 0.38 * Math.sin(t * 4)) * (1 - ease(s / 0.26)));
    const settle = ease(s / 0.25),
      fold = ease((s - 0.52) / 0.94),
      pop = ease(s / 0.49),
      lift = ease((s - 0.37) / 0.52);
    const jiggle = Math.pow(Math.max(0, Math.cos(t * 2)), 10) * Math.sin(t * 23);
    const dy = (1 - settle) * (-7 + Math.sin(t * 2.7) * 8) + fold * 83;
    tf(
      $("parcel"),
      `translate(0 ${dy}) rotate(${(1 - settle) * (2 * Math.sin(t * 2.7) + 4 * jiggle)}) scale(${1 - 0.45 * fold})`,
    );
    $("shadow").style.opacity = String(0.58 + dy * 0.003);
    for (const draw of faces) draw(s);
    tf($("lid"), `translate(${lift * 101} ${-lift * 162}) rotate(${lift * 32})`);
    $("lid").style.opacity = String(1 - ease((s - 0.59) / 0.22));
    tf($("bow"), `translate(${-92 * pop} ${-79 - pop * 115}) rotate(${-60 * pop}) scale(${1 + pop * 0.24})`);
    $("bow").style.opacity = String(1 - ease((s - 0.22) / 0.25));
    $("bands").style.opacity = String(1 - ease(s / 0.24));
    $("tag").style.opacity = String(1 - ease(s / 0.35));
    tf($("tag"), `translate(${83 * pop} ${-58 * pop}) rotate(${pop * 37})`);
  };
}
