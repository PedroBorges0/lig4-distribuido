===============================================================================
LIG 4 DISTRIBUÍDO (JOGO EM TEMPO REAL VIA WEBSOCKETS)
===============================================================================
Disciplina: Sistemas Distribuídos — UTFPR Campus Campo Mourão
Professor:  Rodrigo Campiolo
Autor:      Pedro Borges de Araujo (RA: 2614960)
Criação:    08/12/2026
Atualização: 12/12/2026

DESCRIÇÃO
---------
Aplicação distribuída cliente-servidor do clássico jogo Lig 4 (Connect 4).
O servidor Node.js coordena múltiplas partidas simultâneas de forma concorrente,
exige login (senha com hash scrypt), mostra os jogadores online para desafio direto,
mantém ranking por usuário, oferece partida rápida (fila FIFO), valida todas as jogadas de maneira autoritativa, mantém placar
e revanche alternada, oferece chat isolado por partida, detecta quedas via
heartbeat (ping/pong) e suporta reconexão automática com janela de tolerância
de 30 segundos usando token de sessão.

ESTRUTURA DOS ARQUIVOS
----------------------
- jogo.js                 : Regras puras do Lig 4 (tabuleiro, queda, vitória e empate).
- protocolo.js            : Constantes do protocolo JSON, códigos de erro e sanitização.
- gerenciadorPartidas.js  : Fila FIFO, desafios, partidas simultâneas, ranking, placar e chat.
- usuarios.js             : Cadastro, login (scrypt) e ranking, gravados em usuarios.json.
- servidor.js             : Servidor HTTP (interface + GET /status) e WebSocket + heartbeat.
- public/index.html       : Estrutura da interface web (lobby, espera, tabuleiro e chat).
- public/estilo.css       : Estilos responsivos, animações de queda e destaque de vitória.
- public/cliente.js       : Cliente WebSocket e renderização interativa do estado oficial.
- test/jogo.test.js       : Casos de teste unitários das regras do jogo.
- test/servidor.test.js   : Casos de teste de integração (WebSocket, concorrência e HTTP).
- ARQUITETURA.md          : Documentação completa da arquitetura, diagramas e protocolo.

COMO COMPILAR
-------------
Este projeto é escrito em JavaScript (Node.js) e não necessita de etapa de
compilação binária.

Pré-requisito: Node.js versão 18 ou superior (inclui npm e módulo node:test).

Para instalar as dependências do projeto, execute na pasta raiz:
    npm install

COMO EXECUTAR
-------------
1. Inicie o servidor na pasta raiz do projeto:
    npm start

   (Opcional) Para usar outra porta TCP, defina a variável de ambiente PORT:
    PORT=8080 npm start

2. Abra o navegador no endereço:
    http://localhost:3000

   Para jogar a partir de outros computadores ou celulares na mesma rede local:
    http://<IP_DA_MAQUINA_SERVIDORA>:3000

3. (Opcional) Para consultar métricas de concorrência em tempo real (JSON):
    http://localhost:3000/status

BIBLIOTECAS USADAS
------------------
Bibliotecas NÃO padrão (instaladas via npm / package.json):
- ws (v8.18.0): Implementação completa do protocolo WebSocket (RFC 6455) para
  Node.js, utilizada no servidor para comunicação bidirecional full-duplex sobre
  TCP, controle de limite de payload e frames de controle ping/pong (heartbeat).

Bibliotecas PADRÃO (nativas do Node.js e do navegador — sem instalação extra):
- http        : Servidor HTTP para servir os arquivos estáticos e GET /status.
- fs e path   : Leitura segura dos arquivos da pasta public/.
- node:crypto : Tokens aleatórios de reconexão e hash scrypt das senhas.
- node:test   : Executor nativo de testes automatizados do Node.js.
- node:assert : Asserções para validação dos casos de teste.
- WebSocket (Browser API): Cliente WebSocket nativo dos navegadores modernos.

EXEMPLO DE USO
--------------
Modo 1 — Cadastro e desafio direto:
1. Inicie o servidor com "npm start" (o arquivo usuarios.json é criado sozinho).
2. Abra duas abas (ou dois dispositivos na rede) em http://localhost:3000.
3. Na Aba 1, informe usuário "pedro" e uma senha e clique em "Criar conta".
   Na Aba 2, faça o mesmo com "maria". As contas ficam salvas para os próximos acessos.
4. No lobby, cada aba vê a outra na lista de jogadores online. Na Aba 1 clique em
   "Desafiar" ao lado de maria; na Aba 2 aparece o convite — clique em "Aceitar".
5. Na sua vez, clique em uma coluna para soltar a peça. Vence quem alinhar 4 peças
   na horizontal, vertical ou diagonal. Use o chat e, ao terminar, "Pedir Revanche".
6. Ao voltar ao lobby, o ranking mostra vitórias, derrotas e empates de cada usuário.

Modo 2 — Partida rápida e teste de concorrência:
1. Com a partida acima em andamento, abra mais duas abas e crie as contas "ana" e "beto".
2. Em cada uma, clique em "Partida rápida (fila)". O servidor emparelha os dois.
3. As duas partidas ocorrem simultaneamente, isoladas.
4. Acesse http://localhost:3000/status para ver "partidasAtivas": 2 e
   "jogadoresOnline": 4 em tempo real.

Teste de Tolerância a Falhas (Reconexão Automática):
1. Durante uma partida ativa, pressione F5 (recarregar) em uma das abas.
2. A outra aba exibirá imediatamente o aviso de que o adversário perdeu a
   conexão e que o servidor aguarda reconexão por até 30 segundos.
3. Assim que a aba recarrega, o cliente reenvia automaticamente o token de
   sessão salvo no sessionStorage e retoma exatamente o mesmo tabuleiro e placar.

OBSERVAÇÕES
-----------
- Sem HTTPS, a senha trafega sem criptografia (em produção, usar wss://).
- Sair no meio de uma rodada já iniciada conta como derrota no ranking.
- usuarios.json não deve ir para o GitHub (já está no .gitignore).

CASOS DE TESTE
--------------
Para executar a suíte completa de testes unitários e de integração:
    npm test
