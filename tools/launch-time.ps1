# Measures time from starting Forge3D.exe until its window is visible. Usage: tools\launch-time.ps1 <path to Forge3D.exe> [runs]
param([string]$Exe, [int]$Runs = 5)
Add-Type -AssemblyName System.Diagnostics.Process
$times = @()
for ($i = 0; $i -lt $Runs; $i++) {
  Get-Process Forge3D -EA SilentlyContinue | Stop-Process -Force; Start-Sleep -Milliseconds 800
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process $Exe -PassThru
  while ($sw.ElapsedMilliseconds -lt 20000) {
    $w = Get-Process Forge3D -EA SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*Forge3D*' }
    if ($w) { break }
    Start-Sleep -Milliseconds 10
  }
  $times += $sw.ElapsedMilliseconds
}
Get-Process Forge3D -EA SilentlyContinue | Stop-Process -Force
$sorted = $times | Sort-Object
"runs: $($times -join ', ') ms   median: $($sorted[[int]($sorted.Count/2)]) ms"
