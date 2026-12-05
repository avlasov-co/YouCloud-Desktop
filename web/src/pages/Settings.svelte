<script lang="ts">
  import { i18n, setLang, tr, type Lang } from '../lib/i18n.svelte'
  import { transparentInMasaki } from '../lib/masaki.svelte'
  import { plural } from '../lib/format'
  import { type Service } from '../lib/catalog'
  import { shown } from '../lib/shownServices.svelte'
  import LocalFolders from '../components/LocalFolders.svelte'
  import { openLink } from '../lib/links'
  import { avatarUrl, setShareListening, shownName, signOut, social, socialMessage, type ShowcaseItem } from '../lib/social.svelte'
  import AccountForm from '../components/AccountForm.svelte'
  import { accounts } from '../lib/accounts.svelte'
  import { desktopHost, tidalSignIn } from '../lib/extension'
  import { enabled as nativeSpotifyEnabled, setEnabled as setNativeSpotifyEnabled, status, type NativeStatus } from '../lib/spotifyNative'
  import * as live from '../lib/live'
  import { connect, connectAppleMusic, connectSoundCloud, connectSpotify, connectTidal, disconnect, refreshYouTube } from '../lib/login'
  import { diagnose } from '../lib/services/youtube'
  import { clearAudioCache as clearSpotifyAudioCache } from '../lib/services/spotify'
  import { app, PLAYER_LOOKS, resyncSpotifySource, remember, WAVE_LOOKS, type PlayerLook, type SpotifyAudioPriority, type ThemeMode } from '../lib/state.svelte'
  import { reason, toast } from '../lib/toast.svelte'
  import { COVER, CUSTOM, paletteHint } from '../lib/themes'
  import Avatar from '../components/Avatar.svelte'
  import ButtonGroup from '../components/ButtonGroup.svelte'
  import ConnectionCheck from '../components/ConnectionCheck.svelte'
  import ExtensionCard from '../components/ExtensionCard.svelte'
  import HelperCard from '../components/HelperCard.svelte'
  import Cover from '../components/Cover.svelte'
  import Icon from '../components/Icon.svelte'
  import PageHeader from '../components/PageHeader.svelte'
  import ServiceGlyph from '../components/ServiceGlyph.svelte'
  import ExtensionsCard from '../components/ExtensionsCard.svelte'
  import LastFmCard from '../components/LastFmCard.svelte'
  import SoundCard from '../components/SoundCard.svelte'
  import Switch from '../components/Switch.svelte'
  import ServicesCard from '../components/ServicesCard.svelte'
  import PalettePicker from '../components/PalettePicker.svelte'

  const loginHint: Record<Service, string> = {
    sc: tr('Возьму сессию soundcloud.com из этого браузера или открою вход'),
    ya: tr('Откроется вход Яндекс ID, вкладка закроется сама'),
    yt: tr('Вход этого браузера на youtube.com — откроется вход Google'),
    sp: tr('Возьму сессию open.spotify.com из этого браузера или открою вход'),
    am: tr('Откроется вход Apple ID, окно закроется само'),
    ti: tr('Откроется вход Tidal — верни сюда ссылку, на которую он тебя вернёт'),
    lo: tr('Папки с музыкой на этом компьютере'),
  }

  const accountName = (svc: Service) =>
    svc === 'sc'
      ? accounts.sc?.name
      : svc === 'ya'
        ? accounts.ya
          ? `${accounts.ya.name}${accounts.ya.plus ? tr(' · Плюс') : tr(' · без Плюса: 30 секунд')}`
          : null
        : svc === 'sp'
          ? accounts.sp?.name
          : svc === 'am'
            ? accounts.am?.name ?? (accounts.am ? 'Apple Music' : null)
          : svc === 'ti'
            ? accounts.ti?.name ?? (accounts.ti ? 'Tidal' : null)
            : accounts.yt
            ? accounts.ytName ?? tr('Вход этого браузера есть, но YouTube отвечает как гостю')
            : null

  let busy = $state<Service | null>(null)
  let ytReport = $state<string[] | null>(null)
  let ytChecking = $state(false)
  let spotifyNativeOn = $state(nativeSpotifyEnabled())
  let spotifyNativeStatus = $state<NativeStatus | null>(null)
  /** What the built-in client can do for this account, in words: it is Spotify's answer, not ours. */
  const spotifyNativeHint = $derived(
    !spotifyNativeOn
      ? tr('Звук Spotify подбирается через другие сервисы')
      : spotifyNativeStatus?.tier === 'free'
        ? tr('В этом аккаунте Spotify не отдаёт звук приложению — он играет через другие сервисы')
        : spotifyNativeStatus?.tier === 'premium'
          ? tr('Звук берётся из Spotify и играет здесь же')
          : tr('Звук берётся из Spotify, если аккаунт это разрешает')
  )
  if (desktopHost()) void status().then((s) => (spotifyNativeStatus = s))

  function setNativeSpotify(on: boolean) {
    setNativeSpotifyEnabled(on)
    spotifyNativeStatus = null
    resyncSpotifySource()
    void status().then((s) => (spotifyNativeStatus = s))
  }


  async function checkYouTube() {
    ytChecking = true
    try {
      ytReport = await diagnose()
      await refreshYouTube()
    } finally {
      ytChecking = false
    }
  }
  let errors = $state<Partial<Record<Service, string>>>({})
  let pasting = $state<Service | null>(null)
  let pasted = $state('')

  async function signIn(svc: Service) {
    busy = svc
    errors[svc] = ''
    try {
      await connect(svc)
      if (svc === 'ti' && !tidalSignIn()) pasting = 'ti'
      // In a browser Tidal sends the listener back to an address no one can watch, so the box for
      // that address appears at once. In the app its own window catches the code, so there is
      // nothing to paste and the row simply waits for the window to come back.
    } catch (e) {
      errors[svc] = reason(e)
      toast(errors[svc]!)
    } finally {
      busy = null
    }
  }

  async function usePasted(svc: Service) {
    if (svc !== 'sc' && svc !== 'sp' && svc !== 'am' && svc !== 'ti') return
    busy = svc
    errors[svc] = ''
    try {
      if (svc === 'sc') await connectSoundCloud(pasted)
      else if (svc === 'ti') await connectTidal(pasted)
      else if (svc === 'am') await connectAppleMusic(pasted)
      else await connectSpotify(pasted)
      pasting = null
      pasted = ''
    } catch (e) {
      errors[svc] = reason(e)
    } finally {
      busy = null
    }
  }

  const showcase = $derived(
    social.me
      ? ([
          [tr('Исполнитель'), social.me.fav_artist, true],
          [tr('Трек'), social.me.fav_track, false],
          [tr('Альбом'), social.me.fav_album, false],
        ] as [string, ShowcaseItem | null | undefined, boolean][])
      : [],
  )
  const friendCount = $derived(social.friends.filter((p) => p.relation === 'friend').length)

  /** A new language: the page starts over in it, the services' own words with it. */
  function pickLanguage(lang: Lang) {
    if (lang === i18n.lang) return
    setLang(lang)
    location.reload()
  }

  const transparent = $derived(transparentInMasaki())
  const darkNow = $derived(app.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : app.theme === 'dark')
  const spotifyPriorityHint = $derived.by(() => {
    const ytConnected = accounts.yt
    const scConnected = !!accounts.sc
    const yaConnected = !!accounts.ya
    if (!ytConnected && !scConnected && !yaConnected) {
      return tr('Ни один сервис воспроизведения не подключён — войди в YouTube Music, SoundCloud или Яндекс Музыку в «Сервисах»')
    }
    if (app.spotifyAudioPriority === 'sc' && !scConnected) {
      return tr('SoundCloud не подключён — треки Spotify будут подбираться через подключённые сервисы')
    }
    if (app.spotifyAudioPriority === 'yt' && !ytConnected) {
      return tr('YouTube Music не подключён — треки Spotify будут подбираться через подключённые сервисы')
    }
    return app.spotifyAudioPriority === 'sc'
      ? tr('Сначала ищет на SoundCloud (с допуском несовпадения имени канала), при отсутствии — YouTube и Яндекс')
      : tr('Сначала ищет на YouTube Music, при отсутствии — SoundCloud и Яндекс')
  })
</script>

  {#snippet ytDiag()}
    {#if accounts.yt && !accounts.ytName}
      <button class="btn tonal small" disabled={ytChecking} onclick={checkYouTube}>
        <Icon name="network_check" size={18} />{ytChecking ? tr('Проверяю…') : tr('Проверить вход YouTube')}
      </button>
      {#if ytReport}
        <pre class="report">{ytReport.join('\n')}</pre>
      {/if}
    {/if}
  {/snippet}


<PageHeader title={tr('Настройки')} subtitle={tr('Аккаунты, оформление и сайт')} />

<div class="grid">
  <div class="wide"><ExtensionCard always /><HelperCard /></div>
  <section class="card glass profile rise">
    {#if social.me}
      {@const me = social.me}
      <div class="me">
        <Avatar name={shownName(me)} color={me.color} src={avatarUrl(me)} size={84} />
        <div>
          <span class="overline">{tr('Аккаунт YouCloud')}</span>
          <h2 class="headline">{shownName(me)}</h2>
          <p class="muted">@{me.nick} · {plural(friendCount, 'друг', 'друга', 'друзей')}</p>
        </div>
      </div>
      <p class="overline label">{tr('Витрина')}</p>
      <div class="showcase">
        {#each showcase as [label, item, round]}
          <button class="tile" disabled={!item?.link} onclick={() => item?.link && openLink(item.link, tr('Витрина: %s', label))}>
            <span class="tile-art" class:round>
              <Cover seed={label + (item?.title ?? '')} color={me.color ?? '#9CC2A2'} src={item?.cover} kind={round ? 'artist' : 'album'} />
            </span>
            <span class="overline tiny">{label}</span>
            <span class="ellipsis tile-title">{item?.title ?? tr('Не выбран')}</span>
          </button>
        {/each}
      </div>
      <p class="muted small-note">{tr('Имя, аватар и витрина меняются в приложении.')}</p>
      <div class="toggle">
        <div>
          <span class="t-name">{tr('Показывать, что я слушаю')}</span>
          <span class="muted t-sub">{tr('Друзья видят твой трек в реальном времени')}</span>
        </div>
        <Switch
          checked={me.share_listening}
          label={tr('Показывать, что я слушаю')}
          onchange={(v) => setShareListening(v).catch((e) => toast(socialMessage(e)))}
        />
      </div>
      <div class="row-actions">
        <button class="btn text" onclick={() => signOut()}>{tr('Выйти из YouCloud')}</button>
      </div>
    {:else}
      <span class="overline">{tr('Аккаунт YouCloud')}</span>
      <h2 class="headline title acc-title">{tr('Друзья и витрина')}</h2>
      <AccountForm />
    {/if}
  </section>

  <ServicesCard
    accountName={accountName}
    errors={errors}
    busy={busy}
    pasting={pasting}
    pasted={pasted}
    onsignin={(svc) => void signIn(svc)}
    ondisconnect={(svc) => disconnect(svc)}
    onpaste={(svc) => {
      pasting = svc
      pasted = ''
    }}
    onpastedchange={(v) => (pasted = v)}
    onconfirm={(svc) => void usePasted(svc)}
    diag={(svc) => (svc === 'yt' && accounts.yt && !accounts.ytName ? ytDiag : undefined)}
  />

  <LastFmCard />

  {#if shown.services.some((x) => x.id === 'lo')}
    <section class="card glass rise local-folders">
      <h2 class="headline title">{tr('Мои файлы')}</h2>
      <p class="muted lead">{tr('Музыка из папок на этом компьютере играет здесь же, как треки сервисов.')}</p>
      <LocalFolders />
    </section>
  {/if}

  <section class="card glass rise library">
    <h2 class="headline title">{tr('Медиатека')}</h2>
    <div class="toggle">
      <div>
        <span class="t-name">{tr('Трансляции в «Любимом»')}</span>
        <span class="muted t-sub">{tr('Показывать эфиры в списках любимых треков и включать их при воспроизведении списка')}</span>
      </div>
      <Switch checked={app.showLiveInLiked} label={tr('Трансляции в «Любимом»')} onchange={(v) => {
        app.showLiveInLiked = v
        remember('showLiveInLiked', v)
      }} />
    </div>
    <div class="toggle">
      <div>
        <span class="t-name">{tr('Мультиволна — из всех сервисов')}</span>
        <span class="muted t-sub">{tr('Смешивать «Мою волну» из Яндекс Музыки, YouTube Music, SoundCloud и Spotify')}</span>
      </div>
      <Switch checked={app.multiServiceWave} label={tr('Мультиволна — из всех сервисов')} onchange={(v) => {
        app.multiServiceWave = v
        remember('multiServiceWave', v)
      }} />
    </div>
    <div class="row-actions">
      <button class="btn tonal small" onclick={async () => {
        await live.clearAllCaches()
        toast(tr('Кэш страниц и треков очищен'))
      }}>
        <Icon name="delete" size={18} />{tr('Очистить кэш')}
      </button>
    </div>
  </section>

  <section class="card glass rise spotify-sound">
    <h2 class="headline title">{tr('Звук Spotify')}</h2>
    <p class="muted lead">{tr('Откуда брать звук треков Spotify: из самого Spotify или подбирать через другие сервисы.')}</p>
    {#if desktopHost()}
      <div class="toggle">
        <div>
          <span class="t-name">{tr('Играть Spotify из этого приложения')}</span>
          <span class="muted t-sub">{spotifyNativeHint}</span>
        </div>
        <Switch checked={spotifyNativeOn} label={tr('Играть Spotify из этого приложения')} onchange={(v) => {
          spotifyNativeOn = v
          setNativeSpotify(v)
        }} />
      </div>
    {/if}
    <p class="overline label">{tr('Источник звука для Spotify')}</p>
    <ButtonGroup
      options={[
        { value: 'yt', label: 'YouTube' },
        { value: 'sc', label: 'SoundCloud' },
      ]}
      value={app.spotifyAudioPriority}
      stretch
      onchange={(v) => {
        if (!v) return
        app.spotifyAudioPriority = v as SpotifyAudioPriority
        remember('spotifyAudioPriority', v)
        clearSpotifyAudioCache()
      }}
    />
    <p class="muted t-sub layout-hint">{spotifyPriorityHint}</p>
  </section>

  <SoundCard />
  {#if desktopHost()}
    <ExtensionsCard />
  {/if}

  <section class="card glass rise appearance">
    <h2 class="headline title">{tr('Оформление')}</h2>
    {#if transparent}
      <!-- In Masaki the page lies on the browser's glass: its lightness and colours are Masaki's. -->
      <p class="muted lead">{tr('Тема, палитра и фон — как в Masaki: сайт лежит на его стекле. Поменять их можно в настройках Masaki.')}</p>
    {:else}
      <p class="overline label">{tr('Тема')}</p>
      <ButtonGroup
        options={[
          { value: 'system', label: tr('Системная') },
          { value: 'light', label: tr('Светлая') },
          { value: 'dark', label: tr('Тёмная') },
        ]}
        value={app.theme}
        stretch
        onchange={(v) => {
          if (!v) return
          app.theme = v as ThemeMode
          remember('theme', v)
        }}
      />
      <p class="overline label">{tr('Палитра')}</p>
      <div class="palette">
        <PalettePicker
          value={app.palette}
          custom={app.paletteCustom}
          dark={darkNow}
          onchange={(id) => {
            app.palette = id
            remember('palette', id)
            // The old switch stays in step with the row, so nothing else reads differently.
            remember('coverColors', id === COVER || id === CUSTOM)
          }}
        />
        <p class="muted t-sub layout-hint">{paletteHint(app.palette)}</p>
        {#if app.palette === CUSTOM}
          <label class="custom">
            <span class="t-name">{tr('Свой цвет')}</span>
            <input
              type="color"
              value={app.paletteCustom}
              aria-label={tr('Свой цвет')}
              onchange={(e) => {
                const v = (e.target as HTMLInputElement).value
                app.paletteCustom = v
                remember('paletteCustom', v)
              }}
            />
          </label>
        {/if}
      </div>
      <div class="toggle">
        <div>
          <span class="t-name">{tr('Живой фон')}</span>
          <span class="muted t-sub">{tr('Фигуры позади медленно плывут и тянутся за мышью')}</span>
        </div>
        <Switch
          checked={app.liveBackdrop}
          label={tr('Живой фон')}
          onchange={(v) => {
            app.liveBackdrop = v
            remember('liveBackdrop', v)
          }}
        />
      </div>
    {/if}
    <div class="toggle">
      <div>
        <span class="t-name">{tr('Экономный режим')}</span>
        <span class="muted t-sub">{tr('Меньше размытия стекла, реже кадры фона и волны — слабая машина дышит')}</span>
      </div>
      <Switch
        checked={app.eco}
        label={tr('Экономный режим')}
        onchange={(v) => {
          app.eco = v
          remember('eco', v)
        }}
      />
    </div>
  </section>

  <section class="card glass rise player-look">
    <h2 class="headline title">{tr('Плеер')}</h2>
    <p class="overline label">{tr('Полноэкранный плеер')}</p>
    <ButtonGroup
      options={PLAYER_LOOKS.map((v) => ({ value: v.value, label: v.label }))}
      value={app.playerLook}
      stretch
      onchange={(v) => {
        if (!v) return
        app.playerLook = v as PlayerLook
        remember('playerLook', v)
      }}
    />
    <p class="muted t-sub layout-hint">{PLAYER_LOOKS.find((v) => v.value === app.playerLook)?.hint}</p>
    <div class="toggle">
      <div>
        <span class="t-name">{tr('Волна в плеере')}</span>
        <span class="muted t-sub">{tr('За обложкой в полноэкранном плеере — матовая волна её цвета, она движется под музыку')}</span>
      </div>
      <Switch
        checked={app.playerWave}
        label={tr('Волна в плеере')}
        onchange={(v) => {
          app.playerWave = v
          remember('playerWave', v)
        }}
      />
    </div>
    {#if app.playerWave}
      <p class="overline label">{tr('Вид волны')}</p>
      <ButtonGroup
        options={[...WAVE_LOOKS]}
        value={app.waveLook}
        stretch
        onchange={(v) => {
          if (!v) return
          app.waveLook = v
          remember('waveLook', v)
        }}
      />
      <div class="toggle">
        <div>
          <span class="t-name">{tr('Под музыку')}</span>
          <span class="muted t-sub">{tr('Бас поднимает волну, верхи дают рябь. Выключено — она просто медленно течёт')}</span>
        </div>
        <Switch
          checked={app.waveHears}
          label={tr('Под музыку')}
          onchange={(v) => {
            app.waveHears = v
            remember('waveHears', v)
          }}
        />
      </div>
    {/if}
  </section>

  <section class="card glass rise span">
    <h2 class="headline title">{tr('Связь с сервисами')}</h2>
    <p class="muted lead">{tr('Сайт ходит в сервисы через Worker на Cloudflare. Проверка ищет «muse» в каждом и показывает первый трек.')}</p>
    <ConnectionCheck />
  </section>

  <section class="card glass rise">
    <h2 class="headline title">{tr('Язык')}</h2>
    <ButtonGroup
      options={[
        { value: 'ru', label: 'Русский' },
        { value: 'en', label: 'English' },
      ]}
      value={i18n.lang}
      stretch
      onchange={(v) => v && pickLanguage(v as Lang)}
    />
  </section>

  <section class="card glass rise">
    <h2 class="headline title">{tr('О сайте')}</h2>
    <p class="muted">{tr('YouCloud Web: SoundCloud, Яндекс Музыка и YouTube Music в браузере, с тем же аккаунтом и «Любимым», что в приложении.')}</p>
    <a class="btn glassy small gh" href="https://github.com/GXUser7/YouCloud" target="_blank" rel="noreferrer">
      <Icon name="open_in_new" size={18} />{tr('YouCloud на GitHub')}
    </a>
  </section>
</div>

<style>
  .layout-hint {
    display: block;
    margin-top: 8px;
  }
  /* Cards in a row grow to the same height: a short one used to leave a hole under itself, and the
     page read as a scatter of tiles rather than sections. */
  .grid {
    margin-top: 32px;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 400px), 1fr));
    gap: 20px;
    align-items: start;
  }
  .wide {
    grid-column: 1 / -1;
    --ext-gap: 0;
  }
  /* A card that takes the whole row: the service list is long, and beside it a short card
     would stretch into a pane of empty glass. */
  .span {
    grid-column: 1 / -1;
  }
  .card {
    border-radius: var(--r-2xl);
    padding: 24px;
    display: flex;
    flex-direction: column;
  }
  .card > .row-actions {
    margin-top: auto;
  }
  .title {
    font-size: 22px;
  }
  .lead {
    margin: 6px 0 12px;
    font-size: 14px;
  }
  .label {
    margin: 22px 0 12px;
  }
  .palette {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-bottom: 8px;
  }
  .custom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .custom input[type='color'] {
    width: 56px;
    height: 36px;
    padding: 0;
    border: none;
    border-radius: var(--r-s);
    background: none;
    cursor: pointer;
  }
  .custom input[type='color']::-webkit-color-swatch-wrapper {
    padding: 2px;
  }
  .custom input[type='color']::-webkit-color-swatch {
    border-radius: var(--r-xs);
    border: 1px solid color-mix(in oklab, var(--on-surface) 18%, transparent);
  }
  .me {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .me h2 {
    font-size: 28px;
    margin: 2px 0;
  }
  .showcase {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .tile {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    padding: 10px;
    border-radius: var(--r-xl);
    background: color-mix(in oklab, var(--on-surface) 5%, transparent);
  }
  .tile-art {
    width: 100%;
    aspect-ratio: 1;
    border-radius: var(--r-l);
    overflow: hidden;
    margin-bottom: 6px;
  }
  .tile-art.round {
    border-radius: 50%;
  }
  .tiny {
    font-size: 10.5px;
  }
  .tile-title {
    font-weight: 650;
    font-size: 14px;
  }
  button.tile {
    text-align: left;
    transition: background-color 200ms;
  }
  button.tile:not(:disabled):hover {
    background: color-mix(in oklab, var(--on-surface) 10%, transparent);
  }
  .small-note {
    font-size: 12.5px;
    margin-top: 10px;
  }
  .acc-title {
    margin: 4px 0 16px;
  }
  .row-actions {
    display: flex;
    gap: 8px;
    margin-top: 20px;
  }
                  .report {
    margin: 10px 0 0;
    padding: 12px;
    border-radius: var(--r-m);
    background: color-mix(in oklab, var(--on-surface) 7%, transparent);
    font-size: 12px;
    white-space: pre-wrap;
    user-select: all;
  }
  .toggle {
    display: flex;
    align-items: center;
    gap: 16px;
    justify-content: space-between;
    padding: 16px 0 4px;
  }
  .toggle > div {
    display: flex;
    flex-direction: column;
  }
  .t-name {
    font-weight: 650;
  }
  .t-sub {
    font-size: 13px;
  }

  .gh {
    margin-top: 16px;
  }
</style>
