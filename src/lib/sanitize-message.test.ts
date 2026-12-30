import { MAX_MESSAGE, sanitizeMessage } from "@/lib/sanitize-message";

describe("sanitizeMessage", () => {
  it("keeps a message that names nothing", () => {
    expect(sanitizeMessage("No output device is available.")).toBe(
      "No output device is available.",
    );
    expect(sanitizeMessage("Couldn't open the stream: AUDCLNT_E_DEVICE_INVALIDATED")).toBe(
      "Couldn't open the stream: AUDCLNT_E_DEVICE_INVALIDATED",
    );
  });

  it.each([
    ["“My Secret Song.gp5” could not be found.", "“<name>” could not be found."],
    ["“Jane’s “best” take” is not a file.", /^“<name>”/],
    [
      "“Kitchen Demo” is damaged: the vocals stem is empty.",
      "“<name>” is damaged: the vocals stem is empty.",
    ],
    ["The track 'Jane Riff' has no notes.", "The track '<name>' has no notes."],
    ["Can't find `Jane Riff` in the players' list", "Can't find `<name>` in the players' list"],
  ])("removes quoted names: %s", (message, expected) => {
    const clean = sanitizeMessage(message);
    if (typeof expected === "string") expect(clean).toBe(expected);
    else expect(clean).toMatch(expected);
    expect(clean).not.toMatch(/Secret|Jane|Kitchen/);
  });

  it.each([
    [
      "Could not read /Users/jane/Music/My Secret Song.gp5: No such file (os error 2)",
      "Could not read <path>.gp5: No such file (os error 2)",
    ],
    ["Cannot open /home/jane/Band Songs/Jane Demo", "Cannot open <path>"],
    ["Cannot open C:\\Users\\Jane Doe\\Desktop\\Jane Demo.wav", "Cannot open <path>.wav"],
    ["Cannot open \\\\nas\\jane\\take.wav for reading", "Cannot open <path>.wav for reading"],
    ["~/Songs/Jane.mid is locked", "<path>.mid is locked"],
  ])("removes a path outside the app: %s", (message, expected) => {
    expect(sanitizeMessage(message)).toBe(expected);
  });

  it.each([
    [
      "Could not load /Users/jane/Library/Application Support/com.mbalyi.smartbeat/models/umx-hq/vocals.onnx: bad data",
      "Could not load <app>/models/umx-hq/<name>.onnx: bad data",
    ],
    [
      "Could not write C:\\Users\\jane\\AppData\\Roaming\\com.mbalyi.smartbeat\\stems\\Jane Demo\\index.json: denied",
      "Could not write <app>/stems/<name>/index.json: denied",
    ],
    [
      "Missing /Applications/Smart Beat.app/Contents/Resources/Jane.sf2",
      "Missing <app>/Contents/Resources/<name>.sf2",
    ],
  ])("keeps a path of the app from its own folder down: %s", (message, expected) => {
    expect(sanitizeMessage(message)).toBe(expected);
  });

  it("removes a file name that stands alone, with the words it may be made of", () => {
    expect(sanitizeMessage("Could not import My Secret Song.gp5")).toBe("<file>.gp5");
    expect(sanitizeMessage("Import failed: My Secret Song.mp3 is too long")).toBe(
      "Import failed: <file>.mp3 is too long",
    );
    expect(sanitizeMessage("Jane Song.wav and Jane Other.wav differ")).toBe("<file>.wav differ");
  });

  it.each([
    "Anna Secret Song (final).gp5 is not a valid tab file.",
    "Anna's Secret Song.atex is not a valid tab file.",
    "“David Bowie - “Heroes” Anna cover (live).gp5” could not be found.",
    "“The “Blue” Sessions for Anna” is not available right now.",
    "A sample of the kit is missing: “/Users/jane/Kits/My “Big” Room/Anna Snare.aif”",
    "“/Users/jane/Kits/Jane; Anna Smith/kit.sfz” cannot be read: Permission denied (os error 13)",
    "“/Users/jane/Kits/Live.wav kit by Anna Smith.sfz” is too large",
    'invalid type: string "Anna \\"The Voice\\" Smith", expected u64',
  ])("removes the whole of a name with unusual characters: %s", (message) => {
    const clean = sanitizeMessage(message);
    expect(clean).not.toMatch(/Anna|Jane|Smith|Secret|Voice|Sessions|cover|Room/);
    expect(sanitizeMessage(clean)).toBe(clean);
  });

  it("keeps the words between two quoted names", () => {
    expect(sanitizeMessage("“Jane” is not in “Bob”.")).toBe("“<name>” is not in “<name>”.");
  });

  it("removes a bare file name that has angle brackets", () => {
    expect(sanitizeMessage("Anna <live>.gp5 is not a valid tab file.")).not.toMatch(/Anna|live/);
  });

  it("removes relative paths, addresses, ids and tokens", () => {
    expect(sanitizeMessage("no entry for Jane/Demos/take1")).toBe("no entry for <path>");
    expect(sanitizeMessage("see https://example.com/jane?token=abc now")).toBe("see <url> now");
    expect(sanitizeMessage("signed in as jane@example.com")).toBe("signed in as <email>");
    expect(sanitizeMessage("peer 192.168.1.20 left")).toBe("peer <ip> left");
    expect(sanitizeMessage("device {a1b2c3d4-0000-1111-2222-333344445555} gone")).toBe(
      "device {<id>} gone",
    );
    expect(sanitizeMessage("bad key abcdefghij0123456789abcdefgh")).toBe("bad key <token>");
  });

  it("changes nothing the second time (the scrubber cleans what was cleaned)", () => {
    for (const message of [
      "Could not read /Users/jane/Music/Song.gp5: No such file",
      "Could not load /Users/j/com.mbalyi.smartbeat/models/umx-hq/a.onnx: bad",
      "“Jane” is not a file.",
      "Could not import My Song.gp5",
      "see https://x.test/a, peer 10.0.0.1, Jane/Demos/take1",
    ]) {
      const once = sanitizeMessage(message);
      expect(sanitizeMessage(once)).toBe(once);
    }
  });

  it("is short, on one line, and empty for what is not text", () => {
    expect(sanitizeMessage("a\n b")).toBe("a b");
    expect(sanitizeMessage("x ".repeat(1000)).length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(sanitizeMessage(undefined)).toBe("");
    expect(sanitizeMessage({ message: "x" })).toBe("");
  });
});
