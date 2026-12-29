# Controle de Estoque Kapplan — GitHub Pages + Apps Script + Planilha

Sistema web multioperador de controle de estoque de materiais elétricos da Kapplan.
Vários operadores usam o mesmo link, no celular ou no computador, e tudo grava
direto na planilha do Google **"Kapplan — Controle de Estoque"**
(conta `kapplancontrole@gmail.com`), que é o banco de dados visível do sistema.

## Arquitetura

```
Operador (celular/PC)
   │  abre a tela
   ▼
GitHub Pages — index.html
https://kapplancontrole-max.github.io/Kapplan_Estoque/
   │  fetch POST JSON {acao, dados}  (Content-Type text/plain, sem preflight)
   ▼
Google Apps Script — Codigo.gs (API JSON, doPost)
   │  lê/grava com LockService
   ▼
Planilha "Kapplan — Controle de Estoque" (banco de dados)
```

- **Front-end:** `index.html` na raiz deste repositório, publicado pelo
  **GitHub Pages** (já ativo na branch `main`):
  https://kapplancontrole-max.github.io/Kapplan_Estoque/
- **Backend:** `Codigo.gs` publicado como **App da Web** do Apps Script.
  Recebe `POST {acao, dados}` e devolve JSON
  (`{ok:true, dados}` ou `{ok:false, erro}`).
- **Banco:** a planilha, nas abas `Materiais`, `OSs`, `Responsaveis`,
  `Movimentacoes` e, para o fluxo de requisição, `Requisicoes`,
  `ItensRequisicao`, `OrdensCompra` e `ItensOrdemCompra` (criadas sozinhas
  pelo código na primeira vez que forem necessárias) — **não renomeie abas
  nem cabeçalhos**:
  `Materiais` (Codigo, Descricao, Unidade, PrecoUnitario, EstoqueMinimo, SaldoAtual,
  FotoURL, Local), `OSs` (CodigoOS, ClienteLocal, Status, DataAbertura, DataFechamento,
  FechadaPor, Reaberturas), `Responsaveis` (Codigo, Nome, Funcao, Ativo) e
  `Movimentacoes` (ID, DataHora, Tipo, CodigoMaterial, Descricao, Quantidade, CodigoOS,
  ResponsavelRetirada, LancadoPor, MotivoObs, LancamentoOriginalID, PrecoUnitario, ValorTotal).

## O sistema

- **Tela inicial enxuta:** três botões grandes — **Entrada / Saída / OSs** — e a
  lista de saldo com busca (busca também pelo local onde o material fica guardado;
  foto do item atrás de botão discreto, quando houver).
- **Menu Mais:** Devolução, Histórico (com estorno) e Cadastros.
- **Saída e devolução** exigem código de OS aberta + responsável.
- **OS** mostra o consumo líquido item a item e o custo total pelos preços do
  catálogo; fechar a OS trava as movimentações; reabrir registra quem e o motivo.
- **Histórico auditável:** nada é apagado — correção é estorno vinculado, com
  motivo obrigatório.
- **Saldo** é recalculado das movimentações e gravado na coluna `SaldoAtual`.
- Escritas com trava (`LockService`): dois operadores lançando ao mesmo tempo
  não colidem. OS fechada recusa saída/devolução/estorno e saída sem saldo é recusada.

### Requisição, separação e ordem de compra

Quem faz as aquisições lança a OS já com o que a obra precisa; o estoque separa;
o que faltar vira compra — sem lançamento manual de saída para esse caminho
(a saída direta continua existindo para o dia a dia):

1. **Lançar OS** (botão na tela inicial): código, cliente/local e a lista de
   materiais requisitados. A OS nasce **Pendente de verificação**.
2. **Separação**: o operador do estoque abre a OS, toca em **Separar materiais**
   e confirma quanto achou de cada item (a tela sugere o menor entre pedido e
   saldo, mostrando saldo e local). Ao validar:
   - o separado **baixa do estoque e entra como saída para a OS**
     (movimentação normal, auditável, com o separador como responsável);
   - o que faltou gera automaticamente uma **Ordem de Compra** vinculada à OS,
     com quantidades faltantes e valor estimado pelos preços do catálogo;
   - a OS passa a **Aguardando compra** (se faltou algo) ou **Separada**
     (se o estoque atendeu tudo).
3. **Compras** (botão na tela inicial, com contador de pendentes): lista o que
   comprar por OS, com o total que falta. Ao receber, registre as quantidades
   recebidas (parcial pode) e, se quiser, o preço unitário real — ele atualiza
   o catálogo. O recebimento lança a **entrada** no estoque e em seguida a
   **saída para a OS**; quando a ordem completa, fecha como **Recebida** e a
   OS volta a **Separada**.

Validações no servidor: não separa mais que o pedido nem mais que o saldo;
requisição só é separada uma vez; recebimento não passa do faltante da ordem;
OS fechada não aceita separação nem recebimento.

## Arquivos deste repositório

| Arquivo | O que é |
|---|---|
| `index.html` | A tela do sistema, publicada no GitHub Pages; chama a API via `fetch` |
| `Codigo.gs` | Backend Apps Script: API JSON (`doPost`) sobre a planilha — validações, saldo, OS, estorno |
| `Pagina.html` | Alternativa: a mesma tela servida direto pelo Apps Script (`doGet`), sem GitHub Pages |
| `appsscript.json` | Manifesto: App da Web executando como proprietário, acesso por link, fuso `America/Sao_Paulo` |
| `.clasp.json.example` | Modelo da configuração do clasp — copie para `.clasp.json` e cole seu `scriptId` |
| `.claspignore` | Impede o clasp de subir `index.html`/docs para o Apps Script |
| `.gitignore` | Mantém o `.clasp.json` local fora do GitHub |

## Publicação (passo a passo)

### 1. Publicar o backend (Apps Script como App da Web)

Pré-requisitos: Node.js instalado e a API do Apps Script ativada na conta
(em script.google.com → Configurações → "API do Google Apps Script" ligada).

```
npm install -g @google/clasp   # uma vez só
clasp login                    # login na conta kapplancontrole@gmail.com
```

Ligue a pasta ao projeto Apps Script — dois caminhos:

- **Criar o projeto já ligado à planilha** (o clasp gera o `.clasp.json` sozinho):
  ```
  clasp create --type sheets --title "Controle de Estoque Kapplan" --parentId 1rAONS6cewJ_ciZRwW7j1mtWXNDIi2PpGsKVaz252H0g
  ```
- **Usar um projeto já criado** (pela planilha: Extensões → Apps Script; o ID fica
  em Configurações do projeto → ID do script): copie o modelo e cole o ID:
  ```
  cp .clasp.json.example .clasp.json
  ```

Envie o código e implante:

```
clasp push
clasp deploy --description "v1"
```

Na primeira vez o Google pede autorização da conta proprietária — aceite.
A implantação roda **como proprietário** (`USER_DEPLOYING`) e com acesso
**qualquer pessoa com o link** (`ANYONE_ANONYMOUS`), conforme o `appsscript.json`.
Copie a **URL do App da Web** (termina em `/exec`) — é ela que liga o front ao backend.
Confira implantações com `clasp deployments`; para abrir o editor: `clasp open`.

> Sem clasp também dá: abra a planilha na conta `kapplancontrole@gmail.com` →
> **Extensões → Apps Script**, cole o `Codigo.gs`, crie o HTML **`Pagina`** com o
> conteúdo de `Pagina.html`, e **Implantar → Nova implantação → App da Web** com
> *Executar como:* **Eu** e *Quem pode acessar:* **Qualquer pessoa**. Copie a URL `/exec`.

### 2. Ligar o front à API

No topo do script do `index.html`, cole a URL copiada:

```js
var CONFIG = {
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/XXXX/exec"
};
```

Enquanto estiver `COLE_AQUI_A_URL_DO_APPS_SCRIPT`, a tela mostra um aviso
explicando que falta colar a URL — nada quebra.

### 3. Publicar o front (GitHub Pages)

```
git add index.html
git commit -m "Liga o front à API do Apps Script"
git push
```

O GitHub Pages já está ativo na branch `main`, então em ~1 minuto a tela abre em
**https://kapplancontrole-max.github.io/Kapplan_Estoque/** — é esse o link dos
operadores (vale salvar nos favoritos do celular de cada um).

### Atualizar depois

- **Mudou a tela** (`index.html`): commit + push. O Pages atualiza sozinho.
- **Mudou o backend** (`Codigo.gs`/`Pagina.html`): `clasp push` e depois
  ```
  clasp redeploy <ID_DA_IMPLANTACAO> --description "o que mudou"
  ```
  O `redeploy` na **mesma implantação** mantém a mesma URL `/exec`, então o
  `index.html` não precisa mudar. (`clasp push` sozinho atualiza o código no
  editor, mas a API publicada só muda depois do redeploy.)
  > **Atualizando pelo editor (sem clasp):** cole o `Codigo.gs` novo, salve e
  > vá em **Implantar → Gerenciar implantações → editar (lápis) na implantação
  > existente → Versão: Nova versão → Implantar**. Editar a implantação
  > existente mantém a **mesma URL `/exec`**; criar uma "Nova implantação"
  > gera URL nova e aí é preciso trocar o `APPS_SCRIPT_URL` no `index.html`.

## Primeiro uso

1. Abra o link do GitHub Pages, vá em **Mais → Cadastros** e cadastre os
   responsáveis (quem retira material e quem lança no sistema).
2. Cada operador seleciona o próprio nome em **"Quem lança"** no topo — o
   navegador lembra a escolha naquele aparelho.
3. Faça o levantamento: lance **Entrada** com a quantidade contada de cada item
   (o catálogo já tem os itens e valores unitários; saldo começa zerado).
   Se informar preço unitário na entrada, ele atualiza o catálogo.
4. Abra as OSs em **OSs → + Abrir nova OS** e lance as saídas por código de OS.

## Segurança — leia antes de divulgar o link

- **Quem tiver o link acessa.** Não há senha: a página do GitHub Pages é pública
  e a API roda como a conta proprietária (`kapplancontrole@gmail.com`), aceitando
  qualquer chamada com a URL `/exec`. Trate os links como chave: passe só para os
  operadores e não publique em lugar aberto. (O repositório sendo público, a URL
  da API fica visível no `index.html` — se isso incomodar, torne o repositório
  privado; o Pages continua funcionando nos planos que permitem.)
- **Operador se identifica selecionando o nome**, sem login. A auditoria
  (quem lançou, quem retirou, quem fechou/reabriu, motivo do estorno) vale pela
  seleção feita na tela — é controle de confiança da equipe, não autenticação.
- Se o link vazar, gere uma nova implantação (nova URL `/exec`), atualize o
  `APPS_SCRIPT_URL` no `index.html`, faça push e arquive a implantação antiga em
  **Implantar → Gerenciar implantações**.
- A planilha continua sendo a fonte da verdade: dá para conferir tudo nela,
  e o histórico de versões do Google Drive protege contra edição acidental.

## Como testar

1. Cadastre um responsável e selecione-o em "Quem lança".
2. Entrada de um item (ex.: 10 un) → o saldo na tela inicial sobe e a aba
   `Movimentacoes` ganha a linha; `SaldoAtual` na aba `Materiais` acompanha.
3. Abra uma OS de teste e lance uma saída → consumo e custo total aparecem na OS.
4. Tente sair mais do que o saldo → o sistema recusa avisando o saldo.
5. Feche a OS → saída/devolução/estorno nela são recusados; reabra com motivo
   e confira o registro na coluna `Reaberturas`.
6. No Histórico, filtre pela OS e estorne parte da saída com motivo → saldo e
   consumo voltam, e o estorno aparece vinculado ao lançamento original.
7. Abra o mesmo link em outro aparelho/navegador e lance ao mesmo tempo —
   os dois lançamentos entram sem se atropelar.
8. Fluxo completo: **Lançar OS** pedindo mais do que o saldo de um item →
   OS nasce "Pendente de verificação"; abra a OS e **Separar materiais**
   confirmando o que tem → o separado vira saída, o faltante gera a ordem em
   **Compras** e a OS fica "Aguardando compra"; registre o recebimento na
   ordem → entrada + saída caem no histórico, a ordem fecha "Recebida" e a
   OS volta a "Separada" com o consumo completo.
