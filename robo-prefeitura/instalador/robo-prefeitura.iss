; Instalador do Robô da Prefeitura (Inno Setup 6).
; Não compile à mão: use gerar-instalador.bat, que separa os arquivos e passa
; StageDir, PythonExe, AppVersion, OutputDir e SiteUrl.
;
; Instala só para o usuário do Windows que rodar (sem pedir senha de administrador), em
; %LOCALAPPDATA%\Programs\Robo da Prefeitura. A ativação fica em %LOCALAPPDATA%\AlvaraRoboPrefeitura
; (atualizar ou reinstalar não pede código de novo).
;
; Parâmetros:
;   /FROMUPDATER=1  chamado pela atualização automática (sem telas; liga o robô no fim)
;   /TESTE=1        instalação de teste: sem atalhos, sem início automático e sem ligar o robô

#define AppName "Robô da Prefeitura"
#define DataDir "{localappdata}\AlvaraRoboPrefeitura"

[Setup]
AppId={{5E7B1C3A-9F2D-4C6B-8A1E-3D7F2B9C4A61}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Alexandre Alvarás
VersionInfoVersion={#AppVersion}
DefaultDirName={userpf}\Robo da Prefeitura
DisableDirPage=yes
UsePreviousAppDir=yes
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=Instalar-Robo-Prefeitura
SetupIconFile={#StageDir}\instalador\robo-prefeitura.ico
UninstallDisplayIcon={app}\instalador\robo-prefeitura.ico
UninstallDisplayName={#AppName}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
CloseApplications=no
RestartApplications=no

[Languages]
Name: "ptbr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Messages]
ptbr.WelcomeLabel2=Este assistente vai instalar o [name] neste computador.%n%nO robô entra no portal da Prefeitura de Teresina quando alguém pede no sistema (tela Taxas): busca as taxas, emite o extrato e a guia. Ele trabalha em segundo plano e mostra um ícone ao lado do relógio.%n%nTenha à mão o código de ativação: no sistema, Configurações → Prefeitura (taxas) → Ativar o robô.
ptbr.FinishedLabel=O [name] foi instalado e já está ligado.%n%nProcure o ícone ao lado do relógio (se não aparecer, clique na setinha ^). Ele liga sozinho sempre que você entrar no Windows e se atualiza sozinho.

[Tasks]
Name: "semsuspensao"; Description: "Impedir que o computador entre em suspensão quando estiver na tomada (recomendado: o robô só trabalha com o computador acordado)"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#PythonExe}"; DestDir: "{tmp}"; DestName: "python-instalador.exe"; Flags: deleteafterinstall
; usado antes de copiar os arquivos, para desligar um robô que já esteja ligado
Source: "{#StageDir}\instalador\desinstalar.ps1"; Flags: dontcopy

[InstallDelete]
Type: filesandordirs; Name: "{app}\robo\__pycache__"

[Icons]
Name: "{group}\Robô da Prefeitura"; Filename: "{app}\.venv\Scripts\pythonw.exe"; Parameters: "-m robo servico"; WorkingDir: "{app}"; IconFilename: "{app}\instalador\robo-prefeitura.ico"; Check: not IsTest
Name: "{group}\Ativar este computador"; Filename: "{app}\.venv\Scripts\pythonw.exe"; Parameters: "-m robo ativar --janela"; WorkingDir: "{app}"; IconFilename: "{app}\instalador\robo-prefeitura.ico"; Check: not IsTest
Name: "{group}\Calibrar o robô"; Filename: "{app}\calibrar-robo.bat"; WorkingDir: "{app}"; IconFilename: "{app}\instalador\robo-prefeitura.ico"; Check: not IsTest
Name: "{group}\Abrir o sistema"; Filename: "{#SiteUrl}/taxas"; IconFilename: "{app}\instalador\robo-prefeitura.ico"; Check: not IsTest
Name: "{group}\Desinstalar o robô"; Filename: "{uninstallexe}"; Check: not IsTest
Name: "{userstartup}\Robô da Prefeitura"; Filename: "{app}\.venv\Scripts\pythonw.exe"; Parameters: "-m robo servico"; WorkingDir: "{app}"; IconFilename: "{app}\instalador\robo-prefeitura.ico"; Check: not IsTest

[Run]
; o robô é ligado no [Code] (StartRobot), depois da preparação: entradas do [Run] sem "postinstall" rodam
; antes de ssPostInstall, quando o ambiente (.venv) ainda nem existe na primeira instalação
Filename: "{#SiteUrl}/taxas"; Description: "Abrir o sistema"; Flags: postinstall shellexec skipifsilent nowait unchecked
Filename: "{#DataDir}\logs\instalacao.log"; Description: "Ver o relatório da instalação"; Flags: postinstall shellexec skipifsilent nowait unchecked

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\instalador\desinstalar.ps1"""; Flags: runhidden waituntilterminated; RunOnceId: "DesligarRobo"

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
var
  KeyPage: TInputQueryWizardPage;
  SetupResult: Integer;

function IsTest(): Boolean;
begin
  Result := ExpandConstant('{param:TESTE|0}') = '1';
end;

function FromUpdater(): Boolean;
begin
  Result := ExpandConstant('{param:FROMUPDATER|0}') = '1';
end;

function IsActivated(): Boolean;
begin
  Result := FileExists(ExpandConstant('{#DataDir}\robo.json'));
end;

function ShouldStartRobot(): Boolean;
begin
  { liga o robô no fim: também quando só a ativação falhou (o ícone mostra "Falta ativar") e sempre na
    atualização automática (o ambiente anterior continua lá) }
  Result := (not IsTest()) and ((SetupResult = 0) or (SetupResult = 3) or FromUpdater());
end;

function CleanCode(Value: String): String;
var
  I: Integer;
  C: Char;
begin
  Result := '';
  for I := 1 to Length(Value) do
  begin
    C := Value[I];
    if ((C >= '0') and (C <= '9')) or ((C >= 'A') and (C <= 'Z')) or ((C >= 'a') and (C <= 'z')) then
      Result := Result + Uppercase(C);
  end;
end;

function InitializeSetup(): Boolean;
begin
  SetupResult := -1;
  Result := True;
end;

procedure InitializeWizard;
begin
  KeyPage := CreateInputQueryPage(wpSelectTasks,
    'Ativar este computador',
    'Código de ativação do robô',
    'No sistema, abra Configurações → Prefeitura (taxas) e clique em "Ativar o robô". Digite abaixo o código ' +
    'de 8 letras e números que aparecer. Ele vale por pouco tempo e só pode ser usado uma vez.' + #13#10#13#10 +
    'Se já existe um robô ativado em outro computador, ele será desativado e as senhas da Prefeitura das ' +
    'empresas precisarão ser configuradas de novo.');
  KeyPage.Add('Código de ativação (ex.: ABCD-EFGH):', False);
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { este computador já está ativado (atualização ou reinstalação): não pede código }
  Result := (PageID = KeyPage.ID) and IsActivated();
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = KeyPage.ID) and (Length(CleanCode(KeyPage.Values[0])) <> 8) then
  begin
    MsgBox('O código de ativação tem 8 letras e números (ex.: ABCD-EFGH). Gere um no sistema, em ' +
      'Configurações → Prefeitura (taxas) → Ativar o robô.', mbError, MB_OK);
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Rc: Integer;
begin
  { desliga o robô que estiver ligado (ele termina a tarefa atual) antes de trocar os arquivos }
  WizardForm.PreparingLabel.Caption := 'Desligando o robô, se estiver ligado (ele termina a tarefa atual)...';
  ExtractTemporaryFile('desinstalar.ps1');
  Exec('powershell.exe', '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' +
    ExpandConstant('{tmp}\desinstalar.ps1') + '"', '', SW_HIDE, ewWaitUntilTerminated, Rc);
  Result := '';
end;

procedure RunSetupScript();
var
  Params, CodeFile, LogFile, Code: String;
  Lines: TArrayOfString;
begin
  LogFile := ExpandConstant('{#DataDir}\logs\instalacao.log');
  ForceDirectories(ExtractFileDir(LogFile));
  Params := '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' +
    ExpandConstant('{app}\instalador\instalar.ps1') + '"' +
    ' -PythonInstalador "' + ExpandConstant('{tmp}\python-instalador.exe') + '"' +
    ' -Log "' + LogFile + '"';
  if WizardIsTaskSelected('semsuspensao') and not IsTest() then
    Params := Params + ' -SemSuspensao';
  Code := '';
  if (not IsActivated()) and (not WizardSilent()) then
    Code := CleanCode(KeyPage.Values[0]);
  CodeFile := ExpandConstant('{tmp}\ativacao.txt');
  if Code <> '' then
  begin
    { o código vai por arquivo temporário (o script apaga logo depois de ler), nunca pela linha de comando }
    SetArrayLength(Lines, 1);
    Lines[0] := Code;
    SaveStringsToUTF8File(CodeFile, Lines, False);
    Params := Params + ' -Codigo "' + CodeFile + '"';
  end;
  WizardForm.StatusLabel.Caption := 'Preparando o robô: Python, bibliotecas e navegador...';
  WizardForm.FilenameLabel.Caption := 'Na primeira instalação isso pode levar alguns minutos (precisa de internet).';
  WizardForm.ProgressGauge.Style := npbstMarquee;
  if not Exec('powershell.exe', Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, SetupResult) then
    SetupResult := -1;
  WizardForm.ProgressGauge.Style := npbstNormal;
  DeleteFile(CodeFile);
end;

procedure StartRobot();
var
  Rc: Integer;
begin
  if not ShouldStartRobot() then
    exit;
  if Exec(ExpandConstant('{app}\.venv\Scripts\pythonw.exe'), '-m robo servico', ExpandConstant('{app}'),
    SW_SHOWNORMAL, ewNoWait, Rc) then
    Log('Robô ligado')
  else
    Log(Format('Não consegui ligar o robô (código %d)', [Rc]));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  LogFile: String;
begin
  if CurStep = ssPostInstall then
  begin
    RunSetupScript();
    LogFile := ExpandConstant('{#DataDir}\logs\instalacao.log');
    Log(Format('Preparação do robô terminou com o código %d (detalhes em %s)', [SetupResult, LogFile]));
    StartRobot();
    if FromUpdater() or IsTest() then
      exit;
    if SetupResult = 3 then
      SuppressibleMsgBox('O robô foi instalado, mas o código de ativação não foi aceito (ele vale por pouco ' +
        'tempo e só pode ser usado uma vez).' + #13#10#13#10 +
        'Gere um código novo no sistema e ative pelo ícone ao lado do relógio: botão direito → ' +
        'Ativar este computador.', mbInformation, MB_OK, IDOK)
    else if SetupResult <> 0 then
      SuppressibleMsgBox('Não foi possível terminar de preparar o robô (código ' + IntToStr(SetupResult) + ').' + #13#10#13#10 +
        'Confira a internet e rode o instalador de novo.' + #13#10 + 'Detalhes em: ' + LogFile,
        mbError, MB_OK, IDOK);
  end;
end;
