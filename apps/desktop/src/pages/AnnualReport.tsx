import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getApiClient, type AnnualReport } from '@bookdock/api-client';
import {
  buildReportPages,
  PAGE_PALETTES,
  paletteForPage,
  type PagePalette,
  type RankRowData,
  type ReportPage,
} from '@bookdock/annual-report';
import { ArrowLeft, Download, Loader2, RefreshCw } from 'lucide-react';
import { ensurePlayEventRecorder } from '../utils/playEvents';

const PAGE_W = 720;
const PAGE_H = 1080;

function resolveCover(cover: string | null): string | null {
  if (!cover) return null;
  try {
    return getApiClient().toAbsoluteUrl(cover) || null;
  } catch {
    return cover;
  }
}

function Glow({ color, top = true }: { color: string; top?: boolean }) {
  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      aria-hidden
    >
      <div
        className="absolute left-1/2 h-[55vh] w-[80vw] -translate-x-1/2 rounded-full blur-3xl opacity-70"
        style={{
          background: color,
          [top ? 'top' : 'bottom']: '-30vh',
        }}
      />
    </div>
  );
}

function Bars({
  page,
  palette,
}: {
  page: ReportPage;
  palette: PagePalette;
}) {
  if (!page.bars) return null;
  const { values, labels, highlightIndex, labelStep } = page.bars;
  const max = Math.max(...values, 1);
  return (
    <div className="mt-10 flex h-[38vh] items-end gap-1.5">
      {values.map((value, i) => {
        const height = Math.max(2, (value / max) * 100);
        const highlighted = i === highlightIndex;
        return (
          <div key={i} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2">
            <div
              className="w-full max-w-[28px] rounded-t-md transition-all"
              style={{
                height: `${height}%`,
                backgroundColor: highlighted ? palette.accent : palette.bar,
                opacity: highlighted ? 1 : 0.3,
              }}
            />
            <span
              className="text-[11px]"
              style={{ color: highlighted ? palette.accent : palette.faint }}
            >
              {i % labelStep === 0 ? labels[i] : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function HBars({ page, palette }: { page: ReportPage; palette: PagePalette }) {
  if (!page.hbars) return null;
  const max = Math.max(...page.hbars.map((h) => h.value), 1);
  const peak = page.hbars.reduce((best, h, i) => (h.value > page.hbars![best].value ? i : best), 0);
  return (
    <div className="mt-10 space-y-5">
      {page.hbars.map((row, i) => (
        <div key={i} className="flex items-center gap-4">
          <span className="w-14 shrink-0 text-lg font-medium" style={{ color: palette.text }}>
            {row.label}
          </span>
          <div className="h-3 flex-1 overflow-hidden rounded-full" style={{ backgroundColor: palette.accentSoft }}>
            <div
              className="h-full rounded-full"
              style={{
                width: `${Math.max(2, (row.value / max) * 100)}%`,
                backgroundColor: i === peak ? palette.accent : palette.bar,
                opacity: i === peak ? 1 : 0.45,
              }}
            />
          </div>
          <span className="w-28 shrink-0 text-right text-sm" style={{ color: palette.sub }}>
            {row.valueText}
          </span>
        </div>
      ))}
    </div>
  );
}

function RankList({ page, palette }: { page: ReportPage; palette: PagePalette }) {
  if (!page.ranks?.length) return null;
  return (
    <div className="mt-8 space-y-4">
      {page.ranks.map((row, i) => {
        const cover = resolveCover(row.cover);
        return (
          <div key={i} className="flex items-center gap-4">
            {row.showIndex && (
              <span
                className="w-8 shrink-0 text-2xl font-bold tabular-nums"
                style={{ color: i === 0 ? palette.accent : palette.faint }}
              >
                {i + 1}
              </span>
            )}
            {row.showCover && (
              <div
                className={`flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden border ${
                  row.roundCover ? 'rounded-full' : 'rounded-lg'
                }`}
                style={{ backgroundColor: palette.accentSoft, borderColor: palette.divider }}
              >
                {cover ? (
                  <img src={cover} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-lg font-bold" style={{ color: palette.accent }}>
                    {(row.title || '?').slice(0, 1)}
                  </span>
                )}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-lg font-semibold" style={{ color: palette.text }}>
                {row.title}
              </div>
              {row.subtitle && (
                <div className="truncate text-sm" style={{ color: palette.sub }}>
                  {row.subtitle}
                </div>
              )}
            </div>
            {row.right && (
              <span className="shrink-0 text-sm font-medium" style={{ color: palette.accent }}>
                {row.right}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PageView({
  page,
  index,
  total,
}: {
  page: ReportPage;
  index: number;
  total: number;
}) {
  const palette = paletteForPage(index);
  const isCover = page.key === 'cover';

  if (isCover) {
    return (
      <section
        className="relative flex h-screen w-screen shrink-0 snap-start flex-col items-center justify-center overflow-hidden px-10 text-center"
        style={{ backgroundColor: palette.bg, color: palette.text }}
      >
        <Glow color={palette.glow} />
        <Glow color={palette.glow} top={false} />
        <div className="relative z-10 flex flex-col items-center">
          <div
            className="mb-8 text-sm font-semibold tracking-[0.35em]"
            style={{ color: palette.accent }}
          >
            {page.kicker}
          </div>
          <div
            className="text-[22vw] font-black leading-none tracking-tighter md:text-[13rem]"
            style={{ color: palette.text }}
          >
            {page.coverYear}
          </div>
          <div className="mt-6 text-2xl font-medium" style={{ color: palette.sub }}>
            {page.coverSubtitle}
          </div>
          <div className="mt-10 h-px w-24" style={{ backgroundColor: palette.divider }} />
          <div className="mt-10 text-xs" style={{ color: palette.faint }}>
            {page.footnote}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="relative flex h-screen w-screen shrink-0 snap-start flex-col overflow-hidden"
      style={{ backgroundColor: palette.bg, color: palette.text }}
    >
      <Glow color={palette.glow} />
      <Glow color={palette.glow} top={false} />
      <div className="relative z-10 mx-auto flex h-full w-full max-w-3xl flex-col px-8 pb-20 pt-24 md:px-10">
        <div className="text-xs font-semibold uppercase tracking-[0.28em]" style={{ color: palette.accent }}>
          {page.kicker}
        </div>
        <h1 className="mt-4 text-3xl font-black leading-tight md:text-4xl" style={{ color: palette.text }}>
          {page.title}
        </h1>
        {page.narrative && (
          <p className="mt-3 text-base leading-relaxed" style={{ color: palette.sub }}>
            {page.narrative}
          </p>
        )}

        {page.stats && (
          <div className="mt-12 grid grid-cols-3 gap-3">
            {page.stats.map((s, i) => (
              <div
                key={i}
                className="rounded-2xl border px-4 py-5 text-center"
                style={{ borderColor: palette.divider, backgroundColor: palette.accentSoft }}
              >
                <div className="text-3xl font-black" style={{ color: palette.text }}>
                  {s.value}
                </div>
                <div className="mt-1 text-xs" style={{ color: palette.sub }}>
                  {s.label}
                </div>
              </div>
            ))}
          </div>
        )}

        <Bars page={page} palette={palette} />
        <HBars page={page} palette={palette} />
        <RankList page={page} palette={palette} />

        {page.devices && page.devices.length > 0 && (
          <div className="mt-8">
            <div className="mb-3 text-xs font-semibold tracking-widest" style={{ color: palette.faint }}>
              设备
            </div>
            <div className="flex flex-wrap gap-2">
              {page.devices.map((d, i) => (
                <div
                  key={i}
                  className="rounded-full px-4 py-2 text-sm"
                  style={{ backgroundColor: palette.accentSoft, color: palette.sub }}
                >
                  {d.name} · {d.value}
                </div>
              ))}
            </div>
          </div>
        )}

        {page.highlights && (
          <div className="mt-8 space-y-4">
            {page.highlights.map((h, i) => (
              <div
                key={i}
                className="rounded-2xl border p-5"
                style={{ borderColor: palette.divider, backgroundColor: palette.accentSoft }}
              >
                <div className="text-xs font-semibold tracking-widest" style={{ color: palette.accent }}>
                  {h.label}
                </div>
                <div className="mt-2 text-xl font-bold" style={{ color: palette.text }}>
                  {h.title}
                </div>
                <div className="mt-1 text-sm" style={{ color: palette.sub }}>
                  {h.description}
                </div>
              </div>
            ))}
          </div>
        )}

        {page.notes && (
          <div className="mt-8 space-y-3">
            {page.notes.map((note, i) => (
              <div key={i} className="flex gap-3 text-sm leading-relaxed" style={{ color: palette.sub }}>
                <span style={{ color: palette.accent }}>•</span>
                <span>{note}</span>
              </div>
            ))}
          </div>
        )}

        {page.copyrightNotice && (
          <div className="mt-8 text-xs leading-relaxed" style={{ color: palette.faint }}>
            {page.copyrightNotice}
          </div>
        )}

        {page.footnote && (
          <div className="mt-auto pt-6 text-xs" style={{ color: palette.faint }}>
            {page.footnote}
          </div>
        )}
      </div>
      <div
        className="absolute bottom-5 right-6 z-10 text-xs tabular-nums"
        style={{ color: palette.faint }}
      >
        {index + 1} / {total}
      </div>
    </section>
  );
}

// ── Canvas 导出（按描述符重绘，不读 DOM、不加载远程封面）──────

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  for (const paragraph of String(text).split('\n')) {
    if (!paragraph) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const ch of paragraph) {
      const next = line + ch;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = ch;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 12,
): number {
  const lines = wrapLines(ctx, text, maxWidth).slice(0, maxLines);
  lines.forEach((line, i) => ctx.fillText(line, x, y + i * lineHeight));
  return y + lines.length * lineHeight;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  color: string,
  top: boolean,
) {
  const cx = w / 2;
  const cy = top ? 0 : h;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.62);
  grad.addColorStop(0, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 1;
}

function drawRankRows(
  ctx: CanvasRenderingContext2D,
  page: ReportPage,
  palette: PagePalette,
  startY: number,
) {
  if (!page.ranks) return;
  const x0 = 64;
  const rowH = 104;
  page.ranks.forEach((row: RankRowData, i: number) => {
    const y = startY + i * rowH;
    let x = x0;
    if (row.showIndex) {
      ctx.fillStyle = i === 0 ? palette.accent : palette.faint;
      ctx.font = '700 34px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(String(i + 1), x, y + 50);
      x += 52;
    }
    if (row.showCover) {
      ctx.fillStyle = palette.accentSoft;
      if (row.roundCover) {
        ctx.beginPath();
        ctx.arc(x + 34, y + 34, 34, 0, Math.PI * 2);
        ctx.fill();
      } else {
        roundedRect(ctx, x, y, 68, 68, 12);
        ctx.fill();
      }
      ctx.fillStyle = palette.accent;
      ctx.font = '700 26px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText((row.title || '?').slice(0, 1), x + 34, y + 44);
      ctx.textAlign = 'left';
      x += 86;
    }
    ctx.fillStyle = palette.text;
    ctx.font = '700 26px system-ui, -apple-system, "PingFang SC", sans-serif';
    ctx.fillText(wrapLines(ctx, row.title, 360)[0] || '', x, y + 32);
    if (row.subtitle) {
      ctx.fillStyle = palette.sub;
      ctx.font = '400 18px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.fillText(wrapLines(ctx, row.subtitle, 360)[0] || '', x, y + 62);
    }
    if (row.right) {
      ctx.fillStyle = palette.accent;
      ctx.font = '600 20px system-ui, -apple-system, "PingFang SC", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(row.right, PAGE_W - 64, y + 44);
      ctx.textAlign = 'left';
    }
  });
}

function drawReportPage(
  ctx: CanvasRenderingContext2D,
  page: ReportPage,
  index: number,
  total: number,
) {
  const palette = paletteForPage(index);
  const w = PAGE_W;
  const h = PAGE_H;
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, w, h);
  drawGlow(ctx, w, h, palette.glow, true);
  drawGlow(ctx, w, h, palette.glow, false);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const family =
    'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

  if (page.key === 'cover') {
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.accent;
    ctx.font = `700 20px ${family}`;
    ctx.fillText(page.kicker, w / 2, 180);
    ctx.fillStyle = palette.text;
    ctx.font = `900 250px ${family}`;
    ctx.fillText(String(page.coverYear || ''), w / 2, 620);
    ctx.fillStyle = palette.sub;
    ctx.font = `500 34px ${family}`;
    ctx.fillText(page.coverSubtitle || '', w / 2, 710);
    ctx.fillStyle = palette.faint;
    ctx.font = `400 20px ${family}`;
    ctx.fillText(page.footnote || '', w / 2, 930);
    return;
  }

  const x = 64;
  const maxW = w - 128;
  let y = 118;
  ctx.fillStyle = palette.accent;
  ctx.font = `700 18px ${family}`;
  ctx.fillText(page.kicker, x, y);
  y += 68;
  ctx.fillStyle = palette.text;
  ctx.font = `900 44px ${family}`;
  y = drawLines(ctx, page.title, x, y, maxW, 56, 2) + 18;

  if (page.narrative) {
    ctx.fillStyle = palette.sub;
    ctx.font = `400 24px ${family}`;
    y = drawLines(ctx, page.narrative, x, y, maxW, 34, 3) + 12;
  }

  if (page.stats) {
    y += 24;
    const gap = 16;
    const cardW = (maxW - gap * 2) / 3;
    page.stats.forEach((s, i) => {
      const cx = x + i * (cardW + gap);
      ctx.fillStyle = palette.accentSoft;
      roundedRect(ctx, cx, y, cardW, 132, 22);
      ctx.fill();
      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillStyle = palette.text;
      ctx.font = `900 40px ${family}`;
      ctx.fillText(s.value, cx + cardW / 2, y + 68);
      ctx.fillStyle = palette.sub;
      ctx.font = `400 18px ${family}`;
      ctx.fillText(s.label, cx + cardW / 2, y + 102);
      ctx.textAlign = 'left';
    });
    y += 170;
  }

  if (page.bars) {
    y = Math.max(y + 24, 420);
    const chartH = 360;
    const baseY = y + chartH;
    const { values, labels, highlightIndex, labelStep } = page.bars;
    const max = Math.max(...values, 1);
    const slot = maxW / values.length;
    const barW = Math.min(30, slot * 0.62);
    values.forEach((value, i) => {
      const bh = Math.max(4, (value / max) * chartH);
      const bx = x + i * slot + (slot - barW) / 2;
      ctx.fillStyle = i === highlightIndex ? palette.accent : palette.bar;
      ctx.globalAlpha = i === highlightIndex ? 1 : 0.3;
      roundedRect(ctx, bx, baseY - bh, barW, bh, 6);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (i % labelStep === 0) {
        ctx.fillStyle = i === highlightIndex ? palette.accent : palette.faint;
        ctx.font = `400 15px ${family}`;
        ctx.textAlign = 'center';
        ctx.fillText(labels[i], bx + barW / 2, baseY + 26);
        ctx.textAlign = 'left';
      }
    });
    y = baseY + 50;
  }

  if (page.hbars) {
    y = Math.max(y + 24, 400);
    const max = Math.max(...page.hbars.map((v) => v.value), 1);
    const peak = page.hbars.reduce(
      (best, item, i) => (item.value > page.hbars![best].value ? i : best),
      0,
    );
    page.hbars.forEach((row, i) => {
      ctx.fillStyle = palette.text;
      ctx.font = `600 22px ${family}`;
      ctx.fillText(row.label, x, y + 20);
      const trackX = x + 120;
      const trackW = maxW - 120 - 140;
      ctx.fillStyle = palette.accentSoft;
      roundedRect(ctx, trackX, y + 4, trackW, 16, 8);
      ctx.fill();
      ctx.fillStyle = i === peak ? palette.accent : palette.bar;
      ctx.globalAlpha = i === peak ? 1 : 0.45;
      roundedRect(ctx, trackX, y + 4, Math.max(6, (row.value / max) * trackW), 16, 8);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = palette.sub;
      ctx.font = `400 18px ${family}`;
      ctx.textAlign = 'right';
      ctx.fillText(row.valueText, w - x, y + 19);
      ctx.textAlign = 'left';
      y += 60;
    });
    y += 10;
  }

  if (page.ranks) {
    y = Math.max(y + 18, 360);
    drawRankRows(ctx, page, palette, y);
    y += page.ranks.length * 104 + 10;
  }

  if (page.devices && page.devices.length > 0) {
    y = Math.max(y + 18, 760);
    ctx.fillStyle = palette.faint;
    ctx.font = `600 16px ${family}`;
    ctx.fillText('设备', x, y);
    y += 34;
    let dx = x;
    for (const d of page.devices) {
      const text = `${d.name} · ${d.value}`;
      ctx.font = `500 18px ${family}`;
      const tw = ctx.measureText(text).width + 32;
      if (dx + tw > x + maxW) break;
      ctx.fillStyle = palette.accentSoft;
      roundedRect(ctx, dx, y - 22, tw, 38, 19);
      ctx.fill();
      ctx.fillStyle = palette.sub;
      ctx.fillText(text, dx + 16, y + 3);
      dx += tw + 10;
    }
    y += 50;
  }

  if (page.highlights) {
    y = Math.max(y + 24, 380);
    for (const h of page.highlights) {
      ctx.fillStyle = palette.accentSoft;
      roundedRect(ctx, x, y, maxW, 156, 24);
      ctx.fill();
      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = palette.accent;
      ctx.font = `700 16px ${family}`;
      ctx.fillText(h.label, x + 28, y + 40);
      ctx.fillStyle = palette.text;
      ctx.font = `700 30px ${family}`;
      ctx.fillText(wrapLines(ctx, h.title, maxW - 56)[0] || '', x + 28, y + 84);
      ctx.fillStyle = palette.sub;
      ctx.font = `400 20px ${family}`;
      ctx.fillText(wrapLines(ctx, h.description, maxW - 56)[0] || '', x + 28, y + 120);
      y += 178;
    }
  }

  if (page.notes) {
    y = Math.max(y + 18, 340);
    for (const note of page.notes) {
      ctx.fillStyle = palette.accent;
      ctx.font = `700 24px ${family}`;
      ctx.fillText('•', x, y);
      ctx.fillStyle = palette.sub;
      ctx.font = `400 20px ${family}`;
      y = drawLines(ctx, note, x + 26, y, maxW - 26, 30, 5) + 18;
    }
  }

  if (page.copyrightNotice) {
    y += 22;
    ctx.fillStyle = palette.faint;
    ctx.font = `400 16px ${family}`;
    y = drawLines(ctx, page.copyrightNotice, x, y, maxW, 24, 3) + 10;
  }

  if (page.footnote) {
    ctx.fillStyle = palette.faint;
    ctx.font = `400 16px ${family}`;
    drawLines(ctx, page.footnote, x, Math.min(y + 12, h - 78), maxW - 80, 24, 3);
  }

  ctx.fillStyle = palette.faint;
  ctx.font = `400 16px ${family}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${index + 1} / ${total}`, w - 40, h - 34);
  ctx.textAlign = 'left';
}

function renderSinglePage(page: ReportPage, index: number, total: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d');
  if (ctx) drawReportPage(ctx, page, index, total);
  return canvas;
}

function downloadCanvas(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, 'image/png');
}

export default function AnnualReportPage() {
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState<AnnualReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState<string | null>(null);
  const year = new Date().getFullYear();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      ensurePlayEventRecorder();
      const tzOffset = -new Date().getTimezoneOffset();
      const res = await getApiClient().getAnnualReport(year, { tzOffset, topLimit: 20 });
      if (!res.success || !res.data) {
        setError(res.error || res.message || '年度报告加载失败');
        return;
      }
      setReport(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : '年度报告加载失败');
    } finally {
      setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    void load();
  }, [load]);

  const pages = useMemo(() => (report ? buildReportPages(report) : []), [report]);

  const goToPage = useCallback(
    (next: number) => {
      const el = scrollRef.current;
      if (!el || pages.length === 0) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, next));
      el.scrollTo({ top: clamped * el.clientHeight, behavior: 'smooth' });
      setIndex(clamped);
    },
    [pages.length],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        goToPage(index + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault();
        goToPage(index - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        goToPage(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        goToPage(pages.length - 1);
      } else if (e.key === 'Escape') {
        navigate(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToPage, index, navigate, pages.length]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    const next = Math.round(el.scrollTop / el.clientHeight);
    setIndex((prev) => (prev === next ? prev : Math.max(0, Math.min(pages.length - 1, next))));
  }, [pages.length]);

  const saveCurrent = useCallback(() => {
    if (!pages[index]) return;
    setSaving('current');
    try {
      const canvas = renderSinglePage(pages[index], index, pages.length);
      downloadCanvas(canvas, `bookdock-annual-${year}-${index + 1}.png`);
    } finally {
      setTimeout(() => setSaving(null), 800);
    }
  }, [index, pages, year]);

  const saveLongImage = useCallback(() => {
    if (pages.length === 0) return;
    setSaving('long');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = PAGE_W;
      canvas.height = PAGE_H * pages.length;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      pages.forEach((page, i) => {
        const single = renderSinglePage(page, i, pages.length);
        ctx.drawImage(single, 0, i * PAGE_H);
      });
      downloadCanvas(canvas, `bookdock-annual-${year}-long.png`);
    } finally {
      setTimeout(() => setSaving(null), 1200);
    }
  }, [pages, year]);

  if (loading) {
    return (
      <div className="flex h-full min-h-screen w-full flex-col items-center justify-center gap-3 bg-[#1b1430] text-[#fff7ed]">
        <Loader2 className="h-8 w-8 animate-spin text-[#f4b860]" />
        <div className="text-sm text-[#d9c9ff]">正在生成你的年度报告…</div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="flex h-full min-h-screen w-full flex-col items-center justify-center gap-4 bg-[#1b1430] px-6 text-center text-[#fff7ed]">
        <div className="text-lg font-semibold">{error || '年度报告不可用'}</div>
        <div className="flex gap-3">
          <button
            onClick={() => navigate(-1)}
            className="rounded-full border border-[#3a2f5c] px-5 py-2 text-sm text-[#d9c9ff]"
          >
            返回
          </button>
          <button
            onClick={() => void load()}
            className="flex items-center gap-2 rounded-full bg-[#f4b860] px-5 py-2 text-sm font-semibold text-[#1b1430]"
          >
            <RefreshCw className="h-4 w-4" /> 重试
          </button>
        </div>
      </div>
    );
  }

  const currentPalette = paletteForPage(index);
  const headerOnDark = index === 0;

  return (
    <div className="relative h-full min-h-screen w-full overflow-hidden bg-black">
      {/* 顶部悬浮栏：返回 / 页码 / 保存 */}
      <div
        className="fixed left-0 right-0 top-0 z-30 flex items-center justify-between px-4 py-3 md:px-6"
        style={{
          color: headerOnDark ? PAGE_PALETTES[0].text : currentPalette.text,
          background: headerOnDark
            ? 'rgba(18,12,34,0.55)'
            : 'rgba(255,255,255,0.45)',
          backdropFilter: 'blur(10px)',
        }}
      >
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 rounded-full px-3 py-2 text-sm font-medium hover:bg-black/10"
        >
          <ArrowLeft className="h-4 w-4" /> 返回
        </button>
        <div className="text-sm font-semibold tabular-nums">
          {report.year} · {index + 1} / {pages.length}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={saveCurrent}
            disabled={!!saving}
            className="flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium hover:bg-black/10 disabled:opacity-50"
            style={{ borderColor: headerOnDark ? '#3a2f5c' : currentPalette.divider }}
          >
            <Download className="h-3.5 w-3.5" />
            {saving === 'current' ? '保存中…' : '保存当前页'}
          </button>
          <button
            onClick={saveLongImage}
            disabled={!!saving}
            className="flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: headerOnDark ? PAGE_PALETTES[0].accent : currentPalette.accent,
              color: headerOnDark ? '#1b1430' : currentPalette.dark,
            }}
          >
            <Download className="h-3.5 w-3.5" />
            {saving === 'long' ? '生成中…' : '保存长图'}
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-screen w-full snap-y snap-mandatory overflow-y-scroll"
        style={{ scrollBehavior: 'smooth' }}
      >
        {pages.map((page, i) => (
          <PageView key={page.key} page={page} index={i} total={pages.length} />
        ))}
      </div>

      {/* 右侧页码指示 */}
      <div className="fixed right-3 top-1/2 z-30 hidden -translate-y-1/2 flex-col gap-1.5 md:flex">
        {pages.map((page, i) => (
          <button
            key={page.key}
            aria-label={`第 ${i + 1} 页`}
            onClick={() => goToPage(i)}
            className="h-1.5 rounded-full transition-all"
            style={{
              width: i === index ? 20 : 8,
              backgroundColor:
                i === index
                  ? headerOnDark || i === 0
                    ? PAGE_PALETTES[0].accent
                    : paletteForPage(i).accent
                  : 'rgba(150,150,150,0.45)',
            }}
          />
        ))}
      </div>
    </div>
  );
}
