; Extra steps for the Windows installer.
!macro customInstall
  ; "Send to > XYZ LanXfer" in Explorer's right-click menu
  CreateShortCut "$SENDTO\XYZ LanXfer.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ; let other devices reach XYZ LanXfer (works when the installer runs as administrator; otherwise Windows asks on first start)
  nsExec::Exec 'netsh advfirewall firewall add rule name="XYZ LanXfer" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" enable=yes profile=private,domain'
!macroend

!macro customUnInstall
  Delete "$SENDTO\XYZ LanXfer.lnk"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="XYZ LanXfer"'
!macroend
