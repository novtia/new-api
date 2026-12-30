import { describe, expect, it } from 'bun:test'

import {
  isAllowedServerUrl,
  isHostDisabled,
  isSafeMediaFetchUrl,
  resolveOriginalImageUrl,
} from '../src/url-resolve'

describe('url-resolve', () => {
  it('upgrades Discord attachment URL while preserving signature query params', () => {
    const src =
      'https://media.discordapp.net/attachments/1/2/art.png?ex=67a&is=679&hm=deadbeef&format=webp&quality=lossless&width=400&height=600'
    const res = resolveOriginalImageUrl(src)
    expect(res).not.toBeNull()
    expect(res?.url).toBe('https://cdn.discordapp.com/attachments/1/2/art.png?ex=67a&is=679&hm=deadbeef')
    expect(res?.fallbackUrl).toBe(src)
    expect(res?.filename).toBe('art.png')
  })

  it('prefers Danbooru data-file-url and /original/ anchor links', () => {
    const thumb = 'https://cdn.donmai.us/360x360/ab/cd/sample.jpg'
    const orig = 'https://cdn.donmai.us/original/ab/cd/full.png'
    expect(resolveOriginalImageUrl(thumb, { dataFileUrl: orig })?.url).toBe(orig)
    expect(resolveOriginalImageUrl(thumb, { originalAnchorHref: orig })?.url).toBe(orig)
  })

  it('sets name=orig for X media best-effort and skips SVG/data URLs', () => {
    expect(resolveOriginalImageUrl('https://pbs.twimg.com/media/AbCdEf?format=png&name=small')?.url).toBe(
      'https://pbs.twimg.com/media/AbCdEf?format=png&name=orig'
    )
    expect(resolveOriginalImageUrl('https://example.com/icon.svg')).toBeNull()
    expect(resolveOriginalImageUrl('data:image/png;base64,AAA')).toBeNull()
  })

  it('validates server URL scheme and blocks private/loopback fetch targets', () => {
    expect(isAllowedServerUrl('https://moyan.ink').ok).toBe(true)
    expect(isAllowedServerUrl('http://localhost:3000').ok).toBe(true)
    expect(isAllowedServerUrl('http://127.0.0.1:8080').ok).toBe(true)
    expect(isAllowedServerUrl('http://moyan.ink').ok).toBe(false)
    expect(isAllowedServerUrl('https://user:pass@moyan.ink').ok).toBe(false)

    expect(isSafeMediaFetchUrl('https://cdn.discordapp.com/attachments/1/2/a.png')).toBe(true)
    expect(isSafeMediaFetchUrl('http://127.0.0.1:8080/secret.png')).toBe(false)
    expect(isSafeMediaFetchUrl('https://192.168.1.5/a.png')).toBe(false)
    expect(isSafeMediaFetchUrl('https://10.0.0.1/a.png')).toBe(false)
    expect(isSafeMediaFetchUrl('https://169.254.169.254/latest/meta-data')).toBe(false)
    expect(isSafeMediaFetchUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeMediaFetchUrl('http://localhost:3000/a.png', true)).toBe(true)
  })

  it('excludes own gallery host and configured siteOrigin by default', () => {
    expect(isHostDisabled('moyan.ink', ['moyan.ink'], 'https://moyan.ink')).toBe(true)
    expect(isHostDisabled('sub.moyan.ink', [], 'https://moyan.ink')).toBe(true)
    expect(isHostDisabled('discord.com', ['moyan.ink'], 'https://moyan.ink')).toBe(false)
  })
})
