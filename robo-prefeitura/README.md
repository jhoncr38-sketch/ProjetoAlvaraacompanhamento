# Robô da Prefeitura de Teresina

Programa que roda num computador do escritório e busca as taxas das empresas no **Portal THE 4**
(Extrato/Guia), para a tela **Taxas** do Alexandre Alvarás.

**O que ele faz:** pega a próxima tarefa pedida no sistema e entra no portal numa sessão nova e anônima.
Escolhe o cadastro **Empresa** certo (CNPJ e inscrição) e confere os **Dados Empresa**. Depois, conforme a tarefa:
- **busca:** lê o **Extrato/Guia** (todas as páginas) e entrega os lançamentos ao sistema, que importa ou
  separa para revisão;
- **prévia da guia:** marca no extrato só as taxas escolhidas e lê o resumo "Selecionado" (quantidade, total,
  emolumento). Não emite nada;
- **emissão da guia** (só depois que alguém confirma a prévia no sistema): faz a prévia de novo e, se os valores
  forem exatamente os confirmados, clica **uma vez** em "Emitir Guia" e entrega o PDF ao sistema;
- **extrato:** sem marcar nenhuma linha, clica **uma vez** em "Extrato Débito" e entrega o PDF ao sistema.

**O que ele nunca faz:** pagar, parcelar, emitir guia sem confirmação, clicar duas vezes em "Emitir Guia",
clicar em "Extrato Débito" fora da tarefa de extrato, marcar como paga, excluir taxa, enviar algo ao cliente,
contornar CAPTCHA ou tentar de novo uma senha recusada.

## Segurança

- A senha de cada empresa é digitada no sistema pelo administrador e **trancada no navegador** com a chave
  pública deste robô. Só este computador abre, na hora de entrar no portal.
- A chave privada fica trancada em `%LOCALAPPDATA%\AlvaraRoboPrefeitura`, com a chave do cofre do Windows.
  O robô fala com o banco por funções próprias, com um token que o banco guarda só como hash.
- A senha só é preenchida depois de conferir que a página é `https://portal.teresina.pi.gov.br`.
- Nada de senha, token, cookies, capturas de tela ou documentos fiscais em logs ou arquivos.
  Log: `%LOCALAPPDATA%\AlvaraRoboPrefeitura\logs\robo.log`.
- O PDF da guia vai direto da memória para o banco (guardado privado, só a equipe baixa pelo sistema).
  O download do navegador fica numa pasta temporária, apagada quando a sessão fecha.

## Guia (Etapa 3)

1. Na tela Taxas, alguém escolhe taxas da Prefeitura da **mesma empresa e inscrição** e pede **Emitir guia**.
2. O robô faz a **prévia** e o sistema mostra o que o portal calculou.
3. A pessoa confere e confirma. O robô entra de novo, confere se nada mudou e só então clica em "Emitir Guia".

Resultados possíveis:
- **mudou:** os valores do portal mudaram desde a prévia (juros do dia, por exemplo). Nada foi emitido e
  aparece uma prévia nova para confirmar;
- **pendente:** o portal recusou, por exemplo "Data do cálculo deve ser um dia útil.". Nada foi gerado. Em
  sábado e domingo o robô nem abre o portal para emitir;
- **incerta:** clicou, mas não chegou o PDF a tempo, ou chegou um arquivo que não é PDF. Alguém confere no
  portal antes de emitir de novo; o robô nunca clica uma segunda vez sozinho;
- **conferir:** o PDF chegou, mas o robô não achou nele o CNPJ (ou a inscrição) e o total (ou os códigos). Fica
  guardado para alguém abrir e aceitar.

Por enquanto, as taxas da guia precisam estar na primeira página do extrato (o portal mostra 100 por página).

## Extrato oficial

Na tela Taxas, o cabeçalho de cada empresa com senha da Prefeitura tem **Emitir extrato**. O robô entra no
portal, abre Extrato/Guia, confere o CNPJ e clica uma vez em "Extrato Débito". Funciona em qualquer dia. O PDF
fica guardado no sistema (**Abrir extrato**) e nada muda nas taxas.

Resultados possíveis:
- **emitido:** o PDF chegou e mostra o CNPJ ou a inscrição da empresa;
- **conferir:** o PDF chegou, mas o robô não achou o CNPJ nem a inscrição no texto: alguém abre e confere;
- **falhou:** o portal mostrou um aviso de erro, não devolveu o PDF em 90 segundos, ou mandou um arquivo que
  não é PDF. É só pedir de novo (o extrato não tem efeito no portal).

## Instalador (para o computador do escritório)

Como o robô do SIAT: um `Instalar-Robo-Prefeitura.exe` que se baixa pelo sistema
(**Configurações → Prefeitura (taxas) → Baixar o robô**).

**Instalar:**
1. Abra o instalador. O Windows pode avisar “O Windows protegeu o computador”: clique em **Mais informações →
   Executar assim mesmo** (o programa não tem assinatura paga).
2. Na tela **Ativar este computador**, digite o código de **Configurações → Prefeitura (taxas) → Ativar o robô**.
   Computador já ativado não pede código.
3. No fim, o robô já está ligado: ícone ao lado do relógio. Ele liga sozinho quando o usuário entra no Windows.

Não pede senha de administrador: instala só para o usuário do Windows que rodar, em
`%LOCALAPPDATA%\Programs\Robo da Prefeitura`. Leva o Python 3.12 dentro e, na primeira vez, baixa as bibliotecas
e o navegador (precisa de internet, cerca de 2 minutos). Relatório: `%LOCALAPPDATA%\AlvaraRoboPrefeitura\logs\instalacao.log`.

**O ícone ao lado do relógio** muda de cor:

| Cor | Significado |
|---|---|
| Verde | Ligado, esperando pedidos do sistema |
| Azul | Trabalhando numa tarefa da Prefeitura |
| Laranja | Sem conexão com o sistema, atualizando ou desligando |
| Vermelho | Precisa de você: ativar este computador (ou o robô foi desativado no sistema) |

Menu do botão direito: abrir o sistema, **mostrar o navegador nas tarefas** (para acompanhar), ativar este
computador, calibrar, ver o registro, procurar atualização e desligar. Desligar sempre espera a tarefa atual terminar.

**Atualizar:** é automático. O robô procura versão nova ao ligar e a cada 30 minutos nas Releases do GitHub
(repositório do sistema, Release `robo-vX.Y.Z` com o arquivo `Instalar-Robo-Prefeitura.exe`). Baixa, confere o
SHA-256 e instala quando não há tarefa em andamento; depois liga de novo sozinho.

**Desinstalar:** Configurações do Windows → Aplicativos → **Robô da Prefeitura**. A ativação fica guardada
(reinstalar não pede código). Para tirar o acesso do computador, desative o robô no sistema.

**Publicar uma versão nova:**
1. Mude `__version__` em `robo/__init__.py`.
2. Rode `gerar-instalador` (precisa do Inno Setup 6). Sai `dist\<versão>\Instalar-Robo-Prefeitura.exe` e as notas
   com o SHA-256.
3. No GitHub, crie a Release `robo-v<versão>` com esse arquivo e as notas. Os robôs instalados se atualizam e o
   botão do sistema passa a baixar a versão nova.

## Uso pela pasta (desenvolvimento)

| Arquivo | Para quê |
|---|---|
| `instalar-robo` | Só em computador novo: prepara o Python, os pacotes (com os de teste) e o navegador. |
| `ativar-robo` | Ativa este computador com o código de **Configurações → Prefeitura (taxas) → Ativar o robô**. |
| `iniciar-robo` | Deixa o robô ligado esperando as buscas (navegador escondido). Fechar a janela desliga. |
| `acompanhar-robo` | Igual, mas mostrando o navegador: para homologar e acompanhar. |
| `calibrar-robo` | Abre o portal para **você** entrar; guarda o “esqueleto” das telas (números mascarados) em `calibragem/`. |
| `gerar-instalador` | Gera o instalador (veja acima). |

Um robô por vez: com o robô instalado ligado (ícone), `iniciar-robo` e `acompanhar-robo` avisam e não ligam.

Linha de comando: `.venv\Scripts\python.exe -m robo ativar [--janela]|rodar [--ver] [--uma-vez]|servico|calibrar|status|versao`.

## Se o portal mudar

Os textos e rótulos do portal estão em `robo/selectors.py`. Para ajustar sem mexer no código, copie
`config/seletores.example.json` para `config/seletores.json` e deixe só o que mudou. Quando uma tela não
aparece como esperado, a busca falha com a **etapa** em que parou (Histórico → Buscas na Prefeitura).

## Testes

`.venv\Scripts\python.exe -m pytest` — atualização automática e robô em segundo plano em `tests/test_atualizar.py` e
`tests/test_servico.py` (sem internet nem navegador). Portal simulado em `tests/mock_portal.py` (endereço `.invalid`,
dados fictícios), inclusive o cenário da gravação: exercício 2026 importa TAXA LICENCA OPERACAO parcela 3
(R$ 601,50) e TLFF parcela 1 (R$ 148,81), total R$ 750,31; a parcela 4 de 2027 fica de fora.
A guia é testada em `tests/test_guide_flow.py`: prévia sem clique, emissão com um clique só, valores que
mudaram, "dia útil", fim de semana, sem resposta, arquivo que não é PDF, PDF em aba nova e cancelamento.
Nenhum teste fala com o portal de verdade.

## Homologação com uma empresa autorizada

1. No sistema: cadastre a empresa com CNPJ e inscrição municipal.
2. Rode `calibrar-robo`, entre você mesmo no portal e guarde as telas (acesso, selecionar cadastro,
   dados da empresa, extrato e a 2ª página). Os rótulos são ajustados a partir desses arquivos.
3. Configurações → Prefeitura (taxas) → **Ativar o robô**; rode `ativar-robo` e digite o código.
4. Na empresa, aba Taxas → **Configurar senha** (o administrador digita a senha do portal).
5. Rode `acompanhar-robo`, peça **Buscar na Prefeitura** e confira as taxas com o extrato do portal.

**Calibragem de 19/12/2026 (portal real, uma empresa):** confirmou os rótulos e a estrutura das telas, e o
portal simulado dos testes passou a imitá-la:
- campo de senha sem rótulo ligado e diálogo escondido de "Redefinir Senha" com outro campo Cpf/Cnpj;
- "Processando..." (SweetAlert) que fica na página, só transparente;
- tabelas PrimeFaces "roláveis" (o pedaço só com títulos não tem linhas);
- coluna "Insc. municipal";
- títulos de tela repetidos no menu lateral com outras maiúsculas;
- o extrato já abre com todos os débitos em aberto (o robô lê tudo e filtra os exercícios pedidos).

**Ainda não visto no portal real:** o aviso de senha errada (o robô usa o texto que o portal mostrar), a
paginação do extrato com mais de 100 débitos e a seleção com mais de 10 cadastros.

**Para a etapa 3:** num sábado, o portal respondeu "Data do cálculo deve ser um dia útil." (aviso flutuante,
toastr) ao pedir a guia. As telas guardadas mostram que:
- a linha "Selecionado: N débitos / Qtd Guias / Vlr Emolumento" só aparece com alguma linha marcada;
- a linha marcada fica com `aria-selected="true"`;
- "Emitir Guia" processa em segundo plano e depois aperta um botão escondido de download (`btnDownloadArquivo`).

**Falta ver num dia útil:** o PDF de verdade (nome, se vem como download ou numa aba, e o que vem escrito
nele) e se aparece alguma pergunta antes do PDF. Até lá, uma emissão real pode terminar como "incerta"
ou "conferir", nunca com dois cliques. Para essa calibragem: rode `calibrar-robo`, marque **uma** taxa,
clique você mesmo em "Emitir Guia" e guarde as telas que aparecerem.
