// Signing in, without copying tokens. SoundCloud: the extension reads the session of soundcloud.com
// in this browser (its oauth_token cookie); signed out there, it opens SoundCloud's sign-in and
// takes the token the site's own requests carry once the listener is in — as the app's login
// WebView does. Yandex: the extension opens Yandex ID and catches the token it hands back.

import { tr } from './i18n.svelte'
import { accounts, setAppleMusic, setSoundCloud, setSpotify, setTidal, setYandex } from './accounts.svelte'
import type { Service } from './catalog'
import { appleMusicSupported, extension, extensionCall, onAppleMusicToken, onHostEvent, onSpotifyToken, onTidalCode, onToken, spotifySupported, tidalSignIn, type SpotifyTokenPayload } from './extension'
import { invalidateServiceHomeCache, liveYtAccountKey, markYtAccountResolved } from './homeCache'
import * as applemusic from './services/applemusic'
import * as soundcloud from './services/soundcloud'
import * as spotify from './services/spotify'
import * as tidal from './services/tidal'
import * as yandex from './services/yandex'
import * as youtube from './services/youtube'
import { reason, toast } from './toast.svelte'

type Waiter = { resolve: () => void; reject: (e: unknown) => void }
const waiting: Record<'sc' | 'ya' | 'sp' | 'am', Waiter | null> = { sc: null, ya: null, sp: null, am: null }

async function useSoundCloud(token: string) {
  const prevId = accounts.sc?.id
  const me = await soundcloud.me(token)
  soundcloud.resetMyIdCache()
  setSoundCloud({ token, id: me.id, name: me.username, avatar: soundcloud.art(me.avatar_url, 't200x200') })
  if (prevId !== me.id) void invalidateServiceHomeCache('sc')
  return me.username
}

async function useYandex(token: string) {
  const prevUid = accounts.ya?.uid
  const a = await yandex.account(token)
  setYandex({ token, uid: a.uid, name: a.name, plus: a.plus })
  if (prevUid !== a.uid) void invalidateServiceHomeCache('ya')
  return a.name
}

async function useSpotify(session: SpotifyTokenPayload & { spDc?: string }) {
  const prevId = accounts.sp?.id
  const profile = await spotify.account({ token: session.token, clientToken: session.clientToken, expiresAt: session.expiresAt })
  setSpotify({
    token: session.token,
    clientToken: session.clientToken,
    expiresAt: session.expiresAt,
    id: profile.id,
    name: profile.name,
    avatar: profile.avatar,
    spDc: session.spDc,
  })
  if (prevId !== profile.id) void invalidateServiceHomeCache('sp')
  return profile.name
}

/** [token]: a Music User Token, or the desktop app's handle for its web player sign-in. Taken once
 *  Apple answers with the storefront — a token it refuses signs nothing in. */
async function useAppleMusic(token: string) {
  setAppleMusic({ token, storefront: '' })
  const session = accounts.amSession
  void invalidateServiceHomeCache('am')
  try {
    const { storefront } = await applemusic.account()
    if (!setAppleMusic({ token, storefront, name: tr('магазин %s', storefront.toUpperCase()) }, session)) {
      throw new Error(tr('Аккаунт изменился: повтори действие'))
    }
  } catch (e) {
    setAppleMusic(null, session)
    throw e
  }
  return 'Apple Music'
}

// A token can arrive after a reload too: the extension holds it until a YouCloud page listens.
function caught(service: 'sc' | 'ya', use: (token: string) => Promise<string>, known: () => string | undefined) {
  onToken(service, async (token) => {
    if (known() === token) return
    const waiter = waiting[service]
    waiting[service] = null
    try {
      const name = await use(token)
      if (waiter) waiter.resolve()
      else toast(tr('%s подключён: %s', service === 'sc' ? 'SoundCloud' : tr('Яндекс'), name))
    } catch (e) {
      if (waiter) waiter.reject(e)
      else toast(tr('Вход не удался: %s', reason(e)))
    }
  })
}
caught('sc', useSoundCloud, () => accounts.sc?.token)
caught('ya', useYandex, () => accounts.ya?.token)
onSpotifyToken(async (session) => {
  if (accounts.sp?.token === session.token) return
  const waiter = waiting.sp
  waiting.sp = null
  try {
    const name = await useSpotify(session)
    if (waiter) waiter.resolve()
    else toast(tr('%s подключён: %s', 'Spotify', name))
  } catch (e) {
    if (waiter) waiter.reject(e)
    else toast(tr('Вход не удался: %s', reason(e)))
  }
})

// The app's Tidal window caught the code: finish the exchange the page started with its verifier.
onTidalCode(async (code) => {
  try {
    const name = await useTidal(code)
    toast(tr('%s подключён', name))
  } catch (e) {
    toast(tr('Вход не удался: %s', reason(e)))
  }
})

onAppleMusicToken(async (token) => {
  const waiter = waiting.am
  waiting.am = null
  try {
    const name = await useAppleMusic(token)
    if (waiter) waiter.resolve()
    else toast(tr('%s подключён: %s', 'Apple Music', name))
  } catch (e) {
    if (waiter) waiter.reject(e)
    else toast(tr('Вход не удался: %s', reason(e)))
  }
})

/** Opens the service's sign-in in a new tab; done when the extension has caught the token. */
async function loginInTab(service: 'sc' | 'ya' | 'sp' | 'am'): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    waiting[service] = { resolve, reject }
    setTimeout(() => {
      if (waiting[service]?.resolve === resolve) {
        waiting[service] = null
        reject(new Error(tr('вход не завершился за 10 минут')))
      }
    }, 10 * 60_000)
  })
  await extensionCall(service === 'sc' ? 'sc-login' : service === 'ya' ? 'ya-login' : service === 'am' ? 'am-login' : 'sp-login')
  return done
}

export async function connectSoundCloud(pasted?: string): Promise<void> {
  if (pasted?.trim()) {
    await useSoundCloud(pasted.trim())
    return
  }
  if (!(await extension())) throw new Error(tr('Нужно расширение YouCloud — или вставь токен вручную'))
  const session = await extensionCall<string | null>('sc-token')
  if (session) {
    try {
      await useSoundCloud(session)
      return
    } catch {
      // A stale cookie: signing in again on soundcloud.com gives a fresh token.
    }
  }
  return loginInTab('sc')
}

export async function connectYandex(): Promise<void> {
  if (!(await extension())) throw new Error(tr('Для Яндекса нужно расширение YouCloud'))
  return loginInTab('ya')
}

/** YouTube is signed in as this browser is: whether it is, checked now and whenever the tab comes back. */
export async function refreshYouTube() {
  try {
    const signed = await youtube.signedIn()
    const name = signed ? await youtube.accountName().catch(() => null) : null
    accounts.yt = signed
    accounts.ytName = name
  } finally {
    markYtAccountResolved(liveYtAccountKey())
  }
}
refreshYouTube()

// As the app does coming back to the foreground: a lapsed SoundCloud session is renewed before a
// tap depends on it, checked at most every 15 minutes.
const SC_CHECK_INTERVAL_MS = 15 * 60_000
let scCheckedAt = 0
function checkSoundCloud() {
  if (!accounts.sc || Date.now() - scCheckedAt < SC_CHECK_INTERVAL_MS) return
  scCheckedAt = Date.now()
  soundcloud.checkSession().catch(() => {})
}
function checkSpotify() {
  if (!accounts.sp || Date.now() - scCheckedAt < SC_CHECK_INTERVAL_MS) return
  spotify.checkSession().catch(() => {})
}
checkSoundCloud()
checkSpotify()

addEventListener('focus', () => {
  refreshYouTube()
  checkSoundCloud()
  checkSpotify()
})
// Masaki says when Google's sign-in lands, without waiting for the tab to be focused again.
onHostEvent((e) => e.event === 'session' && e.service === 'yt' && refreshYouTube())

/** Opens Google's sign-in for YouTube; the session counts as soon as the listener is back here. */
export async function connectYouTube(): Promise<void> {
  if (!(await extension())) throw new Error(tr('Для YouTube нужно расширение YouCloud'))
  await extensionCall('yt-login')
}

export async function connectSpotify(pasted?: string): Promise<void> {
  const raw = pasted?.trim().replace(/^sp_dc=/i, '')
  if (raw) {
    const s = await spotify.mintSessionFromCookie(raw)
    if (s.isAnonymous) throw new Error(tr('Spotify не узнал этот sp_dc'))
    await useSpotify({ token: s.token, clientToken: s.clientToken, expiresAt: s.expiresAt, spDc: raw })
    return
  }
  if (!(await extension()) || !spotifySupported()) {
    throw new Error(tr('Для входа в Spotify обнови расширение YouCloud до 0.10.0 или вставь sp_dc вручную'))
  }
  const hasCookie = await extensionCall<boolean>('sp-token').catch(() => false)
  if (hasCookie) {
    const renewed = await extensionCall<SpotifyTokenPayload | null>('sp-renew', 35_000).catch(() => null)
    if (renewed?.token && renewed?.clientToken) {
      try {
        await useSpotify(renewed)
        return
      } catch {
        // Stale cookie; fall through to interactive sign-in.
      }
    }
  }
  return loginInTab('sp')
}

/**
 * Tidal: the listener allows YouCloud on Tidal's own page and brings back the address Tidal sent
 * them to, which carries the code. PKCE means the code is worthless without the verifier this
 * browser made, so a pasted address from anywhere else cannot be traded.
 */
export async function connectTidal(link: string): Promise<void> {
  await useTidal(tidal.codeFrom(link))
  toast(tr('Tidal подключён'))
}

/** Tidal's code, from either half of the sign-in: the app's own window, or an address brought back. */
async function useTidal(code: string) {
  await tidal.exchange(code)
  accounts.ti = { ...accounts.ti!, name: 'Tidal' }
  void invalidateServiceHomeCache('ti')
  return 'Tidal'
}

/**
 * Starts a Tidal sign-in: makes this browser the PKCE half and opens Tidal's own allow page. The
 * verifier only exists here, so the sign-in has to be finished in the same browser it started in.
 *
 * In the app the page opens in the app's own window, which watches for the address Tidal sends the
 * listener back to and hands the code straight to [useTidal] — nothing to copy. In a browser no one
 * can watch that address, so the listener brings it back by hand.
 */
export async function startTidal(): Promise<void> {
  const link = await tidal.authUrl()
  if ((await extension()) && tidalSignIn()) {
    await extensionCall('ti-login', 15_000, { url: link })
    return
  }
  window.open(link, '_blank', 'noopener')
}

/** What Tidal's page sent back, or nothing: the paste box takes the whole address. */
export const tidalCode = (link: string) => {
  try {
    return tidal.codeFrom(link)
  } catch {
    return null
  }
}

/** Apple Music, in the desktop app: [pasted], the media-user-token cookie from music.apple.com;
 *  otherwise the app's sign-in window (MusicKit's with the listener's developer token, else
 *  music.apple.com's own). */
export async function connectAppleMusic(pasted?: string): Promise<void> {
  if (!appleMusicSupported()) throw new Error(tr('Apple Music есть только в приложении YouCloud'))
  const raw = pasted?.trim().replace(/^media-user-token=/i, '')
  if (raw) {
    const r = await extensionCall<{ token: string }>('am-cookie', 40_000, { token: raw })
    await useAppleMusic(r.token)
    return
  }
  return loginInTab('am')
}

export async function connect(svc: Service): Promise<void> {
  if (svc === 'sc') return connectSoundCloud()
  if (svc === 'ya') return connectYandex()
  if (svc === 'sp') return connectSpotify()
  if (svc === 'am') return connectAppleMusic()
  if (svc === 'ti') return startTidal()
  return connectYouTube()
}

export function disconnect(svc: Service) {
  if (svc === 'sc') {
    setSoundCloud(null)
    soundcloud.resetMyIdCache()
  }
  if (svc === 'ya') setYandex(null)
  if (svc === 'sp') setSpotify(null)
  if (svc === 'am') setAppleMusic(null)
  if (svc === 'ti') setTidal(null)
  if (svc === 'sc' || svc === 'ya' || svc === 'sp' || svc === 'am') spotify.clearAudioCache()
  void invalidateServiceHomeCache(svc)
}
