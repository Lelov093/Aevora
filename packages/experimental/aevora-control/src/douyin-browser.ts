/** Public Douyin reads and authorized favorite changes in one managed Playwright browser. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { BrowserContext, Locator, Page, Request, Response, Route } from 'playwright'

/** Browser presentation for a single dedicated profile. */
export type DouyinBrowserMode = 'visible' | 'background'

/** Numeric identity of a public Douyin note. */
export type DouyinNoteId = Branded<'AevoraDouyinNoteId'>

/** Account state reported by the favorite button on a public note. */
export type DouyinFavoriteState = 'saved' | 'unsaved'

/** Outcome after the platform confirms a favorite change and the note is reopened. */
export type DouyinFavoriteResult =
  | { readonly kind: 'verified' }
  | { readonly kind: 'unconfirmed'; readonly readback: {
    readonly httpStatus: number
    readonly statusCode: 0
    readonly observed: DouyinFavoriteState | null
  } }

/** One discovered public work, including its canonical route kind. */
type WorkRef = Branded<'AevoraDouyinWorkRef'>
type WorkKind = 'video' | 'note' | 'article'
interface Work {
  readonly ref: WorkRef
  readonly url: string
  readonly kind: WorkKind
  readonly title: string
}

/** Bounded evidence from a browser read. */
export interface DouyinEvidence {
  readonly report: string
  readonly frame?: Buffer
}

type BrowserFailure = 'busy' | 'denied' | 'expired' | 'budget' | 'login' | 'verification'
  | 'outside-scope' | 'evidence-missing' | 'browser-unavailable' | 'close-unconfirmed'
  | 'candidate-timeout' | 'candidate-unrecognized' | 'platform-blocked' | 'gallery-image-unverified' | 'post-body-unverified'
  | 'comment-text-unverified' | 'favorite-state-unverified' | 'favorite-state-changed'
  | 'favorite-confirmation-timeout' | 'favorite-confirmation-unverified'
const failureText = {
  busy: 'A Douyin operation is already running.',
  denied: 'This companion Session has no current Douyin reading approval.',
  expired: 'The approved Douyin reading window has closed.',
  budget: 'The approved Douyin reading budget is exhausted.',
  login: 'Douyin requires the user to sign in in the dedicated Edge window.',
  verification: 'Douyin requires the user to complete verification in the dedicated Edge window.',
  'outside-scope': 'The page or work is outside this Douyin reading activity.',
  'evidence-missing': 'The approved work did not provide verifiable evidence for this read.',
  'gallery-image-unverified': 'The public gallery did not expose one verifiable current image and page number.',
  'post-body-unverified': 'No verifiable author body was found in the selected public post.',
  'comment-text-unverified': 'No verifiable public comment text was found in the selected work.',
  'favorite-state-unverified': 'The selected note did not report a verifiable favorite state.',
  'favorite-state-changed': 'The favorite state changed before the approved click. Check the current state in the companion chat.',
  'favorite-confirmation-timeout': 'Timed out waiting for Douyin to confirm the favorite change.',
  'favorite-confirmation-unverified': 'Douyin did not confirm the favorite change.',
  'candidate-timeout': 'The public Douyin page did not show any visible work cards before the read deadline.',
  'candidate-unrecognized': 'Douyin showed work cards, but their public work references could not be verified.',
  'platform-blocked': 'Douyin rejected the public page request. The reading activity stopped.',
  'browser-unavailable': 'The dedicated Edge browser could not complete the read. Check its window and status.',
  'close-unconfirmed': 'The dedicated Edge browser could not confirm closure. Check that its window is closed before restarting.',
} satisfies Record<BrowserFailure, string>

/** Recoverable failures from the authorized browser operation or its lifetime. */
export class DouyinReadError extends HarnessError {
  /** @param reason - Stable reason for stopping or declining the read.
   * @param status - HTTP status from the approved platform operation when available.
   */
  constructor(readonly reason: BrowserFailure, status?: number) {
    const message = status === undefined ? failureText[reason] : `${failureText[reason]} HTTP status ${status}.`
    super(message, 'DOUYIN_' + reason.replaceAll('-', '_').toUpperCase())
  }
}

const workPath = /^\/(video|note|article)\/(\d{8,30})\/?$/u
const searchPath = /^\/search\/[^/]{1,840}\/?$/u
const mediaRoot = '[data-e2e="video-detail"], [data-e2e="note-detail"], [data-e2e="image-detail"], [data-e2e="article-detail"]'
const workText = '[data-e2e="article-content"], [data-e2e="note-content"], [data-e2e="video-desc"], [data-e2e="video-title"]'
const noteBody = '[data-e2e="note-content"], .daVLa2m7 .wB7XlRLR .Bfj9rfeR'
const articleBody = '[data-e2e="article-content"]'
const imageSelector = '.swiper-slide-active img, .dySwiperSlideActive img, [data-e2e="image-slide"][aria-current="true"] img, img[data-e2e="note-image"], img[data-e2e="photo-image"]'
const gallerySlideImage = '.dySwiperSlide img'
const nextImage = '[data-e2e="image-next"], [data-e2e="photo-next"], [data-e2e="note-next"], .swiper-button-next, button[aria-label="下一张"], button[aria-label="下一页"]'
const commentPanel = ':is([data-e2e="comment-list"], .comment-mainContent):not(:is([data-e2e="comment-list"], .comment-mainContent) *)'
const commentRows = '[data-e2e="comment-item"], [data-e2e="comment-reply-item"]'
const topLevelComments = `[data-e2e="comment-item"]:not(:is(${commentRows}) *, [data-parent-comment-id])`
const commentText = '[data-e2e="comment-content"], .comment-item-content, .FduGc_lz > .Sh1Da424'
const showComments = '[data-e2e="feed-comment-icon"], [data-e2e="video-player-comment"], [data-e2e="video-comment-icon-container"], button[data-e2e="comment-button"], button[aria-label="查看评论"], button[aria-label="评论"]'
const challenge = '[id^="captcha_container"], [data-e2e="captcha-container"], [data-e2e="verify-popup"]'
const verificationTitle = /^(?:验证码中间页|安全验证|人机验证)$/u
const login = '[data-e2e="login-modal"], [data-e2e="login-panel"]'
const privateView = '[data-e2e="im-dialog"], [data-e2e="conversation-item"]'
const favoriteButton = '[data-e2e="video-player-collect"]'
const favoriteMarkers = { saved: 'video-player-is-collected', unsaved: 'video-player-no-collect' } satisfies Record<DouyinFavoriteState, string>
const favoriteActionPath = '/aweme/v1/web/aweme/collect/'
const favoriteApiOrigin = 'https://www-hj.douyin.com'
const platformBlockStatuses = new Set([401, 403, 429, 451])
const featuredCard = '.discover-video-card-item'
const publicLinks = '[href*="/video/"], [href*="/note/"], [href*="/article/"]'
const linkedCandidates = `a:is(${publicLinks}, [href*="modal_id="]), [data-e2e="feed-active-video"] [data-e2e="player-container"]`
const featuredLinks = `${featuredCard} div:is(${publicLinks})`
const searchGalleryBadge = 'span.TtoFOFHo'
const searchGalleryCards = `[id^="waterfall_item_"] .search-result-card:has(${searchGalleryBadge}:text-is("图文"))`
const workCards = `${featuredCard}, .search-result-card, [data-e2e="search-card"], [data-e2e="search-result"], [data-e2e="feed-active-video"]`
const maxCandidates = 12
const maxComments = 8
const maxPostChars = 2_400
const maxReportBytes = 16_000
const maxFrameBytes = 768_000
const maxFavoriteResponseBytes = 16_000

function publicLocation(url: URL, origin: string): boolean {
  return url.origin === origin && url.username === '' && url.password === ''
    && (url.pathname === '/' || url.pathname === '/jingxuan' || searchPath.test(url.pathname) || workPath.test(url.pathname))
}

function workFrom(url: URL, origin: string, title: string): Work | undefined {
  if (!publicLocation(url, origin)) return
  const match = workPath.exec(url.pathname)
  const kind = match?.[1]
  const id = match?.[2]
  if (id === undefined || (kind !== 'video' && kind !== 'note' && kind !== 'article')) return
  const ref = brandString<WorkRef>(kind + '/' + id)
  return { ref, url: new URL('/' + ref, origin).href, kind, title: excerpt(title, 160) }
}

function excerpt(text: string, limit: number): string {
  return text.replace(/\p{C}/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limit)
}

function evidence(data: object, frame?: Buffer): DouyinEvidence {
  const report = JSON.stringify(data)
  if (Buffer.byteLength(report) > maxReportBytes || (frame !== undefined && (frame.length === 0 || frame.length > maxFrameBytes))) {
    throw new DouyinReadError('evidence-missing')
  }
  return { report, ...frame === undefined ? {} : { frame } }
}

function one(location: Locator): Promise<Locator> {
  return location.count().then(count => {
    if (count !== 1) throw new DouyinReadError('evidence-missing')
    return location
  })
}

function favoriteStateFromMarker(marker: string | null): DouyinFavoriteState | null {
  if (marker === favoriteMarkers.saved) return 'saved'
  if (marker === favoriteMarkers.unsaved) return 'unsaved'
  return null
}

async function verifyFavoriteResponse(response: Response): Promise<void> {
  const status = response.status()
  if (platformBlockStatuses.has(status)) throw new DouyinReadError('platform-blocked', status)
  const headers = response.headers()
  if (!response.ok() || !/^application\/json(?:\s*;|$)/iu.test(headers['content-type'] ?? '')
    || Number(headers['content-length']) > maxFavoriteResponseBytes) {
    throw new DouyinReadError('favorite-confirmation-unverified', status)
  }
  let value: unknown
  try {
    const body = await response.body()
    if (body.byteLength <= maxFavoriteResponseBytes) value = JSON.parse(body.toString('utf8'))
  } catch (_error) {
    throw new DouyinReadError('favorite-confirmation-unverified', status)
  }
  if (typeof value === 'object' && value !== null) {
    if ('status_msg' in value && typeof value.status_msg === 'string') {
      if (/验证码|安全验证|人机验证|短信验证|captcha|verification/iu.test(value.status_msg)) throw new DouyinReadError('verification')
      if (/未登录|请登录|登录后|登录过期|not signed in|login required/iu.test(value.status_msg)) throw new DouyinReadError('login')
    }
    if ('status_code' in value && value.status_code === 0) return
  }
  throw new DouyinReadError('favorite-confirmation-unverified', status)
}

/** In-memory candidate and media selection for one authorized browser context. */
export class DouyinBrowser {
  private candidates = new Map<string, Work>()
  private work: Work | undefined
  private guarded = false
  private navigationFailure: DouyinReadError | undefined
  private requestedUrl: string | undefined

  /** @param context - Owned persistent context.
   * @param page - The only page owned by this activity.
   * @param origin - Exact first-party origin for accepted reads.
   * @param timeoutMs - Bound for DOM reads and navigation.
   */
  constructor(private readonly context: BrowserContext, private readonly page: Page,
    private readonly origin: string, private readonly timeoutMs: number) {}

  /** Open the site for the user to manage sign-in before tools are authorized. */
  async openForLogin(): Promise<void> {
    await this.page.goto(new URL('/', this.origin).href, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs })
  }

  private async guardPublicNavigation(): Promise<void> {
    if (!this.guarded) {
      await this.context.route('**/*', route => this.guardNavigation(route))
      this.guarded = true
    }
  }

  private async checkSignIn(): Promise<void> {
    const signIn = this.page.getByRole('button', { name: '登录', exact: true }).filter({ visible: true })
    if (await signIn.count() > 0) throw new DouyinReadError('login')
  }

  /** Admit public reads. Top-level redirects pause the activity for inspection. */
  async activate(): Promise<void> {
    await this.guardPublicNavigation()
    await this.navigate(new URL('/jingxuan', this.origin))
    await this.checkSignIn()
  }

  /** @returns After the owned context has finished closing. */
  close(): Promise<void> {
    return this.context.close()
  }

  private async guardNavigation(route: Route): Promise<void> {
    const request = route.request()
    if (!request.isNavigationRequest()) return route.continue()
    try {
      const frame = request.frame()
      if (frame.parentFrame() !== null) return route.continue()
      const url = new URL(request.url())
      if (frame !== this.page.mainFrame() || request.method() !== 'GET' || url.href !== this.requestedUrl
        || !publicLocation(url, this.origin)) {
        if (frame === this.page.mainFrame()) this.navigationFailure = new DouyinReadError('outside-scope')
        return await route.abort()
      }
      const response = await route.fetch({ maxRedirects: 0, timeout: this.timeoutMs })
      try {
        const location = response.headers().location
        const status = response.status()
        if (location !== undefined && status >= 300 && status < 400) {
          const target = new URL(location, url)
          this.navigationFailure = new DouyinReadError(
            /\/(?:login|passport)(?:\/|$)/u.test(target.pathname) ? 'login'
              : /\/(?:captcha|verify)(?:\/|$)/u.test(target.pathname) ? 'verification' : 'outside-scope',
          )
          await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Read paused</title>' })
        } else {
          await route.fulfill({ response })
        }
      } finally {
        await response.dispose()
      }
    } catch (_error) {
      // A pending Playwright route can disappear while the activity closes.
      await route.abort().catch(() => undefined)
    }
  }

  private async navigate(url: URL): Promise<void> {
    if (!publicLocation(url, this.origin)) throw new DouyinReadError('outside-scope')
    this.navigationFailure = undefined
    this.requestedUrl = url.href
    let status: number | undefined
    try {
      const response = await this.page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs })
      status = response?.status()
    } catch (_error) {
      throw this.navigationFailure ?? new DouyinReadError('browser-unavailable')
    } finally {
      this.requestedUrl = undefined
    }
    if (this.navigationFailure !== undefined) throw this.navigationFailure
    await this.checkPage()
    if (status !== undefined && platformBlockStatuses.has(status)) {
      throw new DouyinReadError('platform-blocked', status)
    }
    if (status !== undefined && status >= 400) {
      throw new DouyinReadError(status >= 500 ? 'browser-unavailable' : 'evidence-missing', status)
    }
  }

  private async checkPage(work?: Work): Promise<void> {
    const url = new URL(this.page.url())
    if (!publicLocation(url, this.origin) || (work !== undefined && workFrom(url, this.origin, '')?.ref !== work.ref)) {
      throw new DouyinReadError('outside-scope')
    }
    if (await this.page.locator(challenge).filter({ visible: true }).count() > 0
      || verificationTitle.test((await this.page.title()).trim())) throw new DouyinReadError('verification')
    if (await this.page.locator(login).filter({ visible: true }).count() > 0) throw new DouyinReadError('login')
    if (await this.page.locator(privateView).filter({ visible: true }).count() > 0) throw new DouyinReadError('outside-scope')
  }

  private current(): Work {
    if (this.work === undefined) throw new DouyinReadError('outside-scope')
    return this.work
  }

  private async root(): Promise<Locator> {
    const roots = this.page.locator(mediaRoot).filter({ visible: true })
    await roots.first().waitFor({ state: 'visible', timeout: this.timeoutMs })
    return one(roots)
  }

  /** @param query - Optional search words. Omission reads candidates from the recommendation page.
   * @returns Canonical references and visible titles from the current page.
   */
  async discover(query?: string): Promise<DouyinEvidence> {
    this.work = undefined
    this.candidates.clear()
    const url = new URL(query === undefined ? '/jingxuan' : '/search/' + encodeURIComponent(query), this.origin)
    await this.navigate(url)
    const sources = query === undefined ? `${linkedCandidates}, ${featuredLinks}` : `${linkedCandidates}, ${searchGalleryCards}`
    const links = this.page.locator(sources).filter({ visible: true })
    const interrupts = this.page.locator(`${challenge}, ${login}, ${privateView}`).filter({ visible: true })
    try {
      await links.or(interrupts).first().waitFor({ state: 'visible', timeout: this.timeoutMs })
    } catch (error) {
      await this.checkPage()
      const { errors } = await import('playwright')
      if (!(error instanceof errors.TimeoutError)) throw error
      const cards = await this.page.locator(workCards).filter({ visible: true }).count()
      throw new DouyinReadError(cards === 0 ? 'candidate-timeout' : 'candidate-unrecognized')
    }
    await this.checkPage()
    const found = await links.evaluateAll((elements, { featured, galleryBadge }) => elements.slice(0, 72).flatMap(element => {
      if (element.closest('[data-e2e="im-dialog"], [data-e2e="conversation-item"]')) return []
      const href = element.getAttribute('href')
      if (element instanceof HTMLElement && href !== null) {
        const url = URL.parse(href, location.href)
        if (url?.origin !== location.origin) return []
        const card = element.closest(featured)
        if (card !== null && location.pathname === '/jingxuan' && !(element instanceof HTMLAnchorElement)) {
          const id = /^\/(?:video|note|article)\/(\d{8,30})\/?$/u.exec(url.pathname)?.[1]
          if (id === undefined || card.getAttribute('data-aweme-id') !== id) return []
          const title = element.innerText || element.getAttribute('aria-label') || (card instanceof HTMLElement ? card.innerText : '')
          return [{ url: url.href, title: title.slice(0, 160) }]
        }
        if (!(element instanceof HTMLAnchorElement)) return []
        const modalId = url.searchParams.get('modal_id')
        if (modalId !== null && (url.pathname.startsWith('/search/') || url.pathname === '/jingxuan' || url.pathname === '/')) {
          if (!/^\d{8,30}$/u.test(modalId)) return []
          const photo = element.closest('[data-e2e="search-card"], .search-result-card')?.querySelector('[data-e2e="note-image"], [data-e2e="photo-image"]')
          url.pathname = (photo ? '/note/' : '/video/') + modalId
        }
        return [{ url: url.href, title: (element.innerText || element.getAttribute('aria-label') || '').slice(0, 160) }]
      }
      if (element instanceof HTMLElement && element.matches('.search-result-card') && location.pathname.startsWith('/search/')) {
        const owner = element.closest('[id^="waterfall_item_"]')
        const id = /^waterfall_item_(\d{8,30})$/u.exec(owner?.id ?? '')?.[1]
        const badge = element.querySelector(galleryBadge)
        if (id === undefined || badge?.textContent?.trim() !== '图文' || !badge.checkVisibility()) return []
        return [{ url: new URL('/note/' + id, location.origin).href, title: element.innerText.slice(0, 160) }]
      }
      const id = /(?:^|\s)video_(\d{8,30})(?:\s|$)/u.exec(element.className)?.[1]
      const title = element.closest('[data-e2e="feed-active-video"]')?.querySelector('[data-e2e="video-desc"], [data-e2e="video-title"]')?.textContent?.slice(0, 160) ?? ''
      return id === undefined ? [] : [{ url: new URL('/video/' + id, location.origin).href, title }]
    }), { featured: featuredCard, galleryBadge: searchGalleryBadge })
    await this.checkPage()
    if (new URL(this.page.url()).pathname !== url.pathname) throw new DouyinReadError('outside-scope')
    for (const item of found) {
      const work = workFrom(new URL(item.url), this.origin, item.title)
      if (work !== undefined && !this.candidates.has(work.ref)) this.candidates.set(work.ref, work)
      if (this.candidates.size === maxCandidates) break
    }
    if (this.candidates.size === 0) throw new DouyinReadError('candidate-unrecognized')
    return evidence({ kind: 'candidates', observedAt: new Date().toISOString(), candidates: [...this.candidates.values()] })
  }

  /** @param ref - A reference issued by the latest candidate read.
   * @returns The public work identity verified in its detail page.
   */
  async open(ref: string): Promise<DouyinEvidence> {
    const work = this.candidates.get(ref)
    if (work === undefined) throw new DouyinReadError('outside-scope')
    this.work = undefined
    await this.navigate(new URL(work.url))
    await this.checkPage(work)
    this.work = work
    return evidence({ kind: 'opened', work, observedAt: new Date().toISOString() })
  }

  /** Open the exact public note authorized through the local favorite command.
   * @param id - Validated numeric note identifier from the command.
   */
  async openAuthorizedNote(id: DouyinNoteId): Promise<void> {
    this.work = undefined
    const url = new URL('/note/' + id, this.origin)
    const work = workFrom(url, this.origin, '')
    if (work?.kind !== 'note') throw new DouyinReadError('outside-scope')
    await this.guardPublicNavigation()
    await this.navigate(url)
    await this.checkPage(work)
    await this.checkSignIn()
    this.work = work
  }

  private favoriteControl(): Locator {
    return this.page.locator('[data-e2e="note-detail"]').filter({ visible: true })
      .locator(favoriteButton).filter({ visible: true })
  }

  private async waitForFavorite(work: Work, state?: DouyinFavoriteState): Promise<DouyinFavoriteState> {
    await this.checkPage(work)
    const controls = this.favoriteControl()
    const markers = state === undefined ? Object.values(favoriteMarkers) : [favoriteMarkers[state]]
    const known = controls.and(this.page.locator(markers.map(marker => `[data-e2e-state="${marker}"]`).join(', ')))
    const interrupts = this.page.locator(`${challenge}, ${login}, ${privateView}`).filter({ visible: true })
    try {
      await known.or(interrupts).first().waitFor({ state: 'visible', timeout: this.timeoutMs })
    } catch (error) {
      await this.checkPage(work)
      await this.checkSignIn()
      const { errors } = await import('playwright')
      if (error instanceof errors.TimeoutError) throw new DouyinReadError('favorite-state-unverified')
      throw error
    }
    await this.checkPage(work)
    await this.checkSignIn()
    const control = await one(controls)
    const observed = favoriteStateFromMarker(await control.getAttribute('data-e2e-state', { timeout: this.timeoutMs }))
    if (observed !== null && (state === undefined || observed === state)) return observed
    throw new DouyinReadError('favorite-state-unverified')
  }

  /** @returns The observed favorite state on the exact public note currently open. */
  async favoriteState(): Promise<DouyinFavoriteState> {
    const work = this.current()
    if (work.kind !== 'note') throw new DouyinReadError('outside-scope')
    return this.waitForFavorite(work)
  }

  /** Click once and verify the reopened note after a matching success response from the note origin or Douyin's favorite API.
   * @param expected - Favorite state the user expects before the click.
   * @param desired - Favorite state the user has authorized.
   * @param admit - Recheck Session ownership and cancellation before dispatch and before reopening.
   * @returns The verification outcome. An unconfirmed readback includes the successful response and the visible state, if any.
   */
  async setFavorite(expected: DouyinFavoriteState, desired: DouyinFavoriteState, admit: () => void): Promise<DouyinFavoriteResult> {
    const work = this.current()
    if (work.kind !== 'note' || expected === desired) throw new DouyinReadError('outside-scope')
    if (await this.waitForFavorite(work) !== expected) throw new DouyinReadError('favorite-state-changed')
    const control = this.favoriteControl().and(this.page.locator(`[data-e2e-state="${favoriteMarkers[expected]}"]`))
    const noteId = work.ref.slice('note/'.length)
    const action = desired === 'saved' ? '1' : '0'
    const dispatched = new Set<Request>()
    const observe = (request: Request): void => {
      const url = URL.parse(request.url())
      if (url === null || (url.origin !== this.origin && url.origin !== favoriteApiOrigin)
        || url.pathname !== favoriteActionPath || request.method() !== 'POST'
        || request.isNavigationRequest() || request.serviceWorker() !== null || request.frame() !== this.page.mainFrame()
        || url.searchParams.has('aweme_id') || url.searchParams.has('action')) return
      const type = request.headers()['content-type'] ?? ''
      const body = request.postData()
      if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/iu.test(type) || body === null) return
      const fields = new URLSearchParams(body)
      const ids = fields.getAll('aweme_id')
      const actions = fields.getAll('action')
      if (ids.length === 1 && ids[0] === noteId && actions.length === 1 && actions[0] === action) dispatched.add(request)
    }
    admit()
    this.page.on('request', observe)
    let httpStatus: number
    try {
      const confirmation = this.page.waitForResponse(async (response) => {
        if (!dispatched.has(response.request())) return false
        await verifyFavoriteResponse(response)
        return true
      }, { timeout: this.timeoutMs })
      const interruption = this.page.locator(`${challenge}, ${login}, ${privateView}`).filter({ visible: true })
        .first().waitFor({ state: 'visible', timeout: this.timeoutMs }).then(async () => {
          await this.checkPage(work)
          throw new DouyinReadError('favorite-confirmation-unverified')
        })
      const [, response] = await Promise.all([
        control.click({ timeout: this.timeoutMs }),
        Promise.race([confirmation, interruption]),
      ])
      if (dispatched.size !== 1) throw new DouyinReadError('favorite-confirmation-unverified')
      httpStatus = response.status()
    } catch (error) {
      if (this.navigationFailure !== undefined) throw this.navigationFailure
      await this.checkPage(work)
      await this.checkSignIn()
      const { errors } = await import('playwright')
      if (error instanceof errors.TimeoutError) throw new DouyinReadError('favorite-confirmation-timeout')
      throw error
    } finally {
      this.page.off('request', observe)
    }
    await this.checkPage(work)
    await this.checkSignIn()
    admit()
    await this.navigate(new URL(work.url))
    try {
      await this.waitForFavorite(work, desired)
      return { kind: 'verified' }
    } catch (error) {
      if (!(error instanceof DouyinReadError) || error.reason !== 'favorite-state-unverified') throw error
      const marker = await this.favoriteControl().evaluateAll(controls =>
        controls.length === 1 ? controls[0]?.getAttribute('data-e2e-state') ?? null : null)
      await this.checkPage(work)
      await this.checkSignIn()
      return { kind: 'unconfirmed', readback: { httpStatus, statusCode: 0, observed: favoriteStateFromMarker(marker) } }
    }
  }

  /** @returns The selected work's published text, with an excerpt marker when it exceeds the read limit. */
  async readPost(): Promise<DouyinEvidence> {
    const work = this.current()
    await this.checkPage(work)
    const root = await this.root()
    const bodies = root.locator(work.kind === 'note' ? noteBody : work.kind === 'article' ? articleBody : workText).filter({ visible: true })
    let raw: string
    try {
      await bodies.first().waitFor({ state: 'visible', timeout: this.timeoutMs })
      if (work.kind !== 'video' && await bodies.count() !== 1) throw new DouyinReadError('post-body-unverified')
      const body = work.kind === 'video' ? bodies.first() : bodies
      raw = await body.innerText({ timeout: this.timeoutMs })
    } catch (error) {
      await this.checkPage(work)
      const { errors } = await import('playwright')
      if (error instanceof errors.TimeoutError) throw new DouyinReadError('post-body-unverified')
      throw error
    }
    await this.checkPage(work)
    const text = excerpt(raw, maxPostChars + 1)
    if (text === '') throw new DouyinReadError('post-body-unverified')
    return evidence({ kind: 'post', work, observedAt: new Date().toISOString(), text: text.slice(0, maxPostChars),
      ...text.length > maxPostChars ? { truncated: true } : {} })
  }

  /** @param limit - Maximum number of visible top-level comments, between one and eight.
   * @returns Comment text belonging to the selected public work.
   */
  async readComments(limit = maxComments): Promise<DouyinEvidence> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxComments) throw new DouyinReadError('outside-scope')
    const work = this.current()
    await this.checkPage(work)
    const interrupts = this.page.locator(`${challenge}, ${login}, ${privateView}`).filter({ visible: true })
    const waitFor = async (locator: Locator): Promise<void> => {
      await locator.or(interrupts).first().waitFor({ state: 'visible', timeout: this.timeoutMs })
      await this.checkPage(work)
    }
    let visible: string[]
    try {
      const note = work.kind === 'note' ? await this.root() : undefined
      const panel = (note ?? this.page).locator(commentPanel).filter({ visible: true })
      if (await panel.count() === 0) {
        const root = note ?? await this.root()
        const controls = root.locator(showComments).filter({ visible: true })
        await waitFor(panel.or(controls))
        if (await panel.count() === 0) {
          const open = await one(controls)
          await open.click({ timeout: this.timeoutMs })
        }
      }
      await waitFor(panel)
      const section = await one(panel)
      const ownersMatch = await section.evaluate((element, id) => {
        const container = element.closest('[data-aweme-id], [data-video-id]')
        return ['data-aweme-id', 'data-video-id'].every(name => !container?.hasAttribute(name) || container.getAttribute(name) === id)
      }, work.ref.slice(work.kind.length + 1))
      if (!ownersMatch) throw new DouyinReadError('outside-scope')
      const entries = section.locator(topLevelComments).filter({ visible: true })
      await waitFor(entries)
      visible = await entries.evaluateAll((items, { limit, rows, selector }) => {
        const texts: string[] = []
        for (const row of items) {
          const owned = [...row.querySelectorAll(selector)].filter((node): node is HTMLElement => node instanceof HTMLElement
            && node.closest(rows) === row && !node.closest('[aria-hidden="true"], [inert]')
            && node.checkVisibility({ visibilityProperty: true }))
          const [body, ambiguous] = owned.filter(node => !owned.some(parent => parent !== node && parent.contains(node)))
          if (body === undefined || ambiguous !== undefined) continue
          const text = body.innerText.trim()
          if (text === '') continue
          texts.push(text.slice(0, 480))
          if (texts.length === limit) break
        }
        return texts
      }, { limit, rows: commentRows, selector: commentText })
    } catch (error) {
      await this.checkPage(work)
      const { errors } = await import('playwright')
      if (error instanceof errors.TimeoutError) throw new DouyinReadError('comment-text-unverified')
      throw error
    }
    await this.checkPage(work)
    const texts = visible.map(text => excerpt(text, 480)).filter(Boolean)
    if (texts.length === 0) throw new DouyinReadError('comment-text-unverified')
    return evidence({ kind: 'comments', work, observedAt: new Date().toISOString(), texts })
  }

  /** @returns A decoded player frame and the observed progress interval for the selected video. */
  async sampleVideo(): Promise<DouyinEvidence> {
    const work = this.current()
    if (work.kind !== 'video') throw new DouyinReadError('outside-scope')
    await this.checkPage(work)
    const root = await this.root()
    const player = await one(root.locator('video').filter({ visible: true }))
    const bound = await player.elementHandle({ timeout: this.timeoutMs })
    if (bound === null) throw new DouyinReadError('evidence-missing')
    const position = () => bound.evaluate(element => {
      if (!(element instanceof HTMLVideoElement) || !element.isConnected) return null
      const source = element.currentSrc || (element.srcObject instanceof MediaStream ? element.srcObject.id : '')
      return { source, ms: Math.trunc(element.currentTime * 1_000), documentAt: performance.timeOrigin }
    })
    let startingSource = ''
    try {
      const before = await position()
      if (before === null || before.source === '' || before.ms < 0) throw new DouyinReadError('evidence-missing')
      startingSource = before.source
      const played = await bound.evaluate(async (element, timeout) => {
        if (!(element instanceof HTMLVideoElement)) return false
        try {
          element.muted = true
          await element.play()
        } catch (_error) {
          return false
        }
        const start = element.currentTime
        return new Promise<boolean>(resolve => {
          const finish = (ok: boolean): void => {
            clearTimeout(timer)
            element.removeEventListener('timeupdate', progress)
            resolve(ok)
          }
          const progress = (): void => {
            if (!element.seeking && element.currentTime > start && element.videoWidth > 0 && element.videoHeight > 0) finish(true)
          }
          const timer = setTimeout(() => finish(false), timeout)
          element.addEventListener('timeupdate', progress)
        })
      }, this.timeoutMs)
      if (!played) {
        await this.checkPage(work)
        throw new DouyinReadError('evidence-missing')
      }
      const frame = await bound.screenshot({ type: 'jpeg', quality: 68, timeout: this.timeoutMs })
      const after = await position()
      await this.checkPage(work)
      if (after === null || before.source !== after.source || before.documentAt !== after.documentAt
        || after.ms <= before.ms) throw new DouyinReadError('evidence-missing')
      return evidence({ kind: 'video', work, observedAt: new Date().toISOString(), startMs: before.ms, endMs: after.ms }, frame)
    } finally {
      if (startingSource !== '' && !this.page.isClosed()) {
        await bound.evaluate((element, source) => {
          if (!(element instanceof HTMLVideoElement)) return
          const actual = element.currentSrc || (element.srcObject instanceof MediaStream ? element.srcObject.id : '')
          if (actual === source) element.pause()
        }, startingSource).catch(() => undefined) // The bound player can be detached during navigation or stop.
      }
      await bound.dispose()
    }
  }

  /** @param advance - Whether to use the current gallery's next-page control before observing.
   * @returns Evidence for one loaded image at a verified page number.
   */
  async sampleImage(advance: boolean): Promise<DouyinEvidence> {
    const work = this.current()
    if (work.kind !== 'note') throw new DouyinReadError('outside-scope')
    await this.checkPage(work)
    const root = await this.root()
    const index = root.locator('.swiper-pagination-current, [data-e2e="image-current"]').filter({ visible: true })
    const visibleImage = root.locator(imageSelector).filter({ visible: true })
    const galleryImages = root.locator(gallerySlideImage).filter({ visible: true })
    const currentImage = async (): Promise<Locator> => {
      if (await visibleImage.count() > 0) return one(visibleImage)
      const positions = await galleryImages.evaluateAll(images => images.flatMap((image, position) => {
        const slide = image.closest('.dySwiperSlide')
        if (slide === null || !(image instanceof HTMLImageElement) || !image.complete || image.naturalWidth === 0) return []
        for (let node: Element | null = image; node !== null; node = node.parentElement) {
          const style = getComputedStyle(node)
          if (/\bblur\(/u.test(style.filter) || Number(style.opacity) === 0 || node.getAttribute('aria-hidden') === 'true') return []
          if (node === slide) break
        }
        const bounds = image.getBoundingClientRect()
        if (bounds.right <= 0 || bounds.bottom <= 0 || bounds.left >= innerWidth || bounds.top >= innerHeight) return []
        const x = (Math.max(0, bounds.left) + Math.min(innerWidth, bounds.right)) / 2
        const y = (Math.max(0, bounds.top) + Math.min(innerHeight, bounds.bottom)) / 2
        return document.elementFromPoint(x, y)?.closest('.dySwiperSlide') === slide ? [position] : []
      }))
      const [position, other] = positions
      if (position === undefined || other !== undefined) throw new DouyinReadError('gallery-image-unverified')
      return galleryImages.nth(position)
    }
    const pageNumber = async (image: Locator): Promise<number> => {
      let value: number
      if (await index.count() > 0) {
        const match = /^\s*(\d{1,3})(?:\s*\/\s*\d{1,3})?\s*$/u.exec(await (await one(index)).innerText({ timeout: this.timeoutMs }))
        value = Number(match?.[1])
      } else {
        value = await image.evaluate(element => {
          const slide = element.closest('.dySwiperSlide')
          const parent = slide?.parentElement
          if (slide === null || slide === undefined || parent === null || parent === undefined) return 0
          const declared = slide.getAttribute('data-swiper-slide-index') ?? slide.getAttribute('data-index')
          if (declared !== null && /^\d{1,3}$/u.test(declared)) return Number(declared) + 1
          const siblings = [...parent.children].filter(child => child.matches('.dySwiperSlide:not(.swiper-slide-duplicate)'))
          return siblings.indexOf(slide) + 1
        })
      }
      if (!Number.isSafeInteger(value) || value < 1) throw new DouyinReadError('gallery-image-unverified')
      return value
    }
    const readSource = (element: Element): string | null => element instanceof HTMLImageElement && element.isConnected
      && element.complete && element.naturalWidth > 0 ? element.currentSrc : null
    await visibleImage.or(galleryImages).first().waitFor({ state: 'visible', timeout: this.timeoutMs })
    const beforeImage = await currentImage()
    const previous = await pageNumber(beforeImage)
    const previousSource = await beforeImage.evaluate(readSource)
    if (previousSource === null || previousSource === '') throw new DouyinReadError('gallery-image-unverified')
    if (advance) {
      const next = await one(root.locator(nextImage).filter({ visible: true }))
      await next.click({ timeout: this.timeoutMs })
      await index.filter({ hasText: new RegExp('^\\s*' + String(previous + 1) + '(?:\\s*/\\s*\\d+)?\\s*$', 'u') })
        .waitFor({ state: 'visible', timeout: this.timeoutMs })
    }
    const image = await currentImage()
    const number = await pageNumber(image)
    const bound = await image.elementHandle({ timeout: this.timeoutMs })
    if (bound === null) throw new DouyinReadError('gallery-image-unverified')
    try {
      const source = () => bound.evaluate(readSource)
      const before = await source()
      if (before === null || before === '' || (advance && before === previousSource)) throw new DouyinReadError('gallery-image-unverified')
      const frame = await bound.screenshot({ type: 'jpeg', quality: 68, timeout: this.timeoutMs })
      await this.checkPage(work)
      const stillCurrent = await currentImage()
      if (await source() !== before || await stillCurrent.evaluate(readSource) !== before
        || await pageNumber(stillCurrent) !== number) throw new DouyinReadError('gallery-image-unverified')
      return evidence({ kind: 'image', work, imagePage: number, observedAt: new Date().toISOString() }, frame)
    } finally {
      await bound.dispose()
    }
  }
}

/** Launch the exact dedicated profile with Microsoft Edge.
 * @param directory - Exclusive persistent browser data directory owned by this Profile.
 * @param mode - Windowed or headless execution for this launch.
 * @param timeoutMs - Maximum startup and operation wait.
 * @param origin - Fixed public origin. The integration test substitutes its loopback server.
 * @returns A browser whose caller owns closure.
 */
export async function openDouyinBrowser(directory: string, mode: DouyinBrowserMode, timeoutMs: number,
  origin = 'https://www.douyin.com'): Promise<DouyinBrowser> {
  const { chromium } = await import('playwright')
  const context = await chromium.launchPersistentContext(directory, {
    channel: 'msedge', headless: mode === 'background', acceptDownloads: false,
    serviceWorkers: 'block', timeout: timeoutMs, viewport: { width: 1_200, height: 820 },
  })
  try {
    const page = context.pages()[0] ?? await context.newPage()
    await Promise.all(context.pages().filter(candidate => candidate !== page).map(candidate => candidate.close()))
    return new DouyinBrowser(context, page, origin, timeoutMs)
  } catch (error) {
    await context.close()
    throw error
  }
}
