<script lang="ts">
  // The chronology of what was played here, across every service at once. It is the listener's own:
  // nothing is asked of the services, and it is the same list Last.fm is sent from.
  import { tr } from '../lib/i18n.svelte'
  import { plural } from '../lib/format'
  import { playQueue } from '../lib/state.svelte'
  import { clearPlays, fmPending, fmPlays, flushPlays, scrobbling } from '../lib/scrobble.svelte'
  import { groupByDays, keyOf } from '../lib/playHistory'
  import { tracks as catalog } from '../lib/catalog'
  import * as lastfm from '../lib/services/lastfm'
  import Icon from '../components/Icon.svelte'
  import PageHeader from '../components/PageHeader.svelte'
  import Problem from '../components/Problem.svelte'
  import TrackRow from '../components/TrackRow.svelte'

  const plays = $derived(fmPlays())
  const days = $derived(groupByDays(plays))
  // A track heard twice is listed twice, but plays from the list once.
  const ids = $derived([...new Set(plays.map((p) => p.id))])
  const pending = $derived(scrobbling.on && lastfm.signedIn() ? fmPending() : 0)
  const known = (id: string) => catalog.has(id)
  // The day's own words come from the browser's calendar, so they are localised for free.
  const dayFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', weekday: 'short' })
  const dayName = (key: string) => {
    const [y, m, d] = key.split('-').map(Number)
    return dayFormat.format(new Date(y, m - 1, d))
  }
</script>

<PageHeader title={tr('Хронология')} subtitle={tr('Что играло здесь, от недавнего к прежнему')} />

{#if !plays.length}
  <Problem empty title={tr('Пока нечего показать')} message={tr('Поставь что-нибудь — здесь появится то, что ты слушал, из всех сервисов сразу.')} />
{:else}
  <div class="bar glass rise">
    <span class="muted t-sub">{plural(plays.length, 'запись', 'записи', 'записей')}</span>
    <span class="spacer"></span>
    {#if pending}
      <button class="btn text" onclick={() => void flushPlays()}>
        <Icon name="cloud_upload" size={18} />{tr('Дослать Last.fm')} · {pending}
      </button>
    {/if}
    <button class="btn text" onclick={() => playQueue(ids, 0, tr('Хронология'), 'history')}>
      <Icon name="play_arrow" size={18} />{tr('Слушать заново')}
    </button>
    <button class="btn text" onclick={() => clearPlays()}><Icon name="delete" size={18} />{tr('Очистить')}</button>
  </div>

  {#each days as day (day.key)}
    <section class="day">
      <h2 class="headline title">{dayName(day.key)}</h2>
      <div class="list track-list glass rise">
        {#each day.plays as p (keyOf(p))}
          {#if known(p.id)}
            <TrackRow id={p.id} list={ids} context={tr('Хронология')} contextId="history" />
          {:else}
            <div class="ghost">
              <span class="t-name">{p.title}</span>
              <span class="muted t-sub">{p.artist}</span>
            </div>
          {/if}
        {/each}
      </div>
    </section>
  {/each}
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: var(--gap, 24px);
    padding: 8px 16px;
    border-radius: var(--r-xl);
  }
  .spacer {
    flex: 1;
  }
  .day {
    margin-top: var(--gap, 24px);
  }
  .list {
    margin-top: 12px;
    border-radius: var(--r-2xl);
    padding: 8px 0;
  }
  .ghost {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 20px;
  }
</style>
