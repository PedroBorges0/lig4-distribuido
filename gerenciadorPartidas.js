/**
 * Arquivo: gerenciadorPartidas.js
 * Descrição: Gerencia o estado distribuído das partidas simultâneas, fila FIFO de
 *            emparceiramento automático, desafios diretos entre jogadores online,
 *            ranking por usuário autenticado, validação
 *            autoritativa de jogadas, chat isolado por partida, placar, revanche
 *            e tolerância a falhas com janela de reconexão por token de sessão.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 10/12/2026
 * Data de atualização: 12/12/2026
 */

const crypto = require('node:crypto');
const regras = require('./jogo');
const {
  TIPOS_SERVIDOR,
  CODIGOS_ERRO,
  sanitizarTextoChat,
  sanitizarTokenSessao,
  criarMensagemErro,
} = require('./protocolo');

const TEMPO_TOLERANCIA_RECONEXAO_MS_PADRAO = 30000;

/**
 * Formata a hora atual no padrão HH:MM para exibição nas mensagens de chat.
 * @returns {string} Horário formatado no fuso local do servidor.
 */
function obterHorarioAtual() {
  const agora = new Date();
  const horas = String(agora.getHours()).padStart(2, '0');
  const minutos = String(agora.getMinutes()).padStart(2, '0');
  return `${horas}:${minutos}`;
}

/**
 * Classe responsável por coordenar fila, desafios, ranking, partidas concorrentes
 * e recuperação de sessões após desconexões temporárias.
 */
class GerenciadorPartidas {
  /**
   * Inicializa o gerenciador desacoplado da camada de transporte de rede.
   * @param {(cliente: object, mensagem: object) => void} funcaoEnviar - Callback para envio de mensagem ao cliente.
   * @param {(mensagemLog: string) => void} [funcaoLog] - Callback opcional para registro de eventos no servidor.
   * @param {number} [tempoToleranciaReconexaoMs=30000] - Janela (ms) em que a partida aguarda reconexão após queda.
   * @param {object} usuarios - GerenciadorUsuarios usado para login e ranking.
   */
  constructor(
    funcaoEnviar,
    funcaoLog = () => {},
    tempoToleranciaReconexaoMs = TEMPO_TOLERANCIA_RECONEXAO_MS_PADRAO,
    usuarios = null
  ) {
    this.usuarios = usuarios;
    this.jogadoresOnline = new Map(); // nome em minúsculas -> conexão autenticada
    this.enviar = funcaoEnviar;
    this.registrarLog = funcaoLog;
    this.tempoToleranciaReconexaoMs = tempoToleranciaReconexaoMs;
    this.filaEspera = [];
    this.partidasAtivas = new Map();
    this.sessoesDesconectadas = new Map();
    this.proximoIdPartida = 1;
    this.totalPartidasCriadas = 0;
  }

  /**
   * Envia uma mensagem apenas se o jogador estiver conectado no momento.
   * @param {object} jogador - Conexão ativa ou marcador de jogador temporariamente desconectado.
   * @param {object} mensagem - Objeto de protocolo a ser enviado.
   * @returns {void}
   */
  enviarParaJogador(jogador, mensagem) {
    if (jogador && !jogador.desconectado) {
      this.enviar(jogador, mensagem);
    }
  }

  /**
   * Gera um token criptograficamente aleatório para identificação de sessão na reconexão.
   * @returns {string} Token hexadecimal de 32 caracteres.
   */
  gerarTokenSessao() {
    return crypto.randomBytes(16).toString('hex');
  }

  /**
   * Remove um cliente da fila de espera.
   * @param {object} cliente - Conexão do cliente a ser limpa dos estados de espera.
   * @returns {void}
   */
  removerDeEspera(cliente) {
    this.filaEspera = this.filaEspera.filter((aguardando) => aguardando !== cliente);
  }

  /**
   * Insere um cliente na fila FIFO de emparceiramento automático ou inicia uma partida
   * imediatamente caso já exista outro jogador aguardando.
   * @param {object} cliente - Conexão do jogador solicitante.
   * @returns {void}
   */
  entrarNaFila(cliente) {
    if (!this.exigirAutenticacao(cliente)) {
      return;
    }
    if (cliente.partida) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.JA_EM_PARTIDA, 'Você já está em uma partida.'));
      return;
    }

    this.removerDeEspera(cliente);
    this.cancelarDesafios(cliente, 'cancelado');

    if (this.filaEspera.length > 0) {
      const adversario = this.filaEspera.shift();
      this.criarPartida(adversario, cliente);
      return;
    }

    this.filaEspera.push(cliente);
    this.transmitirLobby();
    this.registrarLog(`[FILA] ${cliente.nome} entrou na fila de emparceiramento.`);
    this.enviar(cliente, {
      tipo: TIPOS_SERVIDOR.AGUARDANDO_FILA,
      posicao: this.filaEspera.length,
    });
  }

  /**
   * Instancia uma nova partida entre dois jogadores com tokens individuais de sessão
   * e a registra no mapa de partidas ativas.
   * @param {object} jogador1 - Primeiro jogador (peças vermelhas, número 1).
   * @param {object} jogador2 - Segundo jogador (peças amarelas, número 2).
   * @returns {object} Objeto representando a partida criada.
   */
  criarPartida(jogador1, jogador2) {
    const idPartida = this.proximoIdPartida++;
    this.totalPartidasCriadas++;
    const tokens = [this.gerarTokenSessao(), this.gerarTokenSessao()];

    const partida = {
      id: idPartida,
      jogadores: [jogador1, jogador2],
      tokens,
      desconectados: new Set(),
      tabuleiro: regras.criarTabuleiro(),
      vez: 1,
      jogadorInicialRodada: 1,
      rodada: 1,
      resultado: null,
      celulasVencedoras: null,
      ultimaJogada: null,
      placar: { jogador1: 0, jogador2: 0, empates: 0 },
      pedidosRevanche: new Set(),
    };

    partida.jogadores.forEach((jogador, indice) => {
      jogador.numero = indice + 1;
      jogador.partida = partida;
      jogador.tokenSessao = tokens[indice];
    });

    this.partidasAtivas.set(idPartida, partida);
    this.registrarLog(`[PARTIDA #${idPartida}] Iniciada: ${jogador1.nome} vs ${jogador2.nome}`);

    this.transmitirEstado(partida);
    this.transmitirLobby();
    return partida;
  }

  /**
   * Reinicia o tabuleiro de uma partida existente para uma nova rodada (revanche).
   * @param {object} partida - Partida em andamento que receberá uma nova rodada.
   * @returns {void}
   */
  iniciarNovaRodada(partida) {
    partida.jogadorInicialRodada = 3 - partida.jogadorInicialRodada; // alterna quem inicia
    partida.rodada += 1;
    partida.tabuleiro = regras.criarTabuleiro();
    partida.vez = partida.jogadorInicialRodada;
    partida.resultado = null;
    partida.celulasVencedoras = null;
    partida.ultimaJogada = null;
    partida.pedidosRevanche = new Set();

    this.registrarLog(`[PARTIDA #${partida.id}] Revanche iniciada (Rodada ${partida.rodada}).`);
    this.transmitirEstado(partida);
  }

  /**
   * Envia o estado autoritativo atualizado da partida para todos os jogadores conectados.
   * @param {object} partida - Partida cujo estado será sincronizado.
   * @returns {void}
   */
  transmitirEstado(partida) {
    const nomes = partida.jogadores.map((jogador) => jogador.nome);

    partida.jogadores.forEach((cliente, indice) => {
      this.enviarParaJogador(cliente, {
        tipo: TIPOS_SERVIDOR.ESTADO_PARTIDA,
        idPartida: partida.id,
        rodada: partida.rodada,
        tabuleiro: partida.tabuleiro,
        vez: partida.vez,
        resultado: partida.resultado,
        celulasVencedoras: partida.celulasVencedoras,
        ultimaJogada: partida.ultimaJogada,
        voce: indice + 1,
        tokenSessao: partida.tokens[indice],
        nomes,
        placar: { ...partida.placar },
      });
    });
  }

  /**
   * Valida e executa uma jogada de forma autoritativa no servidor.
   * @param {object} cliente - Jogador que enviou a jogada.
   * @param {number} coluna - Índice da coluna escolhida (0 a 6).
   * @returns {void}
   */
  realizarJogada(cliente, coluna) {
    const partida = cliente.partida;
    if (!partida) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.SEM_PARTIDA, 'Você não está em uma partida.'));
      return;
    }

    if (partida.resultado !== null) {
      this.enviar(
        cliente,
        criarMensagemErro(CODIGOS_ERRO.PARTIDA_ENCERRADA, 'Esta rodada já foi encerrada.')
      );
      return;
    }

    if (partida.vez !== cliente.numero) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.FORA_DA_VEZ, 'Aguarde a sua vez para jogar.'));
      return;
    }

    const linha = regras.soltarPeca(partida.tabuleiro, coluna, cliente.numero);
    if (linha < 0) {
      this.enviar(
        cliente,
        criarMensagemErro(CODIGOS_ERRO.JOGADA_INVALIDA, 'Coluna inválida ou já está cheia.')
      );
      return;
    }

    partida.ultimaJogada = { linha, coluna, jogador: cliente.numero };

    const sequenciaVencedora = regras.buscarSequenciaVencedora(partida.tabuleiro, linha, coluna);
    if (sequenciaVencedora) {
      partida.resultado = cliente.numero;
      partida.celulasVencedoras = sequenciaVencedora;
      if (cliente.numero === 1) {
        partida.placar.jogador1 += 1;
      } else {
        partida.placar.jogador2 += 1;
      }
      this.registrarLog(`[PARTIDA #${partida.id}] Vitória de ${cliente.nome} (Rodada ${partida.rodada}).`);
      this.registrarResultadoRanking(partida, cliente.numero);
    } else if (regras.tabuleiroCheio(partida.tabuleiro)) {
      partida.resultado = 0;
      partida.placar.empates += 1;
      this.registrarLog(`[PARTIDA #${partida.id}] Empate na rodada ${partida.rodada}.`);
      this.registrarResultadoRanking(partida, 0);
    } else {
      partida.vez = 3 - partida.vez; // alterna entre jogador 1 e jogador 2
    }

    this.transmitirEstado(partida);
  }

  /**
   * Encaminha uma mensagem de chat apenas para os dois participantes da mesma partida.
   * @param {object} cliente - Jogador remetente.
   * @param {unknown} textoBruto - Conteúdo enviado pelo jogador.
   * @returns {void}
   */
  enviarChat(cliente, textoBruto) {
    const partida = cliente.partida;
    if (!partida) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.SEM_PARTIDA, 'Entre em uma partida para usar o chat.'));
      return;
    }

    const texto = sanitizarTextoChat(textoBruto);
    if (!texto) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.MENSAGEM_VAZIA, 'A mensagem de chat não pode ser vazia.'));
      return;
    }

    const mensagemChat = {
      tipo: TIPOS_SERVIDOR.CHAT,
      autor: cliente.nome,
      numeroAutor: cliente.numero,
      texto,
      horario: obterHorarioAtual(),
    };

    partida.jogadores.forEach((jogador) => this.enviarParaJogador(jogador, mensagemChat));
  }

  /**
   * Registra o pedido de revanche de um jogador; inicia nova rodada quando ambos aceitarem.
   * @param {object} cliente - Jogador que clicou em "Pedir revanche".
   * @returns {void}
   */
  solicitarRevanche(cliente) {
    const partida = cliente.partida;
    if (!partida) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.SEM_PARTIDA, 'Você não está em uma partida.'));
      return;
    }

    if (partida.resultado === null) {
      this.enviar(
        cliente,
        criarMensagemErro(CODIGOS_ERRO.PARTIDA_EM_ANDAMENTO, 'Termine a rodada atual antes de pedir revanche.')
      );
      return;
    }

    if (partida.pedidosRevanche.has(cliente.numero)) {
      return; // pedido duplicado ignorado de forma idempotente
    }

    partida.pedidosRevanche.add(cliente.numero);

    if (partida.pedidosRevanche.size === 2) {
      this.iniciarNovaRodada(partida);
      return;
    }

    // Avisa o adversário que o outro jogador deseja jogar novamente
    const adversario = partida.jogadores.find((jogador) => jogador !== cliente);
    this.enviarParaJogador(adversario, {
      tipo: TIPOS_SERVIDOR.REVANCHE_SOLICITADA,
      solicitante: cliente.nome,
    });
  }

  /**
   * Reassocia uma nova conexão WebSocket a uma partida ativa usando o token de sessão
   * dentro da janela de tolerância a falhas, restaurando integralmente o estado do jogo.
   * @param {object} novoCliente - Nova conexão WebSocket aberta após queda ou recarga (F5).
   * @param {unknown} tokenBruto - Token de sessão anteriormente emitido para o jogador.
   * @returns {void}
   */
  reconectarSessao(novoCliente, tokenBruto) {
    if (novoCliente.partida) {
      this.enviar(novoCliente, criarMensagemErro(CODIGOS_ERRO.JA_EM_PARTIDA, 'Você já está em uma partida.'));
      return;
    }

    const token = sanitizarTokenSessao(tokenBruto);
    const sessaoPendente = this.sessoesDesconectadas.get(token);

    if (!sessaoPendente) {
      this.enviar(novoCliente, {
        tipo: TIPOS_SERVIDOR.SESSAO_EXPIRADA,
        mensagem: 'A sessão anterior já foi encerrada ou expirou.',
      });
      return;
    }

    const { partida, numeroJogador, nome } = sessaoPendente;
    if (this.jogadoresOnline.has(nome.toLowerCase())) { // a conta já entrou por outra conexão
      this.enviar(novoCliente, { tipo: TIPOS_SERVIDOR.SESSAO_EXPIRADA, mensagem: 'Esta conta já está conectada.' });
      return;
    }

    clearTimeout(sessaoPendente.temporizador);
    this.sessoesDesconectadas.delete(token);
    this.removerDeEspera(novoCliente);
    novoCliente.nome = nome;
    novoCliente.numero = numeroJogador;
    novoCliente.partida = partida;
    novoCliente.tokenSessao = token;
    novoCliente.autenticado = true; // o token emitido a este usuário comprova a identidade
    this.jogadoresOnline.set(nome.toLowerCase(), novoCliente);
    this.enviar(novoCliente, { tipo: TIPOS_SERVIDOR.AUTENTICADO, nome });

    partida.jogadores[numeroJogador - 1] = novoCliente;
    partida.desconectados.delete(numeroJogador);

    this.registrarLog(`[PARTIDA #${partida.id}] ${nome} reconectou dentro da janela de tolerância.`);

    const adversario = partida.jogadores[2 - numeroJogador];
    this.enviarParaJogador(adversario, {
      tipo: TIPOS_SERVIDOR.ADVERSARIO_RECONECTADO,
      nome,
    });

    this.transmitirEstado(partida);

    // Se o outro jogador também estiver desconectado no instante da retomada, informa o reconectado
    if (adversario && adversario.desconectado) {
      this.enviarParaJogador(novoCliente, {
        tipo: TIPOS_SERVIDOR.ADVERSARIO_DESCONECTADO,
        nome: adversario.nome,
        segundosRestantes: Math.ceil(this.tempoToleranciaReconexaoMs / 1000),
      });
    }
  }

  /**
   * Encerra definitivamente uma partida ativa, cancela timers pendentes e notifica o adversário.
   * @param {object} partida - Partida a encerrar.
   * @param {number} numeroQuemSaiu - Número do jogador (1 ou 2) que motivou o encerramento.
   * @param {string} nomeQuemSaiu - Apelido do jogador que saiu.
   * @param {string} motivo - Razão do encerramento ('saida_voluntaria' ou 'timeout_reconexao').
   * @returns {void}
   */
  encerrarPartidaDefinitivamente(partida, numeroQuemSaiu, nomeQuemSaiu, motivo) {
    if (!this.partidasAtivas.has(partida.id)) {
      return;
    }

    this.partidasAtivas.delete(partida.id);

    // Sair no meio de uma rodada já iniciada conta como derrota para quem saiu
    if (partida.resultado === null && partida.ultimaJogada !== null) {
      this.registrarResultadoRanking(partida, 3 - numeroQuemSaiu);
    }

    // Cancela quaisquer temporizadores de reconexão vinculados aos tokens desta partida
    partida.tokens.forEach((token) => {
      const pendente = this.sessoesDesconectadas.get(token);
      if (pendente) {
        clearTimeout(pendente.temporizador);
        this.sessoesDesconectadas.delete(token);
      }
    });

    this.registrarLog(`[PARTIDA #${partida.id}] Encerrada (${nomeQuemSaiu} saiu: ${motivo}).`);

    partida.jogadores.forEach((jogador, indice) => {
      const numeroAtual = indice + 1;
      if (!jogador.desconectado) {
        jogador.partida = null;
        jogador.numero = null;
        jogador.tokenSessao = null;
        if (numeroAtual !== numeroQuemSaiu) {
          this.enviar(jogador, {
            tipo: TIPOS_SERVIDOR.ADVERSARIO_SAIU,
            nome: nomeQuemSaiu,
            motivo,
          });
        }
      }
    });
    this.transmitirLobby();
  }

  /**
   * Dispara o encerramento da partida quando o prazo de reconexão de um jogador expira.
   * @param {string} tokenSessao - Token da sessão cujo prazo terminou.
   * @returns {void}
   */
  expirarReconexao(tokenSessao) {
    const sessao = this.sessoesDesconectadas.get(tokenSessao);
    if (!sessao) {
      return;
    }
    this.sessoesDesconectadas.delete(tokenSessao);
    this.encerrarPartidaDefinitivamente(
      sessao.partida,
      sessao.numeroJogador,
      sessao.nome,
      'timeout_reconexao'
    );
  }

  /**
   * Trata saída voluntária ou queda de conexão de um cliente. Em caso de queda de rede
   * durante uma partida, abre uma janela de tolerância antes de encerrá-la.
   * @param {object} cliente - Jogador que saiu ou desconectou.
   * @param {string} [motivo='desconexao'] - Origem da saída ('desconexao' ou 'saida_voluntaria').
   * @returns {void}
   */
  removerCliente(cliente, motivo = 'desconexao') {
    this.removerDeEspera(cliente);
    this.cancelarDesafios(cliente, 'cancelado');
    if (motivo === 'desconexao') {
      this.removerOnline(cliente);
    }

    const partida = cliente.partida;
    if (!partida) {
      return;
    }

    const numeroJogador = cliente.numero;
    const nomeJogador = cliente.nome;
    const tokenSessao = cliente.tokenSessao;

    // Saída explícita pelo botão "Sair da partida" encerra imediatamente
    if (motivo === 'saida_voluntaria' || this.tempoToleranciaReconexaoMs <= 0) {
      this.encerrarPartidaDefinitivamente(partida, numeroJogador, nomeJogador, motivo);
      return;
    }

    // Queda inesperada (F5 / queda de Wi-Fi / heartbeat): mantém a partida em tolerância
    partida.desconectados.add(numeroJogador);
    cliente.partida = null;
    cliente.numero = null;
    cliente.tokenSessao = null;

    partida.jogadores[numeroJogador - 1] = {
      nome: nomeJogador,
      numero: numeroJogador,
      desconectado: true,
    };

    const segundosTolerancia = Math.ceil(this.tempoToleranciaReconexaoMs / 1000);
    const temporizador = setTimeout(() => {
      this.expirarReconexao(tokenSessao);
    }, this.tempoToleranciaReconexaoMs);

    this.sessoesDesconectadas.set(tokenSessao, {
      partida,
      numeroJogador,
      nome: nomeJogador,
      temporizador,
    });

    this.registrarLog(
      `[PARTIDA #${partida.id}] ${nomeJogador} perdeu a conexão. Janela de reconexão: ${segundosTolerancia}s.`
    );

    const adversario = partida.jogadores[2 - numeroJogador];
    this.enviarParaJogador(adversario, {
      tipo: TIPOS_SERVIDOR.ADVERSARIO_DESCONECTADO,
      nome: nomeJogador,
      segundosRestantes: segundosTolerancia,
    });
  }

  /**
   * Garante que o cliente fez login; caso contrário, responde com erro.
   * @param {object} cliente - Conexão a verificar.
   * @returns {boolean} true se o cliente está autenticado.
   */
  exigirAutenticacao(cliente) {
    if (!cliente.autenticado) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.NAO_AUTENTICADO, 'Faça login para continuar.'));
    }
    return Boolean(cliente.autenticado);
  }

  /**
   * Cria uma conta nova e já inicia a sessão do usuário.
   * @param {object} cliente - Conexão solicitante.
   * @param {unknown} nomeBruto - Nome de usuário desejado.
   * @param {unknown} senhaBruta - Senha desejada.
   * @returns {Promise<void>}
   */
  async cadastrar(cliente, nomeBruto, senhaBruta) {
    if (cliente.autenticado) return;
    const resultado = await this.usuarios.cadastrar(nomeBruto, senhaBruta);
    if (!resultado.ok) {
      this.enviar(cliente, criarMensagemErro(resultado.codigo, resultado.mensagem));
      return;
    }
    this.iniciarSessaoUsuario(cliente, resultado.nome);
  }

  /**
   * Confere as credenciais e inicia a sessão do usuário.
   * @param {object} cliente - Conexão solicitante.
   * @param {unknown} nomeBruto - Nome de usuário.
   * @param {unknown} senhaBruta - Senha.
   * @returns {Promise<void>}
   */
  async login(cliente, nomeBruto, senhaBruta) {
    if (cliente.autenticado) return;
    const resultado = await this.usuarios.autenticar(nomeBruto, senhaBruta);
    if (!resultado.ok) {
      this.enviar(cliente, criarMensagemErro(resultado.codigo, resultado.mensagem));
      return;
    }
    this.iniciarSessaoUsuario(cliente, resultado.nome);
  }

  /**
   * Marca a conexão como autenticada e a coloca na lista de jogadores online.
   * @param {object} cliente - Conexão do usuário.
   * @param {string} nome - Nome de usuário já validado.
   * @returns {void}
   */
  iniciarSessaoUsuario(cliente, nome) {
    const chave = nome.toLowerCase();
    if (cliente.readyState !== 1) return; // a conexão fechou enquanto a senha era verificada
    if (this.jogadoresOnline.has(chave)) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.JA_CONECTADO, 'Esta conta já está conectada em outro lugar.'));
      return;
    }
    cliente.nome = nome;
    cliente.autenticado = true;
    this.jogadoresOnline.set(chave, cliente);
    this.registrarLog(`[LOGIN] ${nome} entrou.`);
    this.enviar(cliente, { tipo: TIPOS_SERVIDOR.AUTENTICADO, nome });
    this.transmitirLobby();
  }

  /**
   * Tira o usuário da lista de online (usado quando a conexão cai).
   * @param {object} cliente - Conexão encerrada.
   * @returns {void}
   */
  removerOnline(cliente) {
    if (cliente.autenticado && this.jogadoresOnline.get(cliente.nome.toLowerCase()) === cliente) {
      this.jogadoresOnline.delete(cliente.nome.toLowerCase());
    }
  }

  /**
   * Informa o que um jogador online está fazendo.
   * @param {object} jogador - Conexão autenticada.
   * @returns {'livre' | 'em_partida' | 'na_fila' | 'em_desafio'} Situação atual.
   */
  obterStatus(jogador) {
    if (jogador.partida) return 'em_partida';
    if (this.filaEspera.includes(jogador)) return 'na_fila';
    if (jogador.desafioPara || jogador.desafiante) return 'em_desafio';
    return 'livre';
  }

  /**
   * Envia a lista de jogadores online e o ranking a quem está fora de partida.
   * @returns {void}
   */
  transmitirLobby() {
    if (!this.usuarios) return;
    const jogadores = [...this.jogadoresOnline.values()].map((jogador) => ({
      nome: jogador.nome,
      status: this.obterStatus(jogador),
    }));
    const ranking = this.usuarios.obterRanking(10);
    this.jogadoresOnline.forEach((jogador) => {
      if (!jogador.partida) {
        this.enviar(jogador, { tipo: TIPOS_SERVIDOR.LOBBY, jogadores, ranking });
      }
    });
  }

  /**
   * Atualiza o ranking com o resultado de uma rodada.
   * @param {object} partida - Partida da rodada.
   * @param {number} vencedor - 1 ou 2 para o número do vencedor; 0 para empate.
   * @returns {void}
   */
  registrarResultadoRanking(partida, vencedor) {
    if (!this.usuarios) return;
    if (vencedor === 0) {
      partida.jogadores.forEach((jogador) => this.usuarios.registrarResultado(jogador.nome, 'empate'));
    } else {
      this.usuarios.registrarResultado(partida.jogadores[vencedor - 1].nome, 'vitoria');
      this.usuarios.registrarResultado(partida.jogadores[2 - vencedor].nome, 'derrota');
    }
    this.transmitirLobby();
  }

  /**
   * Envia um desafio a outro jogador online que esteja livre.
   * @param {object} cliente - Jogador que desafia (será o jogador 1, peças vermelhas).
   * @param {unknown} nomeAlvoBruto - Nome do jogador desafiado.
   * @returns {void}
   */
  desafiar(cliente, nomeAlvoBruto) {
    if (!this.exigirAutenticacao(cliente)) return;
    if (cliente.partida) {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.JA_EM_PARTIDA, 'Você já está em uma partida.'));
      return;
    }
    const alvo = this.jogadoresOnline.get(String(nomeAlvoBruto ?? '').toLowerCase());
    if (!alvo || alvo === cliente || this.obterStatus(alvo) !== 'livre') {
      this.enviar(cliente, criarMensagemErro(CODIGOS_ERRO.JOGADOR_INDISPONIVEL, 'Esse jogador não está disponível.'));
      return;
    }
    this.removerDeEspera(cliente);
    this.cancelarDesafios(cliente, 'cancelado');
    cliente.desafioPara = alvo;
    alvo.desafiante = cliente;
    this.registrarLog(`[DESAFIO] ${cliente.nome} desafiou ${alvo.nome}.`);
    this.enviar(alvo, { tipo: TIPOS_SERVIDOR.DESAFIO_RECEBIDO, de: cliente.nome });
    this.transmitirLobby();
  }

  /**
   * Responde ao desafio recebido; se aceito, inicia a partida.
   * @param {object} cliente - Jogador desafiado.
   * @param {boolean} aceito - true para aceitar, false para recusar.
   * @returns {void}
   */
  responderDesafio(cliente, aceito) {
    const desafiante = cliente.desafiante;
    if (!desafiante) return;
    cliente.desafiante = null;
    desafiante.desafioPara = null;
    if (!aceito) {
      this.enviar(desafiante, { tipo: TIPOS_SERVIDOR.DESAFIO_RECUSADO, de: cliente.nome, motivo: 'recusado' });
      this.transmitirLobby();
      return;
    }
    this.criarPartida(desafiante, cliente);
  }

  /**
   * Cancela desafios enviados ou recebidos por um cliente e avisa a outra ponta.
   * @param {object} cliente - Jogador cujos desafios serão desfeitos.
   * @param {string} motivo - Motivo informado ao desafiante ('cancelado').
   * @returns {void}
   */
  cancelarDesafios(cliente, motivo) {
    if (cliente.desafioPara) {
      const alvo = cliente.desafioPara;
      alvo.desafiante = null;
      cliente.desafioPara = null;
      this.enviar(alvo, { tipo: TIPOS_SERVIDOR.DESAFIO_CANCELADO, de: cliente.nome });
    }
    if (cliente.desafiante) {
      const desafiante = cliente.desafiante;
      desafiante.desafioPara = null;
      cliente.desafiante = null;
      this.enviar(desafiante, { tipo: TIPOS_SERVIDOR.DESAFIO_RECUSADO, de: cliente.nome, motivo });
    }
  }

  /**
   * Cancela todos os temporizadores pendentes de reconexão (usado no desligamento do servidor).
   * @returns {void}
   */
  limparTemporizadores() {
    this.sessoesDesconectadas.forEach((sessao) => clearTimeout(sessao.temporizador));
    this.sessoesDesconectadas.clear();
  }

  /**
   * Retorna métricas em tempo real sobre a concorrência e sessões em recuperação no servidor.
   * @returns {{ partidasAtivas: number, jogadoresNaFila: number, jogadoresOnline: number, sessoesAguardandoReconexao: number, totalPartidasCriadas: number }} Resumo das métricas.
   */
  obterEstatisticas() {
    return {
      partidasAtivas: this.partidasAtivas.size,
      jogadoresNaFila: this.filaEspera.length,
      jogadoresOnline: this.jogadoresOnline.size,
      sessoesAguardandoReconexao: this.sessoesDesconectadas.size,
      totalPartidasCriadas: this.totalPartidasCriadas,
    };
  }
}

module.exports = { GerenciadorPartidas, TEMPO_TOLERANCIA_RECONEXAO_MS_PADRAO };
