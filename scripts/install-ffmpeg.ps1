# 下载 Windows 便携 ffmpeg 到项目 tools/ffmpeg（优先被服务端使用）
$ErrorActionPreference = 'Stop'
$Root = Split-Path (Split-Path $PSScriptRoot -Parent) -ErrorAction SilentlyContinue
if (-not $Root) { $Root = Resolve-Path (Join-Path $PSScriptRoot '..') }
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Dest = Join-Path $Root 'tools\ffmpeg'
$Zip = Join-Path $env:TEMP 'ffmpeg-release-essentials.zip'
$Url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'

Write-Host "Project: $Root"
Write-Host "Download: $Url"
Invoke-WebRequest -Uri $Url -OutFile $Zip -UseBasicParsing

$Extract = Join-Path $env:TEMP ('ffmpeg-extract-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $Extract | Out-Null
Expand-Archive -Path $Zip -DestinationPath $Extract -Force

$bin = Get-ChildItem -Path $Extract -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
if (-not $bin) { throw 'zip 内未找到 ffmpeg.exe' }
$srcBin = $bin.Directory.FullName

New-Item -ItemType Directory -Force -Path (Join-Path $Dest 'bin') | Out-Null
Copy-Item (Join-Path $srcBin 'ffmpeg.exe') (Join-Path $Dest 'bin\ffmpeg.exe') -Force
Copy-Item (Join-Path $srcBin 'ffprobe.exe') (Join-Path $Dest 'bin\ffprobe.exe') -Force
if (Test-Path (Join-Path $srcBin 'ffplay.exe')) {
  Copy-Item (Join-Path $srcBin 'ffplay.exe') (Join-Path $Dest 'bin\ffplay.exe') -Force
}

Remove-Item $Extract -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $Zip -Force -ErrorAction SilentlyContinue

& (Join-Path $Dest 'bin\ffmpeg.exe') -version | Select-Object -First 1
Write-Host "OK -> $Dest\bin"
