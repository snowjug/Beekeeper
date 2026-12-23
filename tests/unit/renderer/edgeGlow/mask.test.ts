import { describe, expect, it } from 'vitest';
import { AURA, SHINE, softEdgeSvg, softEdgeUrl } from '@renderer/edge-glow/mask';

const outerOf = (svg: string): number[] =>
  [...svg.matchAll(/M(-\d+) (-\d+)H(\d+)V(\d+)/g)].flatMap((match) => match.slice(1).map(Number));

describe('the soft mask of the listening glow', () => {
  it('reaches past the screen by three blurs, so no edge of the screen is faded', () => {
    const svg = softEdgeSvg(1280, 720, AURA);
    const pad = Math.max(...AURA.map((edge) => edge.blur)) * 3;
    for (let index = 0; index < AURA.length; index += 1) {
      expect(outerOf(svg).slice(index * 4, index * 4 + 4)).toEqual([
        -pad,
        -pad,
        1280 + pad,
        720 + pad,
      ]);
    }
  });

  it('leaves the middle unlit inside rounded corners, clamped for a tiny window', () => {
    const svg = softEdgeSvg(1280, 720, SHINE);
    const [edge] = SHINE;
    expect(svg).toContain(`A${edge?.radius} ${edge?.radius} 0 0 1`);
    expect(softEdgeSvg(20, 20, SHINE)).not.toMatch(/[HV]-\d+(\.\d+)?A/);
    expect(softEdgeSvg(20, 20, SHINE)).toContain('A7 7 0 0 1');
  });

  it('is a mask image of well-formed SVG', () => {
    const url = softEdgeUrl(800, 600, AURA);
    const data = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(url)?.[1] ?? '';
    const svg = new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml');
    expect(svg.querySelector('parsererror')).toBeNull();
    expect(svg.querySelectorAll('path')).toHaveLength(AURA.length);
    expect(svg.querySelectorAll('feGaussianBlur')).toHaveLength(AURA.length);
  });
});
