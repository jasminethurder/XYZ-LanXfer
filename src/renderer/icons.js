import { h } from './vendor/preact.js';
import htm from './vendor/htm.js';

export const html = htm.bind(h);

const svg = (d, sw = 1.7) => (props = {}) => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width=${sw} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class=${props.class || ''}
  dangerouslySetInnerHTML=${{ __html: d }}></svg>`;

export const I = {
  grid: svg('<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>'),
  activity: svg('<path d="M2 12h5l3-9 4 18 3-9h5"/>'),
  message: svg('<path d="M21 13a5 5 0 0 1-5 5h-5l-5 3v-3.5A5 5 0 0 1 3 13V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5Z"/><path d="M8 9h8M8 13h5"/>'),

  logo: svg('<path d="M5 9h12.5l-3.5-3.5"/><path d="M19 15H6.5l3.5 3.5"/>', 2.1),
  laptop: svg('<rect x="4" y="5" width="16" height="11" rx="1.8"/><path d="M2.5 19h19"/>'),
  desktop: svg('<rect x="3" y="4" width="18" height="12.5" rx="1.8"/><path d="M8.5 20h7M12 16.5V20"/>'),
  linux: svg('<rect x="3" y="4" width="18" height="12.5" rx="1.8"/><path d="m7 8.5 2.5 2-2.5 2M12 12.5h4M8.5 20h7M12 16.5V20"/>'),
  devices: svg('<rect x="2.5" y="4" width="13" height="9.5" rx="1.6"/><path d="M5.5 17h6"/><rect x="16" y="8" width="5.5" height="12" rx="1.5"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 1.9),
  gear: svg('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>', 1.9),
  folder: svg('<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>'),
  folderOpen: svg('<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5V11"/><path d="M3 17.2 5.3 11.6A2.5 2.5 0 0 1 7.6 10H21l-2.6 7.3A2.5 2.5 0 0 1 16 19H4.8A1.8 1.8 0 0 1 3 17.2z"/>'),
  file: svg('<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/>'),
  clip: svg('<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>'),
  paste: svg('<rect x="8" y="2.5" width="8" height="4" rx="1"/><path d="M8 4.5H6.5A2.5 2.5 0 0 0 4 7v12.5A2.5 2.5 0 0 0 6.5 22h11a2.5 2.5 0 0 0 2.5-2.5V7a2.5 2.5 0 0 0-2.5-2.5H16"/><path d="M12 11v6M9 14l3 3 3-3"/>'),
  send: svg('<path d="M4.5 12 3.2 4.6a.7.7 0 0 1 1-.76l16.3 7.5a.7.7 0 0 1 0 1.28l-16.3 7.5a.7.7 0 0 1-1-.76z"/><path d="M4.5 12H11"/>', 1.9),
  copy: svg('<rect x="8.5" y="8.5" width="12" height="12" rx="2.2"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>'),
  check: svg('<path d="M20 6.5 9.5 17 4 11.5"/>', 2.1),
  checkCircle: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.7 2.7L16.2 9.5"/>', 1.9),
  alert: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>', 1.9),
  x: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  more: svg('<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>'),
  open: svg('<path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M18 14v4.5A2.5 2.5 0 0 1 15.5 21h-10A2.5 2.5 0 0 1 3 18.5v-10A2.5 2.5 0 0 1 5.5 6H10"/>'),
  reveal: svg('<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/><circle cx="11.5" cy="13" r="2.5"/><path d="m13.5 15 2 2"/>'),
  retry: svg('<path d="M3.5 12a8.5 8.5 0 0 1 14.6-5.9L20.5 8.5"/><path d="M20.5 3.5v5h-5"/><path d="M20.5 12a8.5 8.5 0 0 1-14.6 5.9L3.5 15.5"/><path d="M3.5 20.5v-5h5"/>'),
  trash: svg('<path d="M4 6.5h16M9.5 6.5V4.5h5v2M6 6.5l.9 12.6A2 2 0 0 0 8.9 21h6.2a2 2 0 0 0 2-1.9L18 6.5"/>'),
  eye: svg('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  left: svg('<path d="m15 5-7 7 7 7"/>', 2),
  right: svg('<path d="m9 5 7 7-7 7"/>', 2),
  server: svg('<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>', 1.8),
  wifi: svg('<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.5 12.5a9.5 9.5 0 0 1 13 0"/><path d="M8.7 16a5 5 0 0 1 6.6 0"/><path d="M12 19.5h.01"/>', 1.9),
  bell: svg('<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.01"/>', 1.9),
  power: svg('<path d="M12 3.5v8"/><path d="M6.6 6.6a7.5 7.5 0 1 0 10.8 0"/>'),
  download: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4 16.5v2A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5v-2"/>'),
  upload: svg('<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 15v3.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V15"/>'),
  edit: svg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  forward: svg('<path d="M14 5l7 7-7 7"/><path d="M21 12H9a6 6 0 0 0-6 6v1"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>'),
  keyboard: svg('<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>'),
  spinner: svg('<path d="M12 3a9 9 0 1 0 9 9" />', 2.2),
  inbox: svg('<path d="M3 13.5h5l1.5 2.5h5L16 13.5h5"/><path d="M5.2 6.4 3 13.5v4A2.5 2.5 0 0 0 5.5 20h13a2.5 2.5 0 0 0 2.5-2.5v-4l-2.2-7.1A2 2 0 0 0 16.9 5H7.1a2 2 0 0 0-1.9 1.4z"/>'),
};

// ---------- file type icons ----------
const TYPES = [
  ['image', /^(png|jpe?g|gif|webp|heic|heif|bmp|svg|tiff?|avif|ico|psd|raw|cr2|nef|dng)$/, '#8b5cf6'],
  ['video', /^(mp4|mov|m4v|mkv|avi|webm|flv|wmv|3gp)$/, '#ef4444'],
  ['audio', /^(mp3|wav|flac|m4a|aac|ogg|opus|aiff?|wma)$/, '#ec4899'],
  ['pdf', /^pdf$/, '#e5484d'],
  ['archive', /^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|dmg|iso|pkg)$/, '#e8a000'],
  ['sheet', /^(xlsx?|csv|tsv|numbers|ods)$/, '#16a34a'],
  ['slides', /^(pptx?|key|odp)$/, '#f97316'],
  ['doc', /^(docx?|pages|rtf|txt|md|odt|tex|epub)$/, '#2f6bff'],
  ['code', /^(js|mjs|ts|tsx|jsx|py|go|rs|java|kt|c|cc|cpp|h|hpp|cs|rb|php|swift|json|ya?ml|toml|xml|html?|css|scss|sh|zsh|ps1|bat|sql|ipynb|lua|r|m)$/, '#0ea5e9'],
  ['app', /^(exe|msi|app|apk|ipa|deb|rpm|appimage)$/, '#64748b'],
];

export function fileType(name) {
  const m = /\.([^.]+)$/.exec(String(name || '').toLowerCase());
  const ext = m ? m[1] : '';
  for (const [type, re, color] of TYPES) if (re.test(ext)) return { type, ext, color };
  return { type: 'other', ext, color: '#94a3b8' };
}

export function FileIcon({ name, kind }) {
  if (kind === 'folder') {
    return html`<div class="ficon folder"><svg viewBox="0 0 42 36">
      <path d="M2 6.5A4.5 4.5 0 0 1 6.5 2h9.2c1.3 0 2.5.6 3.3 1.6L21.5 7H35.5A4.5 4.5 0 0 1 40 11.5V29.5A4.5 4.5 0 0 1 35.5 34h-29A4.5 4.5 0 0 1 2 29.5z" fill="#5b9dff"/>
      <path d="M2 12.5A3.5 3.5 0 0 1 5.5 9h31A3.5 3.5 0 0 1 40 12.5v17a4.5 4.5 0 0 1-4.5 4.5h-29A4.5 4.5 0 0 1 2 29.5z" fill="#7db3ff"/>
      <path d="M2 12.5A3.5 3.5 0 0 1 5.5 9h31A3.5 3.5 0 0 1 40 12.5v1H2z" fill="#fff" opacity=".25"/>
    </svg></div>`;
  }
  if (kind === 'files') {
    return html`<div class="ficon"><svg viewBox="0 0 36 44">
      <path d="M9 1h14l9 9v24a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3z" fill="#a9b4c8"/>
      <path d="M5 6h14l9 9v25a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z" fill="#7c8aa5"/>
      <path d="M19 6v6a3 3 0 0 0 3 3h6" fill="#fff" opacity=".35"/>
      <path d="M8 24h12M8 29h12M8 34h8" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".85"/>
    </svg></div>`;
  }
  const t = fileType(name);
  const label = (t.ext || '').slice(0, 4).toUpperCase();
  return html`<div class="ficon"><svg viewBox="0 0 36 44">
    <path d="M5 1h17l12 12v27a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3z" fill=${t.color}/>
    <path d="M22 1v9a3 3 0 0 0 3 3h9" fill="#fff" opacity=".38"/>
    ${label ? html`<text x="18" y="35" text-anchor="middle" font-size=${label.length > 3 ? 7.5 : 8.5} font-weight="700"
      font-family="-apple-system, Segoe UI, sans-serif" fill="#fff" letter-spacing=".3">${label}</text>` : null}
  </svg></div>`;
}
