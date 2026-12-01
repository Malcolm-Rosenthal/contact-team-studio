// src/read.ts
import './read.css';
import { decryptMarkdown, type EncryptedDraft } from './reader-crypto';

interface TocItem {
  id: string;
  type: 'part' | 'chapter';
  label: string;
  title: string;
}

const app = document.querySelector<HTMLDivElement>('#reader-app')!;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatInline(text: string): string {
  let html = escapeHtml(text);
  // Bold & italic
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  // Research tags [term] -> subtle reader pill
  html = html.replace(/\[([^\[\]]+)\]/g, '<span class="reader-tk">[$1]</span>');
  return html;
}

function renderManuscript(md: string): { html: string; toc: TocItem[] } {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  const toc: TocItem[] = [];
  let partNum = 0;
  let chapNum = 0;
  let justOpenedHeading = true;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const tagMatch = line.match(/^\[\[(part|chapter|scene|beat|sub-beat)\/(.+?)\]\]$/i);
    if (tagMatch) {
      const type = tagMatch[1].toLowerCase();
      const title = tagMatch[2].trim();

      if (type === 'part') {
        partNum++;
        const id = `part-${partNum}`;
        toc.push({ id, type: 'part', label: `Part ${partNum}`, title });
        out.push(`<div class="r-part" id="${id}"><div class="r-part-kicker">PART ${partNum}</div><h2>${escapeHtml(title)}</h2></div>`);
        justOpenedHeading = true;
      } else if (type === 'chapter') {
        chapNum++;
        const id = `chap-${chapNum}`;
        toc.push({ id, type: 'chapter', label: `Ch. ${chapNum}`, title });
        out.push(`<h3 class="r-chapter" id="${id}"><span class="r-chap-num">Chapter ${chapNum} · </span>${escapeHtml(title)}</h3>`);
        justOpenedHeading = true;
      } else if (type === 'scene') {
        // Render scene break only if prose has already appeared in this chapter
        if (!justOpenedHeading) {
          out.push(`<div class="r-scene-break" aria-hidden="true">* * *</div>`);
        }
      }
      // beat and sub-beat are intentionally stripped
      continue;
    }

    justOpenedHeading = false;
    out.push(`<p>${formatInline(line)}</p>`);
  }

  return { html: out.join('\n'), toc };
}

async function boot() {
  const key = window.location.hash.replace(/^#/, '').trim();
  if (!key) {
    app.innerHTML = `<div class="reader-msg"><h2>Missing Reader Key</h2><p>This link needs the full share URL (including the <code>#key</code> at the end) to unlock the draft.</p></div>`;
    return;
  }

  app.innerHTML = `<div class="reader-msg"><p>Unlocking draft…</p></div>`;

  let md = '';
  let updatedAt = '';
  try {
    const res = await fetch(`./draft.enc?t=${Date.now()}`);
    if (!res.ok) throw new Error(`Could not load draft (${res.status})`);
    const payload: EncryptedDraft = await res.json();
    md = await decryptMarkdown(payload, key);
    updatedAt = payload.updatedAt;
  } catch (err) {
    app.innerHTML = `<div class="reader-msg"><h2>Unable to Unlock</h2><p>Check that you have the complete link. (${(err as Error).message})</p></div>`;
    return;
  }

  const { html, toc } = renderManuscript(md);
  const dateLabel = updatedAt ? new Date(updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';

  app.innerHTML = `
    <header class="r-bar">
      <div class="r-bar-left">
        <button id="r-toc-btn" class="r-btn">Contents</button>
        <span class="r-updated">${dateLabel ? `Draft · ${dateLabel}` : ''}</span>
      </div>
      <div class="r-bar-right">
        <button id="r-font-dec" class="r-btn" title="Smaller text">A-</button>
        <button id="r-font-inc" class="r-btn" title="Larger text">A+</button>
        <button id="r-mode-btn" class="r-btn">Pages</button>
        <button id="r-theme-btn" class="r-btn">☾</button>
      </div>
    </header>

    <aside id="r-toc" class="r-toc hidden">
      <div class="r-toc-head">
        <span>Contents</span>
        <button id="r-toc-close" class="r-btn">✕</button>
      </div>
      <div class="r-toc-list">
        ${toc.map((item) => `
          <button class="r-toc-item r-toc-${item.type}" data-target="${item.id}">
            <span class="r-toc-label">${item.label}</span>
            <span class="r-toc-title">${escapeHtml(item.title)}</span>
          </button>
        `).join('')}
      </div>
    </aside>

    <main id="r-viewport" class="r-viewport">
      <div id="r-tap-left" class="r-tap-zone r-tap-left" aria-label="Previous page"></div>
      <div id="r-tap-right" class="r-tap-zone r-tap-right" aria-label="Next page"></div>
      <div id="r-gutter" class="r-gutter" aria-hidden="true"></div>
      <article id="r-track" class="r-track">${html}</article>
    </main>

    <footer id="r-footer" class="r-footer">
      <button id="r-prev" class="r-btn">← Prev</button>
      <span id="r-page-info">Page 1</span>
      <button id="r-next" class="r-btn">Next →</button>
    </footer>
  `;

  // State
  let mode: 'pages' | 'scroll' = (localStorage.getItem('ct-reader-mode') as 'pages' | 'scroll') || 'pages';
  let fontSize = Number(localStorage.getItem('ct-reader-font') || '18');
  let theme = localStorage.getItem('ct-reader-theme') || 'paper';
  let page = 0;
  let totalPages = 1;
  let stride = 0;

  const viewport = document.querySelector<HTMLElement>('#r-viewport')!;
  const track = document.querySelector<HTMLElement>('#r-track')!;
  const pageInfo = document.querySelector<HTMLElement>('#r-page-info')!;
  const footer = document.querySelector<HTMLElement>('#r-footer')!;
  const modeBtn = document.querySelector<HTMLButtonElement>('#r-mode-btn')!;
  const themeBtn = document.querySelector<HTMLButtonElement>('#r-theme-btn')!;
  const tocEl = document.querySelector<HTMLElement>('#r-toc')!;

  const applyTheme = () => {
    document.documentElement.setAttribute('data-theme', theme);
    themeBtn.textContent = theme === 'nocturne' ? '☀' : '☾';
    localStorage.setItem('ct-reader-theme', theme);
  };

  const applyFont = () => {
    track.style.fontSize = `${fontSize}px`;
    localStorage.setItem('ct-reader-font', String(fontSize));
  };

  const saveProgress = () => {
    if (mode === 'pages') {
      const ratio = totalPages > 1 ? page / (totalPages - 1) : 0;
      localStorage.setItem('ct-reader-progress', String(ratio));
    } else {
      const max = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
      localStorage.setItem('ct-reader-progress', String(viewport.scrollTop / max));
    }
  };

  const goToPage = (nextPage: number, save = true) => {
    page = Math.max(0, Math.min(totalPages - 1, nextPage));
    track.style.transform = `translateX(-${page * stride}px)`;
    pageInfo.textContent = `Page ${page + 1} of ${totalPages}`;
    if (save) saveProgress();
  };

  const layout = (restoreRatio?: number) => {
    const isPages = mode === 'pages';
    viewport.classList.toggle('is-scroll', !isPages);
    footer.classList.toggle('hidden', !isPages);
    modeBtn.textContent = isPages ? 'Pages' : 'Scroll';

    if (!isPages) {
      track.style.transform = '';
      track.style.columnWidth = '';
      track.style.columnGap = '';
      if (restoreRatio !== undefined) {
        requestAnimationFrame(() => {
          const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
          viewport.scrollTop = Math.round(restoreRatio * max);
        });
      }
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const isSpread = rect.width >= 820;
    const gap = isSpread ? 64 : 32;
    const padX = isSpread ? 48 : 24;
    const innerWidth = Math.max(200, rect.width - padX * 2);
    const colWidth = isSpread ? (innerWidth - gap) / 2 : innerWidth;

    viewport.classList.toggle('is-spread', isSpread);
    track.style.columnWidth = `${colWidth}px`;
    track.style.columnGap = `${gap}px`;
    stride = innerWidth + gap;

    // Wait a frame for multi-column reflow
    requestAnimationFrame(() => {
      totalPages = Math.max(1, Math.round((track.scrollWidth + gap) / stride));
      const target = restoreRatio !== undefined ? Math.round(restoreRatio * (totalPages - 1)) : page;
      goToPage(target, false);
    });
  };

  // Controls
  themeBtn.addEventListener('click', () => {
    theme = theme === 'nocturne' ? 'paper' : 'nocturne';
    applyTheme();
  });

  document.querySelector('#r-font-dec')!.addEventListener('click', () => {
    const ratio = Number(localStorage.getItem('ct-reader-progress') || '0');
    fontSize = Math.max(14, fontSize - 2);
    applyFont();
    layout(ratio);
  });

  document.querySelector('#r-font-inc')!.addEventListener('click', () => {
    const ratio = Number(localStorage.getItem('ct-reader-progress') || '0');
    fontSize = Math.min(26, fontSize + 2);
    applyFont();
    layout(ratio);
  });

  modeBtn.addEventListener('click', () => {
    const ratio = Number(localStorage.getItem('ct-reader-progress') || '0');
    mode = mode === 'pages' ? 'scroll' : 'pages';
    localStorage.setItem('ct-reader-mode', mode);
    layout(ratio);
  });

  document.querySelector('#r-prev')!.addEventListener('click', () => goToPage(page - 1));
  document.querySelector('#r-next')!.addEventListener('click', () => goToPage(page + 1));
  document.querySelector('#r-tap-left')!.addEventListener('click', () => mode === 'pages' && goToPage(page - 1));
  document.querySelector('#r-tap-right')!.addEventListener('click', () => mode === 'pages' && goToPage(page + 1));

  // Keyboard navigation
  window.addEventListener('keydown', (e) => {
    if (mode !== 'pages') return;
    if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); goToPage(page + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); goToPage(page - 1); }
  });

  // Touch swipe navigation on mobile
  let touchStartX = 0;
  viewport.addEventListener('touchstart', (e) => { touchStartX = e.changedTouches[0].clientX; }, { passive: true });
  viewport.addEventListener('touchend', (e) => {
    if (mode !== 'pages') return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    if (Math.abs(dx) > 45) goToPage(dx < 0 ? page + 1 : page - 1);
  }, { passive: true });

  viewport.addEventListener('scroll', () => {
    if (mode === 'scroll') saveProgress();
  }, { passive: true });

  // TOC drawer
  document.querySelector('#r-toc-btn')!.addEventListener('click', () => tocEl.classList.toggle('hidden'));
  document.querySelector('#r-toc-close')!.addEventListener('click', () => tocEl.classList.add('hidden'));
  tocEl.querySelectorAll<HTMLButtonElement>('.r-toc-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.target!);
      tocEl.classList.add('hidden');
      if (!target) return;
      if (mode === 'scroll') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        const offset = target.getBoundingClientRect().left - track.getBoundingClientRect().left;
        goToPage(Math.max(0, Math.floor(offset / stride)));
      }
    });
  });

  window.addEventListener('resize', () => {
    const ratio = Number(localStorage.getItem('ct-reader-progress') || '0');
    layout(ratio);
  });

  applyTheme();
  applyFont();
  const savedRatio = Number(localStorage.getItem('ct-reader-progress') || '0');
  layout(savedRatio);
}

boot();