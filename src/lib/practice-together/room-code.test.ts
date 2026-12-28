import {
  CODE_LENGTH,
  caretAfter,
  cleanCode,
  codeCharsBefore,
  codeProblem,
  groupCode,
} from "@/lib/practice-together/room-code";

describe("cleanCode", () => {
  it("keeps the letters and digits, in upper case", () => {
    expect(cleanCode(" abcd efgh ")).toBe("ABCDEFGH");
    expect(cleanCode("ABCD-EFGH")).toBe("ABCDEFGH");
  });

  it("drops the dashes that chat apps put in place of hyphens", () => {
    for (const dash of ["\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212"]) {
      expect(cleanCode(`abcd${dash}efgh`)).toBe("ABCDEFGH");
    }
  });
});

describe("groupCode", () => {
  it("puts a hyphen after every 4 characters and none at the end", () => {
    expect(groupCode("")).toBe("");
    expect(groupCode("abc")).toBe("ABC");
    expect(groupCode("abcd")).toBe("ABCD");
    expect(groupCode("abcde")).toBe("ABCD-E");
    expect(groupCode("abcdefgh")).toBe("ABCD-EFGH");
    expect(groupCode("abcdefghjkmnpqrstvwx")).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
  });

  it("regroups a code that is already hyphenated, spaced or dashed", () => {
    expect(groupCode("ABCD-EFGH-JKMN-PQRS-TVWX")).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(groupCode("ab cd ef gh")).toBe("ABCD-EFGH");
    expect(groupCode("ABCD\u2013EFGH")).toBe("ABCD-EFGH");
    expect(groupCode("AB-CDEF-GH")).toBe("ABCD-EFGH");
  });
});

describe("the caret", () => {
  it("counts the letters and digits before a place", () => {
    expect(codeCharsBefore("ABCD-EF", 0)).toBe(0);
    expect(codeCharsBefore("ABCD-EF", 4)).toBe(4);
    expect(codeCharsBefore("ABCD-EF", 5)).toBe(4);
    expect(codeCharsBefore("ABCD-EF", 7)).toBe(6);
  });

  it("goes right after the same letter or digit in the grouped code", () => {
    expect(caretAfter("ABCD-EF", 0)).toBe(0);
    expect(caretAfter("ABCD-EF", 4)).toBe(4);
    expect(caretAfter("ABCD-EF", 5)).toBe(6);
    expect(caretAfter("ABCD-EF", 9)).toBe(7);
  });
});

describe("codeProblem", () => {
  it("accepts a code of the right length for the connection type", () => {
    expect(CODE_LENGTH).toEqual({ lan: 20, internet: 8 });
    expect(codeProblem("lan", "abcdefghjkmnpqrstvwx")).toBeNull();
    expect(codeProblem("lan", "ABCD-EFGH-JKMN-PQRS-TVWX")).toBeNull();
    expect(codeProblem("internet", "abcdefgh")).toBeNull();
    expect(codeProblem("internet", "ab cd\u2014ef gh")).toBeNull();
  });

  it("says when there is no code", () => {
    expect(codeProblem("lan", " - ")).toMatchObject({ reason: "empty" });
  });

  it("says how long a code should be", () => {
    expect(codeProblem("internet", "ABCD-EFG")).toEqual({
      reason: "length",
      message: "Over the internet codes have 8 letters and digits; this one has 7.",
      length: 7,
      expected: 8,
    });
    expect(codeProblem("lan", "ABCD-EFGH-JK")).toMatchObject({
      reason: "length",
      message: "Same network codes have 20 letters and digits; this one has 10.",
    });
  });

  it("names the other connection type when the code has its length", () => {
    expect(codeProblem("lan", "abcdefgh")).toEqual({
      reason: "other-kind",
      message:
        "This looks like an Over the internet code: it has 8 letters and digits. Same network codes have 20.",
      length: 8,
      expected: 20,
      other: "internet",
    });
    expect(codeProblem("internet", "ABCD-EFGH-JKMN-PQRS-TVWX")).toMatchObject({
      reason: "other-kind",
      message: expect.stringContaining("a Same network code") as string,
      other: "lan",
    });
  });
});
