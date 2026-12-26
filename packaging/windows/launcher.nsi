; Opens the page without a console window.
Unicode true
Name "HailIt"
OutFile "${OUT}"
Icon "${ROOT}/hailit.ico"
RequestExecutionLevel user
SilentInstall silent
Section
  nsExec::Exec '"$EXEDIR\node-${NODE}\node.exe" "$EXEDIR\app\node_modules\hailit\bin\hailit.mjs" open'
SectionEnd
