; Only offer Nowen Note in Open With. Leave default handlers and UserChoice intact.
!macro nowenOfferDocument EXT
  WriteRegStr SHELL_CONTEXT "Software\Classes\NowenNote.${EXT}" "" "Nowen Note (${EXT})"
  WriteRegStr SHELL_CONTEXT "Software\Classes\NowenNote.${EXT}\DefaultIcon" "" '"$appExe",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\NowenNote.${EXT}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegStr SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "NowenNote.${EXT}" ""
!macroend

!macro nowenRemoveDocument EXT
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "NowenNote.${EXT}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\NowenNote.${EXT}"
!macroend

!macro customInstall
  !insertmacro nowenOfferDocument docx
  !insertmacro nowenOfferDocument xlsx
  !insertmacro nowenOfferDocument pptx
  !insertmacro nowenOfferDocument pdf
!macroend

!macro customUnInstall
  !insertmacro nowenRemoveDocument docx
  !insertmacro nowenRemoveDocument xlsx
  !insertmacro nowenRemoveDocument pptx
  !insertmacro nowenRemoveDocument pdf
!macroend

!include "nowen-data-guard.nsh"
