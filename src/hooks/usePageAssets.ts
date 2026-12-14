import { useEffect, useState } from 'react';
import type { PageStylesheet, ProvaraPageData } from '../routes/pageRegistry';
import { getBundledStylesheetUrl } from '../styles/theme';

const LINK_ATTR = 'data-provara-css';
const STYLE_ATTR = 'data-provara-inline-style';

/**
 * Synchronizes document title, meta tags, body classes, per-page stylesheets,
 * and inline theme styles identically to the original HTML page while avoiding
 * re-downloading shared stylesheets across React Router transitions.
 */
export function usePageAssets(page: ProvaraPageData | null): boolean {
  const [readySlug, setReadySlug] = useState<string | null>(null);

  useEffect(() => {
    if (!page) return;
    let cancelled = false;

    // 1. Title & meta tags
    document.title = page.title;

    if (page.description) {
      let desc = document.querySelector('meta[name="description"]');
      if (!desc) {
        desc = document.createElement('meta');
        desc.setAttribute('name', 'description');
        document.head.appendChild(desc);
      }
      desc.setAttribute('content', page.description);
    }

    if (page.keywords) {
      let kw = document.querySelector('meta[name="keywords"]');
      if (!kw) {
        kw = document.createElement('meta');
        kw.setAttribute('name', 'keywords');
        document.head.appendChild(kw);
      }
      kw.setAttribute('content', page.keywords);
    }

    // 1b. Per-route canonical + social metadata, so each route advertises its
    //     own URL and title instead of always falling back to the homepage.
    const canonicalUrl = `https://caregong.com${page.route}`;

    const setMeta = (attr: 'name' | 'property', key: string, content: string) => {
      let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, key);
        document.head.appendChild(el);
      }
      el.setAttribute('content', content);
    };

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', canonicalUrl);

    setMeta('property', 'og:title', page.title);
    setMeta('property', 'og:url', canonicalUrl);
    setMeta('name', 'twitter:title', page.title);
    if (page.description) {
      setMeta('property', 'og:description', page.description);
      setMeta('name', 'twitter:description', page.description);
    }

    // 2. Exact body classes (Elementor selectors like .elementor-page-20 depend on these)
    document.body.className = page.bodyClass;

    // 3. Synchronize inline <style> blocks (#vamtam-theme-options, @font-face, etc.)
    const oldInline = document.head.querySelectorAll(`style[${STYLE_ATTR}]`);
    oldInline.forEach((el) => el.remove());

    for (const st of page.inlineStyles) {
      const styleEl = document.createElement('style');
      if (st.id) styleEl.id = st.id;
      styleEl.setAttribute(STYLE_ATTR, '1');
      styleEl.textContent = st.css;
      document.head.appendChild(styleEl);
    }

    // 4. Synchronize <link rel="stylesheet"> tags preserving exact cascade order.
    //    Stylesheets whose CSS is bundled by Vite are loaded from the emitted
    //    asset URL instead of the legacy WordPress path, so the app no longer
    //    depends on /wp-content/themes/** or /wp-includes/** at runtime.
    //
    //    On a cold load these links were already added to <head> while the HTML
    //    was parsing (see scripts/inlineRouteStyles.mjs), so the browser starts
    //    downloading them before the JS bundle runs and this effect finds them
    //    already present. On SPA navigation they are added here instead.
    const desired: Array<{ key: string; sheet: PageStylesheet; href: string }> = [];
    const desiredKeys = new Set<string>();
    for (const s of page.stylesheets) {
      const href = getBundledStylesheetUrl(s.href) ?? s.href;
      const key = `${href}|${s.media}`;
      if (desiredKeys.has(key)) continue;
      desiredKeys.add(key);
      desired.push({ key, sheet: s, href });
    }

    const existingByKey = new Map<string, HTMLLinkElement>();
    for (const el of Array.from(
      document.head.querySelectorAll<HTMLLinkElement>(`link[${LINK_ATTR}]`)
    )) {
      existingByKey.set(el.getAttribute(LINK_ATTR) || '', el);
    }

    // Insert newly-added links right before the next already-mounted link in desired order
    // so per-page CSS keeps its exact Elementor cascade position without moving existing links!
    for (let i = 0; i < desired.length; i += 1) {
      const { key, sheet, href } = desired[i];
      if (existingByKey.has(key)) continue;

      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.type = 'text/css';
      link.href = href;
      link.media = sheet.media || 'all';
      if (sheet.id) link.id = sheet.id;
      link.setAttribute(LINK_ATTR, key);

      let anchor: HTMLLinkElement | null = null;
      for (let j = i + 1; j < desired.length; j += 1) {
        const nextExisting = existingByKey.get(desired[j].key);
        if (nextExisting && nextExisting.parentNode === document.head) {
          anchor = nextExisting;
          break;
        }
      }
      if (anchor) {
        document.head.insertBefore(link, anchor);
      } else {
        document.head.appendChild(link);
      }
      existingByKey.set(key, link);
    }

    const finish = () => {
      if (cancelled) return;
      for (const [key, el] of existingByKey.entries()) {
        if (!desiredKeys.has(key)) {
          el.remove();
        }
      }
      setReadySlug(page.slug);
    };

    // Gate the reveal on the stylesheets actually loading rather than a timer.
    // Only the ones still in flight are awaited; anything already parsed (the
    // common cold-load case) resolves immediately.
    const pending: HTMLLinkElement[] = [];
    for (const { key } of desired) {
      const el = existingByKey.get(key);
      if (el && !el.sheet) pending.push(el);
    }

    if (pending.length === 0) {
      finish();
      return () => {
        cancelled = true;
      };
    }

    let remaining = pending.length;
    let done = false;
    const doneOnce = () => {
      if (done) return;
      done = true;
      finish();
    };
    const fallbackTimer = window.setTimeout(doneOnce, 2500);
    for (const el of pending) {
      const onSettled = () => {
        remaining -= 1;
        if (remaining <= 0) {
          window.clearTimeout(fallbackTimer);
          doneOnce();
        }
      };
      el.addEventListener('load', onSettled, { once: true });
      el.addEventListener('error', onSettled, { once: true });
    }

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
    };
  }, [page]);

  return Boolean(page && readySlug === page.slug);
}
