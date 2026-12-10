import { describe, it, expect } from 'vitest'
import { readSourceParam, fileNameFromUrl, fetchSourceFile } from './sourceUrl'

const SAMPLE = 'https://iptc.org/std-dev/MediaProvenance/SampleContent/photoshop-2027-gen-expand-with-cc.png'

describe('readSourceParam', () => {
  it('is null when there is no source', () => {
    expect(readSourceParam('')).toBeNull()
    expect(readSourceParam('?source=')).toBeNull()
  })
  it('accepts http(s) links', () => {
    expect(readSourceParam(`?source=${SAMPLE}`)).toEqual({ url: SAMPLE })
    expect(readSourceParam(`?source=${encodeURIComponent(SAMPLE)}`)).toEqual({ url: SAMPLE })
  })
  it('rejects other schemes and junk', () => {
    expect(readSourceParam('?source=javascript:alert(1)')).toHaveProperty('error')
    expect(readSourceParam('?source=file:///etc/passwd')).toHaveProperty('error')
    expect(readSourceParam('?source=not a url')).toHaveProperty('error')
  })
})

describe('fileNameFromUrl', () => {
  it('uses the last path segment', () => {
    expect(fileNameFromUrl(SAMPLE)).toBe('photoshop-2027-gen-expand-with-cc.png')
    expect(fileNameFromUrl('https://x.test/a/my%20photo.jpg?w=1')).toBe('my photo.jpg')
    expect(fileNameFromUrl('https://x.test/')).toBe('downloaded-file')
  })
})

describe('fetchSourceFile', () => {
  it('returns a File with the name and type from the response', async () => {
    const fake = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png; charset=binary' } })) as unknown as typeof fetch
    const f = await fetchSourceFile(SAMPLE, fake)
    expect(f.name).toBe('photoshop-2027-gen-expand-with-cc.png')
    expect(f.type).toBe('image/png')
    expect(f.size).toBe(3)
  })
  it('explains HTTP errors', async () => {
    const fake = (async () => new Response('nope', { status: 404, statusText: 'Not Found' })) as unknown as typeof fetch
    await expect(fetchSourceFile(SAMPLE, fake)).rejects.toThrow('iptc.org returned an error (404 Not Found)')
  })
  it('explains blocked or failed downloads', async () => {
    const fake = (async () => { throw new TypeError('Failed to fetch') }) as unknown as typeof fetch
    await expect(fetchSourceFile(SAMPLE, fake)).rejects.toThrow(/may not allow other sites/)
  })
})
