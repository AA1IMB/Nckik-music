'use strict';

const M7Settings = (() => {
  const DEFAULT_KEY_MAP = Object.freeze({
    toggle: 'Control+Alt+P',
    prev: 'Control+Alt+Left',
    next: 'Control+Alt+Right',
    volUp: 'Control+Alt+Up',
    volDown: 'Control+Alt+Down',
    dlyrLock: 'Control+Alt+L'
  });
  const DEFAULT_DLYR_STYLE = Object.freeze({
    fontSize: 24, opacity: 0.96, dualLine: false, colorMode: 'accent', customColor: '#8ab4ff'
  });

  function normalizeKeyMap(value) {
    return Object.fromEntries(Object.entries(DEFAULT_KEY_MAP).map(([id, fallback]) => [
      id, typeof value?.[id] === 'string' ? value[id].trim() : fallback
    ]));
  }

  function normalizeDlyrStyle(value) {
    const style = { ...DEFAULT_DLYR_STYLE, ...value };
    const numberInRange = (input, key, min, max) => Number.isFinite(input)
      ? Math.max(min, Math.min(max, input)) : DEFAULT_DLYR_STYLE[key];
    return {
      fontSize: Math.round(numberInRange(style.fontSize, 'fontSize', 16, 42)),
      opacity: numberInRange(style.opacity, 'opacity', 0.45, 1),
      dualLine: style.dualLine === true,
      colorMode: ['accent', 'white', 'custom'].includes(style.colorMode) ? style.colorMode : 'accent',
      customColor: typeof style.customColor === 'string' && /^#[\da-f]{6}$/i.test(style.customColor)
        ? style.customColor.toLowerCase() : DEFAULT_DLYR_STYLE.customColor
    };
  }

  return { DEFAULT_KEY_MAP, DEFAULT_DLYR_STYLE, normalizeKeyMap, normalizeDlyrStyle };
})();

if (typeof module !== 'undefined') module.exports = M7Settings;
