import { normaliseTextSize, applyTextSize } from './text-size.js';
export { TEXT_SIZES, normaliseTextSize } from './text-size.js';
import { bookingTonePalette, readableInk, contrastRatio, mixColour } from './booking-colours.js';
import './admin-ui.css';
export function actionBackground(primary) {
  let color = primary;
  while (contrastRatio(color, '#ffffff') < 4.5) color = mixColour(color, '#000000', 0.1);
  return color;
}
export {
  BOOKING_SHADE_NAMES,
  bookingTonePalette,
  bookingToneIndex,
  bookingTypeStyle,
  bookingTypeEdge,
  contrastRatio,
  readableInk
} from './booking-colours.js';
import { schemes } from './palettes.js';
import defaults from './appearance-defaults.json';
export { schemes, defaults };
export const PREFERENCE_KEY = 'mwa-appearance-v1';
export function readPreferences() {
  try {
    const v = JSON.parse(localStorage.getItem(PREFERENCE_KEY) || 'null');
    return v && ['light', 'dark', 'system'].includes(v.mode) && (!v.palette || schemes[v.palette])
      ? { ...v, textSize: normaliseTextSize(v.textSize) }
      : null;
  } catch {
    return null;
  }
}
export function savePreferences(value) {
  try {
    value
      ? localStorage.setItem(PREFERENCE_KEY, JSON.stringify(value))
      : localStorage.removeItem(PREFERENCE_KEY);
  } catch {}
  window.dispatchEvent(new Event('mwa-appearance-preferences'));
}
export function normaliseSettings(value = {}) {
  return {
    ...defaults,
    ...value,
    palette: schemes[value.palette] ? value.palette : defaults.palette,
    mode: ['light', 'dark', 'system'].includes(value.mode) ? value.mode : defaults.mode,
    customPrimary: /^#[0-9a-f]{6}$/i.test(value.customPrimary || '')
      ? value.customPrimary
      : defaults.customPrimary
  };
}
const luminance = (hex) => {
  const c = hex
    .slice(1)
    .match(/../g)
    .map((v) => parseInt(v, 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
};
export function applyAppearance(
  value = defaults,
  preference = readPreferences(),
  calendar = false
) {
  applyTextSize(preference?.textSize);
  const settings = normaliseSettings(value);
  const palette = preference?.palette || settings.palette,
    choice = preference?.mode || settings.mode;
  const mode =
    choice === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : choice;
  const tones = { ...schemes[palette][mode] };
  if (settings.useCustomPrimary && !preference?.palette) {
    tones.primary = settings.customPrimary;
    const a = luminance(tones.primary),
      b = luminance(tones.paper);
    if ((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5) tones.accent = tones.primary;
  }
  const onPrimary = luminance(tones.primary) > 0.179 ? '#10221a' : '#fff';
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.dataset.mode = mode;
  root.dataset.mwaApp = calendar ? 'calendar' : 'website';
  Object.entries(tones).forEach(([k, v]) => root.style.setProperty('--' + k, v));
  root.style.setProperty('--on-primary', onPrimary);
  root.style.setProperty(
    '--action-background',
    actionBackground(
      settings.useCustomPrimary && !preference?.palette
        ? settings.customPrimary
        : schemes[palette].light.primary
    )
  );
  root.style.setProperty('--admin-button-ink', schemes[palette].light.ink);
  const print = { ...schemes[palette].light };
  if (settings.useCustomPrimary && !preference?.palette) {
    print.primary = settings.customPrimary;
    print.accent = settings.customPrimary;
  }
  for (const [key, val] of Object.entries(print)) root.style.setProperty('--print-' + key, val);
  for (const [prefix, list] of [
    ['booking', bookingTonePalette(tones.primary, tones.ink, tones.paper, mode)],
    ['print-booking', bookingTonePalette(print.primary, print.ink, '#ffffff')]
  ])
    list.forEach((tone, i) => {
      root.style.setProperty('--' + prefix + '-' + i + '-bg', tone.background);
      root.style.setProperty('--' + prefix + '-' + i + '-ink', tone.foreground);
      root.style.setProperty('--' + prefix + '-' + i + '-edge', tone.edge);
    });
  if (calendar) {
    const aliases = {
      bg: tones.paper,
      fg: tones.ink,
      mut: tones.muted,
      bd: tones.line,
      ac: tones.primary,
      background: tones.paper,
      foreground: tones.ink,
      card: tones.surface,
      'primary-foreground': onPrimary,
      secondary: tones.soft,
      muted: tones.soft,
      'muted-foreground': tones.muted,
      border: tones.line,
      overlay: '#081a1499',
      'frost-gradient': tones.paper,
      'panel-shadow': '0 8px 30px #142c1f08',
      'font-display': "system-ui,-apple-system,'Segoe UI',sans-serif",
      'font-sans': "system-ui,-apple-system,'Segoe UI',sans-serif"
    };
    Object.entries(aliases).forEach(([k, v]) => root.style.setProperty('--' + k, v));
  }
  root.style.colorScheme = mode;
  return { settings, palette, mode, choice };
}
