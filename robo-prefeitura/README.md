# Robô da Prefeitura de Teresina

Programa que roda num computador do escritório e busca as taxas das empresas no **Portal THE 4**
(Extrato/Guia), para a tela **Taxas** do Alexandre Alvarás.

**O que ele faz:** pega a próxima busca pedida no sistema, entra no portal numa sessão nova e anônima,
escolhe o cadastro **Empresa** certo (CNPJ e inscrição), confere os **Dados Empresa**, lê o **Extrato/Guia**
(todas as páginas) e entrega os lançamentos ao sistema, que importa ou separa para revisão.

**O que ele nunca faz:** pagar, parcelar, emitir guia, marcar como paga, excluir taxa, enviar algo ao
cliente, contornar CAPTCHA ou tentar de novo uma senha recusada.

## Segurança

- A senha de cada empresa é digitada no sistema pelo administrador e **trancada no navegador** com a chave
  pública deste robô. Só este computador abre, na hora de entrar no portal.
- A chave privada fica trancada em `%LOCALAPPDATA%\AlvaraRoboPrefeitura`, com a chave do cofre do Windows.
  O robô fala com o banco por funções próprias, com um token que o banco guarda só como hash.
- A senha só é preenchida depois de conferir que a página é `https://portal.teresina.pi.gov.br`.
- Nada de senha, token, cookies, capturas de tela ou documentos fiscais em logs ou arquivos.
  Log: `%LOCALAPPDATA%\AlvaraRoboPrefeitura\logs\robo.log`.

## Uso (dois cliques, nesta pasta)

| Arquivo | Para quê |
|---|---|
| `instalar-robo` | Só em computador novo: prepara o Python, os pacotes e o navegador. |
| `ativar-robo` | Ativa este computador com o código de **Configurações → Prefeitura (taxas) → Ativar o robô**. |
| `iniciar-robo` | Deixa o robô ligado esperando as buscas (navegador escondido). Fechar a janela desliga. |
| `acompanhar-robo` | Igual, mas mostrando o navegador: para homologar e acompanhar. |
| `calibrar-robo` | Abre o portal para **você** entrar; guarda o “esqueleto” das telas (números mascarados) em `calibragem/`. |

Linha de comando: `.venv\Scripts\python.exe -m robo ativar|rodar [--ver] [--uma-vez]|calibrar|status`.

## Se o portal mudar

Os textos e rótulos do portal estão em `robo/selectors.py`. Para ajustar sem mexer no código, copie
`config/seletores.example.json` para `config/seletores.json` e deixe só o que mudou. Quando uma tela não
aparece como esperado, a busca falha com a **etapa** em que parou (Histórico → Buscas na Prefeitura).

## Testes

`.venv\Scripts\python.exe -m pytest` — portal simulado em `tests/mock_portal.py` (endereço `.invalid`,
dados fictícios), inclusive o cenário da gravação: exercício 2026 importa TAXA LICENCA OPERACAO parcela 3
(R$ 601,50) e TLFF parcela 1 (R$ 148,81), total R$ 750,31; a parcela 4 de 2027 fica de fora.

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

**Para a etapa 3:** num sábado, o portal respondeu "Data do cálculo deve ser um dia útil." ao pedir a guia.
A emissão de guia (PDF) não está neste robô.
