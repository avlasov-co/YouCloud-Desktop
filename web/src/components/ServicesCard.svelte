<script lang="ts">
  // The services in the listener's own arrangement: the ones he keeps, in his order, and below them
  // the ones he switched off. A hidden service leaves the top bar and the library but keeps its
  // sign-in, so hiding is not logging out.
  import { tr } from '../lib/i18n.svelte'
  import { type Service } from '../lib/catalog'
  import { allServices, arrangementChanged, hiddenServices, moveService, resetServices, setServiceShown } from '../lib/shownServices.svelte'
  import { accounts } from '../lib/accounts.svelte'
  import Icon from './Icon.svelte'
  import ServiceGlyph from './ServiceGlyph.svelte'

  let {
    accountName,
    errors = {},
    busy = null,
    onsignin,
    ondisconnect,
    onpaste,
    pasting = null,
    pasted = '',
    onpastedchange,
    onconfirm,
    diag = () => undefined,
    children,
  }: {
    accountName: (svc: Service) => string | null | undefined
    errors?: Partial<Record<Service, string>>
    busy?: Service | null
    onsignin: (svc: Service) => void
    ondisconnect: (svc: Service) => void
    onpaste: (svc: Service) => void
    onpastedchange?: (value: string) => void
    pasting?: Service | null
    pasted?: string
    onconfirm?: (svc: Service) => void
    diag?: (svc: Service) => import('svelte').Snippet | undefined
    children?: import('svelte').Snippet
  } = $props()

  const shown = $derived(allServices().filter((s) => s.id !== 'lo'))
  const off = $derived(new Set(hiddenServices()))
  const kept = $derived(shown.filter((s) => !off.has(s.id)))
  const parked = $derived(shown.filter((s) => off.has(s.id)))
  const pastehint = (svc: Service) =>
    svc === 'sc'
      ? tr('Вставить токен вручную')
      : svc === 'am'
        ? tr('Вставить cookie media-user-token вручную')
        : svc === 'ti'
          ? tr('У меня уже есть ссылка от Tidal')
          : tr('Вставить cookie sp_dc вручную')
  const placeholder = (svc: Service) =>
    svc === 'sc'
      ? tr('oauth_token с soundcloud.com')
      : svc === 'am'
        ? tr('cookie media-user-token с music.apple.com')
        : svc === 'ti'
          ? tr('адрес, на который вернул Tidal')
          : tr('cookie sp_dc с open.spotify.com')
</script>

<section class="card glass rise services">
  <h2 class="headline title">{tr('Сервисы')}</h2>
  <p class="muted lead">{tr('Токены хранятся только в этом браузере и уходят только в свой сервис — через Worker или расширение.')}</p>
  <p class="muted t-sub lead">{tr('Стрелками ставь нужные выше, глазом прячешь лишнее — вход при этом остаётся.')}</p>

  {#each kept as s (s.id)}
    {@const name = accountName(s.id)}
    <div class="account">
      <span class="glyph" class:on={!!name}><ServiceGlyph service={s.id} size={26} /></span>
      <div class="acc-text">
        <span class="acc-name">{s.name}</span>
        <span class="muted acc-sub" class:err={!!errors[s.id]}>{errors[s.id] || name || ''}</span>
      </div>
      <div class="order">
        <button class="mini" title={tr('Выше')} aria-label={tr('Выше')} disabled={kept[0]?.id === s.id} onclick={() => moveService(s.id, -1)}>
          <Icon name="arrow_upward" size={18} />
        </button>
        <button class="mini" title={tr('Ниже')} aria-label={tr('Ниже')} disabled={kept[kept.length - 1]?.id === s.id} onclick={() => moveService(s.id, 1)}>
          <Icon name="arrow_downward" size={18} />
        </button>
        <button class="mini" title={tr('Скрыть')} aria-label={tr('Скрыть')} onclick={() => setServiceShown(s.id, false)}>
          <Icon name="visibility_off" size={18} />
        </button>
      </div>
      {#if s.id === 'yt' && name}
        <a class="btn outlined small" href="https://music.youtube.com/" target="_blank" rel="noreferrer">youtube.com</a>
      {:else if name}
        <button class="btn outlined small" onclick={() => ondisconnect(s.id)}>{tr('Выйти')}</button>
      {:else}
        <button class="btn filled small" disabled={busy === s.id} onclick={() => onsignin(s.id)}>
          <Icon name="login" size={18} />{busy === s.id ? tr('Жду вход…') : tr('Войти')}
        </button>
      {/if}
    </div>
    {#if diag(s.id)}<div class="diag">{@render diag(s.id)?.()}</div>{/if}
    {#if pasting === s.id}
      <div class="paste">
        <input
          value={pasted}
          placeholder={placeholder(s.id)}
          spellcheck="false"
          autocomplete="off"
          oninput={(e) => onpastedchange?.(e.currentTarget.value)}
        />
        <button class="btn tonal small" disabled={!pasted.trim() || busy === s.id} onclick={() => onconfirm?.(s.id)}>
          {tr('Подключить')}
        </button>
      </div>
    {:else if !name && (s.id === 'sc' || s.id === 'sp' || s.id === 'am' || s.id === 'ti')}
      <button class="btn text small paste-link" onclick={() => onpaste(s.id)}>{pastehint(s.id)}</button>
    {/if}
  {/each}

  {#if parked.length}
    <p class="overline label">{tr('Скрытые')}</p>
    <div class="parked">
      {#each parked as s (s.id)}
        <button class="chip" onclick={() => setServiceShown(s.id, true)} title={tr('Показать %s', s.name)}>
          <ServiceGlyph service={s.id} size={18} />
          <span>{s.short}</span>
          <Icon name="add" size={16} />
        </button>
      {/each}
    </div>
    <p class="muted t-sub layout-hint">{tr('Они по-прежнему подключены — нажми, и вернутся в верхнюю панель.')}</p>
  {/if}

  {#if arrangementChanged()}
    <div class="row-actions">
      <button class="btn text small" onclick={resetServices}>{tr('Как было')}</button>
    </div>
  {/if}
  {@render children?.()}
</section>

<style>
  .card {
    border-radius: var(--r-2xl);
    padding: 24px;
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
  .account {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 0;
    border-top: 1px solid var(--glass-line);
  }
  .glyph {
    width: 52px;
    height: 52px;
    border-radius: 34%;
    display: grid;
    place-items: center;
    background: color-mix(in oklab, var(--on-surface) 8%, transparent);
    color: var(--on-surface-variant);
    flex: none;
    transition: background-color 300ms;
  }
  .glyph.on {
    background: var(--primary-container);
    color: var(--on-primary-container);
    border-radius: 50%;
  }
  .acc-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .acc-name {
    font-weight: 700;
  }
  .acc-sub {
    font-size: 13px;
  }
  .acc-sub.err {
    color: var(--error);
  }
  .order {
    display: flex;
    gap: 2px;
    flex: none;
  }
  .mini {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border-radius: var(--r-full);
    color: var(--on-surface-variant);
    transition: background-color 200ms, color 200ms;
  }
  .mini:hover:not(:disabled) {
    background: color-mix(in oklab, var(--on-surface) 10%, transparent);
    color: var(--on-surface);
  }
  .mini:disabled {
    opacity: 0.35;
  }
  .paste {
    display: flex;
    gap: 8px;
    margin: -4px 0 10px 66px;
  }
  .paste input {
    flex: 1;
    min-width: 0;
    height: 36px;
    padding: 0 14px;
    border-radius: var(--r-full);
    border: 1px solid var(--outline-variant);
    background: transparent;
    outline: none;
    font-size: 13px;
  }
  .paste input:focus {
    border-color: var(--primary);
  }
  .paste-link {
    margin: -6px 0 6px 66px;
  }
  .diag {
    margin: -4px 0 10px 66px;
  }
  .parked {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 34px;
    padding: 0 12px;
    border-radius: var(--r-full);
    background: color-mix(in oklab, var(--on-surface) 7%, transparent);
    font-size: 13px;
    font-weight: 650;
    transition: background-color 200ms;
  }
  .chip:hover {
    background: color-mix(in oklab, var(--on-surface) 13%, transparent);
  }
  .layout-hint {
    display: block;
    margin-top: 8px;
  }
  .row-actions {
    display: flex;
    gap: 8px;
    margin-top: 20px;
  }
</style>
