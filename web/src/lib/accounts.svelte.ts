// Who the listener is on each service. Tokens stay in this browser (localStorage) and go only to
// their own service, through the Worker or the extension. Signing in is in lib/login.ts.

export interface ScAccount {
  token: string
  id: number
  name: string
  avatar?: string | null
}

export interface YaAccount {
  token: string
  uid: number
  name: string
  plus: boolean
}

export interface SpAccount {
  token: string
  clientToken: string
  expiresAt: number
  id: string
  name: string
  avatar?: string | null
  spDc?: string
}

/** Apple Music, in the desktop app: a Music User Token, or the app's handle for its web player
 *  sign-in (the app keeps the real one). The storefront ('es') is asked once. */
export interface AmAccount {
  token: string
  storefront: string
  name?: string
}

/** Last.fm: the listener's own registered app (key and secret), and the session key Last.fm
 *  gave for their account once they allowed it. The secret only ever signs a request. */
export interface LastFmAccount {
  key: string
  secret: string
  session: string
  name?: string
}

/** Tidal: the OAuth token PKCE gave, the refresh token that keeps it alive, and the client id the
 *  sign-in used (Tidal's public one, or the listener's own). */
export interface TidalAccount {
  token: string
  refresh: string
  expiresAt: number
  clientId?: string
  name?: string
}

function load<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem('yc.acc.' + key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function save(key: string, value: unknown) {
  try {
    if (value == null) localStorage.removeItem('yc.acc.' + key)
    else localStorage.setItem('yc.acc.' + key, JSON.stringify(value))
  } catch {
    // kept for this visit only
  }
}

export const accounts = $state({
  sc: load<ScAccount>('sc'),
  ya: load<YaAccount>('ya'),
  sp: load<SpAccount>('sp'),
  am: load<AmAccount>('am'),
  lf: load<LastFmAccount>('lf'),
  ti: load<TidalAccount>('ti'),
  amSession: 0,
  /** Whether this browser is signed in on YouTube: the extension signs YouTube's requests with it. */
  yt: false,
  /** The YouTube account those requests come back as — proof the session took. */
  ytName: null as string | null,
})

export const scToken = () => accounts.sc?.token
export const yaToken = () => accounts.ya?.token
export const spToken = () => accounts.sp?.token
export const spClientToken = () => accounts.sp?.clientToken

export function setSoundCloud(account: ScAccount | null) {
  accounts.sc = account
  save('sc', account)
}

export function setYandex(account: YaAccount | null) {
  accounts.ya = account
  save('ya', account)
}

export function setSpotify(account: SpAccount | null) {
  accounts.sp = account
  save('sp', account)
}

/** A new connection can reuse the same native handle; storefront updates belong to the current session. */
export function setAppleMusic(account: AmAccount | null, expectedSession?: number): boolean {
  if (expectedSession !== undefined && accounts.amSession !== expectedSession) return false
  if (expectedSession === undefined || !account) accounts.amSession++
  accounts.am = account
  save('am', account)
  return true
}

export function setLastFm(account: LastFmAccount | null) {
  accounts.lf = account
  save('lf', account)
}

export function setTidal(account: TidalAccount | null) {
  accounts.ti = account
  save('ti', account)
}
