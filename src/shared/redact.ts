/**
 * Shows only the last four characters of a secret, for the hint that the Settings window gives of a key that is saved ("••••••••abcd"). Nothing else of a secret is made here: what the audit log and the logs keep of
 * words is `forTheRecord`'s (plain, or a label), and whether a text looks like a secret is `looksSecret`'s.
 */
export function maskSecret(secret: string): string {
  if (secret.length <= 4) return '••••';
  return `${'•'.repeat(8)}${secret.slice(-4)}`;
}
