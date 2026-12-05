// A map that forgets its oldest entries once it is full.
//
// The app caches a lot: the colour a cover gives the page, a track's lyrics, a page's tracks, a
// stream's signed link. A listener who leaves the app open for a whole day, scrolling and playing,
// would otherwise keep every one of them forever — a slow leak that only shows up as the app's
// memory climbing hour by hour, which is what a tester reported. A Map in insertion order is
// already an LRU as long as a hit is re-inserted, so that is all this is.

export class Lru<K, V> {
  private map = new Map<K, V>()

  constructor(private max: number) {}

  get size() {
    return this.map.size
  }

  get limit() {
    return this.max
  }

  get(key: K): V | undefined {
    const found = this.map.get(key)
    if (found !== undefined) {
      // A hit is the newest thing in here: re-insert it so eviction follows what is in use.
      this.map.delete(key)
      this.map.set(key, found)
    }
    return found
  }

  set(key: K, value: V) {
    this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K)
    return this
  }

  has(key: K) {
    return this.map.has(key)
  }

  delete(key: K) {
    return this.map.delete(key)
  }

  clear() {
    this.map.clear()
  }
}
