<script lang="ts">
  // Spicetify extensions, installed and switched on from here. The work is in lib/extensions.ts and
  // its Rust side; this card only asks and shows what came back.
  //
  // The honest part: these are third-party scripts written for Spotify's own client, and only the
  // ones that stick to the parts of Spicetify this app can answer will do anything. The card says so,
  // and names the ones that could not run, rather than listing them as installed and dead.
  import { onDestroy } from 'svelte'
  import { tr } from '../lib/i18n.svelte'
  import { toast } from '../lib/toast.svelte'
  import { onExtension } from '../lib/extension'
  import { browse, ensureLoaded, install, list, remove, results, setEnabled, type ExtensionItem } from '../lib/extensions'

  let items = $state<ExtensionItem[]>([])
  let dir = $state('')
  let ran = $state(new Map<string, string>())
  let broken = $state(new Map<string, string>())
  let query = $state('')
  let found = $state<{ repo: string; name: string; description: string; stars: number }[]>([])
  let busy = $state(false)

  async function refresh() {
    const got = await list()
    items = got?.items ?? []
    dir = got?.dir ?? ''
    // The startup load runs alongside this; reading before it ends would show nothing as broken and
    // nothing as loaded, which is the worst of both.
    await ensureLoaded()
    const r = results()
    ran = r.ran
    broken = r.broken
  }
  void refresh()

  // The app can say hello after the card has already asked, on a machine that is still starting.
  // Asking again then is what keeps the card from sitting empty for a session that does have
  // extensions installed.
  onDestroy(onExtension(() => void refresh()))

  async function toggle(item: ExtensionItem, on: boolean) {
    await setEnabled(item.folder, on)
    await refresh()
  }

  async function drop(item: ExtensionItem) {
    await remove(item.folder)
    await refresh()
  }

  async function search() {
    if (busy) return
    busy = true
    try {
      const got = await browse(query.trim())
      found = ((got?.items ?? []) as Record<string, unknown>[]).map((i) => ({
        repo: String(i.repo),
        name: String(i.name ?? ''),
        description: String(i.manifestDescription || i.description || ''),
        stars: Number(i.stars ?? 0),
      }))
    } finally {
      busy = false
    }
  }

  async function add(repo: string) {
    if (busy) return
    busy = true
    try {
      const got = await install(repo)
      if (!got) toast(tr('Не удалось установить расширение'))
      else {
        toast(tr('Расширение установлено: %s', got.folder))
        await refresh()
      }
    } finally {
      busy = false
    }
  }
</script>

<section class="card glass rise">
  <h2 class="headline title">{tr('Расширения Spicetify')}</h2>
  <p class="muted small-note">
    {tr('Работают не все: расширение должно пользоваться тем, что умеет это приложение, а не интерфейсом Spotify.')}
  </p>

  {#if items.length}
    <div class="list">
      {#each items as item (item.folder)}
        <div class="row">
          <label class="switch">
            <input type="checkbox" checked={item.enabled && !item.problem} onchange={(e) => void toggle(item, (e.target as HTMLInputElement).checked)} />
            <span class="t-name">{item.name}</span>
          </label>
          {#if item.problem}
            <span class="bad">{item.problem}</span>
          {:else if (broken.get(item.folder))}
            <span class="bad">{broken.get(item.folder)}</span>
          {:else if (ran.has(item.folder))}
            <span class="muted">{tr('загружено')}</span>
          {/if}
          <button class="btn text small" onclick={() => void drop(item)}>{tr('Удалить')}</button>
        </div>
      {/each}
    </div>
  {:else}
    <p class="muted">{tr('Пока ничего не установлено.')}</p>
  {/if}

  <p class="overline label">{tr('Маркетплейс')}</p>
  <div class="search">
    <input class="field" type="search" placeholder={tr('Поиск по GitHub')} bind:value={query}
      onkeydown={(e) => e.key === 'Enter' && void search()} />
    <button class="btn tonal small" onclick={() => void search()} disabled={busy}>{tr('Найти')}</button>
  </div>
  {#if found.length}
    <div class="list">
      {#each found as item (item.repo)}
        <div class="row">
          <span class="t-name">{item.name || item.repo}</span>
          <span class="muted">{item.description}</span>
          <button class="btn text small" onclick={() => void add(item.repo)} disabled={busy}>{tr('Установить')}</button>
        </div>
      {/each}
    </div>
  {/if}
  <p class="muted small-note">
    {tr('Ищется по тегу %s; устанавливается только то, что названо в манифесте.', 'spicetify-extension')}
  </p>
  {#if dir}
    <p class="muted small-note">{dir}</p>
  {/if}
</section>

<style>
  .card {
    border-radius: var(--r-2xl);
    padding: 24px;
  }
  .title {
    font-size: 22px;
  }
  .label {
    margin: 22px 0 12px;
  }
  .small-note {
    font-size: 12.5px;
    margin-top: 10px;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .row {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
  }
  .row .t-name {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row .muted {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12.5px;
  }
  .row .btn {
    margin-left: auto;
    flex: none;
  }
  .switch {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }
  .bad {
    color: var(--error);
    font-size: 12.5px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .search {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .search .field {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: 1px solid var(--outline-variant, rgba(0, 0, 0, 0.18));
    border-radius: var(--r-s);
    padding: 9px 12px;
    color: inherit;
    font: inherit;
  }
</style>
