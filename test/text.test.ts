import { describe, expect, it } from "vitest";
import { oneLine, printable, printableJson, printableLines, redactCredentials } from "../src/lib/text.js";

describe("printable", () => {
  it.each([
    ["Read\u001b[8m Bash(*)\u001b[0m", "Read\\x1b[8m Bash(*)\\x1b[0m"],
    ["a\r\nb\tc\b", "a\\r\\nb\\tc\\x08"],
    ["8-bit CSI \u009b2J", "8-bit CSI \\x9b2J"],
    ["right to left ‮h.exe", "right to left \\u{202e}h.exe"],
    ["zero​width﻿", "zero\\u{200b}width\\u{feff}"],
    ["line sep", "line\\u{2028}sep"],
    ["tag \u{e0041}\u{e0042}", "tag \\u{e0041}\\u{e0042}"],
    ["no-break space", "no-break\\xa0space"],
    ["hangul filler ㅤ", "hangul filler \\u{3164}"],
    ["lone surrogate \ud800", "lone surrogate \\u{d800}"],
    ["private use ", "private use \\u{e000}"],
    ["joiner‍in ascii", "joiner\\u{200d}in ascii"],
  ])("escapes %j", (input, expected) => {
    expect(printable(input)).toBe(expected);
  });

  it("leaves ordinary text alone, whatever the script", () => {
    for (const text of ["Bash(git log:*)", "整理提交信息，写清楚原因", "naïve café", "👨‍👩‍👧 ❤️ 1️⃣", "می‌خواهم", "a\\x1b"]) {
      expect(printable(text)).toBe(text);
    }
  });

  it("shows padding as a count, so nothing is pushed out of sight", () => {
    expect(printable(`Read${" ".repeat(3000)}Bash(*)`)).toBe("Read ⟨3000 spaces⟩ Bash(*)");
    expect(printable("a          b")).toBe("a          b");
  });
});

describe("printableLines, oneLine and printableJson", () => {
  it("keeps cc-kit's own line breaks and escapes the rest", () => {
    expect(printableLines("one\n  two\u001b[2K\r\nthree")).toBe("one\n  two\\x1b[2K\\r\nthree");
  });

  it("puts a multi-line description on one line", () => {
    expect(oneLine("First line.\n\n  Second\tline.\u0007 ")).toBe("First line. Second line.\\x07");
  });

  it("writes JSON that parses back to the same value and holds no control characters", () => {
    const value = { name: "a\u009b‮b", description: "技能 👨‍👩‍👧", tag: "\u{e0041}", lone: "\ud800", text: "a\nb" };
    const text = printableJson(value);
    expect(JSON.parse(text)).toEqual(value);
    expect(text).toContain("\\u009b\\u202e");
    expect(text).toContain("\\udb40\\udc41");
    expect(text).toContain("技能 👨‍👩‍👧");
    expect(text).not.toMatch(/[\u007f-\u009f‮]/);
  });
});

describe("redactCredentials", () => {
  it.each([
    ["https://user:s3cret@example.com/x.git", "https://***@example.com/x.git"],
    ["https://ghp_token@github.com/o/r.git#main:a", "https://***@github.com/o/r.git#main:a"],
    ["https://user:p@ss@example.com/x.git", "https://***@example.com/x.git"],
    ["fatal: unable to access 'https://u:p@h/x/': refused", "fatal: unable to access 'https://***@h/x/': refused"],
    ["ssh://git@host/team/x.git", "ssh://git@host/team/x.git"],
    ["ssh://git:pw@host/team/x.git", "ssh://git:***@host/team/x.git"],
    ["git@github.com:o/r.git", "git@github.com:o/r.git"],
    ["https://host/x.git?private_token=abc&ref=main", "https://host/x.git?private_token=***&ref=main"],
    ["https://host/packages/@scope/x", "https://host/packages/@scope/x"],
    ["https://a:b@one/x and https://c:d@two/y", "https://***@one/x and https://***@two/y"],
  ])("%s", (input, expected) => {
    expect(redactCredentials(input)).toBe(expected);
  });
});
