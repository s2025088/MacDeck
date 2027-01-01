// Generate a small static, scalable line illustration once. No animation loop.
import { writeFileSync } from 'node:fs';
const svg = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 300" preserveAspectRatio="none">
<defs>
  <linearGradient id="sea">
    <stop stop-color="#2ed8af" stop-opacity="0"/>
    <stop offset=".29" stop-color="#36d9ba" stop-opacity=".3"/>
    <stop offset=".67" stop-color="#69f2c8" stop-opacity=".94"/>
    <stop offset="1" stop-color="#5ddcfa" stop-opacity=".64"/>
  </linearGradient>
  <linearGradient id="blue">
    <stop stop-color="#77eefc" stop-opacity="0"/>
    <stop offset=".62" stop-color="#31b4ac" stop-opacity=".52"/>
    <stop offset="1" stop-color="#5186ff" stop-opacity=".95"/>
  </linearGradient>
</defs>`];
for (const kind of ['blue', 'sea']) {
  svg.push(`<g fill="none" stroke="url(#${kind})" stroke-width="1.1">`);
  for(let i=0; i<=32; i++){
    const a = i/32, n = x => Math.round(x);
    const line = kind === 'sea'
      ? `M0 ${n(237-42*a)} C220 260 270 ${n(96+60*a)} 410 ${n(153+65*a)} S570 ${n(190-195*a)} 697 ${n(84+24*a)} S820 ${n(163+130*a)} 900 115`
      : `M0 ${n(275+40*a)} C260 310 240 ${n(64+190*a)} 465 ${n(162+75*a)} S650 ${n(295-195*a)} 840 ${n(84-75*a)}`;
    svg.push(`<path opacity="${(.36+.46*a).toFixed(2)}" d="${line}"/>`);
  }
  svg.push('</g>');
}
svg.push('</svg>');
writeFileSync(new URL('../public/wave.svg',import.meta.url),svg.join('\n'));
