# Adds or removes the folder with omnisynth.cmd on the current user's PATH.
# Run by the app menu ("add") and by the uninstaller ("uninstall").
param(
  [Parameter(Mandatory = $true)][ValidateSet('add', 'uninstall')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Dir
)
$ErrorActionPreference = 'Stop'
$Dir = $Dir.TrimEnd('\')
if ($Dir.Contains(';')) { throw 'The folder name contains a semicolon, which PATH cannot hold.' }

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  # Read the raw value: expanding it would freeze entries such as %USERPROFILE%\bin.
  $old = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
  $all = @($old -split ';')
  $present = @($all | Where-Object { $_.TrimEnd('\') -eq $Dir }).Count -gt 0
  if ($Action -eq 'add') {
    if ($present) { Write-Output 'present'; exit 0 }
    $new = (@($all | Where-Object { $_ -ne '' }) + $Dir) -join ';'
  } else {
    $new = @($all | Where-Object { $_.TrimEnd('\') -ne $Dir }) -join ';'
  }
  if ($new -cne $old) {
    $key.SetValue('Path', $new, $kind)
    # Clearing an unset variable broadcasts WM_SETTINGCHANGE, so new terminals see the change.
    [Environment]::SetEnvironmentVariable('OMNISYNTH_PATH_NOTICE', $null, 'User')
  }
} finally { $key.Close() }

if ($Action -eq 'uninstall') {
  # The app registers omnisynth:// links itself; drop them only if they open this copy.
  $app = Join-Path (Split-Path (Split-Path $Dir)) 'OmniSynth.exe'
  $command = Get-Item -LiteralPath 'HKCU:\Software\Classes\omnisynth\shell\open\command' -ErrorAction SilentlyContinue
  if ($command) {
    $rawCmd = ([string]$command.GetValue('')).Trim()
    $exePath = ''
    if ($rawCmd.StartsWith('"')) {
      $endQuote = $rawCmd.IndexOf('"', 1)
      if ($endQuote -gt 1) { $exePath = $rawCmd.Substring(1, $endQuote - 1) }
    } else {
      $space = $rawCmd.IndexOf(' ')
      $exePath = if ($space -gt 0) { $rawCmd.Substring(0, $space) } else { $rawCmd }
    }
    if ($exePath -and [string]::Equals($exePath, $app, [System.StringComparison]::OrdinalIgnoreCase)) {
      Remove-Item -LiteralPath 'HKCU:\Software\Classes\omnisynth' -Recurse -Force
    }
  }
}
Write-Output 'done'
