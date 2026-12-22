/**
 * Support for ?source=<url>: download a file from the web and validate it
 * as if it had been dropped in, as verify.contentauthenticity.org does.
 *
 * The download happens in the browser, so the server has to allow
 * cross-origin requests (CORS). There's deliberately no server-side proxy:
 * one that fetches arbitrary URLs would be an open proxy.
 */

/** Largest download we'll accept; bigger files are better dropped in. */
export const MAX_SOURCE_BYTES = 500 * 1024 * 1024
const TIMEOUT_MS = 60_000

/** Read and check ?source= from a query string. Null when it's absent. */
export function readSourceParam(search: string): { url: string } | { error: string } | null {
  const raw = new URLSearchParams(search).get('source')
  if (raw === null || raw.trim() === '') return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { error: `The source link isn’t a valid web address: ${raw}` }
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { error: 'The source link must start with https:// or http://.' }
  }
  return { url: url.href }
}

/** Name for the downloaded file: the last path segment, or a fallback. */
export function fileNameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop()
    if (last) return decodeURIComponent(last)
  } catch { /* fall through */ }
  return 'downloaded-file'
}

/** Download the file at `url`, with errors written for people, not developers. */
export async function fetchSourceFile(url: string, fetchImpl: typeof fetch = fetch): Promise<File> {
  const host = new URL(url).host
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res: Response
  try {
    res = await fetchImpl(url, { signal: controller.signal, credentials: 'omit', redirect: 'follow' })
  } catch (err) {
    clearTimeout(timer)
    if (controller.signal.aborted) {
      throw new Error(`Downloading from ${host} took too long. Download the file and drop it here instead.`)
    }
    // Browsers report CORS refusals and network failures the same way.
    throw new Error(
      `Couldn’t download the file from ${host}. The server may not allow other sites to fetch its files, ` +
      'or the address may be wrong. Download the file and drop it here instead.',
    )
  }
  try {
    if (!res.ok) {
      throw new Error(`${host} returned an error (${res.status}${res.statusText ? ` ${res.statusText}` : ''}) for the source link.`)
    }
    const declared = Number(res.headers.get('content-length'))
    if (declared > MAX_SOURCE_BYTES) {
      throw new Error('That file is too large to load from a link. Download it and drop it here instead.')
    }
    const blob = await res.blob()
    if (blob.size > MAX_SOURCE_BYTES) {
      throw new Error('That file is too large to load from a link. Download it and drop it here instead.')
    }
    const type = (res.headers.get('content-type') ?? blob.type ?? '').split(';')[0].trim()
    return new File([blob], fileNameFromUrl(res.url || url), { type })
  } finally {
    clearTimeout(timer)
  }
}

/** Remove ?source= from the address bar without reloading. */
export function clearSourceParam(): void {
  const u = new URL(window.location.href)
  if (!u.searchParams.has('source')) return
  u.searchParams.delete('source')
  window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash)
}
