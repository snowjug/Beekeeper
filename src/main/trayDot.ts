/**
 * The mark of the tray icon while a task works the screen (GU-02): a red dot with a white rim in the lower right corner, painted over the icon that is shown, so that no second set of icons is needed.
 * The pixels are four bytes each, blue, green, red and alpha, as Electron gives them on Windows.
 */
const DOT = [0x30, 0x3b, 0xff, 0xff];
const RIM = [0xff, 0xff, 0xff, 0xff];

/** The icon with the dot; what is not an icon of that size is given back as it is. */
export function withDot(bitmap: Buffer, width: number, height: number): Buffer {
  if (width < 8 || height < 8 || bitmap.length !== width * height * 4) return bitmap;
  const painted = Buffer.from(bitmap);
  const radius = Math.round(Math.min(width, height) * 0.22);
  const centerX = width - radius - 2;
  const centerY = height - radius - 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const distance = Math.hypot(x - centerX, y - centerY);
      if (distance <= radius) painted.set(DOT, (y * width + x) * 4);
      else if (distance <= radius + 1) painted.set(RIM, (y * width + x) * 4);
    }
  }
  return painted;
}
