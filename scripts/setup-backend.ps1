$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$venvPath = Join-Path $projectRoot '.venv'
$pythonPath = Join-Path $venvPath 'Scripts\python.exe'
$requirementsPath = Join-Path $projectRoot 'backend\asr\requirements-dev.txt'

if (-not (Test-Path -LiteralPath $pythonPath)) {
  python -m venv $venvPath
  if ($LASTEXITCODE -ne 0) { throw '创建 Python 虚拟环境失败' }
}

& $pythonPath -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw '升级 pip 失败' }
& $pythonPath -m pip install -r $requirementsPath
if ($LASTEXITCODE -ne 0) { throw '安装 ASR 后端依赖失败' }
& $pythonPath --version
if ($LASTEXITCODE -ne 0) { throw '无法运行项目 Python 环境' }
