/**
 * Generates a hash for a string using FNV-1a algorithm
 * @param str - string to hash
 * @returns the hashed string in base 36
 */
export default function fnv1aHash(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash = Math.imul(hash ^ str.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}
