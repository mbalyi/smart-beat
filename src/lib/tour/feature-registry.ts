/**
 * The one list of features that the guided tours, the one-time hints and the "What's new"
 * dialog are built from (#84). A feature says in which release it arrived (`since`) and, when it
 * has one, the tour that shows it. Add an entry whenever a feature is added or changed in a way
 * the user should be shown: the `implement-issues` skill asks for it.
 */
export type TourId =
  | "main"
  | "editing"
  | "speed-trainer"
  | "effects"
  | "record-to-tab"
  | "audio-lanes"
  | "sample-browser"
  | "midi";

export interface FeatureEntry {
  id: string;
  title: string;
  /** One sentence for the "What's new" list. */
  summary: string;
  /** The release that brings it, as `major.minor.patch`. */
  since: string;
  /** The tour that shows it ("Show me" in What's new). */
  tour?: TourId;
}

export const FEATURE_REGISTRY: readonly FeatureEntry[] = [
  {
    id: "report-bug",
    title: "Report a bug from the app",
    summary:
      "Choose Help › Report a Bug to tell us what went wrong or what you would like. You see everything that will be sent, you can remove any detail, and your report becomes a public issue on GitHub. If the app cannot send it itself, you can open it in your browser, which needs a GitHub account.",
    since: "1.4.0",
  },
  {
    id: "midi-lanes",
    title: "MIDI lanes, the MIDI editor and your pad controller",
    summary:
      "Add a MIDI lane and draw notes in a piano roll, drum grid or event list, or record them from a pad controller, keyboard, electronic drum kit, the on-screen drums or the computer keyboard while the song plays. Map your pads to drums or to your own samples, learn knobs and buttons for play, record and volume, quantize without losing your timing, and play it all with a General MIDI sound, the drum kit, a pad bank or a VST3 or CLAP instrument.",
    since: "1.4.0",
    tour: "midi",
  },
  {
    id: "follow-player",
    title: "Follow a player",
    summary:
      "While you edit a tab together in Practice together, the toolbar shows a badge for each other player, with their initials in their colour. Click one to follow that player: the view shows their track and keeps their cursor in sight as they move. Click it again, press Escape, scroll or make an edit of your own to stop.",
    since: "1.4.0",
  },
  {
    id: "edit-together",
    title: "Edit together",
    summary:
      "Write a tab with others in one session: everyone can edit at the same time (the host can still set someone to View), the toolbar's Play plays only on your own computer, and Play together starts all of you at once, with the host's speed, loop and metronome. Start it from Edit together on the start screen, in the toolbar or in Playback › Edit Together, and join it with a code like Practice together.",
    since: "1.4.0",
  },
  {
    id: "practice-together-sync",
    title: "Practice together stays together",
    summary:
      "Once a song plays in Practice together, the two computers no longer re-sync their clocks, so the music and every metronome sound stay together for the whole song. Stop or Pause on either computer stops both at once, even during a short connection drop, and the next Play syncs again. The room works over a cable or any local network, with a code for each network, and a Windows or Linux laptop can host a Wi-Fi network for the other computer to join.",
    since: "1.4.0",
  },
  {
    id: "practice-together-edit-access",
    title: "Choose who edits in Practice together",
    summary:
      "Players join a Practice together session view-only. As the host, set View or Edit for each player, or turn on Allow everyone to edit. A player who wants to edit picks Request edit access, and you answer with Allow or Deny, even with the dialog closed.",
    since: "1.4.0",
  },
  {
    id: "crash-reports-default",
    title: "Crash reports are on by default",
    summary:
      "When Smart Beat fails, it now sends one small report so the problem can be fixed: the kind of error, the program's own stack trace, the app version, your operating system and, for a failed action, its name and error text with names and folders removed. Never your songs, file names or anything that identifies you, and never a screen recording. Turn it off any time in Help › Settings › Send crash reports; a choice you already made is kept.",
    since: "1.4.0",
  },
  {
    id: "lane-record",
    title: "Record on an audio lane",
    summary:
      "Every audio lane has a record icon. Press it to arm the lane: you hear your input through that lane's own effects (amp, pedals, plugins) while the song plays, press it again to record a take straight onto the lane, and press it once more to keep it. Escape throws a take away, and one undo removes it.",
    since: "1.4.0",
    tour: "audio-lanes",
  },
  {
    id: "lane-band-parity",
    title: "Audio lanes under the tabs work like the lane editor",
    summary:
      "The audio lanes under the tabs now have the lane editor's header (name, mute, solo, add audio, effects), its marker ruler for markers and regions, a resize handle for each lane, and the empty-lane hint, so you can do the same things there as in the editor.",
    since: "1.4.0",
  },
  {
    id: "sample-browser",
    title: "Sample browser for audio lanes",
    summary:
      "The new Samples tab in the Inspector keeps your sample folders next to the lanes. Link a folder where it is, copy a whole folder into Smart Beat, or unpack a .zip or .7z sample pack, then search the list, hear any file with a click or the arrow keys (the song keeps its place) and put it on a lane with Enter, a double-click or a drag, snapped to the grid.",
    since: "1.4.0",
    tour: "sample-browser",
  },
  {
    id: "audio-lane-transcription",
    title: "Convert audio to sheet music",
    summary:
      "Split an audio lane so a small chunk is left, right-click that clip and choose Convert audio to sheet…: the notes are transcribed and written into the same tab, at the bar where the clip starts. Pick the instrument, the track and the start bar, see the new notes as tab or notation before you add them, and undo it in one step. It also works on a whole lane, a time selection and the Studio, and is the new Audio lane source in Record to tab. A single instrument gives the best result.",
    since: "1.4.0",
    tour: "audio-lanes",
  },
  {
    id: "favourites-recent",
    title: "Favourites and Recent in the order you used",
    summary:
      "Star a tab or a separated song on the start page, in the tab's toolbar, on the stem page or with File › Add to Favourites, and it stays in the new Favourites section above Recent songs for good. Recent songs now lists tabs and separated songs together, the one you last opened, saved or switched to first, and a new tab joins it on its first save.",
    since: "1.4.0",
  },
  {
    id: "blank-continuous-view",
    title: "Hide every track in the continuous view",
    summary:
      "The eye of the last track in the continuous view now works too: the view is left blank (or shows only your audio lanes) and editing stops until you turn a track on again. Tracks you turn on stack in the order you turn them on, playback goes on as usual, the Page layout still shows the selected track, and the blank view is kept when you save and reopen the song.",
    since: "1.4.0",
  },
  {
    id: "notation-symbols",
    title: "More notation symbols",
    summary:
      "The edit palette has more of the signs of written music. Put mordents and turns on a note next to the trill, change the clef from any bar, end a bar with a double or dashed barline, and repeat the previous bar or two with a bar repeat sign. Slur the selected notes (they play legato), tie a whole chord at once and point stems up or down. Each one can be undone and stays in the .gp file; a format that cannot hold a sign says so when you save.",
    since: "1.4.0",
  },
  {
    id: "all-tracks-clipboard",
    title: "Copy, cut and delete on all tracks",
    summary:
      "Right-click a selection for Copy all tracks, Cut all tracks and Delete all tracks: the same stretch of time on every track at once, hidden and drum tracks and both voices included. Paste puts each track's music back on its own track and adds bars at the end when needed; Cut and Delete leave rests, so every bar keeps its length, and one undo takes it back. Plain Copy, Cut and Delete still work on the one track.",
    since: "1.4.0",
  },
  {
    id: "midi-default-app",
    title: "MIDI files open in Smart Beat",
    summary:
      "Double-click a .mid or .midi file and it opens in Smart Beat, the same as your Guitar Pro files, once Smart Beat is the app for MIDI files. Smart Beat asks once; you can also turn it on in Help › Settings › Open MIDI files with Smart Beat (on Windows it opens Default apps, where you pick Smart Beat).",
    since: "1.4.0",
  },
  {
    id: "hybrid-lanes",
    title: "Audio tracks play with the SoundFonts",
    summary:
      "Your audio tracks (Record audio, files and stems) now play next to the notes, in time, with the default SoundFonts: no need to switch to the native sound engine, and nothing is silent any more. The switch in the Inspector is only for what needs it: effects, amps, drum kits and the monitor track.",
    since: "1.3.0",
    tour: "audio-lanes",
  },
  {
    id: "practice-together-lanes",
    title: "Share audio tracks in Practice together",
    summary:
      "In a Practice together session everyone gets the same audio tracks: add, move, cut or remove clips and the others see it within a moment, including stems you add from the stem page. Each player keeps their own mix of a track. The audio files are sent once each, with progress shown in the session dialog, and nobody starts until everyone has every file.",
    since: "1.3.0",
  },
  {
    id: "stem-export",
    title: "Export stems and use them as audio tracks",
    summary:
      "On a stem page, Export stems (the download button in the header, or the button after Solo on a stem's row, which starts with just that stem chosen) saves the stems you choose as audio files: mixed into one file, or one file per stem in a new folder, as WAV or FLAC, for every separation model. Or add them to a tab, an open one or a new one, where each stem becomes its own audio lane in the stem colours, named after the stem and the model, and saved inside the tab's file.",
    since: "1.3.0",
    tour: "audio-lanes",
  },
  {
    id: "audio-lanes",
    title: "Audio lanes",
    summary:
      "Put several audio files on lanes next to your tracks, each in its own colour (the stem colours by default), with its own mix and effects. Move, trim, split, glue and fade clips, give each its own pitch, sync the audio to the score, record plain audio takes, and open the studio for every lane at once. The eye on a lane shows it on the same bars as the notes (the continuous layout), alone at first; turn on a track to put its tab above the lanes. Old songs with a backing file open with it on a lane.",
    since: "1.3.0",
    tour: "audio-lanes",
  },
  {
    id: "practice-together-editing",
    title: "Edit the tab together",
    summary:
      "In a Practice together session everyone can now edit the same tab at the same time: a change shows up on the other computers within a moment, you see each player's cursor with their name and colour, and Undo only takes back your own edits. The host can turn editing off for guests in the session dialog. Playback and the shared clock are not disturbed by edits.",
    since: "1.3.0",
  },
  {
    id: "edit-palette",
    title: "A tidier edit palette",
    summary:
      "The edit palette is now a compact grid of small icons. Point at one to see its name and shortcut, and an icon with several choices (key, time signature, tempo, jumps, tuplet, slide, harmonic and more) opens a small box of them. The note you are editing gets a quiet outline instead of a big box, and the options you have switched on show in purple. Open it with Edit Mode (⌘E).",
    since: "1.3.0",
  },
  {
    id: "insert-rest",
    title: "Insert a rest before or after",
    summary:
      "In Edit mode, right-click a note and pick Insert rest before or Insert rest after, or press I or Shift+I, to move the notes along without typing the bar again. The rest is as long as the note value in the palette.",
    since: "1.3.0",
    tour: "editing",
  },
  {
    id: "repeat-count",
    title: "Choose how many times a repeat plays",
    summary:
      "The Repeat end box in the palette writes a repeat end that plays 2 to 8 times, and the score's right-click menu changes the count of one that is already there. Playback follows it, and it is saved with the file.",
    since: "1.3.0",
    tour: "editing",
  },
  {
    id: "smoother-editing",
    title: "Smoother editing",
    summary:
      "Play in Edit mode starts at the note you are on, or plays only the selection. Pasting over a selection replaces it, and adds bars when the new part is longer, so nothing after it is overwritten. Copy in one open tab and paste in another. On a drum tab, click any line to write a note on it.",
    since: "1.3.0",
  },
  {
    id: "practice-together",
    title: "Practice together",
    summary:
      "Play the same tab with someone else, in time. Open Playback › Practice Together, host a session and give the code to the others (up to ten players, same network or over the internet), or join one without having the tab: the host sends it. Press Play from anyone's side and everyone starts together, sharing the speed, loops, metronome and count-in, and the host's edits follow. Each of you hears your own sound. Find it in the Playback menu, beside Record to Tab and on the start screen.",
    since: "1.2.0",
  },
  {
    id: "cloud-share",
    title: "Share with a link, and the Cloud library",
    summary:
      "Click the share icon next to a tab or a saved stems file to copy a link to it. For a file in Google Drive, OneDrive or Dropbox the link is made at once; for a file on this computer you pick the drive and Smart Beat puts a copy there first. Stems get their own link. File › Cloud Library lists everything Smart Beat keeps in each connected drive. Dropbox needs to be connected again once to allow links.",
    since: "1.2.0",
  },
  {
    id: "stem-separation",
    title: "Stem separation",
    summary:
      "Split a song into drums, bass, vocals and more on your computer, then mute, solo, loop and slow down each part to play along. Save a separation to a file, with or without the original song, and open it again later from Open saved stems without separating again, or save it in your linked cloud folder so your drive app keeps it on your other computers. Open it from the Stem separation button on the start screen, and install or delete the engines under AI › Stem Separation Models.",
    since: "1.2.0",
  },
  {
    id: "cloud-folder",
    title: "Cloud folder",
    summary:
      "Link a folder that your cloud drive keeps in sync (Google Drive, OneDrive, Dropbox, iCloud Drive) in Help › Settings, then open and save your tabs from the Cloud tab on the welcome screen or from File › Open and Save As. If a file changed in the cloud since you opened it, Smart Beat asks before saving over it.",
    since: "1.2.0",
  },
  {
    id: "ai-transcription",
    title: "AI transcription with MuScriptor",
    summary:
      "Import from Audio now works on your computer, and Record to tab has a new AI tab. Both use MuScriptor by Kyutai and Mirelo, an optional model you download once with a guided setup, and install or delete under AI › Record to Tab Models. Non-commercial use only.",
    since: "1.1.0",
  },
  {
    id: "open-with-smart-beat",
    title: "Double-click to open",
    summary:
      "Smart Beat can be the app that opens your tab and MIDI files: double-click a Guitar Pro, MusicXML or MIDI file and it opens here.",
    since: "1.1.0",
  },
  {
    id: "count-in-metronome-settings",
    title: "Count-in and metronome settings",
    summary:
      "Pick how many beats the count-in has, and how the metronome sounds and how loud it is, in two small settings windows. Stop now takes you back to the start of the song.",
    since: "1.1.0",
  },
  {
    id: "track-notes-toggle",
    title: "Hide sections, tempo markers and texts",
    summary:
      "An eye in the Tracks header shows or hides the section names, tempo markers and texts above the bars, so the header can be as small as before.",
    since: "1.1.0",
    tour: "main",
  },
  {
    id: "stacked-tracks",
    title: "Several tracks at once",
    summary:
      "In the continuous layout, show more than one track under each other, bar-aligned, and reorder them. You still edit one track at a time.",
    since: "1.1.0",
    tour: "main",
  },
  {
    id: "stacked-tracks-any",
    title: "Pick any tracks for the continuous view",
    summary:
      "Add or take out any track in the continuous layout, the first one too. Tracks stack in the order you added them, the first one on top.",
    since: "1.3.0",
    tour: "main",
  },
  {
    id: "guided-tour",
    title: "A guided tour",
    summary:
      "A short tour takes you from opening a song to playing and practising it. Replay it any time from Help › Take the Tour.",
    since: "1.0.1",
    tour: "main",
  },
  {
    id: "demo-song",
    title: "A demo song",
    summary:
      "An original song with drums, guitar, bass and piano to try every feature on, from Help › Open Demo Song.",
    since: "1.0.1",
    tour: "main",
  },
  {
    id: "drum-notation",
    title: "Readable drum notation",
    summary:
      "Normalize drum notation re-maps drum notes to a readable staff layout, from the track menu or the inspector.",
    since: "1.0.1",
    tour: "editing",
  },
  {
    id: "copy-to-instrument",
    title: "Copy a track to another instrument",
    summary: "Copy a track to a different instrument, for example a guitar riff to piano.",
    since: "1.0.1",
    tour: "editing",
  },
  {
    id: "record-piano-drums",
    title: "Record piano and drums to tab",
    summary: "Record piano to staves and drums to a drum track, next to guitar and bass.",
    since: "1.0.1",
    tour: "record-to-tab",
  },
  {
    id: "soundfonts",
    title: "More instrument sounds",
    summary:
      "Import your own SoundFont or download a recommended one, then pick it under Instrument sounds. Added SoundFonts can be removed again.",
    since: "1.0.1",
    tour: "main",
  },
  {
    id: "pan-control",
    title: "Pan control",
    summary: "Pan each track left or right; double-click the control to centre it.",
    since: "1.0.1",
    tour: "effects",
  },
  {
    id: "editing",
    title: "Write notes and drums",
    summary: "Edit mode, the note palette and the drum element picker.",
    since: "1.0.0",
    tour: "editing",
  },
  {
    id: "speed-trainer",
    title: "Speed Trainer",
    summary: "Loop a passage and speed it up a little each time round.",
    since: "1.0.0",
    tour: "speed-trainer",
  },
  {
    id: "effects",
    title: "Effects and the pedalboard",
    summary: "Guitar effects per track, a pedalboard and a mastering strip.",
    since: "1.0.0",
    tour: "effects",
  },
  {
    id: "record-to-tab",
    title: "Record to tab",
    summary: "Record yourself and get tab you can edit (beta).",
    since: "1.0.0",
    tour: "record-to-tab",
  },
];
