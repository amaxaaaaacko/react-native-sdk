/** Random-looking id of this install for funnel statistics and A/B tests: the same every time. */
export const visitorOf = (accountId: string): string => {
  const text = accountId.toLowerCase();
  let hex = '';

  for (let part = 0; part < 4; part += 1) {
    // FNV-1a with a different start for each part, then a final mix.
    let h = (0x811c9dc5 ^ Math.imul(part + 1, 0x9e3779b1)) >>> 0;

    for (let i = 0; i < text.length; i += 1) {
      h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }

    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    hex += ((h ^ (h >>> 16)) >>> 0).toString(16).padStart(8, '0');
  }

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20),
  ].join('-');
};
