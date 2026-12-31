<p align="center">
  <img src="src/assets/smart-beat-wordmark.png" height="128" alt="Smart Beat">
</p>

# Smart Beat

**Practice, create and break the era.**

Smart Beat is a free tablature editor for musicians and learners on macOS, Windows and Linux. Record your ideas, get the band together with in-person and online jamming, and practice with optional, self-hosted AI tools too.

> **Status:** stable release (1.4.0). Smart Beat opens, plays and edits Guitar Pro files (GP3–GP8), MuseScore, MusicXML and MIDI, with a mixer, practice tools and a fretboard, and saves to its native format (Guitar Pro 7 `.gp`), to Guitar Pro 5, 4 and 3 and to MuseScore. It exports MusicXML (also compressed), MIDI, alphaTex, ASCII tab, WAV and, on macOS, M4A. [`docs/file-formats.md`](docs/file-formats.md) lists what each format cannot hold. New in 1.4: **MIDI lanes** with a MIDI editor and recording from a pad controller, keyboard or drum kit, **Edit together** for writing a tab with others, **audio lanes to sheet music**, a **sample browser**, recording straight onto a lane, favourites and bug reports from inside the app. New in 1.3: **audio tracks** next to your tab (recordings, backing tracks and stems on lanes you can move, trim, split, sync to the score and record into, playing in time with the SoundFonts), **Export stems** as WAV or FLAC files or onto audio tracks, **Practice together** with everyone editing the same tab and sharing the audio tracks, and a tidier edit palette. New in 1.2: **Practice together** for up to ten players in time, **Stem separation** (beta) on your own computer, and the cloud: a synced cloud folder, Google Drive, OneDrive and Dropbox in File › Open, and sharing tabs and stems with a link. Record to tab and Import from Audio are in beta; the next AI features (Speech to tab, Hum to accompaniment) are on the [project board](https://github.com/users/mbalyi/projects/3).

## Download

<p>
  <a href="https://github.com/mbalyi/smart-beat/releases/latest/download/SmartBeat_darwin_universal.dmg"><img alt="Download for macOS" src="https://img.shields.io/badge/Download-macOS%20(.dmg)-000000?style=for-the-badge&logo=apple&logoColor=white"></a>
  <a href="https://github.com/mbalyi/smart-beat/releases/latest/download/SmartBeat_windows_x64.msi"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows%20(.msi)-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a>
  <a href="https://github.com/mbalyi/smart-beat/releases/latest"><img alt="Download for Linux" src="https://img.shields.io/badge/Download-Linux%20(.AppImage%20%2F%20.deb%20%2F%20.rpm)-FCC624?style=for-the-badge&logo=linux&logoColor=black"></a>
  <a href="https://github.com/mbalyi/smart-beat/releases/latest"><img alt="Open the latest release" src="https://img.shields.io/badge/Latest%20release-all%20installers-555555?style=for-the-badge&logo=github&logoColor=white"></a>
</p>

The macOS and Windows buttons start the download of the newest release's installer (`.dmg`, `.msi`) right away. The Linux and **Latest release** buttons open the [newest release](https://github.com/mbalyi/smart-beat/releases/latest), where every installer (including the Windows `.exe` and the Linux `.AppImage`, `.deb` and `.rpm`) is attached. All versions are on the [releases page](https://github.com/mbalyi/smart-beat/releases).

⭐ **Enjoying Smart Beat?** Please [give the project a star on GitHub](https://github.com/mbalyi/smart-beat/stargazers). It helps other musicians find it, and we are always very grateful for every one.

<a href="https://github.com/mbalyi/smart-beat/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/mbalyi/smart-beat?style=social"></a>

## Features

<table>
  <tr>
    <td valign="top" width="33%">
      <img src="src/assets/features/open-play-and-practice.png" alt="Open, play and practice" width="100%">
      <p><b>🟢 Available</b></p>
      <p>View GP3–GP8 songs as tab and standard notation, play them with a cursor, a mixer and a fretboard, and practice with loops, the Speed Trainer, a metronome and count-in.</p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/write-tabs-and-scores.png" alt="Write tabs and scores" width="100%">
      <p><b>🟢 Available</b></p>
      <p>Write notes on tab or staff with full undo and redo, for guitars, basses, drums and any MIDI instrument, and save to Guitar Pro, MusicXML, MIDI and more.</p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/learning-mode.png" alt="Learning mode" width="100%">
      <p><b>🟢 Available</b></p>
      <p>Learn and improve with:</p>
      <ul><li>Speed Trainer</li><li>Loops</li><li>Metronome</li><li>Fretboard view</li><li>Follow mode</li></ul>
    </td>
  </tr>
  <tr>
    <td valign="top" width="33%">
      <img src="src/assets/features/audio-to-tab.png" alt="Audio to tab" width="100%">
      <p><b>🟣 AI · Beta</b></p>
      <p>Drop an audio file and let AI turn it into MIDI and tab, on your computer. It needs a one-time download of the optional MuScriptor model (non-commercial use only, see <a href="#optional-add-ons-you-download-yourself">below</a>).</p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/record-to-tab.png" alt="Record to tab" width="100%">
      <p><b>🟣 Beta</b></p>
      <p>Record yourself playing guitar, bass, piano or drums, or use a recording, and get tab or staves you can edit.</p>
      <p><sub>* Limitations: see <a href="#record-to-tab-beta">Record to tab (beta)</a> under More about the features, below.</sub></p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/cloud-sync.png" alt="Cloud sync" width="100%">
      <p><b>🟢 Available</b></p>
      <p>Link a synced folder or connect Google Drive, OneDrive or Dropbox, then open and save your tabs and scores there.</p>
    </td>
  </tr>
  <tr>
    <td valign="top" width="33%">
      <img src="src/assets/features/stem-separation.png" alt="Stem separation" width="100%">
      <p><b>🟣 Beta</b></p>
      <p>Split a song into drums, bass, vocals and more on your computer, then mute, solo, loop and slow each part. Save the stems to a file or your cloud folder and open them again later, export them as WAV or FLAC files (mixed or one per stem), or add them to a tab as audio tracks. Perfect for covers and practice.</p>
      <p><sub>* Limitations: see <a href="#stem-separation-beta">Stem separation (beta)</a> under More about the features, below.</sub></p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/practice-together.png" alt="Practice together" width="100%">
      <p><b>🟢 Available</b></p>
      <p>Play the same tab with someone else, in time. Up to ten players on the same network or over the internet start and stop together, and share the metronome, speed and loops. Each of you hears your own sound, and everyone can edit the tab at the same time, see where the others are and share the audio tracks. Bring more tabs into the same session without leaving it. Writing a song together? Edit together lets everyone edit and listen on their own, with a Play together for all of you.</p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/audio-tracks-editing.png" alt="Audio tracks &amp; editing" width="100%">
      <p><b>🟢 Available</b></p>
      <p>Put audio files, recordings and stems on lanes next to your tracks, in time with the notes: move, trim, split and fade clips, give each lane its own colour, pitch and effects, sync the audio to the score and record plain takes. Add MIDI lanes, edit them in a piano roll or drum grid and record them from a pad controller. Create the perfect backing track for practice or performance.</p>
    </td>
  </tr>
  <tr>
    <td valign="top" width="33%">
      <img src="src/assets/features/speech-to-tab.png" alt="Speech to tab" width="100%">
      <p><b>🟣 AI · Coming soon</b></p>
      <p>Tell the app what you want and let AI generate a few matching tab ideas.</p>
    </td>
    <td valign="top" width="33%">
      <img src="src/assets/features/hum-to-accompaniment.png" alt="Hum to accompaniment" width="100%">
      <p><b>🟣 AI · Coming soon</b></p>
      <p>Hum a melody and get chords plus drum, bass, piano and guitar parts, generated by AI on your own machine.</p>
    </td>
  </tr>
</table>

### More about the features

- **Open Guitar Pro files** (`.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp`) with File › Open (⌘O / Ctrl+O) or by dropping them on the window. Damaged or unsupported files get a clear message.
- **Read the music** as standard notation, tablature, or both, per track, optionally with rhythm under the tab. Choose the track, and a page or a continuous (horizontal) layout.
- **Play it**: play, pause, stop (Space plays and pauses), start from any bar by clicking it or typing its number. The cursor follows the music and the score scrolls with it. Tempo changes in the song are respected.
- **Mix it**: master volume, and volume, pan, mute and solo per track. The mix starts from the file's own settings and is saved per song (by its content, so renaming or moving the file keeps it). Volume, mute and solo apply instantly. Pan applies at the next pause, because changing it mid-song would cut off ringing notes.
- **Two built-in sound sets**: _High quality_ (FluidR3 Mono, 15 MB, the default) or _Standard_ (Sonivox, 1 MB, quicker to load), switchable in the inspector. Switching during playback keeps the current sounds playing while the new ones download, then continues from the same point after a short pause while they load.
- **Add more SoundFonts**: **SoundFonts** next to _Instrument sounds_ in the inspector opens a dialog where you can import any `.sf2` or `.sf3` file from your computer, or download one of the recommended banks with its description, size and licence: MuseScore General, GeneralUser GS, FluidR3 GM (stereo), Timbres of Heaven and Arachno. Downloads are checked by the app, stay on your computer, and appear in _Instrument sounds_ right away. You can remove any SoundFont you added to free the space. Timbres of Heaven and Arachno are free for personal use only. Very large banks (Timbres of Heaven is almost 400 MB) take a while to load and need plenty of memory.
- **Practice**: loop a range of bars (type them, or drag across bars in the score), play at 25–200 % speed, and let the **Speed Trainer** loop the bars from a slow speed up to a target, a step after each loop (or every few loops). Metronome and count-in, remembered between songs. All in the Playback menu too (Loop ⌘L, Metronome ⇧⌘M).
- **Fretboard, keyboard and drum pads** (View › Fretboard and Keyboard, ⇧⌘F): the notes being played on the track's instrument, following its tuning and capo. In edit mode, click a fret, key or pad to write that note.
- **Write music** (Edit › Edit Mode, ⌘E; File › New, ⌘N): a quiet outline on the note you edit, on tab and staff, and a palette of icon cells (a cell with several choices opens a small box). Type frets (two quick digits for 10–29) and pitches by letter (A–G), set note values, dots, rests, ties and tuplets (nested ones too), odd time signatures such as 7/8 and 11/16, write a second voice, select beats (Shift+arrows, drag, ⌘A) to copy, cut and paste them, with unlimited undo and redo (the Edit menu names what it will undo). Moving past the end of a bar or of the song adds beats and bars. The full key list is in Help › Keyboard Shortcuts.
- **Tracks and instruments** (the Tracks panel and the Track menu): add, remove, reorder and duplicate tracks. Guitars with 3–10 strings (7, 8 and 9-string presets for djent and deathcore), basses with 4–6, banjo, ukulele, drums and any General MIDI instrument, with tuning presets (drop D, C, B, A, A#, F# standard, drop E…), custom tunings (string by string) and a capo. A note appears when the lowest string is far below what the sound was recorded at. See [docs/extended-range-guitars.md](docs/extended-range-guitars.md). Drum tracks use the standard Guitar Pro drum-kit notation, shown in the track settings.
- **Stays up to date** (desktop app): a quiet check for a new version at most once a day, and Help › Check for Updates on request. A new version shows its release notes and downloads only after you click **Download & Install**. During the beta, new beta versions are not offered automatically: download them from the releases page.

#### Audio tracks (lanes)

- **Lanes next to your tracks:** add recordings, backing tracks and stems (mp3, m4a, wav, flac, ogg, aiff) from the Tracks panel, or drop files on the window. Each lane has its own colour (the stem colours by default), volume, pan, effects and EQ, and plays in time with the notes with the SoundFonts, without switching sound engines. The native engine is only for effects, amps, drum kits and the monitor track.
- **Clips:** move, trim, split, glue, duplicate and fade clips, give each its own pitch, and open the lane editor (sync points) or the studio (every lane at once).
- **Sync to the score:** sync points make a recording follow the bars of your tab.
- **Record audio:** record plain takes on a lane (from the playhead, punched into bars or looped), without writing tab. Every lane also has a record icon: arm it to hear your input through that lane's effects, and press it again to record a take onto it.
- **Sample browser:** the Samples tab in the Inspector keeps your sample folders next to the lanes (linked, copied in or unpacked from .zip or .7z), with search and preview; put a file on a lane with Enter, a double-click or a drag.
- **Export stems and use them as lanes:** the stem page saves stems as WAV or FLAC (mixed or one file per stem), or adds them to a tab as lanes, up to 16 per tab. The audio is saved inside the tab's file; a song with an old backing file opens with it on a lane.
- **Convert audio to sheet music (desktop app):** split a lane so a small chunk is left, right-click that clip and choose **Convert audio to sheet…**. The notes are transcribed on your computer and written into the same tab, at the bar where the clip starts. You choose the instrument (guitar, bass, piano or drums), the track and the start bar, see the new notes as tab or notation first, and Undo takes them back in one step. The same is in the lane menu (whole lane), the time selection's menu, the lane editor's Tasks menu and the studio, and as the **Audio lane** source in Record to tab.
- **Best on one instrument:** the transcription is built for one instrument at a time, so a clip of a whole band or a full mix gives a rough result at best and needs the same hand-correction as Record to tab. Use a stem, or a lane with one instrument, for the best notes. The numbers under Record to tab (beta) apply here too.
- **Practice together** shares the lanes and their audio files with the other players; each keeps their own mix.

#### MIDI lanes

- **Lanes for MIDI:** play them with a General MIDI sound, the drum kit, an imported kit, a pad bank of your own samples or a VST3/CLAP instrument. Clips move, split, trim, copy and glue like audio clips and are part of the WAV export. A song saved with MIDI lanes cannot be opened by versions before 1.4.
- **MIDI editor:** a piano roll, a drum grid and an event list with controller lanes, snap, quantize (and unquantize), humanize, transpose, step input and MIDI file import and export.
- **Record and play** (desktop app): pad controllers, keyboards and electronic drum kits are found on their own, and the on-screen drum pads and the computer keyboard work too. The pad board mirrors your controller and lets you choose what each pad plays.

#### Record to tab (beta)

Record to tab is a beta feature. It runs on your computer (no cloud AI), and it gives you a starting point to edit, not a finished transcription.

- **Instruments:** guitar, bass, piano and drums, one instrument at a time. A recording of a whole band or a full mix is not supported.
- **From an audio lane:** the **Audio lane** source (1.4.0) turns a lane, a clip or a time range of a lane into notes with the same engines and the same limits; see Audio tracks (lanes) above.
- **Guitar:** roughly 7 of 10 notes are found (note F1 about 72%), and the right string is picked for about 64% of them.
- **Piano:** the built-in model finds roughly 9 of 10 notes (note F1 about 86%). The High accuracy model, a one-time 55 MB download, finds nearly every note (note F1 about 99%) and processes a take in about half its own length.
- **Drums:** kick, snare and hi-hat (closed and open) are found well, about 9 of 10 hits on rendered kits. Toms and crash cymbals are experimental and often wrong.
- **Measured on rendered audio:** these numbers come from rendered piano music and rendered drum kits. A real room and microphone will score lower.
- **Review the result:** you will probably need to correct it by hand.

## Made possible by open source

A heartfelt thank you to the maintainers whose work makes Smart Beat possible. Meet a few of the projects behind the music (hover over a name to see what it does for Smart Beat).

<p align="center">
  <a href="https://alphatab.net/" title="Reads Guitar Pro files, draws the standard notation and the tablature, and drives the score, the cursor and parts of playback."><img src="docs/brand/alphatab-logo-horizontal.svg" height="48" alt="alphaTab"></a>
</p>

<p align="center">
  <a href="https://github.com/sinshu/rustysynth" title="Turns notes and SoundFonts into sound: the software synthesizer of the audio engine."><img alt="RustySynth" src="https://img.shields.io/badge/-RustySynth-2b2b2b?style=for-the-badge"></a>
  <a href="https://github.com/RustAudio/cpal" title="Sends the sound to your speakers or headphones on macOS, Windows and Linux."><img src="docs/brand/rustaudio-logo.png" height="30" alt="RustAudio logo"> <img alt="cpal by RustAudio" src="https://img.shields.io/badge/-cpal%20by%20RustAudio-2b2b2b?style=for-the-badge"></a>
  <a href="https://github.com/pdeljanov/Symphonia" title="Decodes audio files (MP3, WAV, FLAC, Ogg, AIFF) for the audio track."><img alt="Symphonia" src="https://img.shields.io/badge/-Symphonia-2b2b2b?style=for-the-badge"></a>
  <a href="https://crates.io/crates/nam-rs" title="Plays Neural Amp Modeler captures, which model real guitar amplifiers."><img alt="nam-rs" src="https://img.shields.io/badge/-nam--rs-2b2b2b?style=for-the-badge"></a>
  <a href="https://github.com/spotify/basic-pitch" title="Listens to a recording of a guitar, bass or piano and finds the notes, for Record to tab."><img alt="Basic Pitch" src="https://img.shields.io/badge/-Basic%20Pitch-2b2b2b?style=for-the-badge"></a>
  <a href="https://github.com/Yujia-Yan/Transkun" title="The high-accuracy piano model of Record to tab, which turns piano audio into notes."><img alt="Transkun" src="https://img.shields.io/badge/-Transkun-2b2b2b?style=for-the-badge"></a>
</p>

#### Stem separation (beta)

Stem separation is a beta feature. It runs on your computer (nothing is uploaded), and it gives you a practice aid, not a studio-clean split.

- **Start it** from the start screen (**Stem separation**) or the **+** in the tab bar of a stem page: choose a song (MP3, WAV, FLAC, OGG, AIFF and more), the engine and the parts, and watch the progress. Several separations stay open as tabs next to your songs.
- **The page** has the same header as an open song: New, Open and Save, the play control and the song's name, length, engine and tempo. Below it: the position, loop, speed (50–100 %, pitch kept), metronome and count-in, then one row per part with mute, solo, volume and a waveform you can drag a loop on.
- **Tempo and metronome:** the page measures the beats per minute (and, for large lasting changes, the tempo of each section), and the metronome clicks along. The tempo can be off by a half, a double or a 4:3 ratio: the tempo menu offers those, halving, doubling, tapping and typing it.
- **Engines:** the built-in **Fast** engine (signal processing, about 2 seconds for a song, drums, bass, vocals and panned parts) needs no download. The neural engines are optional downloads, each with its terms shown first: **UMX-HQ** (4 × 35.6 MB), **SCNet Small** (52 MB), **SCNet XL** (216 MB, the best vocals, slow), **HTDemucs** (176 MB, the general recommendation) and **HTDemucs 6-part** (116 MB, adds guitar and piano). **AI › Stem Separation Models** installs and deletes them.
- **Guitar and piano** come from the experimental HTDemucs 6-part engine: guitar is the weaker of the main parts and piano the weakest. Distorted guitar can leak into the rest.
- **Measured on a synthetic band** (exact truth): muting a part lowers it by about 4–8 dB with the Fast engine and 8–17 dB with UMX-HQ, which is clearly quieter with audible leftovers, not gone. In signal-to-distortion terms the neural engines score about 4–11 dB (UMX-HQ), 12–21 dB (SCNet Small), 12–25 dB (SCNet XL) and 14–18 dB (HTDemucs). Real music scores lower, and the project has not listened to the stems. Details: [stem separation spike](docs/stem-separation-spike.md).
- **Save and open:** **Save stems** writes a `.sbstems` file (with or without the original song, with a size estimate) to your computer, your cloud folder or a connected Google Drive, OneDrive or Dropbox account; **Open stems** brings it back without separating again. See [file formats](docs/file-formats.md#saved-stems-sbstems).

Special thanks to **[alphaTab](https://alphatab.net/)** ([source](https://github.com/CoderLine/alphaTab), MPL-2.0), the heart of Smart Beat: this project would not exist without it. If you like what Smart Beat does with scores, please give alphaTab a star, try it in your own project, and thank its maintainer, [Danielku15](https://github.com/Danielku15), and the contributors. alphaTab's logo and the RustAudio logo are shown with the maintainers' permission. Smart Beat is independent and is not affiliated with or endorsed by alphaTab or any of these projects. Record to tab listens with **[Basic Pitch](https://github.com/spotify/basic-pitch)** (Spotify, Apache-2.0) and, for the high-accuracy piano mode, **[Transkun](https://github.com/Yujia-Yan/Transkun)** by Yujia Yan (MIT): thank you both for sharing your work openly. All notices are in Help › Open-Source Licenses.

## Optional add-ons you download yourself

**[MuScriptor](https://huggingface.co/MuScriptor)** by **[Kyutai](https://kyutai.org/)** and **[Mirelo](https://mirelo.ai/)** powers the AI mode of Record to tab and Import from Audio. It is **not part of Smart Beat**: you download it once from inside the app (the weights come straight from the [GGUF mirror](https://huggingface.co/DamRsn/muscriptor-gguf) on Hugging Face, converted to float16 without retraining by DamRsn, and run with [muscriptor.cpp](https://github.com/DamRsn/muscriptor.cpp), MIT), accept its terms on the [official model card](https://huggingface.co/MuScriptor/muscriptor-medium) and confirm that you only use music you have the rights to. The weights are licensed [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/): **non-commercial use only**. Transcription runs on your computer; your recordings never leave it. More: [online demo](https://muscriptor.kyutai.org/) (runs on Kyutai's servers, not on your computer), [paper](https://arxiv.org/abs/2607.08168), [announcement](https://kyutai.org/blog/2026-07-10-muscriptor/), [reference code](https://github.com/muscriptor/muscriptor). Smart Beat is independent and is not affiliated with or endorsed by Kyutai or Mirelo (no logos of either are used).

The **stem separation models** are not part of Smart Beat either. **[Open-Unmix](https://github.com/sigsep/open-unmix-pytorch)** UMX-HQ is fetched straight from [Zenodo](https://zenodo.org/records/3370489); **SCNet** ([starrytong/SCNet](https://github.com/starrytong/SCNet), MIT code) and **HTDemucs** and its 6-part variant ([Demucs](https://github.com/facebookresearch/demucs) by Meta, MIT code) are Smart Beat's conversions of the published checkpoints, hosted as assets of the [`stem-models-v1`](https://github.com/mbalyi/smart-beat/releases/tag/stem-models-v1) pre-release of this repository. You download each one from inside the app, accept its terms and confirm that you only use music you have the rights to. **The authors of the SCNet XL and Demucs weights state no licence, and the models were trained on MUSDB18-HQ, whose terms say educational use only**, so use them for the free app only; the open questions and the removal commitment are in [`docs/licensing.md`](docs/licensing.md). Separation runs on your computer; your songs never leave it. Smart Beat is independent and is not affiliated with or endorsed by the authors of these models.

## Sponsors

**We are looking for sponsors.** Smart Beat is free, and we want to keep it that way, including the features that cost money to run. Sponsorship would pay for the server and AI work behind them, for example:

- **signing the Windows installer**, so Windows stops warning people before they install;
- **hosting an AI model** and making it available in the app, so the AI features work without a powerful computer of your own;
- **training our own model** for turning audio, recordings and humming into tab.

If you or your company would like to support Smart Beat, write to **[smart-beat@outlook.com](mailto:smart-beat@outlook.com)**. Sponsors will be thanked here.

Not a sponsor? A [star on GitHub](https://github.com/mbalyi/smart-beat/stargazers) helps too, and we are very grateful for it.

## Installing

Download the installer for your system from the newest release on the [releases page](https://github.com/mbalyi/smart-beat/releases).

- **macOS:** the DMG is **signed with a Developer ID and notarized by Apple**, so it opens without a warning. Open the DMG and drag Smart Beat to Applications.
- **Windows and Linux: the installers are not signed.** You can still install them, but Windows will warn you first. Signing a Windows installer needs a code-signing certificate or a signing service from Microsoft, which is a paid subscription (about 10 USD a month, plus an identity check), and Smart Beat is a free project without a foundation or funding behind it yet. The plan to sign them later is in [`docs/code-signing.md`](docs/code-signing.md).

**Windows (`.exe` or `.msi`) without a signature:** Windows SmartScreen shows "Windows protected your PC". Click **More info**, then **Run anyway**, and the installer starts as usual.

**Linux without a signature:** Linux shows no warning.

- AppImage: make it executable and run it: `chmod +x ./*.AppImage && ./*.AppImage` (in the folder where you saved it)
- Debian and Ubuntu (`.deb`): `sudo apt install ./<downloaded file>.deb`
- Fedora and similar (`.rpm`): `sudo dnf install ./<downloaded file>.rpm`

Only install files you downloaded from the releases page of this repository. Once installed, the app updates itself (Help › Check for Updates).

## Tech stack

| Layer                     | Technology                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop shell ("backend") | [Tauri 2](https://v2.tauri.app) in Rust ([`src-tauri/`](src-tauri)): native window, menu bar, IPC commands                                        |
| UI                        | React 19 + TypeScript, [Vite](https://vite.dev), [Tailwind CSS 4](https://tailwindcss.com), [shadcn/ui](https://ui.shadcn.com) (Radix primitives) |
| Score and playback        | [alphaTab](https://alphatab.net) (MPL-2.0): Guitar Pro import, notation rendering, SoundFont synthesizer (alphaSynth) in a worker                 |
| Tests                     | Vitest + Testing Library + axe-core (UI), Playwright + axe (browser integration), `cargo test` with `tauri::test` (Rust)                          |
| Quality                   | ESLint (typescript-eslint, React Hooks, jsx-a11y), Prettier, rustfmt, clippy, cargo-deny                                                          |

## Prerequisites

Install these once per machine.

|                 | macOS                                                                                       | Windows                                                                                                                                                               | Linux (Debian/Ubuntu)                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node.js 24      | `nvm install` (uses [`.nvmrc`](.nvmrc))                                                     | [nodejs.org](https://nodejs.org) or `nvm-windows`                                                                                                                     | `nvm install`                                                                                                                                          |
| pnpm            | `corepack enable`                                                                           | `corepack enable`                                                                                                                                                     | `corepack enable`                                                                                                                                      |
| Rust (stable)   | [rustup](https://rustup.rs)                                                                 | [rustup](https://rustup.rs) (MSVC toolchain)                                                                                                                          | [rustup](https://rustup.rs)                                                                                                                            |
| System          | Xcode or Xcode Command Line Tools (`xcode-select --install`)                                | [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) ("Desktop development with C++") and WebView2 (preinstalled on Windows 10/11) | `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libasound2-dev` |
| CMake 3.24+     | `brew install cmake` (the AI model engine, `src-tauri/native`)                              | [cmake.org](https://cmake.org/download/) (the Visual Studio generator works)                                                                                          | `sudo apt install cmake` (or pip install cmake if apt is older than 3.24)                                                                              |
| License tooling | `cargo install cargo-about --locked --features cli` and `cargo install cargo-deny --locked` | same                                                                                                                                                                  | same                                                                                                                                                   |

Optional: to build the universal (Apple Silicon + Intel) macOS app, run `rustup target add x86_64-apple-darwin aarch64-apple-darwin`.

Check your setup with `pnpm tauri info`.

## Getting started

```bash
corepack enable
pnpm install
pnpm tauri dev      # desktop app with hot reload
```

`pnpm dev` runs only the UI in a browser at http://localhost:1420. Native features (menu, About details) show a friendly "desktop app only" message there. Files open through the browser's file picker or drag and drop, and the mix is not saved.

`pnpm tauri dev` and `pnpm tauri build` first download the optional FluidR3 SoundFont (15 MB, checksum-verified, cached in `node_modules/.cache`). The Sonivox SoundFont and the music font are copied from alphaTab by its Vite plugin. Both end up in `public/` and are not committed.

## Scripts

| Command                                                                                     | What it does                                                                                                                                                       |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm tauri dev`                                                                            | Run the desktop app in development mode                                                                                                                            |
| `pnpm tauri build`                                                                          | Build installers for the current OS (see [Packaging](#packaging))                                                                                                  |
| `pnpm lint` / `pnpm format` / `pnpm format:check`                                           | ESLint / Prettier                                                                                                                                                  |
| `pnpm typecheck`                                                                            | TypeScript project check                                                                                                                                           |
| `pnpm test` / `pnpm test:watch` / `pnpm test:coverage`                                      | Vitest unit and integration tests (UI)                                                                                                                             |
| `pnpm test:e2e`                                                                             | Playwright browser integration tests (Chromium and WebKit, a11y and responsive checks). Run `pnpm exec playwright install chromium webkit` once first              |
| `pnpm test:e2e:server` then `pnpm test:e2e:queue`                                           | Every e2e group and browser as a CI-style job, three at a time (logs in `playwright-queue/`); the first command is the shared dev server, run in its own terminal  |
| `pnpm test:e2e:smoke` / `pnpm test:e2e:additional`                                          | `pnpm test:e2e` for the core flows only (all seven smoke themes), and for all the feature groups together (CI runs each group as its own job, see `e2e/groups.ts`) |
| `pnpm test:e2e:smoke-ui` (also `-files`, `-score`, `-drums`, `-sound`, `-practice`, `-app`) | One smoke theme of the core flows, as CI runs it                                                                                                                   |
| `pnpm rust:test` / `pnpm rust:lint` / `pnpm rust:fmt`                                       | Rust tests, clippy (`-D warnings`), rustfmt check                                                                                                                  |
| `pnpm licenses:check`                                                                       | Enforce the license policy for npm packages and Rust crates                                                                                                        |
| `pnpm licenses:generate`                                                                    | Regenerate `public/third-party-licenses.txt` (runs automatically before `tauri build`)                                                                             |
| `pnpm soundfonts:fetch`                                                                     | Download the FluidR3 SoundFont into `public/soundfont/` (runs automatically before `tauri dev` and `tauri build`)                                                  |
| `pnpm docs:check`                                                                           | Fail on a stale contact address or repository URL, or a broken relative link in the Markdown docs                                                                  |
| `pnpm version:check`                                                                        | Check that `package.json`, `Cargo.toml` and `Cargo.lock` carry the same version                                                                                    |
| `pnpm release:patch` / `release:minor` / `release:major`                                    | Bump the version everywhere and start the changelog section (see [`docs/release.md`](docs/release.md#versions))                                                    |
| `pnpm check`                                                                                | Everything CI runs, except Playwright and the license gate                                                                                                         |

## Testing

| Layer               | Where                                                                                                                               | Tool                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI unit             | `src/**/*.test.ts(x)` next to the code                                                                                              | Vitest, Testing Library, axe-core                                                                                                                                                                                                 |
| UI integration      | [`src/App.test.tsx`](src/App.test.tsx), [`score-workspace-editing.test.tsx`](src/components/score/score-workspace-editing.test.tsx) | Vitest with `@tauri-apps/api/mocks`: the whole UI plus a mocked Rust IPC (commands, menu events and menu state), editing a real score                                                                                             |
| Browser integration | [`e2e/`](e2e)                                                                                                                       | Playwright in Chromium (≈ WebView2 on Windows) and WebKit (≈ WKWebView on macOS, WebKitGTK on Linux): WCAG 2.2 AA scans in light and dark mode, keyboard navigation, focus management, reduced motion, layouts at 375/768/1280 px |
| Rust unit           | `#[cfg(test)]` modules in [`src-tauri/src`](src-tauri/src)                                                                          | `cargo test`                                                                                                                                                                                                                      |
| Rust integration    | [`src-tauri/tests/ipc.rs`](src-tauri/tests/ipc.rs)                                                                                  | `tauri::test` mock runtime: real command wiring over IPC and menu routing                                                                                                                                                         |

The frontend fixtures in [`src/test/tauri.ts`](src/test/tauri.ts) mirror the JSON returned by the Rust commands. The Rust integration tests assert the same shape.

alphaTab needs a real browser to render and play, so Vitest tests use a fake player ([`src/test/fake-score-player.ts`](src/test/fake-score-player.ts)) while parsing and editing run for real on alphaTab's model. The Playwright tests in [`e2e/`](e2e) (`score`, `practice`, `editing`, `instrument-view` and `tracks` specs) drive the real renderer and synthesizer. Their songs in [`e2e/fixtures/`](e2e/fixtures) are original and generated by [`scripts/make-fixtures.mjs`](scripts/make-fixtures.mjs). Don't commit commercial transcriptions.

## Packaging

```bash
pnpm tauri build                                   # installers for the current OS
pnpm tauri build --target universal-apple-darwin   # macOS: one app for Apple Silicon + Intel
```

Output lands in `src-tauri/target/<target>/release/bundle/`:

| OS      | Artifacts                                                     |
| ------- | ------------------------------------------------------------- |
| macOS   | `macos/Smart Beat.app`, `dmg/Smart Beat_<version>_<arch>.dmg` |
| Windows | `msi/*.msi`, `nsis/*-setup.exe`                               |
| Linux   | `appimage/*.AppImage`, `deb/*.deb`, `rpm/*.rpm`               |

The release workflow renames the installers it publishes: a stable name for the website's links (`SmartBeat_macos_universal.dmg`) and a versioned copy (`SmartBeat-0.2.0-macOS-universal.dmg`), see [`docs/release.md`](docs/release.md#versions). Local macOS builds are ad-hoc signed. See [`docs/code-signing.md`](docs/code-signing.md) for signing and notarization.

## Project layout

```
src/                 React UI
  components/        App components (+ ui/ generated by shadcn)
    score/           Song screen: toolbars, score view, instrument panel, transport and
                     practice tools, mixer, tracks panel and dialogs
  hooks/ providers/  Theme, menu (actions and state), editor keys, file-open/drop hooks
  lib/tauri.ts       Typed bridge to the Rust commands and events
  lib/score/         alphaTab adapter (player.ts), parsing, mixer and practice models,
                     editor (editor.ts, history.ts, snapshot.ts, model.ts), tracks,
                     instrument view data, music vocabulary (music.ts), SoundFonts
  test/              Test setup, IPC mocks, fake player, axe helper
src-tauri/           Rust core
  src/menu.rs        Native menu bar and shortcut formatting
  src/menu_state.rs  Menu labels, check marks and enabled items, sent by the UI
  src/commands.rs    IPC commands (thin wrappers)
  src/score_file.rs  Reading Guitar Pro files (signature and size checks)
  src/mixer.rs       Per-song mixer settings in the app data folder
  src/zoom.rs        View → Zoom levels
  tests/ipc.rs       Integration tests on the Tauri mock runtime
e2e/                 Playwright tests (+ fixtures/ test songs)
scripts/             License check, notice generation, SoundFont download, test songs
docs/                Licensing, code signing, releases and updates, ADRs
.github/workflows/   CI (every PR) and Release (installers)
```

### How the UI talks to Rust

- **Commands** (`invoke`), defined in `src-tauri/src/commands.rs` and wrapped with types in `src/lib/tauri.ts`:
  - `app_info` and `menu_shortcuts` (About and Keyboard Shortcuts dialogs);
  - `read_score_file(path)` returns a Guitar Pro file as raw bytes. It only reads files with a Guitar Pro extension and signature, up to 100 MB, and fails with `{ kind, message }`;
  - `load_mixer_settings(fileKey)` / `save_mixer_settings(fileKey, settings)` store a song's mix as `<app data>/mixer/<sha256>.json`;
  - `update_menu_state(state)` keeps the menu bar in step with the UI: "Undo Add note", check marks for Edit Mode, Fretboard, Loop, Metronome and Count-In, and song-only items disabled while no song is open.
- **Plugins:** the dialog plugin shows the native Open dialog (`dialog:allow-open`).
- **Events:** clicking a native menu item goes to `menu::handle_event`. Window actions (zoom, full screen, close, quit) are handled in Rust. Everything else is emitted as a `menu-action` event, which the UI handles in `useMenuActions` (the app handles New, Open and dialogs; the song workspace handles Undo/Redo, edit mode, tracks and practice). Undo and Redo are custom items so they undo score edits; in a text field they fall back to the field's own undo. Cut, Copy, Paste and Select All stay the platform's own items, and the score editor handles those keys itself. Files dropped on the window arrive as Tauri drag-and-drop events with their paths (`useFileDrop`).

## CI/CD

- **[CI](.github/workflows/ci.yml)** runs on every PR and every push to `main`:
  - lint, format, types and Vitest with coverage;
  - Playwright, in fifteen groups so none is too slow (seven **E2E smoke** groups for the core flows by theme: UI, files, score, drums, sound, practice and app; and one group each for Record to tab and Import from Audio, stem separation, Practice together, audio lanes, edit tests, guided tours, the AI installer and model dialogs, and cloud share), each with one job per browser (Chromium and WebKit); the groups are in `e2e/groups.ts`;
  - Rust fmt, clippy and tests, plus an app compile on **macOS, Windows and Linux**;
  - the license policy (npm and cargo-deny, including advisories);
  - a secret scan of the files and the full git history ([gitleaks](https://github.com/gitleaks/gitleaks), settings in [`.gitleaks.toml`](.gitleaks.toml)).
- **[Analytics Worker](.github/workflows/analytics-deploy.yml)** tests the usage-counter backend in [`analytics/`](analytics) and deploys it to Cloudflare from `main` ([`docs/analytics.md`](docs/analytics.md)).
- **[Release](.github/workflows/release.yml)** builds `.dmg` (universal), `.msi` and `.exe`, and `.AppImage`, `.deb` and `.rpm` installers. Push a tag matching `package.json` (e.g. `git tag v1.0.0 && git push origin v1.0.0`) to create a draft GitHub Release, or run it manually to get the installers as workflow artifacts. PRs that change packaging configuration (`tauri.conf.json`, icons, EULA, the workflow itself) also build the installers as artifacts. A release also contains signed updater bundles and `latest.json`, which the app's **Help › Check for Updates** and its daily automatic check read: see [`docs/release.md`](docs/release.md) for how to cut a release, the signing key and the stable download links.

## Reporting a bug

**Help › Report a Bug** turns what you write into a public GitHub issue for the developers. You see everything that will be sent first and can remove any detail; no song, file name or folder is attached. If the app cannot send it itself, you can open it as a prefilled issue in your browser, which needs a GitHub account. Details: [`docs/feedback.md`](docs/feedback.md).

## Privacy and usage statistics

Smart Beat counts anonymously how often features are used (Loop, Metronome, Export and so on), per day, together with the app version, your operating system and the installer type. There is **no identifier** of any kind, so the counts cannot be tied to you or your computer, and nothing about your songs, file names or sounds is sent. Counts are kept on your computer while you are offline and sent in one batch later. Turn it off in **Help › Settings**; that also deletes counts that have not been sent. Development and pull-request builds never send anything. Details, the exact list of counted features and the backend: [`docs/analytics.md`](docs/analytics.md).

### Crash reports

Smart Beat can send a crash report when it fails with an unexpected error. It is **on by default** in the released app (a build without the report addresses never sends anything): you can turn it off at any time in **Help › Settings › Send crash reports**, which stops sending at once, and your choice is kept after updates. A report holds only the kind of error, the program's own stack trace (function names and its own file and line numbers), the app version and your operating system family; for an action that failed it also holds the action's name and the error text, cleaned on your computer of names, file names, folders and addresses. It never holds your songs, file names, folder names, user name, IP address or any token. **Session Replay, video or screen capture, screenshots, performance tracing and logs are never enabled**, and the setting is separate from the usage counters above. Details, an example report and how to check it yourself: [`docs/crash-reports.md`](docs/crash-reports.md).

## Licensing

Smart Beat is **source-available, not open source**. The code is under the [PolyForm Noncommercial License 1.0.0](LICENSE): you may use it for personal use, learning and research. Commercial use is not offered: selling it, wrapping it in another product, offering it as a service, or using it inside a company or for a business is not allowed, see [`NONCOMMERCIAL-USE.md`](NONCOMMERCIAL-USE.md). The released installers are free to download and are for the same purposes under the [`EULA.md`](EULA.md); what you create with Smart Beat is yours. Questions about licensing: [smart-beat@outlook.com](mailto:smart-beat@outlook.com).

For code we only use dependencies with permissive licences (or MPL-2.0), and CI enforces this. AI model weights must allow noncommercial use and are accepted one by one, see [ADR 0004](docs/adr/0004-noncommercial-only.md).

- [`docs/licensing.md`](docs/licensing.md): how the source licence, the EULA, third-party licences and model licences fit together, the component review, and the list of projects we must not copy code from.
- [ADR 0002](docs/adr/0002-source-available-noncommercial-license.md): why we chose this license (it replaces [ADR 0001](docs/adr/0001-project-license.md)); [ADR 0004](docs/adr/0004-noncommercial-only.md): why commercial use is not offered.

## Contributing

Pull requests, bug reports and ideas are welcome: see [`CONTRIBUTING.md`](CONTRIBUTING.md) for what contributing does and does not give you.

## Contributors

Smart Beat is a personal project, not a company: it is created and maintained by **[@mbalyi](https://github.com/mbalyi)**, and everything is published under that GitHub account. Thank you to everyone who has helped build it.

<table>
  <tr>
    <td align="center" width="120">
      <a href="https://github.com/danielagg"><img src="https://github.com/danielagg.png?size=100" width="80" height="80" alt=""><br><b>Daniel Agg</b></a><br>
      <sub>@danielagg</sub>
    </td>
  </tr>
</table>
