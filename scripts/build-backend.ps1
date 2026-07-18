$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$pythonPath = Join-Path $projectRoot '.venv\Scripts\python.exe'
$specPath = Join-Path $projectRoot 'backend\asr\annotation-asr-backend.spec'
$distPath = Join-Path $projectRoot 'backend\dist'
$workPath = Join-Path $projectRoot 'backend\build'

if (-not (Test-Path -LiteralPath $pythonPath)) {
  throw '未找到 .venv，请先运行 npm run backend:setup'
}

& $pythonPath -m PyInstaller `
  --clean `
  --noconfirm `
  --distpath $distPath `
  --workpath $workPath `
  $specPath
if ($LASTEXITCODE -ne 0) { throw 'PyInstaller 构建 ASR 后端失败' }
