/**
 * `?from=` carries where the visit came from across the language redirect
 * at `/` (src/pages/index.astro). That redirect is a JavaScript navigation,
 * so the browser reports our own `/` as the referrer of `/es/` or `/en/`;
 * the root page passes the real one along as a bare host instead.
 * Android analogy: a splash activity forwarding the launching Intent's
 * extras to the activity it starts.
 *
 * - a host (`www.linkedin.com`): the visit came from that site;
 * - empty (`?from=`): there was no referrer, a direct visit.
 *
 * It's untrusted input from a URL: anything that isn't a plain hostname is
 * dropped whole, and the browser's own referrer is used instead.
 */
export const FROM_PARAM = 'from';

/** What `posthog-js` reports when there is no referrer. */
export const DIRECT = '$direct';

/** Dot-separated labels of 1-63 chars, at least one dot, 253 at most. */
const HOST_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export interface EntryReferrer {
  /** `$referrer` for PostHog: `https://<host>/` or `$direct`. */
  readonly referrer: string;
  /** `$referring_domain` for PostHog: the host or `$direct`. */
  readonly domain: string;
}

export function sanitizeFrom(
  raw: string | null | undefined,
): EntryReferrer | undefined {
  if (raw === null || raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === '') return { referrer: DIRECT, domain: DIRECT };
  if (!HOST_PATTERN.test(value)) return undefined;
  return { referrer: `https://${value}/`, domain: value };
}

export interface FromCapture {
  /** The entry referrer, if the URL had a valid `from`. */
  readonly entry: EntryReferrer | undefined;
  /** The URL without `from` as `path?query#hash`; `undefined` if it had none. */
  readonly cleanUrl: string | undefined;
}

/** Reads `?from=` from a URL and computes the URL without it. */
export function captureFrom(href: string): FromCapture {
  const url = new URL(href);
  if (!url.searchParams.has(FROM_PARAM)) {
    return { entry: undefined, cleanUrl: undefined };
  }
  const entry = sanitizeFrom(url.searchParams.get(FROM_PARAM));
  url.searchParams.delete(FROM_PARAM);
  return { entry, cleanUrl: `${url.pathname}${url.search}${url.hash}` };
}
