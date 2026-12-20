#Requires -Version 5.1
<#
  Prepara o Robô da Prefeitura depois que o instalador copiou os arquivos (roda escondido, sem perguntas).

   1. Python 3.12 (instala o que veio dentro do instalador, só para este usuário, se faltar)
   2. Ambiente do robô (.venv) e bibliotecas
   3. Navegador do robô (Chromium do Playwright)
   4. Ativação com o código digitado no instalador (se houver)
   5. (opcional) impedir que o computador entre em suspensão na tomada

  Saída: 0 = pronto; 3 = o código de ativação não foi aceito; outro = falha (detalhes no relatório).
  Relatório: %LOCALAPPDATA%\AlvaraRoboPrefeitura\logs\instalacao.log (sem o código de ativação).
#>
param(
    [string]$PythonInstalador,  # instalador oficial do Python 3.12 que veio dentro do .exe
    [string]$Codigo,            # arquivo temporário com o código de ativação (apagado logo depois de ler)
    [string]$Log,
    [switch]$SemSuspensao
)
$ErrorActionPreference = 'Continue'
$Raiz = Split-Path -Parent $PSScriptRoot
$Venv = Join-Path $Raiz '.venv'
$Py   = Join-Path $Venv 'Scripts\python.exe'
if (-not $Log) { $Log = Join-Path $env:LOCALAPPDATA 'AlvaraRoboPrefeitura\logs\instalacao.log' }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Log) | Out-Null
$env:PYTHONIOENCODING = 'utf-8'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Registrar([string]$t) {
    Add-Content -LiteralPath $Log -Value "$(Get-Date -Format 'dd/MM/yyyy HH:mm:ss') $t" -Encoding UTF8
}
function Rodar {
    param([string]$Exe, [string[]]$Argumentos, [string]$Entrada)
    if ($PSBoundParameters.ContainsKey('Entrada')) { $saida = $Entrada | & $Exe @Argumentos 2>&1 }
    else { $saida = & $Exe @Argumentos 2>&1 }
    $codigoSaida = $LASTEXITCODE
    foreach ($linha in @($saida)) { if ("$linha".Trim()) { Registrar "    $linha" } }
    return $codigoSaida
}
function Falha([string]$t, [int]$codigoSaida = 1) {
    Registrar "ERRO: $t"
    exit $codigoSaida
}
function Achar-Python312 {
    $candidatos = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'),
        (Join-Path $env:ProgramFiles 'Python312\python.exe')
    )
    foreach ($c in $candidatos) { if (Test-Path -LiteralPath $c) { return $c } }
    try {
        $p = & py -3.12 -c "import sys; print(sys.executable)" 2>$null
        if ($LASTEXITCODE -eq 0 -and $p -and (Test-Path -LiteralPath "$p".Trim())) { return "$p".Trim() }
    } catch { }
    return $null
}

Registrar "=== Preparando o Robô da Prefeitura em $Raiz (usuário $env:USERNAME) ==="

# 1. Python ----------------------------------------------------------------------------------------------
$PyBase = Achar-Python312
if (-not $PyBase) {
    if (-not ($PythonInstalador -and (Test-Path -LiteralPath $PythonInstalador))) {
        Falha 'Python 3.12 não encontrado e o instalador do Python não veio junto.'
    }
    Registrar 'Instalando o Python 3.12 (só para este usuário)...'
    $p = Start-Process -FilePath $PythonInstalador -Wait -PassThru -ArgumentList '/quiet', 'InstallAllUsers=0', `
        'PrependPath=0', 'Include_launcher=0', 'Include_test=0', 'Include_doc=0', 'Shortcuts=0'
    Registrar "  o instalador do Python terminou (código $($p.ExitCode))"
    $PyBase = Achar-Python312
    if (-not $PyBase) { Falha 'O Python foi instalado, mas não foi encontrado.' }
}
Registrar "Python: $PyBase"

# 2. Ambiente e bibliotecas ------------------------------------------------------------------------------
if (Test-Path -LiteralPath $Py) {
    if ((Rodar $Py @('-c', 'import sys')) -ne 0) {
        Registrar 'O ambiente antigo não abre: recriando'
        Remove-Item -LiteralPath $Venv -Recurse -Force -ErrorAction SilentlyContinue
    }
}
if (-not (Test-Path -LiteralPath $Py)) {
    Registrar 'Criando o ambiente do robô (.venv)...'
    if ((Rodar $PyBase @('-m', 'venv', $Venv)) -ne 0) { Falha 'Não consegui criar o ambiente do robô (.venv).' }
}
Registrar 'Instalando as bibliotecas (precisa de internet)...'
$null = Rodar $Py @('-m', 'pip', 'install', '--disable-pip-version-check', '-q', '--upgrade', 'pip')
if ((Rodar $Py @('-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', (Join-Path $Raiz 'requirements.txt'))) -ne 0) {
    Falha 'Não consegui instalar as bibliotecas. Confira a internet e rode o instalador de novo.'
}

# 3. Navegador -------------------------------------------------------------------------------------------
Registrar 'Preparando o navegador do robô (na primeira vez baixa cerca de 150 MB)...'
if ((Rodar $Py @('-m', 'playwright', 'install', 'chromium')) -ne 0) {
    Falha 'Não consegui preparar o navegador do robô. Confira a internet e rode o instalador de novo.'
}

# 4. Ativação --------------------------------------------------------------------------------------------
$codigoAtivacao = ''
if ($Codigo -and (Test-Path -LiteralPath $Codigo)) {
    $codigoAtivacao = ([string](Get-Content -LiteralPath $Codigo -Raw -Encoding UTF8)).Trim()
    Remove-Item -LiteralPath $Codigo -Force -ErrorAction SilentlyContinue
}
if ($codigoAtivacao) {
    Registrar 'Ativando este computador com o código digitado...'
    Push-Location $Raiz
    $r = Rodar $Py @('-m', 'robo', 'ativar') $codigoAtivacao
    Pop-Location
    if ($r -ne 0) { Falha 'O código de ativação não foi aceito.' 3 }
    Registrar 'Computador ativado.'
}

# 5. Energia ---------------------------------------------------------------------------------------------
if ($SemSuspensao) {
    $null = Rodar 'powercfg.exe' @('/change', 'standby-timeout-ac', '0')
    Registrar 'Suspensão automática desligada na tomada (a tela ainda apaga normalmente).'
}

Registrar '=== Pronto ==='
exit 0
