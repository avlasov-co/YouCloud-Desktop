import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { desktopHost } from './lib/extension'
import { load as loadExtensions } from './lib/extensions'
import { installShapes } from './lib/shapes'
// Ready for a Yandex token the extension holds, even before any page asks for a login.
import './lib/login'
// Signs in to YouCloud (Supabase) from the saved session and starts telling friends what plays.
import './lib/social.svelte'
// Tells the helper what plays, for the status in Discord (and wakes it, so yt-dlp is ready early).
import './lib/presence.svelte'
// Scrobbles what plays to Last.fm. Imported here rather than left to Settings' card, so that what
// plays while the listener is on any other page is still scrobbled — the watcher has to be running
// from the start, not only while the page that configures it happens to be open.
import './lib/scrobble.svelte'

// The shapes covers and pictures morph between (lib/shapes), named once for the whole page.
installShapes()

mount(App, { target: document.getElementById('app')! })

// Spicetify extensions the listener installed, after the app is up: they read the player's state,
// and a failure is shown in Settings rather than holding up the first paint.
if (desktopHost()) void loadExtensions()
