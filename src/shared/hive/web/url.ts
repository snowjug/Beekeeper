/**
 * The address of a web page that a task may ask to have read (AG-03). A model chose it, and an address is a way to hand words out (its path and its query go to the site), so it is held to a
 * short list of what an address may be, and the question that the user is asked shows it whole: only the address that is shown is the address that is sent. Nothing here touches the
 * network; the address of a site is checked once more, as the address that it really is, where the connection is made (see `src/main/net/address.ts`).
 */
import { hasUnseen } from '../../guardian/text';

/** The most characters of an address that a question can show whole. */
export const MAX_PAGE_URL_CHARS = 300;

export type PageUrlCheck = { ok: true; url: string; host: string } | { ok: false; message: string };

const refuse = (message: string): PageUrlCheck => ({ ok: false, message });

/** The ends of a name that are names of a network or of a machine, and not of a site on the internet. */
const LOCAL_SUFFIXES: readonly string[] = [
  'localhost',
  'local',
  'localdomain',
  'internal',
  'intranet',
  'private',
  'corp',
  'home',
  'lan',
  'home.arpa',
  'invalid',
  'test',
  'example',
];

/** The name of a site: labels of letters, digits and hyphens, and a last one of letters (or `xn--`, the form of a name with letters of other alphabets). */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LAST_LABEL = /^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/;

const NOT_A_SITE =
  'Only addresses of sites on the internet are read, not of this PC or of a network (and no address that is a number).';

function isSiteName(host: string): boolean {
  const labels = host.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((label) => LABEL.test(label))) return false;
  if (!LAST_LABEL.test(labels[labels.length - 1] ?? '')) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Whether the text is the address of a page that may be read, and, if it is, the address as it is sent (the host in lower case, in the form that Windows uses for letters of other
 * alphabets, the part after "#" gone) and the name of its site. It is `https` with the usual port, of a site that has a name on the internet (never a number, `localhost`, a name of a
 * network, or an address with a user name in it), with no space or character that a question could not show, and no longer than a question can show whole.
 */
export function checkPageUrl(text: string): PageUrlCheck {
  const given = text.trim();
  if (given === '') return refuse('Give the address of a page.');
  if (given.length > MAX_PAGE_URL_CHARS) {
    return refuse(
      `The address is longer than ${MAX_PAGE_URL_CHARS} characters, so a question cannot show it whole: use a shorter one.`,
    );
  }
  // eslint-disable-next-line no-control-regex
  if (hasUnseen(given) || /[\s\u0000-\u001f\u007f]/u.test(given)) {
    return refuse(
      'The address has a space or a character that cannot be shown in a question, so it is not read.',
    );
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(given)?.[1];
  if (scheme !== undefined && scheme.toLowerCase() !== 'https') {
    return refuse('Only https addresses are read.');
  }
  if (!/^https:\/\//i.test(given)) {
    return refuse('That is not the address of a page: it must begin with https://');
  }
  let parsed: URL;
  try {
    parsed = new URL(given);
  } catch {
    return refuse('That is not the address of a page: it must begin with https://');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return refuse('An address with a user name or a password in it is not read.');
  }
  const host = parsed.hostname.replace(/\.$/u, '');
  if (host.startsWith('[') || !isSiteName(host)) return refuse(NOT_A_SITE);
  if (parsed.port !== '') return refuse('Only the usual port of https is used.');
  parsed.hostname = host;
  parsed.hash = '';
  const url = parsed.href;
  if (url.length > MAX_PAGE_URL_CHARS) {
    return refuse(
      `The address is longer than ${MAX_PAGE_URL_CHARS} characters when it is written out, so a question cannot show it whole: use a shorter one.`,
    );
  }
  return { ok: true, url, host };
}
