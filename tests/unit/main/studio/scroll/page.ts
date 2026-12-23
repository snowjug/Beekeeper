/** A fake page for the scroll capture tests: every row is different, so a match can only be the right one. */
export const WIDTH = 240;

/** `rows` rows of 8 pixel blocks of gray, mixed from the row and the block. */
export function pageRows(rows: number): Buffer {
  const data = Buffer.alloc(rows * WIDTH * 4, 0xff);
  const mix = (value: number): number => {
    let mixed = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
    return (mixed ^ (mixed >>> 16)) >>> 24;
  };
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < WIDTH; x += 8) {
      const at = (y * WIDTH + x) * 4;
      data.fill(mix(y * 4096 + (x >> 3) + 1), at, at + 8 * 4);
    }
  }
  return data;
}
