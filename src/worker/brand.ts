// Inbound's mark for the web pages, drawn from the same shapes as the apps (Brand.swift).

const SHAPES = `<path fill="#926A3C" d="M240 510 350 451 512 530 674 451 784 510 512 641Z"/>
  <path fill="#E5BE80" d="M220 497 512 636 512 858 220 718Z"/>
  <path fill="#C48E51" d="M512 636 804 497 804 718 512 858Z"/>`;
const ARROW = (color: string) =>
  `<path fill="none" stroke="${color}" stroke-width="64" stroke-linecap="round" stroke-linejoin="round" d="M512 200V470M397 355 512 470 627 355"/>`;

/** The box and arrow; the arrow follows the text color. */
export const MARK = `<svg class="mark" viewBox="196 160 632 712" aria-hidden="true">${SHAPES}${ARROW("currentColor")}</svg>`;

/** The app icon (the mark on a charcoal tile) for the browser tab. */
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#34312B"/><stop offset="1" stop-color="#1F1D18"/></linearGradient></defs><rect width="1024" height="1024" rx="230" fill="url(#t)"/><g transform="translate(512 512) scale(1.12) translate(-512 -512)">${SHAPES}${ARROW("#FAF2E4")}</g></svg>`;
export const FAVICON = `data:image/svg+xml,${encodeURIComponent(ICON_SVG)}`;
