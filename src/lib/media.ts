import imgManifest from "@/data/media-manifest.json";
import vidManifest from "@/data/video-manifest.json";

const manifestName: Record<string, string> = {};
for (const k of Object.keys({ ...imgManifest, ...vidManifest } as Record<string, string>)) {
  manifestName[k.toLowerCase()] = k;
}

const QBANK_SLUG: Record<number, string> = { 1: "", 2: "step1", 3: "step3" };
const MEDIA_VERSION = "20261126-media-decrypted";

function mediaRoute(prefix: string, name: string, token?: string): string {
  const tokenPart = token ? `&t=${encodeURIComponent(token)}` : "";
  return `${prefix}${encodeURIComponent(name)}?v=${MEDIA_VERSION}${tokenPart}`;
}

function refreshApiMediaToken(src: string, token?: string): string {
  if (!token) return src;
  try {
    const isAbs = /^https?:\/\//i.test(src);
    const u = new URL(src, "https://local.invalid");
    u.searchParams.set("t", token);
    u.searchParams.delete("r");
    return isAbs ? u.toString() : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    const cleaned = src.replace(/([?&])(t|r)=[^&]*/g, "$1").replace(/[?&]+$/, "");
    const sep = cleaned.includes("?") ? "&" : "?";
    return `${cleaned}${sep}t=${encodeURIComponent(token)}`;
  }
}

function resolve(src: string, qbankId = 1, token?: string): string | null {
  if (/^\/api\/media\//i.test(src)) {
    return token ? refreshApiMediaToken(src, token) : null;
  }
  if (/^(https?:|data:|\/__l5e\/)/i.test(src)) return null;
  const slug = QBANK_SLUG[qbankId] ?? "";
  const prefix = slug ? `/api/media/${slug}/` : `/api/media/`;
  const original = src.split("/").pop() ?? src;
  const base = original.toLowerCase();
  if (qbankId === 1 && manifestName[base]) return mediaRoute(prefix, manifestName[base], token);
  const strippedLower = base.replace(/^(highresdefault_|hqdefault_|mqdefault_|sddefault_|default_)/, "");
  if (qbankId === 1 && strippedLower !== base && manifestName[strippedLower]) return mediaRoute(prefix, manifestName[strippedLower], token);
  return mediaRoute(prefix, original, token);
}

/** Append or replace the media access token on a raw /api/media URL built outside rewriteMedia. */
export function withMediaToken(url: string, token: string | undefined): string {
  if (!token) return url;
  return refreshApiMediaToken(url, token);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

type RewriteMediaOptions = {
  deferMedia?: boolean;
  qbankId?: number;
  mediaToken?: string;
  /** Replace inline images & image links with clickable Figure buttons that open in Exhibit Display on demand. */
  collapseImages?: boolean;
};

function renderImage(url: string, alt: string): string {
  return `<img src="${url}" alt="${escapeAttr(alt)}" class="qbank-inline-media" loading="eager" decoding="async" />`;
}

function withMediaAnchorClass(openTag: string): string {
  if (/\bclass\s*=/.test(openTag)) {
    return openTag.replace(/\bclass=(['"])(.*?)\1/i, (match, quote, classes) => {
      return String(classes).split(/\s+/).includes("qbank-media-anchor")
        ? match
        : `class=${quote}${classes} qbank-media-anchor${quote}`;
    });
  }
  return openTag.replace(/^<a\b/i, '<a class="qbank-media-anchor"');
}

/** Rewrite media URLs in question HTML to point to the decrypting media route. */
export function rewriteMedia(html: string, options: RewriteMediaOptions = {}): string {
  if (!html) return html;
  const qb = options.qbankId ?? 1;
  const token = options.mediaToken;
  let out = html.replace(
    /(<(?:img|source|video|audio)\b[^>]*\bsrc=)(["'])([^"']+)\2/gi,
    (full, prefix, q, src) => {
      const url = resolve(src, qb, token);
      return url ? `${prefix}${q}${url}${q}` : full;
    },
  );

  const parked: string[] = [];
  const parkMedia = (mediaHtml: string, labelHtml: string) => {
    const idx = parked.push(mediaHtml) - 1;
    return `${labelHtml}<!--QBM:${idx}-->`;
  };

  let figIndex = 0;
  const renderFigureChip = (url: string, rawLabel: string): string => {
    figIndex += 1;
    const clean = rawLabel.trim();
    const isGeneric = !clean || /^(image|img|photo|picture|exhibit|related image)$/i.test(clean);
    const display = isGeneric
      ? `Figure ${figIndex}`
      : /^fig(?:ure)?\b/i.test(clean)
        ? clean
        : `Figure ${figIndex}: ${clean.slice(0, 64)}`;
    return `<button type="button" class="sf-fig-chip" data-sf-exhibit-src="${escapeAttr(url)}" data-sf-exhibit-title="${escapeAttr(display)}">🖼 ${escapeAttr(display)}</button>`;
  };

  out = out.replace(
    /<a\b([^>]*?)\bhref=["']([^"']+\.(?:png|jpe?g|gif|webp|bmp|svg))["']([^>]*)>(.*?)<\/a>/gis,
    (full, _before, href, _after, labelHtml) => {
      if (/<img\b/i.test(labelHtml)) return full;
      const url = resolve(href, qb, token);
      if (!url) return full;
      const label = stripTags(labelHtml);
      if (options.collapseImages) {
        return renderFigureChip(url, label);
      }
      const media = renderImage(url, label || "Related image");
      if (options.deferMedia) return parkMedia(media, labelHtml);
      return `${labelHtml}${media}`;
    },
  );
  if (options.collapseImages) {
    // 1) Collect all internal #id links (e.g., <a href="#L31969_jpg">...figure 1</a>)
    const linkedIds = new Set<string>();
    for (const m of out.matchAll(/<a\b[^>]*\bhref=["']#([^"']+)["']/gi)) {
      if (m[1]) linkedIds.add(m[1]);
    }

    // 2) Extract image/video/audio media divs whose id is referenced by an in-text link
    //    (e.g., <div id="L31969_jpg"><img src="/api/media/..."></div>) so they don't
    //    auto-download or render duplicate buttons — clicking the in-text "figure 1"
    //    or "image 1" link opens them directly in Exhibit Display.
    const mediaById = new Map<string, { kind: "image" | "video" | "audio"; src: string }>();
    out = out.replace(
      /<div\b([^>]*)\bid=(["'])([^"']+)\2([^>]*)>\s*<(img|video|audio)\b([^>]*)>(?:[\s\S]*?<\/\5>)?\s*<\/div>/gi,
      (full, _pre, _q, id, _post, tag, innerAttrs) => {
        if (!linkedIds.has(id)) return full;
        const srcMatch =
          innerAttrs.match(/\bsrc=(["'])([^"']+)\1/i) ??
          full.match(/<source\b[^>]*\bsrc=(["'])([^"']+)\1/i);
        if (!srcMatch?.[2]) return full;
        const t = tag.toLowerCase();
        const kind: "image" | "video" | "audio" = t === "video" ? "video" : t === "audio" ? "audio" : "image";
        mediaById.set(id, { kind, src: srcMatch[2] });
        // Remove the inline media div so zero bytes download until user clicks the link
        return "";
      },
    );

    // 3) Annotate the native in-text <a href="#L31969_jpg">figure 1</a> links with
    //    data-sf-exhibit-src and data-sf-exhibit-kind so clicking them opens ExhibitModal.
    if (mediaById.size > 0) {
      out = out.replace(
        /<a\b([^>]*?)\bhref=(["'])#([^"']+)\2([^>]*)>([\s\S]*?)<\/a>/gi,
        (full, before, q, id, after, labelHtml) => {
          const hit = mediaById.get(id);
          if (!hit) return full;
          const label = stripTags(labelHtml) || id;
          return `<a${before}href=${q}#${id}${q}${after} data-sf-exhibit-src="${escapeAttr(hit.src)}" data-sf-exhibit-kind="${hit.kind}" data-sf-exhibit-title="${escapeAttr(label)}">${labelHtml}</a>`;
        },
      );
    }

    // 4) Any remaining unlinked standalone <img> tags collapse into a clean clickable chip
    out = out.replace(/<img\b([^>]*)>/gi, (full, attrs) => {
      const srcMatch = attrs.match(/\bsrc=(["'])([^"']+)\1/i);
      if (!srcMatch?.[2]) return full;
      const src = srcMatch[2];
      if (/^data:/i.test(src)) return full;
      const altMatch = attrs.match(/\balt=(["'])([^"']*)\1/i);
      const alt = altMatch?.[2] ?? "";
      return renderFigureChip(src, alt);
    });
  }
  out = out.replace(
    /<a\b([^>]*?)\bhref=(["'])([^"']+\.(?:mp4|webm|mov|m4v|ogv|mp3|wav|ogg|m4a|aac))\2([^>]*)>/gi,
    (full, before, q, href, after) => {
      const url = resolve(href, qb, token);
      if (!url) return withMediaAnchorClass(full);
      return withMediaAnchorClass(`<a${before}href=${q}${url}${q}${after}>`);
    },
  );

  if (options.deferMedia) {
    // Also park any raw <img>/<video>/<audio> tags in the explanation.
    out = out.replace(/<img\b[^>]*>/gi, (tag) => parkMedia(tag, ""));
    out = out.replace(/<video\b[\s\S]*?<\/video>/gi, (tag) => parkMedia(tag, ""));
    out = out.replace(/<audio\b[\s\S]*?<\/audio>/gi, (tag) => parkMedia(tag, ""));

    // Move each parked marker to just after its containing block element.
    const blockClose = /<\/(?:p|li|div|td|tr|section|article|blockquote|figure)>/i;
    let guard = 0;
    while (guard++ < parked.length + 5) {
      const m = out.match(/<!--QBM:(\d+)-->/);
      if (!m) break;
      const idx = Number(m[1]);
      const start = m.index!;
      const afterMarker = start + m[0].length;
      const rest = out.slice(afterMarker);
      const close = rest.match(blockClose);
      const media = `<div class="qbank-inline-media-wrap">${parked[idx]}</div>`;
      if (close) {
        const insertAt = afterMarker + close.index! + close[0].length;
        out = out.slice(0, start) + out.slice(afterMarker, insertAt) + media + out.slice(insertAt);
      } else {
        out = out.slice(0, start) + out.slice(afterMarker) + media;
      }
    }
    out = out.replace(/<!--QBM:\d+-->/g, "");
  }

  out = out.replace(/<img\b(?![^>]*\bloading=)([^>]*)>/gi, '<img loading="eager" decoding="async"$1>');
  return out;
}
