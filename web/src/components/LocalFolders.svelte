<script lang="ts">
  // The listener's music folders, in the desktop app: add the system's Music folder in one click or
  // any folder by its path, remove one, scan again. The app indexes them (local_music.rs).
  import { tr } from '../lib/i18n.svelte'
  import { extensionCall } from '../lib/extension'
  import { invalidate } from '../lib/services/local'
  import { invalidateServiceHomeCache } from '../lib/homeCache'
  import { reason, toast } from '../lib/toast.svelte'
  import Icon from './Icon.svelte'
  import ServiceGlyph from './ServiceGlyph.svelte'

  let folders = $state<string[]>([])
  let suggested = $state<string | null>(null)
  let count = $state<number | null>(null)
  let typed = $state('')
  let busy = $state(false)
  let error = $state('')

  async function refresh() {
    const r = await extensionCall<{ folders: string[]; suggested: string | null }>('lo-folders')
    folders = r.folders
    suggested = r.suggested
  }
  refresh().catch((e) => (error = reason(e)))

  /** [call] changes the index; the pages ask it again. */
  async function change(call: () => Promise<{ count: number }>) {
    busy = true
    error = ''
    try {
      count = (await call()).count
      invalidate()
      void invalidateServiceHomeCache('lo')
      await refresh()
    } catch (e) {
      error = reason(e)
      toast(error)
    } finally {
      busy = false
    }
  }
  const add = (path: string) => change(() => extensionCall('lo-add-folder', 120_000, { path })).then(() => (typed = ''))
  const remove = (path: string) => change(() => extensionCall('lo-remove-folder', 120_000, { path }))
  const rescan = () => change(() => extensionCall('lo-scan', 120_000))
</script>

<section class="card glass rise local-folders">
  <div class="head">
    <span class="glyph"><ServiceGlyph service="lo" size={26} /></span>
    <div>
      <h2 class="headline title">{tr('Мои файлы')}</h2>
      <p class="muted">{tr('Музыка из папок на этом компьютере играет здесь же, как треки сервисов.')}</p>
    </div>
  </div>
  {#each folders as f (f)}
    <div class="folder">
      <Icon name="folder" size={20} />
      <span class="path" title={f}>{f}</span>
      <button class="btn text small" disabled={busy} onclick={() => remove(f)}>{tr('Убрать')}</button>
    </div>
  {:else}
    <p class="muted empty">{tr('Папок пока нет.')}</p>
  {/each}
  <div class="actions">
    {#if suggested}
      <button class="btn filled small" disabled={busy} onclick={() => add(suggested!)}>
        <Icon name="create_new_folder" size={18} />{tr('Добавить папку «Музыка»')}
      </button>
    {/if}
    {#if folders.length}
      <button class="btn tonal small" disabled={busy} onclick={rescan}><Icon name="refresh" size={18} />{busy ? tr('Ищу файлы…') : tr('Обновить')}</button>
    {/if}
  </div>
  <div class="paste">
    <input bind:value={typed} placeholder={tr('Путь к папке, например /home/я/Музыка')} spellcheck="false" autocomplete="off" />
    <button class="btn tonal small" disabled={!typed.trim() || busy} onclick={() => add(typed.trim())}>{tr('Добавить')}</button>
  </div>
  {#if error}<p class="err">{error}</p>{:else if count !== null}<p class="muted">{tr('Найдено файлов: %s', String(count))}</p>{/if}
</section>

<style>
  .head {
    display: flex;
    gap: 14px;
    align-items: flex-start;
    margin-bottom: 10px;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: var(--surface-container-high, rgba(127, 127, 127, 0.15));
    flex: none;
  }
  .head p {
    margin: 4px 0 0;
  }
  .folder {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0;
  }
  .path {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: 13px;
  }
  .empty {
    margin: 4px 0;
  }
  .actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin: 10px 0;
  }
  .paste {
    display: flex;
    gap: 8px;
  }
  .paste input {
    flex: 1;
    min-width: 0;
    padding: 8px 12px;
    border-radius: 12px;
    border: 1px solid var(--outline-variant, rgba(127, 127, 127, 0.35));
    background: transparent;
    color: inherit;
    font: inherit;
  }
  .err {
    color: var(--error, #e57373);
  }
</style>
