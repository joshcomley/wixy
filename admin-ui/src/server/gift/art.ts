// Fixed, self-contained artwork. No chat data is interpolated into this template.
export const artwork = `<style>

:host{display:block}
*{box-sizing:border-box}
#close{position:absolute;top:max(env(safe-area-inset-top),8px);right:8px;width:44px;height:44px;font:28px/1 system-ui;border-radius:50%;background:#06192dcc}
button[hidden]{display:none}
[hidden]+.action span{pointer-events:none}

.gift{position:relative;display:grid;place-items:center;isolation:isolate;overflow:hidden;height:100dvh;color:#ffedbd;background:radial-gradient(ellipse at 50% 58%,#1c5260 0%,#0c3042 36%,#06192d 70%,#030d1e);font-family:Georgia,serif}
.sky{position:absolute;width:100%;height:100%;inset:0;pointer-events:none}
.stage{position:relative;width:min(100vw,78dvh,574px);aspect-ratio:4/5;container-type:inline-size;text-align:center}
.stage svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.to,.note,.action{position:absolute;width:100%;left:0;transition:opacity .32s;pointer-events:none}
.to{top:3.8%;font-size:10cqw;letter-spacing:-.04em;color:#fff4d5}
.small{font:600 2.55cqw/1.2 system-ui;letter-spacing:.26em;text-transform:uppercase;color:#ffdc92;display:flex;align-items:center;justify-content:center;gap:3cqw;margin-top:2.4cqw}
.small:before,.small:after{content:"";width:9cqw;height:1px;background:linear-gradient(90deg,transparent,#dfb468)}
.small:after{transform:scaleX(-1)}
.note{opacity:0;top:22%;transform:translateY(31cqw) scale(.38);color:#fff4da;font-size:11cqw;line-height:1.02;letter-spacing:-.045em;text-shadow:0 2px 16px #062034}
.note i{font-size:18cqw;display:block;color:#ffdc8a;letter-spacing:-.065em;padding-right:2cqw}
.note span{display:block;font:500 4.8cqw/1.4 system-ui;letter-spacing:0;margin-top:4cqw}
.action{bottom:5%;display:flex;justify-content:center}
button{cursor:pointer;color:inherit;font:inherit;border:0;background:none;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
#open{position:absolute;inset:22% 11% 4%;border-radius:20%}
.action span,#replay{background:#062337d9;border:1px solid #edce8c85;box-shadow:0 5px 20px #02122255;border-radius:50px;padding:3.2cqw 6cqw;font:500 max(13px,4cqw)/1.2 system-ui;letter-spacing:.01em}
#replay{display:none;pointer-events:auto}
#open:hover ~ .action span,#replay:hover{background:#184050}
button:focus-visible,#open:focus-visible ~ .action span{outline:2px solid #fff6ca;outline-offset:3px}
#open:focus-visible{outline:none}
.opening .to,.opening .action span,.opened .action span{opacity:0}
.opening .note{opacity:1;transform:none;transition:transform .85s 1.02s cubic-bezier(.2,.9,.3,1.14),opacity .44s 1.04s}
.opened .action span{display:none}
.opened #replay{display:block;animation:arrive .45s}
@keyframes arrive{from{opacity:0}}
@media(prefers-reduced-motion:reduce){.stage *{transition:none!important;animation:none!important}}
</style>
<main class="gift">
<canvas class="sky" aria-hidden="true"></canvas>
<div class="stage">
<div class="to">For <i>Bubble</i><div class="small">From Cupcake</div></div>
<svg viewBox="-200 -250 400 500" aria-hidden="true">
<defs id="pens">
<filter id="pen" x="-15%" y="-20%" width="130%" height="140%" color-interpolation-filters="sRGB">
<feTurbulence type="fractalNoise" baseFrequency=".031" numOctaves="3" seed="5" result="grain"/>
<feDisplacementMap in="SourceGraphic" in2="grain" scale="5.4" xChannelSelector="R" yChannelSelector="G"/>
</filter></defs>
<ellipse id="shadow" cy="151" rx="98" ry="7" fill="#000c1e" opacity=".55" style="filter:blur(7px)"/>
<g filter="url(#pen)" id="parcel" stroke="#31222a" stroke-linejoin="round" stroke-linecap="round" stroke-width="3.05">
<g id="walls"></g>
<g id="lid">
<path fill="url(#pink)" d="M-128-66 Q-87-92-57-111 L9-99 76-92 126-84 52-35Z"/>
<path fill="url(#red)" d="M-127-67 Q-93-58-49-55 L12-46 Q40-42 55-37L54-6 Q15-15-20-19 L-94-32 -129-36Z"/>
<path fill="url(#wine)" d="M54-37 Q95-65 126-84 L128-55 Q93-35 54-6Z"/>
<g id="bands" fill="url(#yellow)">
<path d="M-101-82 Q-20-72 82-55 L104-69 Q28-79-78-98Z"/>
<path d="M-52-54 L18-101 48-96 Q9-65-19-50Z"/>
<path d="M-53-55 L-19-50 -18-19 -56-25Z"/>
<path d="M81-54 L104-69 106-42 80-25Z"/>
</g>
<g id="bow" transform="translate(0 -79)">
<path fill="url(#yellow)" d="M-9 1 Q-39-3-60 24 Q-73 43-94 37 L-85 51-92 64 Q-58 63-45 41 Q-21 11-6 16Z"/>
<path fill="url(#yellow)" d="M7-2 Q33-7 56 10 Q69 24 87 17 L82 30 97 39 Q63 48 41 29 Q21 11 6 16Z"/>
<path fill="url(#yellow)" fill-rule="evenodd" d="M3 4 C-16-24-49-61-71-49 C-97-36-85-4-65 5 Q-46 17-7 12Z M-20 0 Q-55-43-66-32 C-79-19-60 0-20 0Z"/>
<path fill="url(#yellow)" fill-rule="evenodd" d="M0-1 Q28-58 57-50 C87-44 84-7 57 6 Q38 16 4 11Z M16 0 Q46-45 57-34 C73-20 48 0 16 0Z"/>
<path fill="url(#yellow)" d="M-15-9 Q-7-15 10-9 Q16 2 10 16 Q-3 21-17 12Z"/>
<path fill="none" d="M-11-3l1 9 M5 9l-2 6 M-42 19l-13 15 M51 26l8 4" stroke-width="2"/>
</g>
</g>
<g id="tag">
<path d="M-6-64 Q36-41 16-15" stroke-width="2.4" fill="none"/>
<g transform="translate(16 -15) rotate(14)">
<path d="M-9-6 L10-5 21 7 19 52 Q2 51-21 53 L-20 8Z" fill="#fff5d8" stroke-width="2.7"/>
<circle r="3" cy="3" fill="#e3a446" stroke-width="2"/>
<path d="M1 40 C-24 24-8 12 0 23 C11 8 23 22 1 40Z" fill="url(#red)" stroke-width="2.1"/>
</g></g></g>
<g id="rays" fill="none" stroke="#ffd778" stroke-linecap="round" stroke-width="3.5" transform="translate(0 -5)">
<path d="M-116-97l-16-19 M-102-105l-4-15 M-131-84l-21-8 M120-102l9-13 M132-94l15-10 M139-79l19-3"/>
</g>
</svg>
<div id="note" class="note" aria-atomic="true" aria-live="polite"></div>
<button id="open" aria-label="Unwrap the gift from Cupcake"></button>
<div class="action"><span id="prompt">Tap to unwrap</span><button id="replay">↻ &nbsp;Replay</button></div>
</div><button id="close" aria-label="Close gift">×</button></main>`;
