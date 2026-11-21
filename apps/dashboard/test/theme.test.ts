import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs with the package directory as cwd (import.meta.url is not a file URL under happy-dom).
const themeCss = readFileSync(resolve(process.cwd(), 'src', 'theme.css'), 'utf8');
const v02Html = readFileSync(resolve(process.cwd(), '../../docs/design/mockups/v02-conspiracy-corkboard.html'), 'utf8');

/** Custom properties declared in the first `:root { ... }` block of a stylesheet, comments removed. */
function rootTokens(css: string): Map<string, string> {
  const body = /:root\s*\{([^}]*)\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1] ?? '';
  const tokens = new Map<string, string>();
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens.set(m[1] as string, (m[2] as string).replace(/\s+/g, ' ').trim());
  }
  return tokens;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours. */
function contrast(hexA: string, hexB: string): number {
  const [hi, lo] = [luminance(hexA), luminance(hexB)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const tokens = rootTokens(themeCss);
const color = (name: string): string => tokens.get(`--color-${name}`) ?? '';

const LISTED = [
  // Surfaces and text
  'color-bg', 'color-surface', 'color-surface-2', 'color-text', 'color-text-muted', 'color-border', 'color-rule',
  // Board
  'color-cork', 'color-frame', 'color-frame-edge',
  // Interaction
  'color-accent', 'color-accent-text', 'color-sticky-hi', 'color-sticky-lo', 'color-focus',
  // Meaning
  'color-allow', 'color-deny', 'color-changed', 'color-thread', 'color-highlight', 'color-room-lit',
  'color-room-lit-edge', 'color-room-dark', 'color-clip-edge', 'color-agent', 'color-host',
  // Pins and shade
  'color-pin-red', 'color-pin-blue', 'color-pin-yellow', 'color-pin-green', 'color-pin-hi', 'color-shadow',
  // Textures
  'deco-cork', 'deco-paper', 'deco-paper-title', 'deco-sticky', 'deco-sticky-note', 'deco-torn',
  'deco-pin-red', 'deco-pin-blue', 'deco-pin-yellow', 'deco-pin-green',
  // Shadows
  'shadow-card', 'shadow-title', 'shadow-sticky', 'shadow-note', 'shadow-pin', 'shadow-pin-sm', 'shadow-block',
  'shadow-frame', 'shadow-frame-sm',
  // Type and shape
  'font-body', 'font-mono', 'font-display', 'font-marker', 'radius', 'radius-sticky', 'radius-ring', 'border-width',
  'motion-duration',
].map((t) => `--${t}`);

// [foreground, background, minimum] from the design's "Required pairs".
const PAIRS: Array<[string, string, number]> = [
  ['text', 'bg', 4.5],
  ['text', 'surface', 4.5],
  ['text', 'surface-2', 4.5],
  ['text-muted', 'bg', 4.5],
  ['text-muted', 'surface', 4.5],
  ['allow', 'surface', 4.5],
  ['deny', 'surface', 4.5],
  ['changed', 'surface', 4.5],
  ['accent-text', 'accent', 4.5],
  ['border', 'bg', 3],
  ['focus', 'bg', 3],
  ['room-lit-edge', 'bg', 3],
];

describe('theme.css', () => {
  it('declares every listed token and nothing else', () => {
    expect([...tokens.keys()].sort()).toEqual([...LISTED].sort());
  });

  it('uses literal hex for every colour token', () => {
    for (const [name, value] of tokens) {
      if (name.startsWith('--color-')) expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('uses system font stacks and no url(), @font-face, or @import anywhere', () => {
    for (const [name, value] of tokens) {
      if (name.startsWith('--font-')) expect(value, name).not.toContain('url(');
    }
    expect(themeCss).not.toMatch(/url\(|@font-face|@import/i);
  });

  it('keeps the texture tokens as CSS gradients', () => {
    for (const t of ['cork', 'paper', 'paper-title', 'sticky', 'sticky-note', 'torn', 'pin-red', 'pin-blue', 'pin-yellow', 'pin-green']) {
      expect(tokens.get(`--deco-${t}`), t).toMatch(/gradient\(/);
    }
  });

  it('matches the v02 palette, except the recorded lit-room outline deviation', () => {
    const v02 = rootTokens(v02Html);
    const fromV02: Record<string, string> = {
      bg: '--paper', surface: '--paper-hi', 'surface-2': '--paper-lo', text: '--ink', 'text-muted': '--muted',
      border: '--ink', cork: '--cork', frame: '--frame', accent: '--sticky', 'accent-text': '--ink',
      'sticky-hi': '--sticky-hi', 'sticky-lo': '--sticky-lo', focus: '--pin-b', allow: '--ok', deny: '--red-ink',
      changed: '--red-ink', thread: '--thread', 'room-lit': '--sticky', agent: '--paper-hi', host: '--paper-hi',
      'pin-red': '--pin-r', 'pin-blue': '--pin-b', 'pin-yellow': '--pin-y', 'pin-green': '--pin-g',
    };
    for (const [ours, theirs] of Object.entries(fromV02)) expect(color(ours), ours).toBe(v02.get(theirs));
    expect(tokens.get('--font-body')?.replace(/, /g, ',')).toBe(v02.get('--serif'));
    expect(tokens.get('--font-marker')?.replace(/, /g, ',')).toBe(v02.get('--marker'));
    expect(tokens.get('--font-mono')?.replace(/, /g, ',')).toBe(v02.get('--mono'));
    expect(color('room-lit-edge')).toBe('#8a7000');
    expect(contrast('#b89b1c', color('bg'))).toBeLessThan(3);
  });

  it.each(PAIRS)('%s against %s meets %s to 1', (fg, bg, min) => {
    expect(contrast(color(fg), color(bg))).toBeGreaterThanOrEqual(min);
  });

  it('confirms the hand-calculated ratios in the design', () => {
    expect(contrast(color('room-lit-edge'), color('bg'))).toBeCloseTo(3.83, 2);
    expect(contrast('#b89b1c', color('bg'))).toBeCloseTo(2.17, 2);
    expect(contrast(color('room-lit'), color('bg'))).toBeCloseTo(1.02, 2);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });
});
