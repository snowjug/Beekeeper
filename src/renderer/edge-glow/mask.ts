/** One soft edge of the glow, in CSS pixels. */
export interface SoftEdge {
  /** How far inside the screen the light ends. */
  inset: number;
  /** Radius of the rounded corners of the unlit middle. */
  radius: number;
  /** Standard deviation of the blur that softens the light's inner edge. */
  blur: number;
  /** Strength of this edge, 0..1. */
  opacity: number;
}

/** A wide faint tail, a middle band and a narrow bright core make one smooth falloff. */
export const AURA: readonly SoftEdge[] = [
  { inset: 14, radius: 56, blur: 22, opacity: 0.5 },
  { inset: 7, radius: 40, blur: 9, opacity: 0.65 },
  { inset: 3, radius: 30, blur: 1.6, opacity: 1 },
];

/** Where the travelling highlight shows: the core only. */
export const SHINE: readonly SoftEdge[] = [{ inset: 3, radius: 30, blur: 2.4, opacity: 1 }];

function roundedRect(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  return (
    `M${x + r} ${y}H${x + width - r}A${r} ${r} 0 0 1 ${x + width} ${y + r}` +
    `V${y + height - r}A${r} ${r} 0 0 1 ${x + width - r} ${y + height}` +
    `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + height - r}` +
    `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  );
}

/**
 * A mask of the light: for each edge, everything outside a rounded rectangle that lies `inset` inside
 * the screen, blurred. The shapes reach past the screen, so the light is full at the edges and fades
 * only inwards, with no hard line anywhere.
 */
export function softEdgeSvg(width: number, height: number, edges: readonly SoftEdge[]): string {
  const pad = Math.ceil(Math.max(0, ...edges.map((edge) => edge.blur)) * 3);
  const outer = `M${-pad} ${-pad}H${width + pad}V${height + pad}H${-pad}Z`;
  const parts = edges.map(({ inset, radius, blur, opacity }, index) => {
    const inner = roundedRect(
      inset,
      inset,
      Math.max(0, width - 2 * inset),
      Math.max(0, height - 2 * inset),
      radius,
    );
    return (
      `<filter id="s${index}" filterUnits="userSpaceOnUse" x="${-pad}" y="${-pad}" width="${width + 2 * pad}" height="${height + 2 * pad}">` +
      `<feGaussianBlur stdDeviation="${blur}"/></filter>` +
      `<path fill="#fff" fill-opacity="${opacity}" fill-rule="evenodd" filter="url(#s${index})" d="${outer}${inner}"/>`
    );
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `${parts.join('')}</svg>`
  );
}

export function softEdgeUrl(width: number, height: number, edges: readonly SoftEdge[]): string {
  return `url("data:image/svg+xml,${encodeURIComponent(softEdgeSvg(width, height, edges))}")`;
}
