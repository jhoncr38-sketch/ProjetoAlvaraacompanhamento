#Requires -Version 5.1
<#
  Desliga o Robô da Prefeitura antes de trocar ou remover os arquivos (instalador, atualização e desinstalador).

  1. Pede para desligar (arquivo parar.flag): o robô termina a tarefa atual e desliga.
  2. Espera até 3 minutos. Se ainda estiver ligado, encerra o programa do robô.

  A ativação (pasta %LOCALAPPDATA%\AlvaraRoboPrefeitura) fica: reinstalar não pede código de novo.
  Para tirar o acesso deste computador, desative o robô no sistema (Configurações → Prefeitura).
#>
param([int]$EsperarSegundos = 180)
$Dados = Join-Path $env:LOCALAPPDATA 'AlvaraRoboPrefeitura'
$Flag  = Join-Path $Dados 'parar.flag'

function Test-RoboLigado {
    $m = $null
    try {
        if ([System.Threading.Mutex]::TryOpenExisting('Local\AlvaraRoboPrefeitura', [ref]$m)) {
            $m.Dispose()
            return $true
        }
    } catch [System.UnauthorizedAccessException] { return $true }
    return $false
}

if (Test-RoboLigado) {
    New-Item -ItemType Directory -Force -Path $Dados | Out-Null
    Set-Content -LiteralPath $Flag -Value 'parar' -Encoding ASCII
    $fim = (Get-Date).AddSeconds($EsperarSegundos)
    while ((Test-RoboLigado) -and ((Get-Date) -lt $fim)) { Start-Sleep -Seconds 1 }
    if (Test-RoboLigado) {
        Get-CimInstance Win32_Process -Filter "Name = 'python.exe' OR Name = 'pythonw.exe'" |
            Where-Object { $_.CommandLine -match '-m\s+robo\s+(servico|rodar)' } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 2
    }
}
Remove-Item -LiteralPath $Flag -ErrorAction SilentlyContinue
exit 0
