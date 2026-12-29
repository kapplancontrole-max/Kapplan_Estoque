# Controle de Estoque Kapplan — App Web (Google Apps Script)

Sistema web multioperador de controle de estoque de materiais elétricos da Kapplan.
Vários operadores usam o mesmo link, no celular ou no computador, e tudo grava
direto na planilha do Google **"Kapplan — Controle de Estoque"**
(conta `kapplancontrole@gmail.com`), que é o banco de dados visível do sistema.

- **Tela inicial enxuta:** três botões grandes — **Entrada / Saída / OSs** — e a
  lista de saldo com busca (busca também pelo local onde o material fica guardado).
- **Menu Mais:** Devolução, Histórico (com estorno) e Cadastros.
- **Saída e devolução** exigem código de OS aberta + responsável.
- **OS** mostra o consumo líquido item a item e o custo total pelos preços do
  catálogo; fechar a OS trava as movimentações; reabrir registra quem e o motivo.
- **Histórico auditável:** nada é apagado — correção é estorno vinculado, com
  motivo obrigatório.
- **Saldo** é recalculado das movimentações e gravado na coluna `SaldoAtual`.
- Escritas com trava (`LockService`): dois operadores lançando ao mesmo tempo
  não colidem. OS fechada recusa saída/devolução/estorno e saída sem saldo é recusada.

## Arquivos deste repositório

| Arquivo | O que é |
|---|---|
| `Codigo.gs` | Servidor (Apps Script): lê/grava a planilha, validações, saldo, OS, estorno |
| `Pagina.html` | A tela do sistema (celular e computador) |
| `appsscript.json` | Manifesto: App da Web executando como proprietário, acesso por link, fuso `America/Sao_Paulo` |
| `.clasp.json.example` | Modelo da configuração do clasp — copie para `.clasp.json` e cole seu `scriptId` |
| `.gitignore` | Mantém o `.clasp.json` local fora do GitHub |

As abas da planilha são o banco — **não renomeie abas nem cabeçalhos**:
`Materiais` (Codigo, Descricao, Unidade, PrecoUnitario, EstoqueMinimo, SaldoAtual,
FotoURL, Local), `OSs` (CodigoOS, ClienteLocal, Status, DataAbertura, DataFechamento,
FechadaPor, Reaberturas), `Responsaveis` (Codigo, Nome, Funcao, Ativo) e
`Movimentacoes` (ID, DataHora, Tipo, CodigoMaterial, Descricao, Quantidade, CodigoOS,
ResponsavelRetirada, LancadoPor, MotivoObs, LancamentoOriginalID, PrecoUnitario, ValorTotal).

## Implantação pelo GitHub + clasp (recomendado)

Pré-requisitos: Node.js instalado e a API do Apps Script ativada na conta
(em script.google.com → Configurações → "API do Google Apps Script" ligada).

1. Crie o repositório no GitHub, clone na sua máquina e coloque estes arquivos na raiz.
2. Instale o clasp (uma vez só):
   ```
   npm install -g @google/clasp
   ```
3. Faça login **na conta da Kapplan** (`kapplancontrole@gmail.com`):
   ```
   clasp login
   ```
4. Ligue a pasta ao projeto Apps Script. Dois caminhos:
   - **Criar o projeto já ligado à planilha** (o clasp gera o `.clasp.json` sozinho):
     ```
     clasp create --type sheets --title "Controle de Estoque Kapplan" --parentId 1rAONS6cewJ_ciZRwW7j1mtWXNDIi2PpGsKVaz252H0g
     ```
   - **Usar um projeto já criado** (pela planilha: Extensões → Apps Script; o ID fica
     em Configurações do projeto → ID do script): copie o modelo e cole o ID:
     ```
     cp .clasp.json.example .clasp.json
     ```
5. Envie o código e implante como App da Web:
   ```
   clasp push
   clasp deploy --description "v1"
   ```
   Na primeira vez o Google pede autorização da conta proprietária — aceite.
   O comando devolve a **URL do App da Web**: é esse link que vai para os operadores
   (vale salvar nos favoritos do celular de cada um).
6. Confira a implantação em `clasp deployments`. Para abrir o editor: `clasp open`.

### Atualizar depois

Edite os arquivos, faça commit/push no GitHub e então:

```
clasp push
clasp redeploy <ID_DA_IMPLANTACAO> --description "o que mudou"
```

O `redeploy` na **mesma implantação** mantém a mesma URL para os operadores.
(`clasp push` sozinho atualiza o código no editor, mas o link publicado só muda
depois de uma nova implantação/redeploy.)

## Alternativa manual (sem clasp)

1. Abra a planilha **"Kapplan — Controle de Estoque"** na conta `kapplancontrole@gmail.com`.
2. Menu **Extensões → Apps Script**.
3. Apague o conteúdo de `Código.gs` e cole o conteúdo de `Codigo.gs` deste repositório.
4. Crie um arquivo HTML chamado exatamente **`Pagina`** (+ → HTML) e cole o conteúdo de `Pagina.html`.
5. **Implantar → Nova implantação → App da Web**, com:
   - *Executar como:* **Eu** (proprietário);
   - *Quem pode acessar:* **Qualquer pessoa** (quem tiver o link).
6. Autorize quando o Google pedir e copie a **URL do App da Web** para os operadores.
7. Para atualizar depois: cole o código novo e use **Implantar → Gerenciar
   implantações → editar (lápis) → Nova versão**, mantendo a mesma URL.

## Primeiro uso

1. Abra o link, vá em **Mais → Cadastros** e cadastre os responsáveis
   (quem retira material e quem lança no sistema).
2. Cada operador seleciona o próprio nome em **"Quem lança"** no topo — o
   navegador lembra a escolha naquele aparelho.
3. Faça o levantamento: lance **Entrada** com a quantidade contada de cada item
   (o catálogo já tem os itens e valores unitários; saldo começa zerado).
   Se informar preço unitário na entrada, ele atualiza o catálogo.
4. Abra as OSs em **OSs → + Abrir nova OS** e lance as saídas por código de OS.

## Segurança — leia antes de divulgar o link

- **Quem tiver o link acessa.** Não há senha: o App da Web roda como a conta
  proprietária (`kapplancontrole@gmail.com`) e qualquer pessoa com a URL abre a tela.
  Trate o link como uma chave: passe só para os operadores e não publique.
- **Operador se identifica selecionando o nome**, sem login. A auditoria
  (quem lançou, quem retirou, quem fechou/reabriu, motivo do estorno) vale pela
  seleção feita na tela — é controle de confiança da equipe, não autenticação.
- Se o link vazar, gere uma nova implantação (nova URL) e arquive a antiga em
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
