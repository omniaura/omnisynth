; Runs before files are removed. An update keeps the PATH entry and link handler.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\cli-path.ps1" uninstall "$INSTDIR\resources\bin"'
    Pop $R0
  ${endIf}
!macroend
