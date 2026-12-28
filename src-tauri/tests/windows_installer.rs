//! The Windows installers add what "Open with" and Settings › Default apps need to list Smart Beat
//! for `.mid` / `.midi` (issue #288): `OpenWithProgids`, `Capabilities` and
//! `RegisteredApplications`, next to the ProgId Tauri writes itself. The NSIS hook and the WiX
//! fragment only run in a Windows build, so these plain file checks catch a broken link between
//! them and `tauri.conf.json` (or a ProgId that no longer matches Tauri's) in CI instead.

use std::path::{Path, PathBuf};

use serde_json::Value;

const APP_NAME: &str = "Smart Beat";
const CAPABILITIES: &str = r"Software\Smart Beat\Capabilities";
const REGISTERED_APPS: &str = r"Software\RegisteredApplications";
const HOOKS: &str = "windows/hooks.nsh";
const FRAGMENT: &str = "windows/midi-open-with.wxs";
const COMPONENT: &str = "SmartBeatMidiOpenWith";

fn tauri_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf()
}

fn config_text() -> String {
    std::fs::read_to_string(tauri_dir().join("tauri.conf.json")).unwrap()
}

fn config() -> Value {
    serde_json::from_str(&config_text()).unwrap()
}

fn read(relative: &str) -> String {
    std::fs::read_to_string(tauri_dir().join(relative))
        .unwrap_or_else(|e| panic!("{relative}: {e}"))
}

fn midi_association() -> Value {
    config()["bundle"]["fileAssociations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["ext"].as_array().unwrap().iter().any(|e| e == "mid"))
        .expect("a MIDI association")
        .clone()
}

fn midi_extensions() -> Vec<String> {
    midi_association()["ext"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e.as_str().unwrap().to_owned())
        .collect()
}

/// NSIS: Tauri's `APP_ASSOCIATE` uses `{{or association.name ext}}` as the ProgId.
fn nsis_progid() -> String {
    midi_association()["name"].as_str().unwrap().to_owned()
}

/// MSI: Tauri's main.wxs uses `{{product_name}}.{{ext}}` as the ProgId.
fn msi_progid(ext: &str) -> String {
    format!("{APP_NAME}.{ext}")
}

/// The hook file without its `;` comments, so documentation cannot satisfy a check.
fn hook_code() -> String {
    read(HOOKS)
        .lines()
        .map(|line| line.split(';').next().unwrap().trim_end())
        .filter(|line| !line.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// The body of `!macro NAME ...` up to its `!macroend`.
fn nsis_macro(code: &str, name: &str) -> String {
    let start = code
        .lines()
        .position(|l| {
            let mut words = l.split_whitespace();
            words.next() == Some("!macro") && words.next() == Some(name)
        })
        .unwrap_or_else(|| panic!("no !macro {name}"));
    code.lines()
        .skip(start + 1)
        .take_while(|l| l.trim() != "!macroend")
        .collect::<Vec<_>>()
        .join("\n")
}

/// `!define NAME "value"` in the hook file.
fn nsis_define(code: &str, name: &str) -> String {
    let prefix = format!("!define {name} ");
    let line = code
        .lines()
        .find(|l| l.trim_start().starts_with(&prefix))
        .unwrap_or_else(|| panic!("no !define {name}"));
    line.trim_start()[prefix.len()..]
        .trim()
        .trim_matches('"')
        .to_owned()
}

/// The fragment without its `<!-- -->` comment, so documentation cannot satisfy a check.
fn fragment_code() -> String {
    let text = read(FRAGMENT);
    let mut code = String::new();
    let mut rest = text.as_str();
    while let Some(start) = rest.find("<!--") {
        code.push_str(&rest[..start]);
        let end = rest[start..].find("-->").expect("closed comment") + start + 3;
        rest = &rest[end..];
    }
    code.push_str(rest);
    code
}

/// The `<RegistryValue .../>` elements of the fragment, one string each.
fn registry_values(code: &str) -> Vec<String> {
    code.split("<RegistryValue ")
        .skip(1)
        .map(|s| s[..s.find("/>").expect("self-closing RegistryValue")].to_owned())
        .collect()
}

#[test]
fn config_points_at_the_nsis_hook_and_the_wix_fragment() {
    let config = config();
    let windows = &config["bundle"]["windows"];
    assert_eq!(windows["nsis"]["installerHooks"], HOOKS);
    assert!(tauri_dir().join(HOOKS).is_file(), "{HOOKS} exists");
    assert_eq!(
        windows["wix"]["fragmentPaths"],
        serde_json::json!([FRAGMENT])
    );
    assert!(tauri_dir().join(FRAGMENT).is_file(), "{FRAGMENT} exists");
    assert_eq!(
        windows["wix"]["componentRefs"],
        serde_json::json!([COMPONENT])
    );
    assert!(
        fragment_code().contains(&format!(r#"<Component Id="{COMPONENT}""#)),
        "the fragment declares the referenced component"
    );
    // The release bump script rewrites the MSI version with a regex that expects it first.
    let text = config_text();
    let wix = &text[text.find(r#""wix": {"#).expect("a wix block")..];
    assert!(
        wix[r#""wix": {"#.len()..]
            .trim_start()
            .starts_with(r#""version":"#),
        "bundle.windows.wix.version stays the first key"
    );
    assert_eq!(config["productName"], APP_NAME);
}

#[test]
fn nsis_hook_uses_tauris_progid_and_the_app_name() {
    let code = hook_code();
    assert_eq!(nsis_define(&code, "SMART_BEAT_MIDI_PROGID"), nsis_progid());
    assert_eq!(nsis_define(&code, "SMART_BEAT_APP_NAME"), APP_NAME);
    assert_eq!(nsis_define(&code, "SMART_BEAT_CAPABILITIES"), CAPABILITIES);
    assert_eq!(
        nsis_define(&code, "SMART_BEAT_REGISTERED_APPS"),
        REGISTERED_APPS
    );
}

#[test]
fn nsis_postinstall_registers_open_with_capabilities_and_registered_application() {
    let code = hook_code();
    let register = nsis_macro(&code, "SMART_BEAT_REGISTER_MIDI");
    assert!(register.contains(
        r#"WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${SMART_BEAT_MIDI_PROGID}" """#
    ));
    assert!(register.contains(
        r#"WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}\FileAssociations" ".${EXT}" "${SMART_BEAT_MIDI_PROGID}""#
    ));

    let post = nsis_macro(&code, "NSIS_HOOK_POSTINSTALL");
    for ext in midi_extensions() {
        assert!(
            post.contains(&format!(r#"!insertmacro SMART_BEAT_REGISTER_MIDI "{ext}""#)),
            "POSTINSTALL registers .{ext}"
        );
    }
    for line in [
        r#"WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}" "ApplicationName" "${SMART_BEAT_APP_NAME}""#,
        r#"WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}" "ApplicationDescription" "${SMART_BEAT_APP_DESCRIPTION}""#,
        r#"WriteRegStr SHCTX "${SMART_BEAT_REGISTERED_APPS}" "${SMART_BEAT_APP_NAME}" "${SMART_BEAT_CAPABILITIES}""#,
        "!insertmacro UPDATEFILEASSOC",
    ] {
        assert!(post.contains(line), "POSTINSTALL: {line}");
    }
    assert!(!nsis_define(&code, "SMART_BEAT_APP_DESCRIPTION").is_empty());
}

#[test]
fn nsis_uninstall_removes_only_smart_beats_own_values() {
    let code = hook_code();
    let unregister = nsis_macro(&code, "SMART_BEAT_UNREGISTER_MIDI");
    assert_eq!(
        unregister.trim(),
        r#"DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${SMART_BEAT_MIDI_PROGID}""#,
        "only Smart Beat's value, never the shared OpenWithProgids key"
    );

    let pre = nsis_macro(&code, "NSIS_HOOK_PREUNINSTALL");
    for ext in midi_extensions() {
        assert!(
            pre.contains(&format!(
                r#"!insertmacro SMART_BEAT_UNREGISTER_MIDI "{ext}""#
            )),
            "PREUNINSTALL removes .{ext}"
        );
    }
    assert!(pre.contains(
        r#"DeleteRegValue SHCTX "${SMART_BEAT_REGISTERED_APPS}" "${SMART_BEAT_APP_NAME}""#
    ));
    // Only when the entry is Smart Beat's own.
    assert!(pre.contains(r#"${If} $R0 == "${SMART_BEAT_CAPABILITIES}""#));
    assert!(pre.contains(r#"DeleteRegKey SHCTX "${SMART_BEAT_CAPABILITIES}""#));
    assert!(nsis_macro(&code, "NSIS_HOOK_POSTUNINSTALL").contains("!insertmacro UPDATEFILEASSOC"));

    // No key outside Smart Beat's own is deleted, and the user's choice is never written.
    for line in code.lines().filter(|l| l.contains("DeleteRegKey")) {
        assert!(
            line.contains("Smart Beat") || line.contains("SMART_BEAT_CAPABILITIES"),
            "{line}"
        );
    }
    assert!(!code.contains("UserChoice"));
}

#[test]
fn wix_fragment_registers_open_with_capabilities_and_registered_application() {
    let code = fragment_code();
    assert!(code.contains(r#"<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">"#));
    assert!(code.contains(r#"<DirectoryRef Id="INSTALLDIR">"#));
    assert!(code.contains(r#"Win64="$(var.Win64)""#));
    // candle compiles the fragment on its own: it must define Win64 itself.
    assert!(code.contains(r#"<?define Win64 = "yes" ?>"#));
    assert!(code.contains(r#"<?define Win64 = "no" ?>"#));
    // Tauri renders fragments with Handlebars before reading them.
    assert!(!read(FRAGMENT).contains("{{"));
    assert!(!code.contains("UserChoice"));
    assert!(code.contains(&format!(
        r#"<RegistryKey Root="HKLM" Key="{CAPABILITIES}">"#
    )));
    assert!(code.contains(r#"<RegistryKey Key="FileAssociations">"#));

    let values = registry_values(&code);
    let has = |needles: &[&str]| values.iter().any(|v| needles.iter().all(|n| v.contains(n)));
    assert!(has(&[
        r#"Name="ApplicationName""#,
        &format!(r#"Value="{APP_NAME}""#),
        r#"KeyPath="yes""#
    ]));
    assert!(has(&[r#"Name="ApplicationDescription""#]));
    assert!(has(&[
        r#"Root="HKLM""#,
        &format!(r#"Key="{REGISTERED_APPS}""#),
        &format!(r#"Name="{APP_NAME}""#),
        &format!(r#"Value="{CAPABILITIES}""#),
    ]));
    for ext in midi_extensions() {
        let progid = msi_progid(&ext);
        assert!(
            has(&[
                r#"Root="HKLM""#,
                &format!(r#"Key="Software\Classes\.{ext}\OpenWithProgids""#),
                &format!(r#"Name="{progid}""#),
                r#"Value="""#,
            ]),
            "OpenWithProgids for .{ext}"
        );
        assert!(
            has(&[
                &format!(r#"Name=".{ext}""#),
                &format!(r#"Value="{progid}""#)
            ]),
            "Capabilities\\FileAssociations for .{ext}"
        );
    }
}
