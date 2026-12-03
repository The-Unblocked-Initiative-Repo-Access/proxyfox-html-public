// The relay list, written as invisible characters (update 73), so it isn't readable in the files
// it travels in and scrapers looking for "wss://", relay names or Base64 find nothing.
//
// Each byte of the list's text (JSON, UTF-8) is one of the 256 Unicode variation selectors, which
// draw nothing: byte 0 to 15 is U+FE00 to U+FE0F, byte 16 to 255 is U+E0100 to U+E01EF. Not
// encryption (there is no key): someone who knows the trick decodes it. Other characters in the
// text are skipped when decoding.

/** text -> invisible string */
export function hideText(text) {
  let out = '';
  for (const b of new TextEncoder().encode(text)) out += String.fromCodePoint(b < 16 ? 0xfe00 + b : 0xe0100 + b - 16);
  return out;
}

/** invisible string -> text */
export function revealText(hidden) {
  const bytes = [];
  for (const ch of hidden) {
    const cp = ch.codePointAt(0);
    if (cp >= 0xfe00 && cp <= 0xfe0f) bytes.push(cp - 0xfe00);
    else if (cp >= 0xe0100 && cp <= 0xe01ef) bytes.push(cp - 0xe0100 + 16);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
