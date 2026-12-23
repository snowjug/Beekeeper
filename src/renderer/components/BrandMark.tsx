import small from '../../../assets/icons/icon-36.png';
import large from '../../../assets/icons/icon-256.png';

export interface BrandMarkProps {
  size?: number;
  /** Accessible name; the mark is decorative when omitted. */
  title?: string;
}

/** The logo, from the same files as the shortcuts and the installer (scripts/gen-icons.mjs). */
export function BrandMark({ size = 24, title }: BrandMarkProps) {
  return (
    <img
      src={size > 32 ? large : small}
      width={size}
      height={size}
      alt={title ?? ''}
      draggable={false}
    />
  );
}
