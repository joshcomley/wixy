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
  // Project the four horizontal edges and each face's outward direction.
  const faces = (
    [
      [-52, 35, 172, 27, 49, -32, 0],
      [-120, 80, 68, -45, -123, -19, 0.045],
      [52, 107, 68, -45, 123, 19, 0.09],
      [-120, 80, 172, 27, -49, 32, 0.135],
    ] as const
  ).map(([x, y, dx, dy, px, py, delay], i) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const w = i % 2 === 0 ? 94 : 172;
    node.innerHTML = `<rect y="-124" width="${w}" height="124" fill="url(#${w === 94 ? "shade" : "red"})" stroke="#ff8274"/>
 <rect y="-124" width="${w}" height="124" fill="url(#print)" opacity=".8"/>
 <rect y="-124" width="${w}" height="16" fill="#520015" opacity=".4"/>
 <rect x="${(w - 35) / 2}" y="-124" width="35" height="124" fill="url(#gold)"/>
 <rect y="-124" width="${w}" height="124" fill="url(#red)" stroke="#ffd488" stroke-width="1.8"/>`;
    $("walls").append(node);
    const shadow = node.children[2] as SVGRectElement;
    const ribbon = node.children[3] as SVGRectElement;
    const inside = node.children[4] as SVGRectElement;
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
    '<path d="M-120 80 52 107 120 62-52 35Z" fill="#a61f26" stroke="#ffb557"/>',
  );
  return function animateBox(t: number, s: number) {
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
