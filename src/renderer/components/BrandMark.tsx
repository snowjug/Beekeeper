import icon256 from '../../../assets/icons/icon-256.png';
import icon36 from '../../../assets/icons/icon-36.png';
import icon48 from '../../../assets/icons/icon-48.png';
import icon64 from '../../../assets/icons/icon-64.png';

export interface BrandMarkProps {
  size?: number;
  /** Accessible name; the mark is decorative when omitted. */
  title?: string;
}

// Small marks use the compact drawing, with a file for each display scale up to 350 %.
const SMALL = `${icon36} 1x, ${icon36} 2x, ${icon48} 2.5x, ${icon64} 3.5x`;

/** The logo, from the same files as the shortcuts and the installer (scripts/gen-icons.mjs). */
export function BrandMark({ size = 24, title }: BrandMarkProps) {
  const small = size <= 32;
  return (
    <img
      src={small ? icon64 : icon256}
      srcSet={small ? SMALL : undefined}
      width={size}
      height={size}
      alt={title ?? ''}
      draggable={false}
    />
  );
}
