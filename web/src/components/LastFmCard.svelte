<script lang="ts">
  // Last.fm in Settings: the listener brings their own API key and secret (registered once at
  // last.fm/api/account/create — there is no way to guess one, and the app must not ship someone
  // else's), then allows YouCloud from their Last.fm page, and from then on what plays here is
  // scrobbled there. The secret stays in this browser and only ever signs a request.
  import { tr } from '../lib/i18n.svelte'
  import { onMount } from 'svelte'
  import { accounts, setLastFm } from '../lib/accounts.svelte'
  import { remember } from '../lib/state.svelte'
  import { extensionCall, lastfmSignIn } from '../lib/extension'
  import * as lastfm from '../lib/services/lastfm'
  import { flushPlays, resetScrobbles, scrobbling } from '../lib/scrobble.svelte'
  import { reason, toast } from '../lib/toast.svelte'
  import Icon from './Icon.svelte'
  import Switch from './Switch.svelte'

  let key = $state('')
  let secret = $state('')
  let busy = $state(false)
  let waiting = $state(false)
  let error = $state<string | null>(null)

  const connected = $derived(!!accounts.lf?.session)
  const name = $derived(accounts.lf?.name ?? null)

  onMount(() => {
    if (accounts.lf) {
      lastfm.setKeys({ key: accounts.lf.key, secret: accounts.lf.secret })
      lastfm.setSessionKey(accounts.lf.session)
      scrobbling.on = true
      void flushPlays()
    }
    // Leaving Settings ends the wait: nothing is left asking Last.fm every three seconds.
    return () => {
      if (!waiting) return
      clearInterval(poll)
      if (lastfmSignIn()) void extensionCall('lf-login-close', 5_000).catch(() => undefined)
    }
  })

  function save(key: string, secret: string, session: string, name?: string) {
    setLastFm({ key, secret, session, name })
    lastfm.setKeys({ key, secret })
    lastfm.setSessionKey(session)
  }

  async function addKeys() {
    error = null
    const k = key.trim()
    const s = secret.trim()
    if (!k || !s) return
    save(k, s, '')
    lastfm.setSessionKey(null)
    // The keys are only good or bad once Last.fm has been asked for a token with them.
    busy = true
    try {
      await lastfm.beginAuth()
      toast(tr('Ключ Last.fm подходит — теперь разреши YouCloud на своей странице Last.fm'))
    } catch (e) {
      error = reason(e)
      setLastFm(null)
      lastfm.setKeys(null)
    } finally {
      busy = false
    }
  }

  let poll: ReturnType<typeof setInterval> | undefined
  /** One question to Last.fm at a time: a slow answer must not overlap the next tick's. */
  let asking = false

  /** Opens Last.fm's allow page and asks for the session until the listener has said yes there.
   *  Last.fm answers 14 until they do, so the asking is a poll and not a wait.
   *
   *  In the app the page goes in a window of its own — `window.open` does nothing in a webview, which
   *  is why the button used to look dead — and that window is taken away once the listener agrees.
   *  In a browser it opens as a tab, and this page is where the good news shows up. */
  async function connect() {
    error = null
    busy = true
    try {
      const { token, url } = await lastfm.beginAuth()
      const inApp = lastfmSignIn()
      if (inApp) await extensionCall('lf-login', 15_000, { url })
      else window.open(url, '_blank', 'noopener')
      waiting = true
      clearInterval(poll)
      poll = setInterval(async () => {
        if (asking) return
        asking = true
        try {
          const who = await lastfm.handshake(token)
          clearInterval(poll)
          waiting = false
          busy = false
          if (inApp) void extensionCall('lf-login-close', 5_000).catch(() => undefined)
          setLastFm({ key: accounts.lf!.key, secret: accounts.lf!.secret, session: lastfm.currentSessionKey() ?? '', name: who })
          scrobbling.on = true
          remember('lfScrobble', true)
          void flushPlays()
          toast(tr('Last.fm подключён: %s', who))
        } catch (e) {
          if (!lastfm.awaitingAuthorisation(e)) {
            clearInterval(poll)
            waiting = false
            busy = false
            error = reason(e)
          }
        } finally {
          asking = false
        }
      }, 3_000)
    } catch (e) {
      busy = false
      error = reason(e)
    }
  }

  function toggle(v: boolean) {
    scrobbling.on = v
    remember('lfScrobble', v)
    if (!v) resetScrobbles()
  }

  function disconnect() {
    clearInterval(poll)
    setLastFm(null)
    lastfm.setKeys(null)
    lastfm.setSessionKey(null)
    scrobbling.on = false
    resetScrobbles()
    key = ''
    secret = ''
  }
</script>

<section class="card glass rise">
  <h2 class="headline title">Last.fm</h2>
  {#if connected}
    <p class="muted lead">
      {name ? tr('Скроббит на %s — что играет здесь, попадает в твой профиль.', name) : tr('Что играет здесь, попадает в твой профиль Last.fm.')}
    </p>
    <div class="row">
      <Switch checked={scrobbling.on} label={tr('Скробблить в Last.fm')} onchange={toggle} />
      <span class="muted">{tr('Скробблить в Last.fm')}</span>
    </div>
    <div class="row-actions">
      <button class="btn text" onclick={disconnect}>{tr('Отключить Last.fm')}</button>
    </div>
  {:else if accounts.lf}
    <p class="muted lead">{tr('Ключ подходит. Открой страницу Last.fm и разреши YouCloud — окно само закроется, когда ты согласишься.')}</p>
    <div class="row-actions">
      <button class="btn filled small" disabled={busy} onclick={connect}>
        <Icon name="login" size={18} />{waiting ? tr('Жду твоего согласия…') : tr('Разрешить на Last.fm')}
      </button>
      <button class="btn text" onclick={disconnect}>{tr('Забыть ключ')}</button>
    </div>
  {:else}
    <p class="muted lead">{tr('Свой ключ и секрет приложения с last.fm/api/account/create. Они хранятся только в этом браузере и только подписывают запросы.')}</p>
    <div class="keys">
      <input bind:value={key} placeholder="api_key" spellcheck="false" autocomplete="off" />
      <input bind:value={secret} placeholder="api_secret" spellcheck="false" autocomplete="off" />
      <button class="btn tonal small" disabled={!key.trim() || !secret.trim() || busy} onclick={addKeys}>{tr('Подключить ключ')}</button>
    </div>
  {/if}
  {#if error}<span class="muted err">{error}</span>{/if}
</section>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 12px;
  }
  .keys {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
  .keys input {
    flex: 1 1 200px;
    min-width: 0;
  }
  .err {
    color: var(--error);
    display: block;
    margin-top: 8px;
  }
</style>
