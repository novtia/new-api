import { t } from './i18n'
import {
  DEFAULT_SETTINGS,
  type ExtCollection,
  type ExtSettings,
  type TestConnectionRequest,
  type TestConnectionResponse,
} from './types'
import { isAllowedServerUrl } from './url-resolve'

const STORAGE_KEY = 'moyan_gallery_ext_settings'
const COLLECTIONS_CACHE_KEY = 'moyan_gallery_ext_collections'

const enabledEl = document.getElementById('enabled') as HTMLInputElement
const serverUrlEl = document.getElementById('server-url') as HTMLInputElement
const tokenEl = document.getElementById('token') as HTMLInputElement
const saveBtn = document.getElementById('save-btn') as HTMLButtonElement
const testBtn = document.getElementById('test-btn') as HTMLButtonElement
const feedbackEl = document.getElementById('feedback') as HTMLParagraphElement
const statusLineEl = document.getElementById('status-line') as HTMLParagraphElement
const defaultGalleryEl = document.getElementById('default-gallery') as HTMLSelectElement
const defaultVisEl = document.getElementById('default-visibility') as HTMLSelectElement
const parseStealthEl = document.getElementById('parse-stealth') as HTMLInputElement
const enableDedupEl = document.getElementById('enable-dedup') as HTMLInputElement
const autoR18El = document.getElementById('auto-r18') as HTMLInputElement
const toggleHostBtn = document.getElementById('toggle-host-btn') as HTMLButtonElement
const recentListEl = document.getElementById('recent-list') as HTMLUListElement

let currentSettings: ExtSettings = { ...DEFAULT_SETTINGS }
let activeHost = ''

function applyStaticI18n(): void {
  document.title = t('popupTitle', 'moyan.ink 图库')
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n')
    if (!key) continue
    node.textContent = t(key, node.textContent ?? '')
  }
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
    const key = node.getAttribute('data-i18n-placeholder')
    if (!key || !(node instanceof HTMLInputElement)) continue
    node.placeholder = t(key, node.placeholder)
  }
}

function showFeedback(text: string, kind: 'ok' | 'err' | 'info' = 'info'): void {
  feedbackEl.hidden = false
  feedbackEl.textContent = text
  feedbackEl.className = kind === 'ok' ? 'msg ok' : kind === 'err' ? 'msg err' : 'msg'
}

function statusLabel(status: string): string {
  switch (status) {
    case 'created':
      return t('statusCreated', '已上传')
    case 'dup':
      return t('statusDup', '重复')
    case 'skipped':
      return t('statusSkipped', '已跳过')
    default:
      return t('statusError', '失败')
  }
}

function renderCollections(items: ExtCollection[], selectedId: number | null): void {
  while (defaultGalleryEl.firstChild) defaultGalleryEl.removeChild(defaultGalleryEl.firstChild)
  defaultGalleryEl.appendChild(new Option(t('uncategorized', '未分类'), ''))
  for (const col of items) {
    const label =
      col.visibility === 'private' ? `${col.name}${t('privateSuffix', '（私密）')}` : col.name
    defaultGalleryEl.appendChild(new Option(label, String(col.id)))
  }
  if (selectedId && items.some((c) => c.id === selectedId)) {
    defaultGalleryEl.value = String(selectedId)
  } else {
    defaultGalleryEl.value = ''
  }
}

function renderRecent(settings: ExtSettings): void {
  while (recentListEl.firstChild) recentListEl.removeChild(recentListEl.firstChild)
  if (settings.recentUploads.length === 0) {
    const li = document.createElement('li')
    li.textContent = t('noUploadsYet', '暂无上传记录')
    li.style.color = 'var(--gal-muted)'
    recentListEl.appendChild(li)
    return
  }
  for (const entry of settings.recentUploads) {
    const li = document.createElement('li')
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = entry.title || entry.filename
    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.textContent = statusLabel(entry.status)
    li.appendChild(name)
    li.appendChild(tag)
    recentListEl.appendChild(li)
  }
}

function updateToggleHostLabel(): void {
  if (!activeHost) {
    toggleHostBtn.style.display = 'none'
    return
  }
  const disabled = currentSettings.disabledHosts.includes(activeHost)
  toggleHostBtn.textContent = disabled
    ? t('enableOnSite', '在 $1 上启用', activeHost)
    : t('disableOnSite', '在 $1 上禁用', activeHost)
}

async function loadState(): Promise<void> {
  applyStaticI18n()
  const data = await chrome.storage.local.get([STORAGE_KEY, COLLECTIONS_CACHE_KEY])
  const raw = data[STORAGE_KEY]
  currentSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw && typeof raw === 'object' ? (raw as Partial<ExtSettings>) : {}),
  }
  const cols = Array.isArray(data[COLLECTIONS_CACHE_KEY])
    ? (data[COLLECTIONS_CACHE_KEY] as ExtCollection[])
    : []

  enabledEl.checked = currentSettings.enabled
  serverUrlEl.value = currentSettings.serverUrl
  tokenEl.value = currentSettings.token
  defaultVisEl.value = currentSettings.defaultVisibility
  parseStealthEl.checked = currentSettings.parseStealth
  enableDedupEl.checked = currentSettings.enableDedup
  autoR18El.checked = currentSettings.autoDetectR18
  statusLineEl.textContent = currentSettings.token
    ? t('tokenSaved', '已保存令牌')
    : t('notConnected', '未连接')

  renderCollections(cols, currentSettings.defaultGalleryId)
  renderRecent(currentSettings)

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
    const tabUrl = tabs[0]?.url
    if (tabUrl) {
      const parsed = new URL(tabUrl)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        activeHost = parsed.hostname.toLowerCase()
      }
    }
  } catch {
    activeHost = ''
  }
  updateToggleHostLabel()
}

async function saveForm(): Promise<boolean> {
  const check = isAllowedServerUrl(serverUrlEl.value)
  if (!check.ok) {
    showFeedback(check.reason, 'err')
    return false
  }
  let prevOrigin = ''
  try {
    prevOrigin = new URL(currentSettings.serverUrl).origin
  } catch {
    prevOrigin = ''
  }
  const originChanged = prevOrigin !== '' && prevOrigin !== check.origin
  let nextToken = tokenEl.value.trim()
  let clearedToken = false
  if (originChanged && currentSettings.token) {
    nextToken = ''
    tokenEl.value = ''
    clearedToken = true
    await chrome.storage.local.remove(COLLECTIONS_CACHE_KEY)
  }

  currentSettings = {
    ...currentSettings,
    enabled: enabledEl.checked,
    serverUrl: check.normalized,
    siteOrigin: originChanged ? check.origin : currentSettings.siteOrigin,
    token: nextToken,
    defaultGalleryId: originChanged
      ? null
      : defaultGalleryEl.value
        ? Number(defaultGalleryEl.value)
        : null,
    defaultVisibility: defaultVisEl.value === 'private' ? 'private' : 'public',
    parseStealth: parseStealthEl.checked,
    enableDedup: enableDedupEl.checked,
    autoDetectR18: autoR18El.checked,
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: currentSettings })
  statusLineEl.textContent = currentSettings.token
    ? t('tokenSaved', '已保存令牌')
    : t('notConnected', '未连接')
  if (clearedToken) {
    renderCollections([], null)
    showFeedback(
      t('originChangedCleared', '站点域名已变更，为安全起见已清空旧令牌，请填写新站点的令牌。'),
      'info'
    )
    return false
  }
  showFeedback(t('settingsSaved', '设置已保存。'), 'ok')
  return true
}

saveBtn.addEventListener('click', () => {
  void saveForm()
})

testBtn.addEventListener('click', () => {
  void (async () => {
    const saved = await saveForm()
    if (!saved) return
    testBtn.disabled = true
    try {
      const req: TestConnectionRequest = { type: 'TEST_CONNECTION' }
      const res = await chrome.runtime.sendMessage<TestConnectionRequest, TestConnectionResponse>(req)
      if (res.ok) {
        statusLineEl.textContent = t(
          'connectedAs',
          '已连接：$1',
          res.user?.display_name || res.user?.username || 'user'
        )
        if (res.collections) {
          renderCollections(res.collections, currentSettings.defaultGalleryId)
        }
        showFeedback(t('connectionOk', '连接成功。'), 'ok')
      } else {
        statusLineEl.textContent = t('connectionFailed', '连接失败')
        showFeedback(res.message || `HTTP ${res.status}`, 'err')
      }
    } catch {
      showFeedback(t('bgError', '插件后台异常。'), 'err')
    } finally {
      testBtn.disabled = false
    }
  })()
})

toggleHostBtn.addEventListener('click', () => {
  if (!activeHost) return
  void (async () => {
    const exists = currentSettings.disabledHosts.includes(activeHost)
    const nextHosts = exists
      ? currentSettings.disabledHosts.filter((h) => h !== activeHost)
      : [...currentSettings.disabledHosts, activeHost]
    currentSettings = { ...currentSettings, disabledHosts: nextHosts }
    await chrome.storage.local.set({ [STORAGE_KEY]: currentSettings })
    updateToggleHostLabel()
    showFeedback(
      exists
        ? t('enableOnSite', '在 $1 上启用', activeHost)
        : t('disableOnSite', '在 $1 上禁用', activeHost),
      'info'
    )
  })()
})

for (const ctrl of [enabledEl, defaultGalleryEl, defaultVisEl, parseStealthEl, enableDedupEl, autoR18El]) {
  ctrl.addEventListener('change', () => {
    void saveForm()
  })
}

void loadState()
