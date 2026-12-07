; Lets teammates reach this app (hub, file sending, screen sharing) without a Windows
; Firewall question later. Only this program, and only on private and domain networks.
; Existing rules for it are replaced, so an earlier "Cancel" on that question is undone.

; netsh needs administrator rights: an "all users" install has them already, a
; "only me" install asks once with the Windows prompt (declining just skips this).
!macro firewallCommand COMMAND
  ${if} $installMode == "all"
    nsExec::Exec '"$SYSDIR\cmd.exe" /c ${COMMAND}'
    Pop $R0
  ${elseIfNot} ${Silent}
    ExecShellWait "runas" "$SYSDIR\cmd.exe" '/c ${COMMAND}' SW_HIDE
  ${endif}
!macroend

!macro customInstall
  !insertmacro firewallCommand 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" & netsh advfirewall firewall add rule name="${PRODUCT_NAME}" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" profile=private,domain enable=yes'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro firewallCommand 'netsh advfirewall firewall delete rule name=all program="$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  ${endif}
!macroend
