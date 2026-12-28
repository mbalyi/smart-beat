; Smart Beat NSIS installer hooks (`bundle > windows > nsis > installerHooks` in tauri.conf.json).
;
; Tauri's own file association (APP_ASSOCIATE in its installer.nsi) already writes the ProgId
; "MIDI file" (the association's `name`) with its open command, and points `.mid` / `.midi` at it.
; Windows 10/11 ignore that default for a type another app already owns, so these hooks add what
; "Open with" and Settings > Default apps need to list Smart Beat for MIDI files (issue #288):
;
;   Software\Classes\.mid\OpenWithProgids     "MIDI file" = ""
;   Software\Classes\.midi\OpenWithProgids    "MIDI file" = ""
;   Software\Smart Beat\Capabilities          ApplicationName, ApplicationDescription
;   Software\Smart Beat\Capabilities\FileAssociations   ".mid" / ".midi" = "MIDI file"
;   Software\RegisteredApplications           "Smart Beat" = "Software\Smart Beat\Capabilities"
;
; All in SHCTX: HKCU for a per-user install, HKLM for a per-machine one. The app's Make default
; opens ms-settings:defaultapps?registeredAppUser=Smart%20Beat (or registeredAppMachine=…), which
; finds Smart Beat through RegisteredApplications. The hooks never write UserChoice (only the user
; sets the default) and never change or remove another app's values.

!define SMART_BEAT_APP_NAME "Smart Beat"
!define SMART_BEAT_APP_DESCRIPTION "Tablature editor: opens Guitar Pro, MIDI, MusicXML and MuseScore files."
; Must match `{{or association.name ext}}` in Tauri's installer.nsi for the MIDI association.
!define SMART_BEAT_MIDI_PROGID "MIDI file"
!define SMART_BEAT_CAPABILITIES "Software\Smart Beat\Capabilities"
!define SMART_BEAT_REGISTERED_APPS "Software\RegisteredApplications"

; Per-machine installs write HKLM\Software, which a 32-bit installer would otherwise send to
; WOW6432Node, where Default apps does not look.
!macro SMART_BEAT_REG_VIEW_64
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
!macroend

!macro SMART_BEAT_REG_VIEW_DEFAULT
  SetRegView default
!macroend

!macro SMART_BEAT_REGISTER_MIDI EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${SMART_BEAT_MIDI_PROGID}" ""
  WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}\FileAssociations" ".${EXT}" "${SMART_BEAT_MIDI_PROGID}"
!macroend

; Removes only Smart Beat's own value; the OpenWithProgids key and other apps' values stay.
!macro SMART_BEAT_UNREGISTER_MIDI EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${SMART_BEAT_MIDI_PROGID}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro SMART_BEAT_REG_VIEW_64
  !insertmacro SMART_BEAT_REGISTER_MIDI "mid"
  !insertmacro SMART_BEAT_REGISTER_MIDI "midi"
  WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}" "ApplicationName" "${SMART_BEAT_APP_NAME}"
  WriteRegStr SHCTX "${SMART_BEAT_CAPABILITIES}" "ApplicationDescription" "${SMART_BEAT_APP_DESCRIPTION}"
  WriteRegStr SHCTX "${SMART_BEAT_REGISTERED_APPS}" "${SMART_BEAT_APP_NAME}" "${SMART_BEAT_CAPABILITIES}"
  !insertmacro SMART_BEAT_REG_VIEW_DEFAULT
  ; Tell Explorer the associations changed (SHChangeNotify, from Tauri's FileAssociation.nsh).
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro SMART_BEAT_REG_VIEW_64
  !insertmacro SMART_BEAT_UNREGISTER_MIDI "mid"
  !insertmacro SMART_BEAT_UNREGISTER_MIDI "midi"
  ; Only the RegisteredApplications entry that points at Smart Beat's own Capabilities key.
  Push $R0
  ReadRegStr $R0 SHCTX "${SMART_BEAT_REGISTERED_APPS}" "${SMART_BEAT_APP_NAME}"
  ${If} $R0 == "${SMART_BEAT_CAPABILITIES}"
    DeleteRegValue SHCTX "${SMART_BEAT_REGISTERED_APPS}" "${SMART_BEAT_APP_NAME}"
  ${EndIf}
  Pop $R0
  DeleteRegKey SHCTX "${SMART_BEAT_CAPABILITIES}"
  ; "Software\Smart Beat" only holds Capabilities; remove it once nothing else is in it.
  DeleteRegKey /ifempty SHCTX "Software\Smart Beat"
  !insertmacro SMART_BEAT_REG_VIEW_DEFAULT
!macroend

; After Tauri's own APP_UNASSOCIATE has run too, so Explorer sees every change at once.
!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro UPDATEFILEASSOC
!macroend
