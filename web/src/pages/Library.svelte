<script lang="ts">
  import { accounts } from '../lib/accounts.svelte'
  import { createCatalog, defaultCatalog, set, type CatalogContext, type Service } from '../lib/catalog'
  import { accountKeyFor } from '../lib/homeCache'
  import { tr } from '../lib/i18n.svelte'
  import { discovery, libraryPage, signedIn, type LibraryPage, type Section } from '../lib/live'
  import { shown } from '../lib/shownServices.svelte'
  import { go, playQueue } from '../lib/state.svelte'
  import { reason } from '../lib/toast.svelte'
  import ArtistCard from '../components/ArtistCard.svelte'
  import ButtonGroup from '../components/ButtonGroup.svelte'
  import Icon from '../components/Icon.svelte'
  import Loading from '../components/Loading.svelte'
  import LoadMoreRow from '../components/LoadMoreRow.svelte'
  import PageHeader from '../components/PageHeader.svelte'
  import Problem from '../components/Problem.svelte'
  import ServiceGlyph from '../components/ServiceGlyph.svelte'
  import SetCard from '../components/SetCard.svelte'
  import Shelf from '../components/Shelf.svelte'
  import TrackRow from '../components/TrackRow.svelte'
  import Liked from './Liked.svelte'

  let { source: route }: { source?: string } = $props()
  type View = 'saved' | 'discover'
  const [source, mode] = $derived((route ?? '').split(':'))
  const view = $derived<View>(mode === 'discover' ? 'discover' : 'saved')
  let retry = $state(0)
  let status = $state<'loading' | 'ready' | 'error'>('loading')
  let message = $state('')
  let saved = $state.raw<LibraryPage | null>(null)
  let sections = $state.raw<Section[]>([])
  let moreLoading = $state(false)
  let moreError = $state('')
  let request = 0

  const service = $derived(shown.services.find((svc) => svc.id === source))
  const connected = $derived(!!service && (service.id === 'lo' || signedIn(service.id)))
  const sources = $derived([
    { value: 'yc' as Service | 'yc', label: 'YouCloud' },
    ...shown.services.map((svc) => ({ value: svc.id, label: svc.name })),
  ])
  const modes = $derived([
    { value: 'saved' as View, label: tr('Сохранённое') },
    { value: 'discover' as View, label: tr('Обзор') },
  ])
  const isRelease = (id: string) => {
    const kind = set(id).kind
    return kind === 'album' || kind === 'single'
  }
  const albums = $derived(saved?.collections.filter(isRelease) ?? [])
  const playlists = $derived(saved?.collections.filter((id) => !isRelease(id)) ?? [])
  const accountKey = (svc: Service) => svc === 'am' ? accounts.amSession : accountKeyFor(svc)

  function publish(cat: CatalogContext) {
    for (const track of cat.tracks.values()) {
      const known = defaultCatalog.tracks.get(track.id)
      const live = track.live ?? known?.live
      defaultCatalog.putTrack({ ...track, live, duration: live ? 0 : track.duration || known?.duration || 0 })
    }
    for (const item of cat.sets.values()) defaultCatalog.putSet(item)
    for (const artist of cat.artists.values()) defaultCatalog.putArtist(artist)
  }

  function select(next: Service | 'yc' | null) {
    if (next) go(next === 'yc' ? 'library' : `library/${next}`)
  }

  $effect(() => {
    const number = ++request
    const svc = service?.id
    const mode = view
    retry
    saved = null
    sections = []
    moreLoading = false
    moreError = ''
    status = 'loading'
    if (!svc || !connected) return
    const key = accountKey(svc)
    const cat = createCatalog()
    const pending = mode === 'discover' ? discovery(svc, cat) : libraryPage(svc, cat)
    const current = () => number === request && mode === view && key === accountKey(svc)
    pending.then((result) => {
      if (!current()) return
      publish(cat)
      if (Array.isArray(result)) sections = result
      else saved = result
      status = 'ready'
    }).catch((error) => {
      if (!current()) return
      message = reason(error)
      status = 'error'
    })
    return () => { request++ }
  })

  async function loadMore() {
    const page = saved
    const svc = service?.id
    if (!page?.next || !svc || moreLoading) return
    const key = accountKey(svc)
    const number = request
    const current = () => number === request && view === 'saved' && key === accountKey(svc)
    const cat = createCatalog()
    moreLoading = true
    moreError = ''
    try {
      const next = await page.next(cat)
      if (!current()) return
      publish(cat)
      saved = {
        songs: page.songs,
        collections: [...new Set([...page.collections, ...next.collections])],
        artists: [...new Set([...page.artists, ...next.artists])],
        next: next.next,
      }
    } catch (error) {
      if (current()) moreError = reason(error)
    } finally {
      if (current()) moreLoading = false
    }
  }
</script>

<div class="library">
  <PageHeader title={tr('Медиатека')} />
  <div class="sources">
    <ButtonGroup options={sources} value={service?.id ?? 'yc'} onchange={select} variant="category" label={tr('Источник медиатеки')}>
      {#snippet item(option, _selected)}
        {#if option.value === 'yc'}<Icon name="favorite" size={20} />{:else}<ServiceGlyph service={option.value} size={20} />{/if}
        {option.label}
      {/snippet}
    </ButtonGroup>
  </div>

  {#if !service}
    <Liked />
  {:else if !connected}
    <Problem title={service.name} message={tr('Войди, чтобы открыть свою медиатеку и рекомендации.')} empty />
    <div><button class="btn tonal" onclick={() => go('settings')}>{tr('Открыть настройки')}</button></div>
  {:else}
    <div class="library-actions">
      <ButtonGroup options={modes} value={view} onchange={(next) => {
        if (next) go(`library/${service.id}${next === 'discover' ? ':discover' : ''}`)
      }} variant="category" label={service.name} />
      {#if view === 'saved' && saved?.songs}
        {@const songs = saved.songs}
        <button class="btn tonal" onclick={() => go('set/' + songs)}>
          <Icon name="music_note" size={20} />{set(songs).title}
        </button>
      {/if}
    </div>

    {#if status === 'loading'}
      <Loading text={tr('Загрузка')} />
    {:else if status === 'error'}
      <Problem {message} onretry={() => retry++} />
    {:else if view === 'discover'}
      {#each sections as section (section.title)}
        {#if section.sets.length}
          <Shelf title={section.title} subtitle={section.subtitle}>
            {#each section.sets as id (id)}<SetCard {id} />{/each}
          </Shelf>
        {/if}
        {#if section.tracks?.length}
          {@const ids = section.tracks}
          <section>
            {#if !section.sets.length}<h2>{section.title}</h2>{/if}
            <div class="tracks">
              {#each ids as id, i (id)}
                <TrackRow {id} list={ids} onplay={() => playQueue(ids, i, section.title)} />
              {/each}
            </div>
          </section>
        {/if}
      {:else}
        <Problem title={tr('Пока нет рекомендаций')} message={service.name} empty />
      {/each}
    {:else if saved}
      {#if playlists.length}
        <Shelf title={tr('Плейлисты')}>
          {#each playlists as id (id)}<SetCard {id} />{/each}
        </Shelf>
      {/if}
      {#if albums.length}
        <Shelf title={tr('Альбомы')}>
          {#each albums as id (id)}<SetCard {id} />{/each}
        </Shelf>
      {/if}
      {#if saved.artists.length}
        <Shelf title={tr('Исполнители')}>
          {#each saved.artists as id (id)}<ArtistCard {id} />{/each}
        </Shelf>
      {/if}
      {#if saved.next}<LoadMoreRow loading={moreLoading} error={moreError} onclick={loadMore} />{/if}
    {/if}
  {/if}
</div>

<style>
  .library {
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .sources {
    overflow-x: auto;
  }
  .library-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
  }
  .tracks {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
    gap: 6px 20px;
  }
</style>
