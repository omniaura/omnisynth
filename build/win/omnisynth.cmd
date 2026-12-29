@echo off
rem omnisynth: the command-line tool bundled with OmniSynth for Windows
rem (resources\bin\omnisynth.cmd). Runs the precompiled CLI with the app's own
rem Electron and Chromium: no Node, Bun or browser download needed.
setlocal DisableDelayedExpansion
set "OMNISYNTH_APP=%~dp0..\..\OmniSynth.exe"
if not exist "%OMNISYNTH_APP%" (
  echo omnisynth: cannot find OmniSynth.exe next to this launcher 1>&2
  exit /b 1
)
set "OMNISYNTH_INSTALL=app"
rem Never let inherited Node/Electron/TLS/proxy/QA settings divert the bundled app binary.
for %%v in (ELECTRON_RUN_AS_NODE ELECTRON_NO_ASAR ELECTRON_DISABLE_SANDBOX ELECTRON_ENABLE_LOGGING ELECTRON_LOG_FILE ELECTRON_NO_ATTACH_CONSOLE) do set "%%v="
for %%v in (NODE_OPTIONS NODE_PATH NODE_TLS_REJECT_UNAUTHORIZED NODE_EXTRA_CA_CERTS NODE_USE_ENV_PROXY NODE_REDIRECT_WARNINGS NODE_REPL_EXTERNAL_MODULE NODE_V8_COVERAGE NODE_COMPILE_CACHE NODE_COMPILE_CACHE_PORTABLE) do set "%%v="
for %%v in (SSLKEYLOGFILE SSL_CERT_FILE SSL_CERT_DIR OPENSSL_CONF OPENSSL_MODULES OPENSSL_ENGINES CHROME_LOG_FILE FFREPORT FFMPEG_DATADIR AVCONV_DATADIR) do set "%%v="
for %%v in (OMNISYNTH_QA_PORT OMNISYNTH_QA_USER_DATA_DIR VITE_DEV_SERVER_URL OMNISYNTH_FFMPEG HEYDITTO_BIN OMNISYNTH_CHROMIUM OMNISYNTH_CACHE_DIR OMNISYNTH_GEMINI_BASE OMNISYNTH_ANALYZE_MAX_SECONDS OMNISYNTH_MAX_DECODED_BYTES OMNISYNTH_MAX_RENDER_STEREO_BYTES OMNISYNTH_FFMPEG_TIMEOUT_MS OMNISYNTH_NEGATIVE_CACHE_SECONDS OMNISYNTH_CLI_ARGC HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY) do set "%%v="
rem "--" ends switch parsing, so Chromium never reads CLI arguments as its own flags.
"%OMNISYNTH_APP%" --omnisynth-cli -- %*
exit /b %ERRORLEVEL%
