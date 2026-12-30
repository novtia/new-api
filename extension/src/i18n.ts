export function t(key: string, fallback: string, substitutions?: string | string[]): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getMessage === 'function') {
      const msg = chrome.i18n.getMessage(key, substitutions)
      if (msg) return msg
    }
  } catch {
    // Fallback to inline default outside extension runtime (e.g. unit tests).
  }
  if (substitutions === undefined) return fallback
  const list = Array.isArray(substitutions) ? substitutions : [substitutions]
  return fallback.replace(/\$(\d+)/g, (_m, idxStr: string) => list[Number(idxStr) - 1] ?? '')
}
