(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.NckikCore = root.NckikCore || {};
  root.NckikCore.palette = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const hex2rgb = h => {
    const s = h.replace('#', '');
    const n = s.length === 3 ? s.split('').map(c => c + c).join('') : s;
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
  };
  const rgb2hex = (r, g, b) =>
    '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  const mixHex = (a, b, t) => {
    const A = hex2rgb(a), B = hex2rgb(b);
    return rgb2hex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  };
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (mx + mn) / 2;
    if (mx !== mn) {
      const d = mx - mn;
      s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h, s, l];
  }
  function hsl2rgb(h, s, l) {
    if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
    const hue2 = (p, q, t) => {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < .5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [hue2(p, q, h + 1 / 3) * 255, hue2(p, q, h) * 255, hue2(p, q, h - 1 / 3) * 255];
  }

  /* 相对亮度与对比度：只用于判断擦除色能不能和歌词文字分开 */
  const relLum = h => {
    const [r, g, b] = hex2rgb(h).map(v => {
      v /= 255;
      return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4);
    });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const contrast = (a, b) => {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
  };
  const FG = Object.freeze({ dark: '#f5f5f7', light: '#141418' });
  const BG = Object.freeze({ dark: '#0b0b0e', light: '#f6f6f8' });
  const INK_MIN_FG = 2.2;                             // 36px 大字与未唱文字分界下限
  const INK_MIN_BG = 3.0;                             // WCAG AA 大字对背景对比度下限

  /**
   * 擦除色 = 封面主色，同时满足对前景字色（--fg >= 2.2）与页面底色（--base >= 3.0）
   * 的双边对比度约束，确保无论极亮封面（暗色模式）还是极暗封面（浅色模式），
   * 歌词已唱部分都既能与未唱文字区分、又不与背景融为一体，优先沿封面原色相调明度。
   */
  function inkFor(accent, dark, bgHex = dark ? BG.dark : BG.light, fgHex = dark ? FG.dark : FG.light) {
    const toward = dark ? '#ffffff' : '#000000';
    const base = mixHex(accent, toward, dark ? .12 : .18);
    if (contrast(base, fgHex) >= INK_MIN_FG && contrast(base, bgHex) >= INK_MIN_BG) return base;

    const [h, s, origL] = rgb2hsl(...hex2rgb(accent));
    let bestOk = null, bestDist = Infinity;
    let bestFb = base, bestScore = -1;
    for (let l = 0.08; l <= 0.9201; l += 0.02) {
      const cand = rgb2hex(...hsl2rgb(h, s, l));
      const cf = contrast(cand, fgHex);
      const cb = contrast(cand, bgHex);
      if (cf >= INK_MIN_FG && cb >= INK_MIN_BG) {
        const dist = Math.abs(l - origL);
        if (dist < bestDist) { bestDist = dist; bestOk = cand; }
      }
      const score = Math.min(cf / INK_MIN_FG, cb / INK_MIN_BG);
      if (score > bestScore) { bestScore = score; bestFb = cand; }
    }
    if (bestOk) return bestOk;

    // 自定义底色可能使原色相没有合格解。按与原明度的距离选择可通过双边阈值的灰阶。
    for (let grey = 0; grey < 256; grey++) {
      const cand = rgb2hex(grey, grey, grey);
      const dist = Math.abs(grey / 255 - origL);
      if (dist < bestDist && contrast(cand, fgHex) >= INK_MIN_FG && contrast(cand, bgHex) >= INK_MIN_BG) {
        bestDist = dist;
        bestOk = cand;
      }
    }
    return bestOk || bestFb;
  }

  function extractAccentFromRgba(rgba) {
    if (!rgba) return null;
    let r = 0, g = 0, b = 0, w = 0;
    for (let i = 0; i + 3 < rgba.length; i += 4) {
      if (rgba[i + 3] === 0) continue;
      const R = rgba[i], G = rgba[i + 1], B = rgba[i + 2];
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      const lum = (R * .299 + G * .587 + B * .114) / 255;
      if (lum < .07 || lum > .95) continue;                 // 剔纯黑纯白
      const sat = (mx - mn) / 255;
      const wt = .12 + sat * 1.9;                           // 优先取饱和像素
      r += R * wt; g += G * wt; b += B * wt; w += wt;
    }
    if (!w) return null;
    let [h, s, l] = rgb2hsl(r / w, g / w, b / w);
    if (s < .10) {                                          // 低饱和封面降级为中性灰
      const grey = Math.round(clamp(l, .30, .55) * 255);
      return rgb2hex(grey, grey, grey);
    }
    s = clamp(s, .44, .74);
    l = clamp(l, .40, .56);
    const [R, G, B] = hsl2rgb(h, s, l);
    return rgb2hex(R, G, B);
  }

  return {
    clamp, hex2rgb, rgb2hex, rgb2hsl, hsl2rgb, mixHex, relLum, contrast,
    FG, BG, INK_MIN_FG, INK_MIN_BG, inkFor, extractAccentFromRgba
  };
});
