/**
 * Whether words are, or hold, a credential: what the memory never keeps, and what the audit log and the logs never show. It is one test for what is said to remember (`parseMemoryRequest`), for what the page of the
 * settings writes when it edits a memory (`MemoryStore.edit`) and for the text of a record (`forTheRecord`), so that the same words are refused by all of them.
 */
import { namesSecret } from '../hive/ui';
import { redactString } from '../redact';
import { asMatched } from './text';

/**
 * The key of a network, a licence or a machine is a credential, though its name is not one of the few that the reader of a screen holds
 * (`namesSecret`: an "api key", a "private key", a "recovery key"): "my Wi-Fi key", "my product key". A key of a house or a car is not.
 */
const CREDENTIAL_KEY =
  /(?:wi[^a-z0-9]*fi|wlan|network|security|encryption|licen[cs]e|product|activation|serial|registration|access|secret|ssh|gpg|pgp|master|session|bitlocker|vpn)[^a-z0-9]*keys?(?![a-z])/i;

/**
 * Whether the words name a secret (a password, a PIN, a code, a recovery phrase), name the key of a network, a licence or a machine, or look like one (the shape
 * of a token, an account key, a value that sits beside the name of a credential).
 */
export function holdsSecret(words: string): boolean {
  return (
    namesSecret(words) || CREDENTIAL_KEY.test(asMatched(words)) || redactString(words) !== words
  );
}
