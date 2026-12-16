/**
 * Most of what cc-kit prints comes from someone else: skill names, commands,
 * descriptions, file names, git output, URLs. Printed as is, it could move the
 * cursor, hide or overwrite other lines, or leak a password into a CI log.
 */

/**
 * Characters that control the terminal, reorder text, or cannot be seen.
 * ZWJ and ZWNJ are left alone inside non-ASCII text, where emoji and several
 * scripts need them, and so are the two common variation selectors.
 */
const UNSAFE_CHARACTER =
  /(?![\u{fe0e}\u{fe0f}]|(?<=[^\0-\x7f])[\u{200c}\u{200d}](?=[^\0-\x7f]))[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]|(?! )\p{Zs}/gu;
/** Enough spaces to push the rest of a line out of sight. */
const LONG_BLANK = / {20,}/g;

function escapeCharacter(ch: string): string {
  if (ch === "\n") {
    return "\\n";
  }
  if (ch === "\r") {
    return "\\r";
  }
  if (ch === "\t") {
    return "\\t";
  }
  const code = ch.codePointAt(0) ?? 0;
  return code <= 0xff ? `\\x${code.toString(16).padStart(2, "0")}` : `\\u{${code.toString(16)}}`;
}

/**
 * `text` as one line that shows everything in it: control and invisible
 * characters become escapes such as `\x1b`, long runs of spaces a count.
 */
export function printable(text: string): string {
  return text
    .replace(UNSAFE_CHARACTER, escapeCharacter)
    .replace(LONG_BLANK, (spaces) => ` ⟨${spaces.length} spaces⟩ `);
}

/** Like `printable` for text that cc-kit itself laid out on several lines. */
export function printableLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(UNSAFE_CHARACTER, escapeCharacter))
    .join("\n");
}

/** Prose for a single line: runs of whitespace, line breaks included, become one space. */
export function oneLine(text: string): string {
  return printable(text.replace(/\s+/g, " ").trim());
}

/** JSON for the terminal: the same value, with unsafe characters written as JSON escapes. */
export function printableJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
    .split("\n")
    .map((line) => line.replace(UNSAFE_CHARACTER, escapeForJson))
    .join("\n");
}

function escapeForJson(ch: string): string {
  let escaped = "";
  for (let i = 0; i < ch.length; i++) {
    escaped += `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`;
  }
  return escaped;
}

// Bounded repetitions: these also run over text sent by a git server.
const URL_WITH_USER = /\b([a-z][a-z0-9+.-]{0,20}:\/\/)([^\s/?#'"<>]*)@/gi;
const SECRET_QUERY =
  /([?&;][^=?&;#\s'"]{0,40}(?:token|secret|passw|key|auth|sig|credential)[^=?&;#\s'"]{0,40}=)[^&#\s'"]+/gi;

/**
 * Remove credentials from every URL in `text`. A user name alone is often a
 * token (`https://<token>@host/…`), so only ssh keeps it.
 */
export function redactCredentials(text: string): string {
  return text
    .replace(URL_WITH_USER, (_match, scheme: string, user: string) =>
      /ssh/i.test(scheme) ? `${scheme}${user.replace(/:.*$/s, ":***")}@` : `${scheme}***@`,
    )
    .replace(SECRET_QUERY, "$1***");
}
