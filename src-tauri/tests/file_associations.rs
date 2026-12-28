//! The file types Smart Beat registers with the operating system live in `tauri.conf.json`.
//! A missing extension or UTI only shows up as a greyed-out "Open With" in a released build,
//! so these checks catch it in CI instead (issue #190).

use std::collections::BTreeSet;
use std::path::Path;

use serde_json::Value;
use smart_beat_lib::score_file::EXTENSIONS;

/// Not a score, so not in `EXTENSIONS`: a saved stem separation (`stems::bundle`).
const STEMS_EXTENSION: &str = "sbstems";

/// Too generic to claim: registering them would take over every XML and text file.
const NOT_REGISTERED: [&str; 2] = ["xml", "txt"];

fn associations() -> Vec<Value> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let config: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    config["bundle"]["fileAssociations"]
        .as_array()
        .expect("bundle.fileAssociations is a list")
        .clone()
}

#[test]
fn every_score_format_is_registered_except_the_generic_ones() {
    let registered: BTreeSet<String> = associations()
        .iter()
        .flat_map(|a| a["ext"].as_array().unwrap().iter())
        .map(|e| e.as_str().unwrap().to_owned())
        .collect();
    let expected: BTreeSet<String> = EXTENSIONS
        .iter()
        .filter(|e| !NOT_REGISTERED.contains(e))
        .map(|e| (*e).to_owned())
        .chain([STEMS_EXTENSION.to_owned()])
        .collect();
    assert_eq!(registered, expected);
}

#[test]
fn each_type_has_what_macos_linux_and_windows_need() {
    for association in associations() {
        let name = association["name"].as_str().unwrap_or_default();
        assert!(!name.is_empty(), "{association}: name");
        assert!(
            association["description"].is_string(),
            "{name}: description"
        );
        assert!(
            association["mimeType"].is_string(),
            "{name}: mimeType (Linux)"
        );
        // Without a type macOS has no UTI for the extension and greys the app out: either the
        // system's own type (`contentTypes`) or one Smart Beat declares (`exportedType`).
        let exported = association["exportedType"]["identifier"].as_str();
        let system = association["contentTypes"].as_array();
        assert!(
            exported.is_some_and(|id| id.starts_with("com.mbalyi.smartbeat."))
                || system.is_some_and(|types| !types.is_empty()),
            "{name}: exportedType.identifier or contentTypes"
        );
        assert_eq!(association["role"], "Editor", "{name}: role");
    }
}

fn association_for(ext: &str) -> Value {
    associations()
        .into_iter()
        .find(|a| a["ext"].as_array().unwrap().iter().any(|e| e == ext))
        .unwrap_or_else(|| panic!("no association for .{ext}"))
}

/// macOS gives `.mid` and `.midi` the system type `public.midi-audio`. A type of Smart Beat's
/// own for them is never assigned, so no MIDI file would match (issue #288). Tauri writes
/// `contentTypes` as `LSItemContentTypes`, and ignores them when there is an `exportedType`.
#[test]
fn midi_uses_the_system_type_and_both_linux_mime_types() {
    let midi = association_for("mid");
    assert_eq!(midi["ext"], serde_json::json!(["mid", "midi"]));
    assert_eq!(
        midi["contentTypes"],
        serde_json::json!(["public.midi-audio"])
    );
    assert!(
        midi.get("exportedType").is_none(),
        "an exportedType would replace public.midi-audio in LSItemContentTypes"
    );
    // The .desktop file's MimeType= joins the associations' mimeType with ';'.
    let mime: Vec<&str> = midi["mimeType"].as_str().unwrap().split(';').collect();
    assert_eq!(mime, ["audio/midi", "audio/x-midi"]);
}

/// Guitar Pro has no system type: Smart Beat's own type is what makes `.gp*` files open (#190).
#[test]
fn guitar_pro_keeps_its_own_exported_type() {
    let gp = association_for("gp");
    assert_eq!(
        gp["exportedType"]["identifier"],
        "com.mbalyi.smartbeat.guitarpro"
    );
    assert!(gp.get("contentTypes").is_none());
}
