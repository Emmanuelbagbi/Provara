// Post-build step: make each route's stylesheets discoverable while the served
// HTML is still parsing.
//
// The React app injects every page's <link rel="stylesheet"> at runtime, but
// only after the JS bundle and the page-data chunk have downloaded. That meant
// the browser painted the first frame before the CSS arrived (unstyled flash on
// cold loads, "fixed" by a refresh because the CSS was then cached).
//
// This script replays the ordered `stylesheets` arrays from the page data as an
// inline <script> in dist/index.html. The script runs during HTML parse, adds
// the current route's links with their exact Elementor cascade order, and marks
// them with data-provara-css so the runtime hook treats them as already mounted.
//
// Run via: npm run build (see package.json).

import fs from 'node:fs';
import path from 'node:path';

// Legacy WordPress href -> emitted Vite asset basename.
// Keep in sync with src/styles/theme/index.ts.
const BUNDLED_THEME_BASENAMES = {
  '/wp-content/cache/min/1/wp-content/themes/finovate/vamtam/assets/css/dist/elementor/elementor-all.css':
    'elementor-all',
  '/wp-content/themes/finovate/vamtam/assets/css/dist/elementor/responsive/elementor-max.css':
    'elementor-max',
  '/wp-content/themes/finovate/vamtam/assets/css/dist/elementor/responsive/elementor-below-max.css':
    'elementor-below-max',
  '/wp-content/themes/finovate/vamtam/assets/css/dist/elementor/responsive/elementor-small.css':
    'elementor-small',
  '/wp-includes/css/dist/block-library/style.min.css': 'block-library.min',
};

const root = process.cwd();
const distDir = path.join(root, 'dist');
const pagesDir = path.join(root, 'src', 'content', 'pages');
const assetsDir = path.join(distDir, 'assets');
const indexPath = path.join(distDir, 'index.html');

if (!fs.existsSync(indexPath) || !fs.existsSync(assetsDir)) {
  console.error('[inline-route-css] dist output not found — run `vite build` first.');
  process.exit(1);
}

// Resolve the hashed filenames Vite emitted for the bundled theme stylesheets.
const assetFiles = fs.readdirSync(assetsDir);
const resolvedByHref = new Map();
for (const [legacyHref, basename] of Object.entries(BUNDLED_THEME_BASENAMES)) {
  const prefix = `${basename}-`;
  const match = assetFiles.find((file) => file.startsWith(prefix) && file.endsWith('.css'));
  if (!match) {
    console.error(`[inline-route-css] no bundled CSS asset found for ${legacyHref}`);
    process.exit(1);
  }
  resolvedByHref.set(legacyHref, `/assets/${match}`);
}

// Build route -> ordered [href, media] lists straight from the page data.
const routeLists = {};
for (const file of fs.readdirSync(pagesDir)) {
  if (!file.endsWith('.json')) continue;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path.join(pagesDir, file), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    continue;
  }
  if (!data.route || !Array.isArray(data.stylesheets)) continue;

  const seen = new Set();
  const list = [];
  for (const sheet of data.stylesheets) {
    if (!sheet || typeof sheet.href !== 'string') continue;
    const href = resolvedByHref.get(sheet.href) ?? sheet.href;
    const media = typeof sheet.media === 'string' ? sheet.media : '';
    const key = `${href}|${media}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push([href, media]);
  }
  routeLists[data.route] = list;
}

// Deduplicate identical per-route lists so the inline payload stays small.
const uniqueLists = [];
const listIndex = new Map();
const routeRef = {};
for (const [route, list] of Object.entries(routeLists)) {
  const signature = JSON.stringify(list);
  let index = listIndex.get(signature);
  if (index === undefined) {
    index = uniqueLists.length;
    listIndex.set(signature, index);
    uniqueLists.push(list);
  }
  routeRef[route] = index;
}

const payload = JSON.stringify({ r: routeRef, l: uniqueLists }).replace(/</g, '\\u003c');

const script =
  '<script data-provara-route-css>(function(){' +
  `var P=${payload};` +
  'var p=location.pathname;if(p.length>1){p=p.replace(/\\/+$/,"");}' +
  'var i=P.r[p];if(i===undefined){i=P.r["/"];}' +
  'var list=P.l[i]||[];' +
  'for(var k=0;k<list.length;k++){' +
  'var e=list[k],l=document.createElement("link");' +
  'l.rel="stylesheet";l.type="text/css";l.href=e[0];' +
  'if(e[1]){l.media=e[1];}' +
  'l.setAttribute("data-provara-css",e[0]+"|"+e[1]);' +
  'document.head.appendChild(l);}' +
  '})();</script>';

let html = fs.readFileSync(indexPath, 'utf8');
if (html.includes('data-provara-route-css')) {
  console.log('[inline-route-css] already injected — skipping.');
} else {
  html = html.replace('</head>', `  ${script}\n  </head>`);
  fs.writeFileSync(indexPath, html);
  console.log(
    `[inline-route-css] injected route stylesheets for ${Object.keys(routeRef).length} routes into dist/index.html`
  );
}
