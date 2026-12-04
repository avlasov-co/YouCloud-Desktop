<script lang="ts">
  // The listener's own sound: an equalizer, a sleep timer, and which speakers it comes out of.
  //
  // Everything here is a control over a module that does the work (lib/equalizer.ts,
  // lib/sleepTimer.ts, lib/audioGraph.ts), so the card only reads and writes state.
  import { tr } from '../lib/i18n.svelte'
  import { BAND_COUNT, MAX_DB, PRESETS } from '../lib/equalizer'
  import { SECONDS as FADE_SECONDS } from '../lib/crossfade'
  import { MINUTES, TRACK_COUNTS, format } from '../lib/sleepTimer'
  import { devices, sink, toSink } from '../lib/audioGraph'
  import { clearSleep, crossfade, equalizerGains, equalizerOn, setCrossfade, setEqualizer, setSleepMinutes, setSleepTracks, sleep } from '../lib/state.svelte'
  import ButtonGroup from './ButtonGroup.svelte'
  import Slider from './Slider.svelte'

  /** Preset names, in the order the picker shows them; `flat` is how you get back to no equalizer. */
  const PRESET_NAMES = ['flat', 'bass', 'vocal', 'acoustic', 'electronic', 'rock', 'speech'] as const
  const PRESET_LABELS: Record<string, string> = {
    flat: tr('Ровно'),
    bass: tr('Бас'),
    vocal: tr('Вокал'),
    acoustic: tr('Акустика'),
    electronic: tr('Электроника'),
    rock: tr('Рок'),
    speech: tr('Речь'),
  }

  let gains = $state<number[]>(equalizerGains())
  /** Which preset these gains are, if they are one: the picker shows it rather than lying, and a
   *  hand-moved band leaves nothing selected. */
  const preset = $derived(PRESET_NAMES.find((n) => PRESETS[n].every((v, i) => v === gains[i])) ?? null)
  let outId = $state(sink())
  let outs = $state<{ id: string; label: string }[]>([])
  /** Whether the browser let the sound be moved; false is the honest "the system decides". */
  let switchable = $state(true)

  const hz = (i: number) => [32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384][i]
  const label = (i: number) => (hz(i) >= 1024 ? `${hz(i) / 1024}k` : String(hz(i)))

  function pick(name: string | null) {
    if (!name) return
    gains = [...PRESETS[name]]
    setEqualizer(gains)
  }

  function drag(i: number, fraction: number) {
    const next = [...gains]
    next[i] = Math.round(-MAX_DB + fraction * MAX_DB * 2)
    // Dragging is continuous; the graph is rewired when it stops, so the sound does not click.
    gains = next
  }

  function released() {
    setEqualizer(gains)
  }

  const sleepLabel = $derived(
    sleep.mode === 'time' ? format(sleep.left ?? 0) : sleep.mode === 'tracks' ? String(sleep.left ?? 0) : '',
  )

  async function readOutputs() {
    outs = await devices()
    switchable = outs.length > 0
  }

  void readOutputs()

  async function pickOutput(id: string) {
    outId = id
    switchable = await toSink(id)
  }
</script>

<section class="card glass rise">
  <h2 class="headline title">{tr('Звук')}</h2>

  <p class="overline label">{tr('Эквалайзер')}</p>
  <ButtonGroup options={PRESET_NAMES.map((n) => ({ value: n, label: PRESET_LABELS[n] }))} value={preset} size="s" onchange={pick} />
  <div class="bands">
    {#each Array(BAND_COUNT) as _, i (i)}
      <div class="band">
        <span class="hz">{label(i)}</span>
        <div class="fader">
          <Slider
            value={(gains[i] + MAX_DB) / (MAX_DB * 2)}
            thickness={10}
            label={`${label(i)} Гц`}
            onchange={(f) => drag(i, f)}
            onrelease={released}
          />
        </div>
        <span class="db">{gains[i] > 0 ? `+${gains[i]}` : gains[i]}</span>
      </div>
    {/each}
  </div>
  <p class="muted small-note">
    {equalizerOn.on
      ? tr('Звук идёт через эквалайзер — это уже не бит-в-бит копия файла.')
      : tr('Пока все полосы на нуле, файл играет как есть, без обработки.')}
  </p>

  <p class="overline label">{tr('Плавный переход')}</p>
  <ButtonGroup
    options={FADE_SECONDS.map((s) => ({ value: String(s), label: s ? `${s} c` : tr('Выкл.') }))}
    value={String(crossfade.seconds)}
    size="s"
    label={tr('Плавный переход')}
    onchange={(v) => v && setCrossfade(Number(v))}
  />
  <p class="muted small-note">{tr('Следующий трек начинается, пока этот ещё играет.')}</p>

  <p class="overline label">{tr('Таймер сна')}</p>
  {#if sleep.mode === 'off'}
    <div class="pickers">
      <ButtonGroup options={MINUTES.map((m) => ({ value: String(m), label: `${m}` }))} value={null} size="s" label={tr('Минут')} onchange={(v) => v && setSleepMinutes(Number(v))} />
      <ButtonGroup options={TRACK_COUNTS.map((n) => ({ value: String(n), label: tr('%s трека', String(n)) }))} value={null} size="s" label={tr('Треков')} onchange={(v) => v && setSleepTracks(Number(v))} />
    </div>
  {:else}
    <div class="running">
      <span class="t-name">
        {sleep.mode === 'time' ? `${sleepLabel} ${tr('осталось')}` : `${sleep.left} ${tr('трека осталось')}`}
      </span>
      <button class="btn text small" onclick={clearSleep}>{tr('Выключить')}</button>
    </div>
  {/if}

  <p class="overline label">{tr('Вывод')}</p>
  {#if switchable && outs.length > 1}
    <div class="outs">
      {#each outs as o (o.id)}
        <button class="btn tonal small" class:selected={outId === o.id} onclick={() => void pickOutput(o.id)}>{o.label}</button>
      {/each}
    </div>
  {:else}
    <p class="muted small-note">{tr('Колонки выбирает система — сменить их здесь этот браузер не даёт.')}</p>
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
  .bands {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 14px;
  }
  .band {
    display: grid;
    grid-template-columns: 38px 1fr 34px;
    align-items: center;
    gap: 10px;
  }
  .fader {
    min-width: 0;
  }
  .db,
  .hz {
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
  }
  .hz {
    opacity: 0.6;
  }
  .db {
    text-align: right;
  }
  .pickers {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .running {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .outs {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .outs .selected {
    background: var(--primary);
    color: var(--on-primary);
  }
  .small-note {
    font-size: 12.5px;
    margin-top: 10px;
  }
</style>
