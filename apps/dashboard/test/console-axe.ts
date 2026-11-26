import axe from 'axe-core';

// color-contrast needs layout, which jsdom does not do; theme.test.ts checks the token pairs.
const AXE_OPTIONS: axe.RunOptions = { rules: { 'color-contrast': { enabled: false } } };

export async function axeViolations(container: HTMLElement): Promise<string[]> {
  const result = await axe.run(container, AXE_OPTIONS);
  return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} ${n.html}`));
}

/** Sets the viewport width the test sees (jsdom has no layout, so this only drives width queries). */
export function setWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.dispatchEvent(new Event('resize'));
}
