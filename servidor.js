/**
 * Arquivo: servidor.js
 * Descrição: Camada de rede do Lig 4 Distribuído. Fornece servidor HTTP (arquivos
 *            estáticos da interface e endpoint GET /status) e servidor WebSocket
 *            (comunicação bidirecional em tempo real e heartbeat ping/pong para
 *            detecção de falhas de conexão).
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 08/12/2026
 * Data de atualização: 12/12/2026
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const { GerenciadorPartidas } = require('./gerenciadorPartidas');
const { GerenciadorUsuarios } = require('./usuarios');
const {
  TIPOS_CLIENTE,
  CODIGOS_ERRO,
  decodificarMensagem,
  criarMensagemErro,
} = require('./protocolo');

const PORTA_PADRAO = Number(process.env.PORT) || 3000;
const LIMITE_PAYLOAD_BYTES = 2048;
const INTERVALO_HEARTBEAT_MS = 30000;

// Lista fechada de arquivos estáticos permitidos (evita ataques de path traversal)
const ARQUIVOS_PUBLICOS = Object.freeze({
  '/': ['index.html', 'text/html'],
  '/index.html': ['index.html', 'text/html'],
  '/cliente.js': ['cliente.js', 'text/javascript'],
  '/estilo.css': ['estilo.css', 'text/css'],
});

/**
 * Envia um objeto JSON para um cliente WebSocket caso a conexão esteja aberta.
 * @param {WebSocket} cliente - Conexão WebSocket de destino.
 * @param {object} mensagem - Objeto do protocolo a ser serializado.
 * @returns {void}
 */
function enviarMensagem(cliente, mensagem) {
  if (cliente.readyState === WebSocket.OPEN) {
    cliente.send(JSON.stringify(mensagem));
  }
}

/**
 * Roteia uma mensagem bruta recebida de um cliente para a operação correspondente
 * no gerenciador de partidas.
 * @param {GerenciadorPartidas} gerenciador - Instância controladora das partidas.
 * @param {WebSocket} cliente - Conexão remetente.
 * @param {Buffer | string} dadosBrutos - Mensagem recebida via WebSocket.
 * @returns {Promise<void>} Resolvida quando a operação termina (login e cadastro são assíncronos).
 */
async function rotearMensagem(gerenciador, cliente, dadosBrutos) {
  const mensagem = decodificarMensagem(dadosBrutos);
  if (!mensagem) {
    enviarMensagem(
      cliente,
      criarMensagemErro(CODIGOS_ERRO.JSON_INVALIDO, 'Formato de mensagem inválido (esperado JSON com campo "tipo").')
    );
    return;
  }

  switch (mensagem.tipo) {
    case TIPOS_CLIENTE.ENTRAR_FILA:
      gerenciador.entrarNaFila(cliente);
      break;
    case TIPOS_CLIENTE.CADASTRAR:
      await gerenciador.cadastrar(cliente, mensagem.nome, mensagem.senha);
      break;
    case TIPOS_CLIENTE.LOGIN:
      await gerenciador.login(cliente, mensagem.nome, mensagem.senha);
      break;
    case TIPOS_CLIENTE.DESAFIAR:
      gerenciador.desafiar(cliente, mensagem.nome);
      break;
    case TIPOS_CLIENTE.ACEITAR_DESAFIO:
      gerenciador.responderDesafio(cliente, true);
      break;
    case TIPOS_CLIENTE.RECUSAR_DESAFIO:
      gerenciador.responderDesafio(cliente, false);
      break;
    case TIPOS_CLIENTE.JOGADA:
      gerenciador.realizarJogada(cliente, mensagem.coluna);
      break;
    case TIPOS_CLIENTE.CHAT:
      gerenciador.enviarChat(cliente, mensagem.texto);
      break;
    case TIPOS_CLIENTE.REVANCHE:
      gerenciador.solicitarRevanche(cliente);
      break;
    case TIPOS_CLIENTE.RECONECTAR:
      gerenciador.reconectarSessao(cliente, mensagem.token);
      break;
    case TIPOS_CLIENTE.SAIR_PARTIDA:
      gerenciador.removerCliente(cliente, 'saida_voluntaria');
      gerenciador.transmitirLobby();
      break;
    default:
      enviarMensagem(
        cliente,
        criarMensagemErro(CODIGOS_ERRO.TIPO_DESCONHECIDO, `Tipo de mensagem não reconhecido: ${mensagem.tipo}`)
      );
      break;
  }
}

/**
 * Cria e configura uma instância completa do servidor HTTP + WebSocket do Lig 4.
 * @param {object} [opcoes] - Configurações opcionais para inicialização (útil em testes).
 * @param {number} [opcoes.intervaloHeartbeatMs] - Intervalo do ping/pong em milissegundos.
 * @param {number} [opcoes.tempoToleranciaReconexaoMs] - Janela (ms) de tolerância para reconexão à partida.
 * @param {string} [opcoes.arquivoUsuarios] - Arquivo JSON de usuários e ranking (omitido = só em memória).
 * @param {boolean} [opcoes.silencioso] - Se true, suprime logs no console.
 * @returns {{ servidorHttp: http.Server, servidorWs: WebSocketServer, gerenciador: GerenciadorPartidas, iniciar: (porta?: number) => Promise<number>, encerrar: () => Promise<void> }} Controladores do servidor.
 */
function criarServidor(opcoes = {}) {
  const intervaloHeartbeatMs = opcoes.intervaloHeartbeatMs ?? INTERVALO_HEARTBEAT_MS;
  const tempoToleranciaReconexaoMs = opcoes.tempoToleranciaReconexaoMs;
  const silencioso = Boolean(opcoes.silencioso);
  const iniciadoEm = Date.now();

  const registrarLog = (texto) => {
    if (!silencioso) {
      const horario = new Date().toLocaleTimeString('pt-BR');
      console.log(`[${horario}] ${texto}`);
    }
  };

  const usuarios = new GerenciadorUsuarios(opcoes.arquivoUsuarios ?? null);
  const gerenciador = new GerenciadorPartidas(
    enviarMensagem,
    registrarLog,
    tempoToleranciaReconexaoMs,
    usuarios
  );

  /**
   * Trata requisições HTTP: entrega os arquivos estáticos da interface ou
   * responde o endpoint de monitoramento GET /status em JSON.
   * @param {http.IncomingMessage} requisicao - Requisição HTTP recebida.
   * @param {http.ServerResponse} resposta - Resposta HTTP a ser enviada.
   * @returns {void}
   */
  function tratarRequisicaoHttp(requisicao, resposta) {
    const caminho = new URL(requisicao.url || '/', 'http://localhost').pathname;

    if (caminho === '/status' && requisicao.method === 'GET') {
      const estatisticas = {
        servidor: 'Lig 4 Distribuído',
        uptimeSegundos: Math.floor((Date.now() - iniciadoEm) / 1000),
        clientesConectados: servidorWs.clients.size,
        ...gerenciador.obterEstatisticas(),
      };
      resposta.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      resposta.end(JSON.stringify(estatisticas, null, 2));
      return;
    }

    const arquivoPublico = ARQUIVOS_PUBLICOS[caminho];
    if (!arquivoPublico) {
      resposta.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      resposta.end('Recurso não encontrado.');
      return;
    }

    const [nomeArquivo, tipoMime] = arquivoPublico;
    const caminhoCompleto = path.join(__dirname, 'public', nomeArquivo);
    resposta.writeHead(200, { 'Content-Type': `${tipoMime}; charset=utf-8` });
    fs.createReadStream(caminhoCompleto).pipe(resposta);
  }

  const servidorHttp = http.createServer(tratarRequisicaoHttp);
  const servidorWs = new WebSocketServer({
    server: servidorHttp,
    maxPayload: LIMITE_PAYLOAD_BYTES,
  });

  servidorWs.on('connection', (cliente) => {
    cliente.estaVivo = true;
    cliente.cadeiaMensagens = Promise.resolve(); // processa as mensagens de cada conexão em ordem

    // Atualiza sinalizador quando o cliente responde ao ping do heartbeat
    cliente.on('pong', () => {
      cliente.estaVivo = true;
    });

    cliente.on('message', (dadosBrutos) => {
      cliente.cadeiaMensagens = cliente.cadeiaMensagens
        .then(() => rotearMensagem(gerenciador, cliente, dadosBrutos))
        .catch((erro) => registrarLog(`[ERRO] ${erro.message}`));
    });

    cliente.on('close', () => {
      gerenciador.removerCliente(cliente, 'desconexao');
      gerenciador.transmitirLobby();
    });

    cliente.on('error', (erro) => {
      registrarLog(`[ERRO WS] ${erro.message}`);
    });
  });

  // Verificação periódica (heartbeat) para detectar conexões encerradas abruptamente
  const temporizadorHeartbeat = setInterval(() => {
    servidorWs.clients.forEach((cliente) => {
      if (!cliente.estaVivo) {
        registrarLog(`[HEARTBEAT] Encerrando conexão sem resposta (${cliente.nome || 'sem nome'}).`);
        cliente.terminate();
        return;
      }
      cliente.estaVivo = false;
      cliente.ping();
    });
  }, intervaloHeartbeatMs);

  /**
   * Inicia o servidor HTTP/WebSocket na porta especificada.
   * @param {number} [porta=PORTA_PADRAO] - Porta TCP de escuta (use 0 para porta efêmera).
   * @returns {Promise<number>} Porta efetivamente alocada pelo sistema operacional.
   */
  function iniciar(porta = PORTA_PADRAO) {
    return new Promise((resolver) => {
      servidorHttp.listen(porta, () => {
        const endereco = servidorHttp.address();
        const portaEfetiva = typeof endereco === 'object' && endereco ? endereco.port : porta;
        registrarLog(`Servidor Lig 4 Distribuído ativo em http://localhost:${portaEfetiva}`);
        registrarLog(`Monitoramento de concorrência disponível em http://localhost:${portaEfetiva}/status`);
        resolver(portaEfetiva);
      });
    });
  }

  /**
   * Encerra o heartbeat, desconecta clientes ativos e fecha os servidores WebSocket e HTTP.
   * @returns {Promise<void>} Promessa resolvida quando todos os recursos forem liberados.
   */
  function encerrar() {
    clearInterval(temporizadorHeartbeat);
    gerenciador.limparTemporizadores();
    servidorWs.clients.forEach((cliente) => cliente.terminate());
    return new Promise((resolver) => {
      servidorWs.close(() => {
        servidorHttp.close(() => resolver());
      });
    });
  }

  return { servidorHttp, servidorWs, gerenciador, iniciar, encerrar };
}

// Inicia automaticamente apenas quando executado diretamente via `node servidor.js`
if (require.main === module) {
  const instancia = criarServidor({ arquivoUsuarios: path.join(__dirname, 'usuarios.json') });
  instancia.iniciar(PORTA_PADRAO);

  const encerrarGraciosamente = () => {
    instancia.encerrar().then(() => process.exit(0));
  };
  process.on('SIGINT', encerrarGraciosamente);
  process.on('SIGTERM', encerrarGraciosamente);
}

module.exports = { criarServidor, enviarMensagem, rotearMensagem };
