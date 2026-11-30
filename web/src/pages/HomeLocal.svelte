<script lang="ts">
  // The listener's own files (desktop app): recently added, then the albums. With no folders yet,
  // the way to add one.
  import { tr } from '../lib/i18n.svelte'
  import * as live from '../lib/live'
  import { go, playQueue } from '../lib/state.svelte'
  import { reason } from '../lib/toast.svelte'
  import HomeHeader from '../components/home/HomeHeader.svelte'
  import Shelf from '../components/Shelf.svelte'
  import SetCard from '../components/SetCard.svelte'
  import TrackRow from '../components/TrackRow.svelte'
  import Loading from '../components/Loading.svelte'
  import Problem from '../components/Problem.svelte'
  import Icon from '../components/Icon.svelte'

  let sections = $state<live.Section[] | null>(null)
  let error = $state<unknown>(null)
  function load() {
    error = null
    live.home('lo').then(
      (s) => (sections = s),
      (e) => (error = e),
    )
  }
  load()
</script>

<div class="home">
  <HomeHeader service="lo" />

  {#if error}
    <Problem message={reason(error)} onretry={load} />
  {:else if !sections}
    <Loading text={tr('Ищу файлы…')} />
  {:else if !sections.length}
    <section class="card glass rise empty">
      <p>{tr('Здесь будет музыка из папок на этом компьютере.')}</p>
      <button class="btn filled" onclick={() => go('settings')}><Icon name="create_new_folder" size={20} />{tr('Добавить папку')}</button>
    </section>
  {:else}
    <button class="btn tonal all" onclick={() => go('set/lo:all')}><Icon name="library_music" size={20} />{tr('Все файлы')}</button>
    {#each sections as sec (sec.title)}
      {#if sec.tracks?.length}
        <section class="section rise">
          <div class="section-head"><h2>{sec.title}</h2></div>
          <div class="tracks">
            {#each sec.tracks as id, i (id)}
              <TrackRow {id} list={sec.tracks} onplay={() => sec.tracks && playQueue(sec.tracks, i, sec.title)} />
            {/each}
          </div>
        </section>
      {:else if sec.sets.length}
        <Shelf title={sec.title}>
          {#each sec.sets as id (id)}
            <SetCard {id} />
          {/each}
        </Shelf>
      {/if}
    {/each}
  {/if}
</div>

<style>
  .home {
    display: flex;
    flex-direction: column;
    gap: 36px;
  }
  .tracks {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 6px 20px;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
  }
  .all {
    align-self: flex-start;
  }
</style>
