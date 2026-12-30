# 安装本地 F5-TTS 声音克隆（项目内 tools/voice-clone，CPU 可用，有 GPU 会更快）
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Dir = Join-Path $Root 'tools\voice-clone'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Set-Location $Dir

Write-Host "Project voice-clone dir: $Dir"

function Invoke-Uv {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$UvArgs)
  & python -m uv @UvArgs
  if ($LASTEXITCODE -ne 0) { throw "uv failed: $($UvArgs -join ' ')" }
}

Write-Host 'Creating Python 3.11 venv...'
if (Test-Path (Join-Path $Dir '.venv')) {
  Invoke-Uv venv --python 3.11 --clear
} else {
  Invoke-Uv venv --python 3.11
}

$py = Join-Path $Dir '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) { throw 'venv python missing' }

Write-Host 'Installing build tooling...'
Invoke-Uv pip install --python $py 'setuptools==69.5.1' wheel packaging

Write-Host 'Installing PyTorch CPU (retries)...'
$torchOk = $false
for ($i = 1; $i -le 3; $i++) {
  Write-Host "  attempt $i/3 via download.pytorch.org ..."
  & python -m uv pip install --python $py torch torchaudio --index-url https://download.pytorch.org/whl/cpu
  if ($LASTEXITCODE -eq 0) { $torchOk = $true; break }
  Start-Sleep -Seconds (5 * $i)
}
if (-not $torchOk) {
  Write-Host 'PyTorch CPU index failed; falling back to PyPI torch...'
  Invoke-Uv pip install --python $py torch torchaudio
}

Write-Host 'Work around Windows build bug for transformers-stream-generator...'
& python -m uv pip install --python $py --no-build-isolation transformers-stream-generator
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Direct wheel build failed; installing stub package (F5-TTS infer does not need streaming generator)...'
  $stub = Join-Path $Dir '_stub_tsg'
  New-Item -ItemType Directory -Force -Path $stub | Out-Null
  @"
from setuptools import setup
setup(
    name='transformers-stream-generator',
    version='0.0.5',
    py_modules=['transformers_stream_generator'],
)
"@ | Set-Content -Encoding UTF8 (Join-Path $stub 'setup.py')
  @"
# Stub: real package fails to build on some Windows setuptools versions.
# F5-TTS local infer path does not import this module.
"@ | Set-Content -Encoding UTF8 (Join-Path $stub 'transformers_stream_generator.py')
  Invoke-Uv pip install --python $py $stub
}

Write-Host 'Installing f5-tts...'
Invoke-Uv pip install --python $py f5-tts

Write-Host 'Smoke import...'
& $py -c "from f5_tts.api import F5TTS; print('f5_tts OK')"
if ($LASTEXITCODE -ne 0) { throw 'f5_tts import failed' }

Write-Host 'OK. Local voice clone ready under tools/voice-clone/.venv'
Write-Host 'Infer via: tools/voice-clone/infer.py'
