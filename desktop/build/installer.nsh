; INKBEAT DUB STUDIO — NSIS customisation (electron-builder "include").
; Downloaded AI models live in "$INSTDIR\models". Updates (silent reinstall over the old version) must
; keep them, so we remove only the program's own files instead of the whole folder. On a real uninstall
; the user is asked whether to delete the downloaded models too.
!macro customRemoveFiles
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\*.*"
  ${ifNot} ${isUpdated}
    IfFileExists "$INSTDIR\models\*.*" 0 +3
      MessageBox MB_YESNO|MB_ICONQUESTION "Видалити також завантажені моделі (папка models)?$\r$\nDelete the downloaded models too?" /SD IDNO IDNO +2
      RMDir /r "$INSTDIR\models"
    RMDir "$INSTDIR"
  ${endIf}
!macroend
