// Visual quality: "low", "medium" or "high". Saved per browser; the default follows the device.
// No hard DOM dependency: storage and media checks can be passed in (tests do this in Node).

export const LEVELS = ['low', 'medium', 'high'];
export const QUALITY_KEY = 'islands.quality';

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** The automatic choice: low for reduced motion or narrow screens (under 640 px), otherwise medium. */
export function autoQuality(env = globalThis) {
  try {
    if (typeof env.matchMedia === 'function') {
      if (env.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'low';
      if (env.matchMedia('(max-width: 639.98px)').matches) return 'low';
    } else if (typeof env.innerWidth === 'number' && env.innerWidth > 0 && env.innerWidth < 640) {
      return 'low';
    }
  } catch { /* no media queries here */ }
  return 'medium';
}

/** The current level: a forced level (e.g. from ?quality=), else the saved choice, else the automatic one. */
export function getQuality({ storage = defaultStorage(), env = globalThis, forced = null } = {}) {
  if (LEVELS.includes(forced)) return forced;
  let saved = null;
  try { saved = storage?.getItem(QUALITY_KEY) ?? null; } catch { saved = null; }
  return LEVELS.includes(saved) ? saved : autoQuality(env);
}

/** Saves a level. Returns the level now in effect. Unknown levels are ignored. */
export function setQuality(level, { storage = defaultStorage() } = {}) {
  if (!LEVELS.includes(level)) return getQuality({ storage });
  try { storage?.setItem(QUALITY_KEY, level); } catch { /* not saved; still applies for this page */ }
  return level;
}
