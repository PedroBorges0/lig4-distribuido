<!--
  Arquivo: ARQUITETURA.md
  Descrição: Especificação detalhada da arquitetura cliente-servidor, protocolo
             JSON sobre WebSocket, modelo de concorrência, consistência e
             detecção de falhas do Lig 4 Distribuído.
  Autor: Pedro Borges de Araujo (RA: 2614960)
  Data de criação: 08/12/2026
  Data de atualização: 12/12/2026
-->

# Especificação da Arquitetura e Protocolo — Lig 4 Distribuído

**Disciplina:** Sistemas Distribuídos — UTFPR Campus Campo Mourão (Prof. Rodrigo Campiolo)  
**Autor:** Pedro Borges de Araujo (RA: 2614960)  
**Criação:** 08/12/2026 | **Atualização:** 12/12/2026

---

## 1. Visão Geral da Arquitetura

O sistema adota a arquitetura **Cliente-Servidor com Estado Autoritativo no Servidor**, utilizando dois protocolos de aplicação sobre TCP na mesma porta (`3000` por padrão):

1. **HTTP (requisição/resposta):** entrega os arquivos estáticos da interface (`index.html`, `estilo.css`, `cliente.js`) e expõe o endpoint de monitoramento `GET /status` em JSON com métricas em tempo real de concorrência.
2. **WebSocket sobre TCP (full-duplex persistente):** realiza toda a comunicação em tempo real entre clientes e servidor (login, lobby, desafios, jogadas, sincronização do tabuleiro, placar, revanche e chat).

```mermaid
flowchart LR
  subgraph Clientes["Clientes (Navegadores Web)"]
    C1["Cliente 1 (public/cliente.js)"]
    C2["Cliente 2 (public/cliente.js)"]
    C3["Cliente 3 (public/cliente.js)"]
    C4["Cliente 4 (public/cliente.js)"]
  end

  subgraph Servidor["Servidor Node.js (Porta 3000)"]
    S["servidor.js (HTTP + WebSocket + Heartbeat)"]
    P["protocolo.js (Validação e Constantes JSON)"]
    G["gerenciadorPartidas.js (Fila FIFO, Desafios e Partidas)"]
    U["usuarios.js (Contas, Senhas e Ranking)"]
    G --> U
    J["jogo.js (Regras Puras do Lig 4)"]
  end

  C1 <-->|WebSocket JSON| S
  C2 <-->|WebSocket JSON| S
  C3 <-->|WebSocket JSON| S
  C4 <-->|WebSocket JSON| S

  S --> P
  S --> G
  G --> J
```

### Separação de Responsabilidades (Módulos)

| Arquivo | Camada | Responsabilidade |
|---|---|---|
| `jogo.js` | Domínio (regras puras) | Criação do tabuleiro 6×7, física da queda de peças, busca da sequência vencedora de 4 peças e detecção de empate. Sem dependência de rede. |
| `protocolo.js` | Protocolo | Constantes dos tipos de mensagem (`C → S` e `S → C`), códigos de erro padronizados, sanitização de entradas e decodificação segura de JSON. |
| `gerenciadorPartidas.js` | Aplicação / Coordenação | Fila FIFO de emparceiramento, login, lista de jogadores online, desafios diretos, ranking por usuário, gerenciamento de múltiplas partidas simultâneas, controle de turnos, placar, revanche e isolamento de chat. |
| `usuarios.js` | Persistência / Segurança | Cadastro, autenticação com `scrypt` + sal individual e ranking (vitórias, derrotas, empates) gravado em `usuarios.json`. |
| `servidor.js` | Transporte / Rede | Servidor HTTP (arquivos estáticos com whitelist + `GET /status`), servidor WebSocket (`ws` com limite de payload de 2 KB), roteamento de mensagens e detecção de quedas via *Heartbeat* (`ping`/`pong`). |
| `public/*` | Apresentação (Cliente) | Interface web responsiva (login, lobby com jogadores online e ranking, espera, tabuleiro animado, placar e chat). O cliente nunca decide vitória nem altera o tabuleiro localmente; apenas envia intenções e renderiza o estado oficial. |

---

## 2. Fluxo de Comunicação (Diagrama de Sequência)

```mermaid
sequenceDiagram
  participant J1 as Cliente 1 (Alice)
  participant S as Servidor (WS)
  participant J2 as Cliente 2 (Bruno)

  J1->>S: entrar_fila { nome: "Alice" }
  S-->>J1: aguardando_fila { posicao: 1 }

  J2->>S: entrar_fila { nome: "Bruno" }
  S-->>J1: estado_partida { voce: 1, vez: 1, tabuleiro, placar }
  S-->>J2: estado_partida { voce: 2, vez: 1, tabuleiro, placar }

  J1->>S: jogada { coluna: 3 }
  Note over S: Valida turno, aplica regra em jogo.js e checa vitória
  S-->>J1: estado_partida { vez: 2, ultimaJogada, tabuleiro }
  S-->>J2: estado_partida { vez: 2, ultimaJogada, tabuleiro }

  J2->>S: chat { texto: "Boa jogada!" }
  S-->>J1: chat { autor: "Bruno", texto: "Boa jogada!", horario }
  S-->>J2: chat { autor: "Bruno", texto: "Boa jogada!", horario }

  Note over J1,J2: Após o fim da rodada
  J1->>S: revanche
  S-->>J2: revanche_solicitada { solicitante: "Alice" }
  J2->>S: revanche
  S-->>J1: estado_partida { rodada: 2, vez: 2, tabuleiro limpo }
  S-->>J2: estado_partida { rodada: 2, vez: 2, tabuleiro limpo }
```

---

## 3. Especificação do Protocolo de Aplicação (JSON)

Todas as mensagens trafegam em UTF-8 no formato JSON contendo obrigatoriamente o campo `"tipo"`.

### 3.1 Mensagens Cliente → Servidor (`C → S`)

| `tipo` | Campos | Descrição |
|---|---|---|
| `cadastrar` | `nome` (3–15: letras, números, `_`), `senha` (4–64) | Cria a conta e já inicia a sessão. |
| `login` | `nome`, `senha` | Autentica um usuário existente (uma conexão por conta). |
| `entrar_fila` | *(nenhum)* | Exige login. Solicita emparceiramento automático na fila FIFO. |
| `desafiar` | `nome` (jogador online e disponível) | Envia um desafio; quem desafia joga com as peças vermelhas. |
| `aceitar_desafio` / `recusar_desafio` | *(nenhum)* | Responde ao desafio recebido; aceitar inicia a partida. |
| `jogada` | `coluna` (inteiro `0..6`) | Solicita soltar uma peça na coluna indicada. |
| `chat` | `texto` (string, máx. 200) | Envia mensagem de texto para o canal isolado da partida atual. |
| `revanche` | *(nenhum)* | Registra aceite para iniciar nova rodada após fim da atual. |
| `reconectar` | `token` (string hex) | Retoma uma partida ativa dentro da janela de tolerância (30s) após queda ou F5. |
| `sair_partida` | *(nenhum)* | Cancela a espera na fila ou encerra voluntariamente a partida atual. |

### 3.2 Mensagens Servidor → Cliente (`S → C`)

| `tipo` | Campos | Descrição |
|---|---|---|
| `aguardando_fila` | `posicao` (number) | Confirma entrada na fila de emparceiramento automático. |
| `autenticado` | `nome` | Confirma o login ou cadastro (também enviado após reconexão por token). |
| `lobby` | `jogadores` (`nome`, `status`), `ranking` (top 10) | Lista de jogadores online e ranking; enviado a quem não está em partida sempre que algo muda. |
| `desafio_recebido` | `de` | Informa que outro jogador desafiou você. |
| `desafio_recusado` / `desafio_cancelado` | `de`, `motivo` | Informa ao desafiante a recusa (ou indisponibilidade) ou ao desafiado o cancelamento. |
| `estado_partida` | `idPartida`, `rodada`, `tabuleiro`, `vez`, `resultado`, `celulasVencedoras`, `ultimaJogada`, `voce`, `tokenSessao`, `nomes`, `placar` | Snapshot completo e autoritativo da partida após início, jogada, revanche ou reconexão. |
| `chat` | `autor`, `numeroAutor`, `texto`, `horario` | Entrega mensagem de chat aos dois participantes da partida. |
| `revanche_solicitada` | `solicitante` (string) | Notifica o adversário de que o outro jogador pediu revanche. |
| `adversario_desconectado` | `nome`, `segundosRestantes` | Avisa que o adversário caiu e que a partida entrou na janela de tolerância de reconexão. |
| `adversario_reconectado` | `nome` | Avisa que o adversário restabeleceu a conexão com sucesso. |
| `adversario_saiu` | `nome`, `motivo` | Notifica encerramento definitivo da partida por saída voluntária ou expiração do prazo de reconexão. |
| `sessao_expirada` | `mensagem` | Informa ao cliente que o token enviado em `reconectar` não corresponde mais a uma partida ativa. |
| `erro` | `codigo`, `mensagem` | Informa rejeição de uma requisição inválida ou fora de estado. |

### 3.3 Códigos de Erro Padronizados

`JSON_INVALIDO`, `TIPO_DESCONHECIDO`, `JA_EM_PARTIDA`, `SEM_PARTIDA`, `FORA_DA_VEZ`, `JOGADA_INVALIDA`, `PARTIDA_ENCERRADA`, `PARTIDA_EM_ANDAMENTO`, `NAO_AUTENTICADO`, `CREDENCIAIS_INVALIDAS`, `USUARIO_EXISTENTE`, `DADOS_INVALIDOS`, `JA_CONECTADO`, `JOGADOR_INDISPONIVEL`, `MENSAGEM_VAZIA`.

---

## 4. Concorrência, Consistência e Detecção de Falhas

- **Concorrência entre múltiplas partidas:** o servidor armazena cada partida em um `Map` indexado por `idPartida` (`partidasAtivas`), permitindo dezenas ou centenas de partidas simultâneas totalmente isoladas (tabuleiros, turnos, placares e chats independentes).
- **Consistência sem condições de corrida:** como o Node.js executa o JavaScript em um *event loop* single-threaded, cada mensagem WebSocket recebida é processada de forma atômica até o fim antes da próxima. Assim, duas jogadas ou duas entradas simultâneas na fila nunca corrompem o tabuleiro nem pareiam o mesmo jogador em duas partidas.
- **Servidor autoritativo:** toda validação de regras, turno e vitória acontece no servidor (`gerenciadorPartidas.js` + `jogo.js`). Mesmo que um cliente mal-intencionado modifique o código no navegador, jogadas fora da vez ou em colunas cheias são rejeitadas com erro padronizado.
- **Detecção de falhas (Heartbeat `ping`/`pong`):** a cada 30 segundos, o servidor envia um frame de controle `ping` para cada cliente conectado. Clientes que não respondem `pong` até o próximo ciclo têm a conexão encerrada via `terminate()`, acionando o tratamento de desconexão automaticamente.
- **Tolerância a falhas transientes (Reconexão com janela de 30s):** ao iniciar uma partida, o servidor gera um `tokenSessao` único (`node:crypto`) para cada jogador, armazenado no `sessionStorage` da aba do cliente. Em caso de queda de rede ou recarga da página (`F5`), a partida permanece preservada em memória por **30 segundos**, avisando o adversário (`adversario_desconectado`). Se o cliente reconectar dentro do prazo enviando `{ tipo: "reconectar", token }`, o novo socket reassume o lugar na partida e recebe o snapshot completo (`estado_partida`). Somente após expirar o prazo (ou se o jogador clicar em "Sair da partida") a partida é encerrada definitivamente.
- **Autenticação e ranking:** a senha nunca é guardada em texto: usa-se `scrypt` com sal aleatório e comparação em tempo constante (`timingSafeEqual`). Como o `scrypt` é assíncrono, as mensagens de cada conexão são processadas em ordem por uma cadeia de *promises*. Cada rodada concluída (incluindo revanches) soma vitória/derrota ou empate; desistir no meio de uma rodada iniciada conta como derrota. Cada conta só pode estar conectada uma vez.
- **Segurança básica:** limite de payload por mensagem (`2048` bytes), lista fechada (*whitelist*) de arquivos estáticos para impedir *path traversal* e uso exclusivo de `textContent` no cliente para prevenir XSS no chat e nos apelidos.

---

## 5. Limitações Conhecidas e Trabalhos Futuros

- **Ponto único de falha (SPOF):** há uma única instância de servidor mantendo o estado em memória RAM. Caso o processo do servidor reinicie, partidas ativas são encerradas.
- **Escalabilidade horizontal futura:** para suportar múltiplos servidores em paralelo, seria possível externalizar o estado das partidas e o Pub/Sub do chat utilizando **Redis**, mantendo clientes conectados em nós diferentes atrás de um balanceador de carga.
- **Sem criptografia de transporte:** sem HTTPS/WSS a senha trafega em texto puro; em produção usar `wss://`. Também não há recuperação de senha, e o ranking fica em um arquivo JSON, o que não serve para vários servidores (ali caberia um banco de dados).
