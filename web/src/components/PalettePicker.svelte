<script lang="ts">
  // The palette row of Settings: one round swatch per theme, the listener's own colour where
  // «Своя» is picked. The swatch shows the palette's primary in the current lightness, so the
  // row reads as the page does rather than as a list of raw seeds.
  import { tr } from '../lib/i18n.svelte'
  import { paletteSwatch, PALETTES } from '../lib/themes'

  let {
    value,
    custom,
    dark,
    onchange,
  }: {
    value: string
    custom: string
    dark: boolean
    onchange: (id: string) => void
  } = $props()
</script>

<div class="row" role="radiogroup" aria-label={tr('Палитра')}>
  {#each PALETTES as p (p.id)}
    {@const selected = p.id === value}
    <button
      class="swatch"
      class:selected
      role="radio"
      aria-checked={selected}
      aria-label={p.name}
      title={p.name}
      style:--sw={paletteSwatch(p.id, custom, dark)}
      onclick={() => onchange(p.id)}
    >
      {#if p.id === 'custom'}
        <span class="pick" style:--sw={custom}></span>
      {:else if p.seed === null}
        <span class="cover"></span>
      {/if}
    </button>
  {/each}
</div>

<style>
  .row {
    display: grid;
    grid-template-columns: repeat(9, 1fr);
    gap: 8px;
  }
  .swatch {
    width: 100%;
    aspect-ratio: 1;
    border-radius: var(--r-full);
    background: var(--sw);
    position: relative;
    display: grid;
    place-items: center;
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--on-surface) 12%, transparent);
    transition: transform var(--d-fast) var(--spring-fast), box-shadow 200ms var(--ease-emph);
  }
  .swatch:hover {
    transform: scale(1.06);
  }
  .swatch:active {
    transform: scale(0.94);
  }
  .swatch.selected {
    box-shadow:
      inset 0 0 0 2px var(--surface),
      0 0 0 2px var(--primary);
  }
  /* «Своя» shows the listener's colour inside the palette's own ring. */
  .pick {
    width: 22px;
    height: 22px;
    border-radius: var(--r-full);
    background: var(--sw);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--on-surface) 25%, transparent);
  }
  /* «Обложка» takes the colour of whatever plays, so it is drawn as a small cover. */
  .cover {
    width: 22px;
    height: 22px;
    border-radius: var(--r-xs);
    background: conic-gradient(from 210deg, var(--on-surface) 0 25%, transparent 0 50%, var(--on-surface) 0 75%, transparent 0);
    opacity: 0.55;
  }
</style>
