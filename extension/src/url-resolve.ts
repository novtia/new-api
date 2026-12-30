import { t } from './i18n'

const DISCORD_RESIZE_PARAMS = ['width', 'height', 'format', 'quality'] as const

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1'
}

export function isPrivateOrReservedIPv4(hostname: string): boolean {
  const parts = hostname.split('.')
  if (parts.length !== 4) return false
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1))
  if (nums.some((n) => n < 0 || n > 255)) return false
  const [a = -1, b = -1] = nums
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  return false
}

export function isAllowedServerUrl(raw: string): { ok: true; normalized: string; origin: string } | { ok: false; reason: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, reason: t('errUrlRequired', '请输入站点地址') }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: t('errUrlInvalid', '无效的 URL 地址') }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: t('errUrlCredentials', 'URL 中不允许包含账号密码') }
  }
  const isHttpDev = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
  if (parsed.protocol !== 'https:' && !isHttpDev) {
    return { ok: false, reason: t('errUrlHttpsOnly', '仅支持 https:// 地址（localhost 调试除外）') }
  }
  const origin = parsed.origin
  return { ok: true, normalized: origin, origin }
}

export function isSafeMediaFetchUrl(raw: string, allowLoopback = false): boolean {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (parsed.protocol === 'http:') {
    return allowLoopback && isLoopbackHostname(host)
  }
  if (parsed.protocol !== 'https:') return false
  if (isLoopbackHostname(host)) return allowLoopback
  if (isPrivateOrReservedIPv4(host)) return false
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return false
  if (host.endsWith('.local') || host.endsWith('.internal')) return false
  return true
}

export interface ResolvedImageUrls {
  url: string
  fallbackUrl?: string
  filename: string
}

function filenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const seg = parsed.pathname.split('/').filter(Boolean).pop() ?? 'image.png'
    return decodeURIComponent(seg).slice(0, 120) || 'image.png'
  } catch {
    return 'image.png'
  }
}

export function resolveOriginalImageUrl(
  rawSrc: string,
  context?: { dataFileUrl?: string | null; originalAnchorHref?: string | null }
): ResolvedImageUrls | null {
  const src = rawSrc.trim()
  if (!src || src.startsWith('data:') || src.startsWith('blob:')) return null

  let parsed: URL
  try {
    parsed = new URL(src)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (/\.svg(?:$|\?)/i.test(parsed.pathname)) return null

  // Danbooru: prefer explicit data-file-url or anchor pointing to /original/.
  if (context?.dataFileUrl) {
    try {
      const dfu = new URL(context.dataFileUrl, src)
      if (dfu.protocol === 'https:') {
        return {
          url: dfu.toString(),
          fallbackUrl: src,
          filename: filenameFromUrl(dfu.toString()),
        }
      }
    } catch {
      // Ignore invalid attribute value.
    }
  }
  if (context?.originalAnchorHref && context.originalAnchorHref.includes('/original/')) {
    try {
      const orig = new URL(context.originalAnchorHref, src)
      if (orig.protocol === 'https:') {
        return {
          url: orig.toString(),
          fallbackUrl: src,
          filename: filenameFromUrl(orig.toString()),
        }
      }
    } catch {
      // Ignore invalid href.
    }
  }

  // Discord attachments: strip only resize/format params and preserve ex/is/hm signatures.
  if (
    (parsed.hostname === 'media.discordapp.net' || parsed.hostname === 'cdn.discordapp.com') &&
    parsed.pathname.startsWith('/attachments/')
  ) {
    const upgraded = new URL(parsed.toString())
    upgraded.hostname = 'cdn.discordapp.com'
    for (const key of DISCORD_RESIZE_PARAMS) {
      upgraded.searchParams.delete(key)
    }
    const nextStr = upgraded.toString()
    return {
      url: nextStr,
      fallbackUrl: nextStr !== src ? src : undefined,
      filename: filenameFromUrl(nextStr),
    }
  }

  // X (Twitter): best-effort name=orig upgrade (note: X usually strips metadata).
  if (parsed.hostname === 'pbs.twimg.com' && parsed.pathname.startsWith('/media/')) {
    const upgraded = new URL(parsed.toString())
    upgraded.searchParams.set('name', 'orig')
    const nextStr = upgraded.toString()
    return {
      url: nextStr,
      fallbackUrl: nextStr !== src ? src : undefined,
      filename: filenameFromUrl(nextStr),
    }
  }

  return {
    url: src,
    filename: filenameFromUrl(src),
  }
}

export function isHostDisabled(hostname: string, disabledHosts: string[], siteOrigin: string): boolean {
  const lower = hostname.toLowerCase()
  const candidates = new Set<string>(disabledHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
  if (siteOrigin) {
    try {
      candidates.add(new URL(siteOrigin).hostname.toLowerCase())
    } catch {
      // Ignore invalid origin.
    }
  }
  for (const host of candidates) {
    if (lower === host || lower.endsWith(`.${host}`)) return true
  }
  return false
}
