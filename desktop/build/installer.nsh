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
