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
<defs>
<linearGradient id="red" x2=".8" y2="1"><stop stop-color="#ff5253"/><stop offset=".48" stop-color="#de1231"/><stop offset="1" stop-color="#950520"/></linearGradient>
<linearGradient id="shade" x2=".6" y2="1"><stop stop-color="#c11336"/><stop offset="1" stop-color="#650d26"/></linearGradient>
<linearGradient id="gold"><stop stop-color="#9e480c"/><stop offset=".1" stop-color="#ffc95c"/><stop offset=".26" stop-color="#fff2a0"/><stop offset=".53" stop-color="#ffcd56"/><stop offset=".87" stop-color="#de821f"/><stop offset="1" stop-color="#ffe486"/></linearGradient>
<linearGradient id="satin" x2=".24" y2="1"><stop stop-color="#fff8b9"/><stop offset=".14" stop-color="#ffde73"/><stop offset=".35" stop-color="#ed932a"/><stop offset=".57" stop-color="#ffda66"/><stop offset=".72" stop-color="#fff4a3"/><stop offset="1" stop-color="#bf5b0c"/></linearGradient>
<linearGradient id="fold" x2=".3" y2="1"><stop stop-color="#55200c"/><stop offset=".52" stop-color="#ba4d06"/><stop offset="1" stop-color="#ffbc39"/></linearGradient>
<path id="star" d="M0-10Q1-1 7 0Q1 1 0 10Q-1 1-7 0Q-1-1 0-10Z"/>
<pattern id="print" width="47" height="49" patternUnits="userSpaceOnUse" fill="#ffe4a2">
<use href="#star" transform="translate(10 12) scale(.73)"/><use href="#star" transform="translate(35 36) scale(.4)"/>
<circle cx="14" cy="39" r="1.2"/><circle cx="38" cy="10" r="1"/>
<path d="M25 21h8m-4-4v8m-3-7 6 6m0-6-6 6" stroke="#fff7ce" stroke-width=".9"/></pattern>
<g id="loop">
<path d="M0 5C-34-1-76-48-81-17C-86 14-34 18 0 12" fill="url(#fold)"/>
<path d="M2-2C-18-28-49-58-70-42Q-83-32-81-15C-76-38-34 10 0 11Z" fill="url(#satin)" stroke="#ffe38c" stroke-width="1.2"/>
<path d="M-81-16C-80 4-38 13-1 9L-1 15C-45 20-83 11-81-16" fill="url(#satin)"/>
<path d="M-4 7Q-15-7-44-21Q-24-16-4 7" fill="#ad4b11"/>
</g>
</defs>
<ellipse id="shadow" cy="151" rx="102" ry="8" fill="#000c1e" opacity=".65" style="filter:blur(6px)"/>
<g id="parcel">
<g id="walls"></g>
<g id="lid">
<path d="M-126-64 54-36 126-84-54-112Z" fill="#ff5860" stroke="#ff9891" stroke-linejoin="round"/>
<path d="M-126-64 54-36V-9L-126-37Z" fill="url(#red)" stroke="#ff7170"/>
<path d="M54-36 126-84V-57L54-9Z" fill="url(#shade)"/>
<g id="bands">
<path d="M-54-53 18-101 54-95-18-47Z M-100-81-73-99 107-71 80-53Z" fill="url(#satin)"/>
<path d="M-54-53-18-47V-20L-54-26Z" fill="url(#gold)"/>
<path d="M80-53 107-71V-44L80-26Z" fill="url(#satin)"/>
</g>
<path d="M-126-64 54-36 126-84" stroke="#ffdd98" fill="none" opacity=".8"/>
<g id="bow" transform="translate(0 -79)">
<path d="M4 1Q-32-1-68 33T-98 78L-76 65-65 84Q-63 40 4 9" fill="url(#satin)"/>
<path d="M2 2C61-10 33 52 86 50L76 33 96 25C54 34 56-19 2 2" fill="url(#gold)"/>
<use href="#loop"/><use href="#loop" transform="scale(-.94 1.07) rotate(-3)"/>
<rect x="-14" y="-10" width="29" height="29" rx="9" fill="url(#gold)" stroke="#ce7720" transform="rotate(8)"/>
</g>
</g>
<g id="tag">
<path d="M-3-68Q28-59 18-14" stroke="#fddd8f" stroke-width="2" fill="none"/>
<g transform="translate(18 -14) rotate(18)">
<path d="M-9-5H9L19 6V49H-19V6Z" fill="#72051c" opacity=".5" transform="translate(2 4)"/>
<path d="M-9-5H9L19 6V49H-19V6Z" fill="#fff1cc" stroke="#e9bf78"/>
<circle r="3" cy="3" fill="#8d3b1b" stroke="#dea444" stroke-width="2"/>
<path d="M0 37C-25 21-6 13 0 22C6 13 25 21 0 37" fill="#cf1733"/>
</g></g></g>
</svg>
<div id="note" class="note" aria-atomic="true" aria-live="polite"></div>
<button id="open" aria-label="Unwrap the gift from Cupcake"></button>
<div class="action"><span id="prompt">Tap to unwrap</span><button id="replay">↻ &nbsp;Replay</button></div>
</div><button id="close" aria-label="Close gift">×</button></main>`;
