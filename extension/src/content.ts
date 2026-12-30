import { t } from './i18n'
import type {
  DownloadRequest,
  DownloadResponse,
  GetPublicConfigRequest,
  InspectRequest,
  InspectResponse,
  PublicContentConfig,
  UploadRequest,
  UploadResponse,
  Visibility,
} from './types'
import { isHostDisabled, resolveOriginalImageUrl, type ResolvedImageUrls } from './url-resolve'

const MIN_IMAGE_EDGE = 200
const HOVER_DEBOUNCE_MS = 150
const HIDE_DELAY_MS = 180
const BRIDGE_PADDING_PX = 16
const PANEL_WIDTH = 348
const PANEL_GAP = 12
const VIEWPORT_MARGIN = 12
const WEIGHT_SEGMENT_PATTERN = /(-?\d+(?:\.\d+)?::[^:]+::|\{[^}]+\})/g
const SVG_NS = 'http://www.w3.org/2000/svg'

let publicConfig: PublicContentConfig = {
  enabled: true,
  disabledHosts: ['moyan.ink'],
  siteOrigin: 'https://moyan.ink',
  hasToken: false,
  defaultGalleryId: null,
  defaultVisibility: 'public',
  autoDetectR18: true,
  collections: [],
}

let hostEl: HTMLDivElement | null = null
let shadowRoot: ShadowRoot | null = null
let activeWrap: HTMLDivElement | null = null
let activePinBtn: HTMLButtonElement | null = null
let hoverShowTimer: number | null = null
let hoverHideTimer: number | null = null
let activeRequestId: string | null = null
let activeImgEl: HTMLImageElement | null = null
let activeImgRect: DOMRect | null = null
let activeInspect: Extract<InspectResponse, { matched: true }> | null = null
let activeResolved: ResolvedImageUrls | null = null
let pinned = false
let pointerInsidePopup = false
let lastPointerX = -1
let lastPointerY = -1
let trackingPointer = false

function clearTimers(): void {
  if (hoverShowTimer !== null) {
    window.clearTimeout(hoverShowTimer)
    hoverShowTimer = null
  }
  if (hoverHideTimer !== null) {
    window.clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

async function refreshConfig(): Promise<void> {
  try {
    const req: GetPublicConfigRequest = { type: 'GET_PUBLIC_CONFIG' }
    const res = await chrome.runtime.sendMessage<GetPublicConfigRequest, PublicContentConfig>(req)
    if (res && typeof res === 'object') {
      publicConfig = res
    }
  } catch {
    // Ignore extension reload errors.
  }
}

function ensureShadowHost(): ShadowRoot {
  if (hostEl && shadowRoot) return shadowRoot
  hostEl = document.createElement('div')
  hostEl.setAttribute('data-moyan-gallery-ext', 'true')
  shadowRoot = hostEl.attachShadow({ mode: 'closed' })

  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = chrome.runtime.getURL('inspector.css')
  shadowRoot.appendChild(link)

  hostEl.addEventListener('pointerenter', () => {
    pointerInsidePopup = true
    if (hoverHideTimer !== null) {
      window.clearTimeout(hoverHideTimer)
      hoverHideTimer = null
    }
  })
  hostEl.addEventListener('pointerleave', () => {
    pointerInsidePopup = false
    if (!pinned) scheduleHide()
  })

  document.documentElement.appendChild(hostEl)
  return shadowRoot
}

function isPointInRect(x: number, y: number, rect: DOMRect, pad = 0): boolean {
  return (
    x >= rect.left - pad &&
    x <= rect.right + pad &&
    y >= rect.top - pad &&
    y <= rect.bottom + pad
  )
}

function isPointInActiveZone(x: number, y: number): boolean {
  if (pointerInsidePopup) return true
  if (activeImgEl && isPointInRect(x, y, activeImgEl.getBoundingClientRect(), 6)) {
    return true
  }
  if (hostEl) {
    const popupRect = hostEl.getBoundingClientRect()
    if (popupRect.width > 0 && popupRect.height > 0) {
      if (isPointInRect(x, y, popupRect, BRIDGE_PADDING_PX)) return true
      // Keep open while traversing the horizontal gap between image and popup.
      if (activeImgEl) {
        const imgRect = activeImgEl.getBoundingClientRect()
        const inVerticalBand =
          y >= Math.min(imgRect.top, popupRect.top) &&
          y <= Math.max(imgRect.bottom, popupRect.bottom)
        const between =
          (x >= imgRect.right && x <= popupRect.left) ||
          (x >= popupRect.right && x <= imgRect.left)
        if (between && inVerticalBand) return true
      }
    }
  }
  return false
}

function cancelHideTimer(): void {
  if (hoverHideTimer !== null) {
    window.clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

function onActivePointerMove(event: PointerEvent): void {
  lastPointerX = event.clientX
  lastPointerY = event.clientY
  if (pinned) return
  if (!hostEl && !activeRequestId) {
    stopActiveTracking()
    return
  }
  if (isPointInActiveZone(lastPointerX, lastPointerY)) {
    cancelHideTimer()
  } else {
    scheduleHide()
  }
}

function onActiveLeaveOrScroll(event?: Event): void {
  if (pinned) return
  if (event?.type === 'scroll') {
    if (pointerInsidePopup) return
    const tgt = event.target
    if (tgt && hostEl && (tgt === hostEl || (tgt instanceof Node && hostEl.contains(tgt)))) {
      return
    }
  }
  if (hostEl || activeRequestId) {
    hidePopup()
  }
}

function startActiveTracking(): void {
  if (trackingPointer) return
  trackingPointer = true
  document.addEventListener('pointermove', onActivePointerMove, { passive: true })
  document.addEventListener('pointerleave', onActiveLeaveOrScroll, { passive: true })
  window.addEventListener('blur', onActiveLeaveOrScroll, { passive: true })
  window.addEventListener('scroll', onActiveLeaveOrScroll, { passive: true, capture: true })
}

function stopActiveTracking(): void {
  if (!trackingPointer) return
  trackingPointer = false
  document.removeEventListener('pointermove', onActivePointerMove)
  document.removeEventListener('pointerleave', onActiveLeaveOrScroll)
  window.removeEventListener('blur', onActiveLeaveOrScroll)
  window.removeEventListener('scroll', onActiveLeaveOrScroll, { capture: true })
}

function hidePopup(): void {
  stopActiveTracking()
  cancelHideTimer()
  if (hoverShowTimer !== null) {
    window.clearTimeout(hoverShowTimer)
    hoverShowTimer = null
  }
  if (activeRequestId) {
    void chrome.runtime.sendMessage({ type: 'ABORT_INSPECT', requestId: activeRequestId }).catch(() => {})
    activeRequestId = null
  }
  pinned = false
  pointerInsidePopup = false
  activeImgEl = null
  activeInspect = null
  activeResolved = null
  activeImgRect = null
  activeWrap = null
  activePinBtn = null
  if (hostEl) {
    hostEl.remove()
    hostEl = null
    shadowRoot = null
  }
}

function scheduleHide(): void {
  if (pinned || pointerInsidePopup) return
  if (hoverHideTimer !== null) return
  hoverHideTimer = window.setTimeout(() => {
    hoverHideTimer = null
    if (!pinned && !pointerInsidePopup) hidePopup()
  }, HIDE_DELAY_MS)
}

function positionHost(rect: DOMRect, panelHeight = 420): boolean {
  if (!hostEl) return false
  const spaceRight = window.innerWidth - rect.right - PANEL_GAP - VIEWPORT_MARGIN
  const spaceLeft = rect.left - PANEL_GAP - VIEWPORT_MARGIN
  const placeLeft = spaceRight < PANEL_WIDTH && spaceLeft > spaceRight
  const rawLeft = placeLeft ? rect.left - PANEL_WIDTH - PANEL_GAP : rect.right + PANEL_GAP
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - PANEL_WIDTH - VIEWPORT_MARGIN)
  const left = Math.round(Math.min(Math.max(VIEWPORT_MARGIN, rawLeft), maxLeft))
  const effectiveHeight = Math.min(panelHeight, window.innerHeight - VIEWPORT_MARGIN * 2)
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - effectiveHeight - VIEWPORT_MARGIN)
  const top = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxTop, rect.top)))
  hostEl.style.left = `${left}px`
  hostEl.style.top = `${top}px`
  const imgMidY = rect.top + rect.height / 2
  const arrowTop = Math.round(Math.max(20, Math.min(Math.max(20, effectiveHeight - 20), imgMidY - top)))
  hostEl.style.setProperty('--gal-arrow-top', `${arrowTop}px`)
  return placeLeft
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function createSvgIcon(kind: 'pin' | 'x' | 'copy' | 'check', size: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const add = (tag: 'path' | 'line' | 'rect', attrs: Record<string, string>) => {
    const node = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v)
    }
    svg.appendChild(node)
  }

  if (kind === 'pin') {
    add('line', { x1: '12', y1: '17', x2: '12', y2: '22' })
    add('path', {
      d: 'M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z',
    })
  } else if (kind === 'x') {
    add('path', { d: 'M18 6 6 18' })
    add('path', { d: 'm6 6 12 12' })
  } else if (kind === 'copy') {
    add('rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' })
    add('path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' })
  } else {
    add('path', { d: 'M20 6 9 17l-5-5' })
  }
  return svg
}

function setPinned(next: boolean): void {
  pinned = next
  activeWrap?.classList.toggle('is-pinned', next)
  if (activePinBtn) {
    const label = next ? t('pinnedLabel', '已固定') : t('pinLabel', '固定 (P)')
    activePinBtn.classList.toggle('active', next)
    activePinBtn.title = label
    activePinBtn.setAttribute('aria-label', label)
    activePinBtn.setAttribute('aria-pressed', String(next))
  }
}

function createMiniCopyBtn(value: string): HTMLButtonElement {
  const btn = el('button', 'mini-copy-btn')
  btn.type = 'button'
  const copyLabel = t('copyLabel', '复制')
  const copiedLabel = t('copied', '已复制！')
  const renderState = (copied: boolean) => {
    btn.replaceChildren(
      createSvgIcon(copied ? 'check' : 'copy', 11),
      document.createTextNode(copied ? copiedLabel : copyLabel)
    )
    btn.classList.toggle('copied', copied)
  }
  renderState(false)
  let resetTimer: number | null = null
  btn.addEventListener('click', () => {
    if (!navigator.clipboard) return
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        renderState(true)
        if (resetTimer !== null) window.clearTimeout(resetTimer)
        resetTimer = window.setTimeout(() => {
          resetTimer = null
          renderState(false)
        }, 1200)
      })
      .catch(() => {})
  })
  return btn
}

function appendWeightedPrompt(container: HTMLElement, prompt: string): void {
  WEIGHT_SEGMENT_PATTERN.lastIndex = 0
  let lastIndex = 0
  let match = WEIGHT_SEGMENT_PATTERN.exec(prompt)
  while (match !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(prompt.slice(lastIndex, match.index)))
    }
    container.appendChild(el('span', 'w', match[0]))
    lastIndex = match.index + match[0].length
    match = WEIGHT_SEGMENT_PATTERN.exec(prompt)
  }
  if (lastIndex < prompt.length) {
    container.appendChild(document.createTextNode(prompt.slice(lastIndex)))
  }
}

function formatSourceFormat(fmt: Extract<InspectResponse, { matched: true }>['meta']['sourceFormat']): string {
  if (fmt === 'png_stealth') return 'Stealth'
  if (fmt === 'webp_exif') return 'WebP EXIF'
  return 'PNG tEXt'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function renderPopup(
  data: Extract<InspectResponse, { matched: true }>,
  resolved: ResolvedImageUrls,
  rect: DOMRect
): void {
  const root = ensureShadowHost()
  for (const child of [...root.children]) {
    if (child.tagName !== 'LINK') child.remove()
  }
  const initialPlaceLeft = positionHost(rect)

  const wrap = el(
    'div',
    `panel-wrap ${initialPlaceLeft ? 'side-left' : 'side-right'}${pinned ? ' is-pinned' : ''}`
  )
  const caret = el('span', 'caret')
  caret.setAttribute('aria-hidden', 'true')
  wrap.appendChild(caret)

  const panel = el('div', 'panel')

  const header = el('div', 'header')
  const titleBlock = el('div', 'title-block')
  titleBlock.appendChild(el('div', 'title', data.filename || data.meta.model || 'NovelAI'))

  const subtitleRow = el('div', 'subtitle-row')
  subtitleRow.appendChild(el('span', 'subtitle-dot'))
  subtitleRow.appendChild(el('span', undefined, data.meta.model || 'NovelAI'))
  if (data.existing) {
    subtitleRow.appendChild(
      el('span', 'status-tag exists', `· ${t('alreadyInGallery', '图库中已存在')}`)
    )
  }
  if (data.meta.autoR18Hint) {
    subtitleRow.appendChild(el('span', 'status-tag r18', '· R18'))
  }
  titleBlock.appendChild(subtitleRow)
  header.appendChild(titleBlock)

  const actions = el('div', 'header-actions')
  const pinLabel = pinned ? t('pinnedLabel', '已固定') : t('pinLabel', '固定 (P)')
  const pinBtn = el('button', pinned ? 'icon-btn active' : 'icon-btn')
  pinBtn.type = 'button'
  pinBtn.title = pinLabel
  pinBtn.setAttribute('aria-label', pinLabel)
  pinBtn.setAttribute('aria-pressed', String(pinned))
  pinBtn.appendChild(createSvgIcon('pin', 13))
  pinBtn.addEventListener('click', () => setPinned(!pinned))

  const closeLabel = t('closeLabel', '关闭')
  const closeBtn = el('button', 'icon-btn')
  closeBtn.type = 'button'
  closeBtn.title = closeLabel
  closeBtn.setAttribute('aria-label', closeLabel)
  closeBtn.appendChild(createSvgIcon('x', 14))
  closeBtn.addEventListener('click', () => hidePopup())
  actions.appendChild(pinBtn)
  actions.appendChild(closeBtn)
  header.appendChild(actions)
  panel.appendChild(header)

  activeWrap = wrap
  activePinBtn = pinBtn

  const r18Checkbox = document.createElement('input')
  r18Checkbox.type = 'checkbox'
  r18Checkbox.checked = data.autoDetectR18 && data.meta.autoR18Hint

  const body = el('div', 'body')
  const specDl = el('dl', 'spec-dl')
  const addSpecRow = (label: string, content: string | HTMLElement, ddClass?: string): HTMLElement => {
    specDl.appendChild(el('dt', 'spec-dt', label))
    const dd = el('dd', ddClass ? `spec-dd ${ddClass}` : 'spec-dd')
    if (typeof content === 'string') {
      dd.textContent = content
    } else {
      dd.appendChild(content)
    }
    specDl.appendChild(dd)
    return dd
  }

  addSpecRow(t('modelLabel', '模型'), data.meta.model || 'NovelAI')

  const samplerText = data.meta.noiseSchedule
    ? `${data.meta.sampler || '—'} / ${data.meta.noiseSchedule}`
    : data.meta.sampler || '—'
  addSpecRow(t('metaSampler', '采样器'), samplerText)

  const paramsText = [
    data.meta.steps !== null ? `${data.meta.steps} steps` : null,
    data.meta.scale !== null ? `CFG ${data.meta.scale}` : null,
    data.meta.cfgRescale !== null ? String(data.meta.cfgRescale) : null,
  ]
    .filter(Boolean)
    .join(' · ')
  addSpecRow(t('paramsLabel', '参数'), paramsText || '—')

  if (data.meta.seed) {
    const seedValue = data.meta.seed
    const seedBtn = el('button', 'inline-link-btn', seedValue)
    seedBtn.type = 'button'
    seedBtn.title = t('clickToCopySeed', '点击复制种子')
    seedBtn.addEventListener('click', () => {
      if (!navigator.clipboard) return
      void navigator.clipboard
        .writeText(seedValue)
        .then(() => {
          seedBtn.textContent = t('copied', '已复制！')
          window.setTimeout(() => {
            seedBtn.textContent = seedValue
          }, 1200)
        })
        .catch(() => {})
    })
    addSpecRow(t('metaSeed', '种子'), seedBtn)
  } else {
    addSpecRow(t('metaSeed', '种子'), '—')
  }

  addSpecRow(
    t('fileLabel', '文件'),
    `${formatBytes(data.sizeBytes)} · ${formatSourceFormat(data.meta.sourceFormat)}`
  )

  const ratingBtn = el('button', 'inline-link-btn')
  ratingBtn.type = 'button'
  const ratingDd = addSpecRow(t('ratingLabel', '分级'), ratingBtn)
  const syncRatingDisplay = () => {
    const isR18 = r18Checkbox.checked
    ratingDd.classList.toggle('r18', isR18)
    ratingBtn.textContent = isR18 ? 'R18' : t('allAges', '全年龄')
  }
  ratingBtn.addEventListener('click', () => {
    r18Checkbox.checked = !r18Checkbox.checked
    syncRatingDisplay()
  })
  r18Checkbox.addEventListener('change', syncRatingDisplay)
  syncRatingDisplay()
  body.appendChild(specDl)

  if (data.meta.artists.length > 0) {
    const section = el('div', 'section')
    const head = el('div', 'section-head')
    head.appendChild(el('span', undefined, t('artistsLabel', '画师')))
    head.appendChild(createMiniCopyBtn(data.meta.artists.join(', ')))
    section.appendChild(head)

    const line = el('div', 'artist-line')
    data.meta.artists.forEach((artist, idx) => {
      if (idx > 0) line.appendChild(document.createTextNode(' · '))
      line.appendChild(el('span', 'artist-name', artist))
    })
    section.appendChild(line)
    body.appendChild(section)
  }

  if (data.meta.prompt) {
    const section = el('div', 'section')
    const head = el('div', 'section-head')
    head.appendChild(el('span', undefined, t('promptLabel', '提示词')))
    head.appendChild(createMiniCopyBtn(data.meta.prompt))
    section.appendChild(head)

    const flow = el('div', 'prompt-flow')
    appendWeightedPrompt(flow, data.meta.prompt)
    section.appendChild(flow)
    body.appendChild(section)
  }

  if (data.meta.characters.length > 0) {
    const section = el('div', 'section')
    const head = el('div', 'section-head')
    head.appendChild(
      el('span', undefined, t('charactersLabel', '角色（$1）', String(data.meta.characters.length)))
    )
    section.appendChild(head)

    for (const ch of data.meta.characters) {
      const card = el('div', 'char-card')
      const cardHead = el('div', 'char-head')
      cardHead.appendChild(el('span', undefined, ch.name))
      cardHead.appendChild(el('span', 'char-pos', ch.pos || 'auto'))
      card.appendChild(cardHead)
      card.appendChild(el('div', 'char-prompt', ch.prompt))
      section.appendChild(card)
    }
    body.appendChild(section)
  }

  if (data.meta.undesired) {
    const section = el('div', 'section')
    const head = el('div', 'section-head')
    head.appendChild(el('span', undefined, t('undesiredLabel', '负面提示词')))
    head.appendChild(createMiniCopyBtn(data.meta.undesired))
    section.appendChild(head)

    const flow = el('div', 'prompt-flow undesired')
    flow.textContent = data.meta.undesired
    section.appendChild(flow)
    body.appendChild(section)
  }
  panel.appendChild(body)

  const footer = el('div', 'footer')
  const controls = el('div', 'controls')
  const gallerySelect = el('select', 'select')
  gallerySelect.setAttribute('aria-label', t('targetGalleryAria', '目标图库'))
  gallerySelect.appendChild(new Option(t('uncategorized', '未分类'), ''))
  for (const col of data.collections) {
    const opt = new Option(
      col.visibility === 'private' ? `${col.name}${t('privateSuffix', '（私密）')}` : col.name,
      String(col.id)
    )
    gallerySelect.appendChild(opt)
  }
  if (data.defaultGalleryId && data.collections.some((c) => c.id === data.defaultGalleryId)) {
    gallerySelect.value = String(data.defaultGalleryId)
  }

  const visSelect = el('select', 'select')
  visSelect.setAttribute('aria-label', t('visibilityAria', '可见性'))
  visSelect.appendChild(new Option(t('visibilityPublic', '公开'), 'public'))
  visSelect.appendChild(new Option(t('visibilityPrivate', '私密'), 'private'))
  visSelect.value = data.defaultVisibility

  const forcedPrivHint = el('div', 'hint warn', t('forcedPrivateHint', '所选图库为私密，作品将强制保存为私密。'))
  const syncForcedPrivacy = () => {
    const selectedId = Number(gallerySelect.value)
    const selectedCol = data.collections.find((c) => c.id === selectedId)
    const forcePrivate = selectedCol?.visibility === 'private'
    visSelect.disabled = forcePrivate
    if (forcePrivate) visSelect.value = 'private'
    forcedPrivHint.style.display = forcePrivate ? 'block' : 'none'
  }
  gallerySelect.addEventListener('change', syncForcedPrivacy)
  gallerySelect.addEventListener('pointerdown', () => setPinned(true))
  visSelect.addEventListener('pointerdown', () => setPinned(true))
  syncForcedPrivacy()

  controls.appendChild(gallerySelect)
  controls.appendChild(visSelect)
  footer.appendChild(controls)
  footer.appendChild(forcedPrivHint)

  const toggleRow = el('div', 'toggle-row')
  const r18Label = el('label', 'toggle-label')
  r18Label.appendChild(r18Checkbox)
  r18Label.appendChild(document.createTextNode(t('markAsR18', '标记为 R18')))
  toggleRow.appendChild(r18Label)
  if (data.meta.autoR18Hint) {
    toggleRow.appendChild(el('span', 'hint', t('autoR18ServerHint', '含 NSFW 词将自动标 R18')))
  }
  footer.appendChild(toggleRow)

  const statusBox = el('div', 'status-msg')
  statusBox.style.display = 'none'
  footer.appendChild(statusBox)

  const uploadBtn = el(
    'button',
    'upload-btn',
    data.hasToken
      ? data.existing
        ? t('uploadAnywayBtn', '仍然上传')
        : t('uploadBtn', '上传到图库')
      : t('configureTokenBtn', '请先在插件弹窗配置令牌')
  )
  uploadBtn.type = 'button'
  uploadBtn.disabled = !data.hasToken
  uploadBtn.addEventListener('click', () => {
    setPinned(true)
    uploadBtn.disabled = true
    uploadBtn.textContent = t('uploadingBtn', '上传中...')
    statusBox.style.display = 'none'
    const gid = gallerySelect.value ? Number(gallerySelect.value) : null
    const req: UploadRequest = {
      type: 'UPLOAD',
      url: resolved.url,
      fallbackUrl: resolved.fallbackUrl,
      filename: data.filename,
      galleryId: gid,
      visibility: (visSelect.value === 'private' ? 'private' : 'public') as Visibility,
      isR18: r18Checkbox.checked,
      sourcePath: resolved.url,
    }
    void chrome.runtime
      .sendMessage<UploadRequest, UploadResponse>(req)
      .then((res) => {
        statusBox.style.display = 'block'
        if (res.status === 'created') {
          statusBox.className = 'status-msg ok'
          statusBox.textContent = t('uploadedMsg', '已上传到图库（#$1）。', String(res.artworkId ?? ''))
          uploadBtn.textContent = t('uploadedBtn', '已上传')
        } else if (res.status === 'dup') {
          statusBox.className = 'status-msg ok'
          statusBox.textContent = res.message || t('dupMsg', '图库中已存在相同图片（已跳过）。')
          uploadBtn.textContent = t('alreadyExistsBtn', '已存在')
        } else {
          statusBox.className = 'status-msg err'
          statusBox.textContent = res.message || t('uploadFailedMsg', '上传失败。')
          uploadBtn.disabled = Boolean(res.authFailed)
          uploadBtn.textContent = res.authFailed ? t('tokenInvalidBtn', '令牌无效') : t('retryUploadBtn', '重试上传')
        }
      })
      .catch(() => {
        statusBox.style.display = 'block'
        statusBox.className = 'status-msg err'
        statusBox.textContent = t('bgError', '插件后台异常。')
        uploadBtn.disabled = false
        uploadBtn.textContent = t('retryUploadBtn', '重试上传')
      })
  })
  const actionRow = el('div', 'action-row')
  const downloadBtn = el('button', 'download-btn', t('downloadBtn', '下载原图'))
  downloadBtn.type = 'button'
  downloadBtn.addEventListener('click', () => {
    setPinned(true)
    downloadBtn.disabled = true
    downloadBtn.textContent = t('downloadingBtn', '下载中...')
    statusBox.style.display = 'none'
    const req: DownloadRequest = {
      type: 'DOWNLOAD',
      url: resolved.url,
      fallbackUrl: resolved.fallbackUrl,
      filename: data.filename,
    }
    void chrome.runtime
      .sendMessage<DownloadRequest, DownloadResponse>(req)
      .then((res) => {
        statusBox.style.display = 'block'
        if (res.ok) {
          statusBox.className = 'status-msg ok'
          statusBox.textContent = t('downloadedMsg', '已开始下载原图。')
          downloadBtn.textContent = t('downloadedBtn', '已下载')
        } else {
          statusBox.className = 'status-msg err'
          statusBox.textContent = res.message || t('downloadFailedMsg', '下载失败。')
          downloadBtn.textContent = t('downloadBtn', '下载原图')
        }
      })
      .catch(() => {
        statusBox.style.display = 'block'
        statusBox.className = 'status-msg err'
        statusBox.textContent = t('bgError', '插件后台异常。')
        downloadBtn.textContent = t('downloadBtn', '下载原图')
      })
      .finally(() => {
        downloadBtn.disabled = false
      })
  })

  actionRow.appendChild(uploadBtn)
  actionRow.appendChild(downloadBtn)
  footer.appendChild(actionRow)
  panel.appendChild(footer)
  wrap.appendChild(panel)
  root.appendChild(wrap)

  const measuredHeight = panel.offsetHeight
  if (measuredHeight > 0) {
    const placeLeft = positionHost(rect, measuredHeight)
    wrap.classList.toggle('side-left', placeLeft)
    wrap.classList.toggle('side-right', !placeLeft)
  }
}

function findHoveredImageFromPoint(x: number, y: number): HTMLImageElement | null {
  if (typeof document.elementsFromPoint !== 'function') return null
  const stack = document.elementsFromPoint(x, y)
  for (const node of stack) {
    if (node instanceof HTMLImageElement) return node
  }
  return null
}

function extractImageContext(img: HTMLImageElement): {
  dataFileUrl?: string | null
  originalAnchorHref?: string | null
} {
  const container = img.closest('[data-file-url]')
  const dataFileUrl = img.getAttribute('data-file-url') ?? container?.getAttribute('data-file-url') ?? null
  const anchor = img.closest('a[href*="/original/"]')
  const originalAnchorHref = anchor?.getAttribute('href') ?? null
  return { dataFileUrl, originalAnchorHref }
}

function startInspect(img: HTMLImageElement): void {
  const rect = img.getBoundingClientRect()
  if (
    Math.max(rect.width, img.naturalWidth) < MIN_IMAGE_EDGE ||
    Math.max(rect.height, img.naturalHeight) < MIN_IMAGE_EDGE
  ) {
    return
  }
  const rawSrc = img.currentSrc || img.src
  const resolved = resolveOriginalImageUrl(rawSrc, extractImageContext(img))
  if (!resolved) return
  if (activeImgEl === img && activeResolved?.url === resolved.url && hostEl) {
    return
  }

  if (activeRequestId) {
    void chrome.runtime.sendMessage({ type: 'ABORT_INSPECT', requestId: activeRequestId }).catch(() => {})
    activeRequestId = null
  }
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  activeRequestId = requestId
  activeImgEl = img
  activeImgRect = rect
  activeResolved = resolved
  startActiveTracking()

  const req: InspectRequest = {
    type: 'INSPECT',
    requestId,
    url: resolved.url,
    fallbackUrl: resolved.fallbackUrl,
    filename: resolved.filename,
  }
  void chrome.runtime
    .sendMessage<InspectRequest, InspectResponse>(req)
    .then((res) => {
      if (activeRequestId !== requestId) return
      activeRequestId = null
      if (!res || !res.matched) {
        if (!hostEl) {
          stopActiveTracking()
          activeImgEl = null
          activeResolved = null
          activeImgRect = null
        }
        return
      }
      // If pointer already left while fetching asynchronously, drop result silently.
      if (!pinned && lastPointerX >= 0 && !isPointInRect(lastPointerX, lastPointerY, img.getBoundingClientRect(), 6)) {
        stopActiveTracking()
        activeImgEl = null
        activeResolved = null
        activeImgRect = null
        return
      }
      activeInspect = res
      renderPopup(res, resolved, img.getBoundingClientRect())
    })
    .catch(() => {
      if (activeRequestId === requestId) {
        activeRequestId = null
        if (!hostEl) {
          stopActiveTracking()
          activeImgEl = null
          activeResolved = null
          activeImgRect = null
        }
      }
    })
}

document.addEventListener(
  'pointerover',
  (event) => {
    if (!publicConfig.enabled) return
    if (isHostDisabled(window.location.hostname, publicConfig.disabledHosts, publicConfig.siteOrigin)) return
    if (pinned) return
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    const target = event.target
    if (target === hostEl) {
      cancelHideTimer()
      return
    }
    if (activeImgEl && isPointInActiveZone(lastPointerX, lastPointerY)) {
      cancelHideTimer()
      if (target instanceof HTMLImageElement && target === activeImgEl && (hostEl || activeRequestId)) {
        return
      }
    }
    if (hoverShowTimer !== null) window.clearTimeout(hoverShowTimer)
    const cx = event.clientX
    const cy = event.clientY
    // Defer elementsFromPoint hit-testing until the pointer actually rests for HOVER_DEBOUNCE_MS.
    hoverShowTimer = window.setTimeout(() => {
      hoverShowTimer = null
      if (pinned || pointerInsidePopup) return
      const img = target instanceof HTMLImageElement ? target : findHoveredImageFromPoint(cx, cy)
      if (!img) {
        if ((hostEl || activeRequestId) && !isPointInActiveZone(lastPointerX, lastPointerY)) {
          scheduleHide()
        }
        return
      }
      if (img === activeImgEl && (hostEl || activeRequestId)) {
        cancelHideTimer()
        return
      }
      startInspect(img)
    }, HOVER_DEBOUNCE_MS)
  },
  { passive: true }
)

document.addEventListener(
  'pointerout',
  (event) => {
    if (pinned) return
    if (hoverShowTimer !== null) {
      window.clearTimeout(hoverShowTimer)
      hoverShowTimer = null
    }
    if (!hostEl && !activeRequestId) return
    const rel = event.relatedTarget as Node | null
    if (rel && hostEl && (rel === hostEl || hostEl.contains(rel))) return
    if (event.relatedTarget === null) {
      scheduleHide()
      return
    }
    if (!isPointInActiveZone(event.clientX, event.clientY)) {
      scheduleHide()
    }
  },
  { passive: true }
)

document.addEventListener('keydown', (event) => {
  if (!activeInspect || !activeResolved) return
  if (event.key === 'Escape') {
    hidePopup()
    return
  }
  if ((event.key === 'p' || event.key === 'P') && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const target = document.activeElement as HTMLElement | null
    if (target && /INPUT|TEXTAREA|SELECT/.test(target.tagName)) return
    if (activeWrap && activePinBtn) {
      setPinned(!pinned)
    } else {
      pinned = !pinned
      renderPopup(activeInspect, activeResolved, activeImgRect ?? new DOMRect(20, 20, 200, 200))
    }
  }
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if ('moyan_gallery_ext_settings' in changes || 'moyan_gallery_ext_collections' in changes) {
    void refreshConfig()
  }
})

void refreshConfig().finally(() => clearTimers())
