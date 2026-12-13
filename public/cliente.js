/**
 * Arquivo: public/cliente.js
 * Descrição: Lógica do cliente web do Lig 4 Distribuído. Gerencia conexão
 *            WebSocket, troca de mensagens JSON conforme o protocolo,
 *            login, lobby com desafios, ranking, tabuleiro, placar e chat.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 02/12/2026
 * Data de atualização: 12/12/2026
 */

const TOTAL_COLUNAS = 7;
const CLASSES_COR = ['', 'vermelho', 'amarelo'];
const NOMES_COR = ['', 'Vermelho', 'Amarelo'];
const ROTULOS_STATUS = { livre: 'disponível', em_partida: 'em partida', na_fila: 'na fila', em_desafio: 'em desafio' };
const CHAVE_TOKEN_SESSAO = 'lig4_token_sessao';

const obterElemento = (id) => document.getElementById(id);

let socket = null;
let estadoAtual = null;
let idPartidaAnterior = null;
let rodadaAnterior = null;
let ultimaJogadaAnimada = null;
let colunaEmFoco = -1;
let temporizadorNotificacao = null;
let temporizadorReconexao = null;
let usuarioLogado = null; // nome do usuário autenticado nesta conexão

/**
 * Remove o token de sessão armazenado na aba (usado ao encerrar ou expirar a partida).
 * @returns {void}
 */
function limparTokenSessao() {
  sessionStorage.removeItem(CHAVE_TOKEN_SESSAO);
}

/**
 * Alterna qual tela principal está visível (lobby, espera ou partida).
 * @param {'login' | 'lobby' | 'espera' | 'partida'} telaAtiva - Nome da tela a exibir.
 * @returns {void}
 */
function exibirTela(telaAtiva) {
  obterElemento('telaLogin').hidden = telaAtiva !== 'login';
  obterElemento('telaLobby').hidden = telaAtiva !== 'lobby';
  if (telaAtiva !== 'lobby') obterElemento('caixaDesafio').hidden = true;
  obterElemento('telaEspera').hidden = telaAtiva !== 'espera';
  obterElemento('telaPartida').hidden = telaAtiva !== 'partida';
}

/**
 * Atualiza o selo visual de status da conexão WebSocket no cabeçalho.
 * @param {'conectando' | 'conectado' | 'desconectado'} estado - Estado atual do socket.
 * @param {string} texto - Rótulo exibido ao usuário.
 * @returns {void}
 */
function atualizarIndicadorConexao(estado, texto) {
  const badge = obterElemento('indicadorConexao');
  badge.className = `badge-conexao ${estado}`;
  obterElemento('textoConexao').textContent = texto;
}

/**
 * Mostra uma notificação temporária no topo da página (erro ou confirmação).
 * @param {string} texto - Mensagem a exibir ao usuário.
 * @param {'erro' | 'sucesso'} [tipo='erro'] - Estilo visual da notificação.
 * @returns {void}
 */
function mostrarNotificacao(texto, tipo = 'erro') {
  const caixa = obterElemento('notificacao');
  caixa.textContent = texto;
  caixa.className = tipo === 'sucesso' ? 'notificacao sucesso' : 'notificacao';
  caixa.hidden = false;

  clearTimeout(temporizadorNotificacao);
  temporizadorNotificacao = setTimeout(() => {
    caixa.hidden = true;
  }, 4500);
}

/**
 * Serializa e envia uma mensagem JSON ao servidor se a conexão WebSocket estiver aberta.
 * @param {object} mensagem - Objeto contendo o campo "tipo" do protocolo.
 * @returns {boolean} true se a mensagem foi enviada; false caso desconectado.
 */
function enviarMensagem(mensagem) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    mostrarNotificacao('Sem conexão com o servidor. Aguarde a reconexão ou recarregue a página.');
    return false;
  }
  socket.send(JSON.stringify(mensagem));
  return true;
}

/**
 * Adiciona uma mensagem de sistema (aviso informativo) no histórico de chat.
 * @param {string} texto - Texto informativo exibido de forma centralizada.
 * @returns {void}
 */
function adicionarMensagemSistema(texto) {
  const item = document.createElement('li');
  item.className = 'msg-item sistema';
  item.textContent = texto;
  obterElemento('listaMensagens').append(item);
  item.scrollIntoView({ block: 'nearest' });
}

/**
 * Adiciona uma mensagem enviada por um jogador ao painel de chat (protegida contra XSS).
 * @param {{ autor: string, numeroAutor: number, texto: string, horario?: string }} dados - Payload da mensagem "chat".
 * @returns {void}
 */
function adicionarMensagemChat(dados) {
  const item = document.createElement('li');
  item.className = 'msg-item';

  const topo = document.createElement('div');
  topo.className = 'msg-topo';

  const autorEl = document.createElement('span');
  autorEl.className = dados.numeroAutor === 1 ? 'msg-autor-1' : 'msg-autor-2';
  autorEl.textContent = dados.autor;

  const horarioEl = document.createElement('span');
  horarioEl.className = 'msg-horario';
  horarioEl.textContent = dados.horario || '';

  const corpoEl = document.createElement('div');
  corpoEl.textContent = dados.texto; // textContent impede injeção de HTML/scripts

  topo.append(autorEl, horarioEl);
  item.append(topo, corpoEl);
  obterElemento('listaMensagens').append(item);
  item.scrollIntoView({ block: 'nearest' });
}

/**
 * Cria os 7 indicadores superiores de pré-visualização da peça ao passar o mouse na coluna.
 * @returns {void}
 */
function inicializarIndicadoresColuna() {
  const container = obterElemento('indicadoresColuna');
  const slots = [];
  for (let coluna = 0; coluna < TOTAL_COLUNAS; coluna++) {
    const slot = document.createElement('div');
    slot.className = 'indicador-slot';
    const preview = document.createElement('span');
    preview.className = 'peca-preview';
    preview.dataset.coluna = String(coluna);
    slot.append(preview);
    slots.push(slot);
  }
  container.replaceChildren(...slots);
}

/**
 * Atualiza o destaque visual da coluna sob o ponteiro do mouse quando for a vez do jogador.
 * @param {number} coluna - Índice da coluna (0 a 6) ou -1 para remover destaque.
 * @returns {void}
 */
function destacarColuna(coluna) {
  colunaEmFoco = coluna;
  const minhaVez = Boolean(estadoAtual && estadoAtual.resultado === null && estadoAtual.vez === estadoAtual.voce);
  const classeCor = estadoAtual ? CLASSES_COR[estadoAtual.voce] : '';

  document.querySelectorAll('.peca-preview').forEach((preview) => {
    const idx = Number(preview.dataset.coluna);
    const mostrar = minhaVez && idx === coluna;
    preview.className = mostrar ? `peca-preview ${classeCor} visivel` : 'peca-preview';
  });

  document.querySelectorAll('#tabuleiro .casa').forEach((casa) => {
    const idx = Number(casa.dataset.coluna);
    casa.classList.toggle('coluna-destacada', minhaVez && idx === coluna);
  });
}

/**
 * Verifica se determinada coordenada faz parte da sequência vencedora retornada pelo servidor.
 * @param {number[][] | null} celulasVencedoras - Lista de pares [linha, coluna].
 * @param {number} linha - Linha a consultar.
 * @param {number} coluna - Coluna a consultar.
 * @returns {boolean} true se a casa pertence à sequência vencedora.
 */
function ehCelulaVencedora(celulasVencedoras, linha, coluna) {
  if (!Array.isArray(celulasVencedoras)) return false;
  return celulasVencedoras.some(([l, c]) => l === linha && c === coluna);
}

/**
 * Atualiza placar, barra de status, tabuleiro 6x7 e botões de pós-jogo com base no estado oficial.
 * @param {object} estado - Mensagem "estado_partida" enviada pelo servidor.
 * @returns {void}
 */
function renderizarEstadoPartida(estado) {
  estadoAtual = estado;
  if (estado.tokenSessao) {
    sessionStorage.setItem(CHAVE_TOKEN_SESSAO, estado.tokenSessao);
  }
  exibirTela('partida');

  // Limpa histórico do chat quando entra em uma nova partida
  if (estado.idPartida !== idPartidaAnterior) {
    idPartidaAnterior = estado.idPartida;
    rodadaAnterior = estado.rodada;
    ultimaJogadaAnimada = null;
    obterElemento('listaMensagens').replaceChildren();
    adicionarMensagemSistema(
      `Partida #${estado.idPartida} iniciada! Você joga com as peças ${NOMES_COR[estado.voce].toLowerCase()}s.`
    );
  } else if (estado.rodada !== rodadaAnterior) {
    rodadaAnterior = estado.rodada;
    ultimaJogadaAnimada = null;
    adicionarMensagemSistema(`Rodada ${estado.rodada} iniciada! Boa sorte.`);
  }

  // Metadados e placar
  obterElemento('infoPartida').textContent = `Partida #${estado.idPartida} • Rodada ${estado.rodada}`;
  obterElemento('nomeJogador1').textContent = estado.nomes[0];
  obterElemento('nomeJogador2').textContent = estado.nomes[1];
  obterElemento('etiquetaJogador1').textContent = estado.voce === 1 ? 'Vermelho (Você)' : 'Vermelho';
  obterElemento('etiquetaJogador2').textContent = estado.voce === 2 ? 'Amarelo (Você)' : 'Amarelo';
  obterElemento('pontosJogador1').textContent = String(estado.placar.jogador1);
  obterElemento('pontosJogador2').textContent = String(estado.placar.jogador2);
  obterElemento('pontosEmpates').textContent = String(estado.placar.empates);

  const bloco1 = obterElemento('cartaoJogador1');
  const bloco2 = obterElemento('cartaoJogador2');
  bloco1.className = `jogador-bloco${estado.resultado === null && estado.vez === 1 ? ' ativo-vermelho' : ''}`;
  bloco2.className = `jogador-bloco${estado.resultado === null && estado.vez === 2 ? ' ativo-amarelo' : ''}`;

  // Barra de status
  const minhaVez = estado.resultado === null && estado.vez === estado.voce;
  const barraStatus = obterElemento('statusPartida');
  barraStatus.className = 'barra-status';

  if (estado.resultado === 0) {
    barraStatus.textContent = 'Empate! O tabuleiro ficou completamente cheio.';
    barraStatus.classList.add('empate');
  } else if (estado.resultado !== null) {
    if (estado.resultado === estado.voce) {
      barraStatus.textContent = 'Parabéns, você venceu a rodada!';
      barraStatus.classList.add('vitoria');
    } else {
      barraStatus.textContent = `${estado.nomes[estado.resultado - 1]} venceu esta rodada.`;
      barraStatus.classList.add('derrota');
    }
  } else if (minhaVez) {
    barraStatus.textContent = `Sua vez! Escolha uma coluna (${NOMES_COR[estado.voce]}).`;
  } else {
    barraStatus.textContent = `Aguardando jogada de ${estado.nomes[estado.vez - 1]}...`;
  }

  // Identifica se há uma nova peça para animar queda
  const chaveUltima = estado.ultimaJogada
    ? `${estado.rodada}-${estado.ultimaJogada.linha}-${estado.ultimaJogada.coluna}`
    : null;
  const animarUltima = Boolean(chaveUltima && chaveUltima !== ultimaJogadaAnimada);
  ultimaJogadaAnimada = chaveUltima;

  // Renderização das 42 casas do tabuleiro
  const casas = [];
  estado.tabuleiro.forEach((linhaValores, linha) => {
    linhaValores.forEach((valor, coluna) => {
      const botaoCasa = document.createElement('button');
      botaoCasa.type = 'button';
      botaoCasa.dataset.coluna = String(coluna);

      const classes = ['casa'];
      if (valor !== 0) classes.push(CLASSES_COR[valor]);

      const ehUltima =
        estado.ultimaJogada &&
        estado.ultimaJogada.linha === linha &&
        estado.ultimaJogada.coluna === coluna;

      if (ehUltima) {
        classes.push('ultima-jogada');
        if (animarUltima) classes.push('caindo');
      }

      if (ehCelulaVencedora(estado.celulasVencedoras, linha, coluna)) {
        classes.push('vencedora');
      }

      botaoCasa.className = classes.join(' ');
      botaoCasa.disabled = !minhaVez;
      botaoCasa.ariaLabel = `Linha ${linha + 1}, Coluna ${coluna + 1}: ${NOMES_COR[valor] || 'Vazia'}`;
      botaoCasa.onmouseenter = () => destacarColuna(coluna);
      botaoCasa.onfocus = () => destacarColuna(coluna);
      botaoCasa.onclick = () => enviarMensagem({ tipo: 'jogada', coluna });
      casas.push(botaoCasa);
    });
  });

  const tabuleiroEl = obterElemento('tabuleiro');
  tabuleiroEl.replaceChildren(...casas);
  tabuleiroEl.onmouseleave = () => destacarColuna(-1);
  destacarColuna(minhaVez ? colunaEmFoco : -1);

  // Botões pós-rodada
  const acoesPosJogo = obterElemento('acoesPosJogo');
  const botaoRevanche = obterElemento('botaoRevanche');
  if (estado.resultado !== null) {
    acoesPosJogo.hidden = false;
    botaoRevanche.disabled = false;
    botaoRevanche.textContent = 'Pedir Revanche';
  } else {
    acoesPosJogo.hidden = true;
  }
}

/**
 * Trata cada mensagem recebida do servidor conforme o protocolo JSON definido.
 * @param {MessageEvent} evento - Evento do WebSocket contendo os dados serializados.
 * @returns {void}
 */
function tratarMensagemServidor(evento) {
  let mensagem;
  try {
    mensagem = JSON.parse(evento.data);
  } catch {
    return;
  }

  switch (mensagem.tipo) {
    case 'aguardando_fila':
      obterElemento('tituloEspera').textContent = 'Procurando adversário...';
      obterElemento('subtituloEspera').textContent =
        `Você está na posição ${mensagem.posicao} da fila de emparceiramento.`;
      exibirTela('espera');
      break;

    case 'autenticado':
      usuarioLogado = mensagem.nome;
      obterElemento('nomeLogado').textContent = usuarioLogado;
      obterElemento('campoSenha').value = '';
      if (!estadoAtual) exibirTela('lobby');
      break;

    case 'lobby':
      renderizarLobby(mensagem);
      break;

    case 'desafio_recebido':
      obterElemento('nomeDesafiante').textContent = mensagem.de;
      obterElemento('caixaDesafio').hidden = false;
      break;

    case 'desafio_cancelado':
      obterElemento('caixaDesafio').hidden = true;
      mostrarNotificacao(`${mensagem.de} cancelou o desafio.`);
      break;

    case 'desafio_recusado':
      mostrarNotificacao(
        mensagem.motivo === 'recusado' ? `${mensagem.de} recusou o desafio.` : `${mensagem.de} ficou indisponível.`
      );
      break;

    case 'estado_partida':
      renderizarEstadoPartida(mensagem);
      break;

    case 'chat':
      adicionarMensagemChat(mensagem);
      break;

    case 'revanche_solicitada': {
      adicionarMensagemSistema(`${mensagem.solicitante} pediu revanche!`);
      const botaoRevanche = obterElemento('botaoRevanche');
      if (!botaoRevanche.disabled) {
        botaoRevanche.textContent = 'Aceitar Revanche!';
      }
      break;
    }

    case 'adversario_desconectado': {
      const aviso = `${mensagem.nome || 'O adversário'} perdeu a conexão. Aguardando reconexão (${mensagem.segundosRestantes}s)...`;
      mostrarNotificacao(aviso);
      adicionarMensagemSistema(aviso);
      obterElemento('statusPartida').textContent = aviso;
      break;
    }

    case 'adversario_reconectado': {
      const aviso = `${mensagem.nome || 'O adversário'} reconectou à partida!`;
      mostrarNotificacao(aviso, 'sucesso');
      adicionarMensagemSistema(aviso);
      break;
    }

    case 'adversario_saiu': {
      limparTokenSessao();
      estadoAtual = null;
      idPartidaAnterior = null;
      const textoMotivo =
        mensagem.motivo === 'timeout_reconexao'
          ? `${mensagem.nome || 'O adversário'} não reconectou dentro do prazo. Partida encerrada.`
          : `${mensagem.nome || 'O adversário'} saiu da partida.`;
      mostrarNotificacao(textoMotivo);
      voltarParaTelaInicial();
      break;
    }

    case 'sessao_expirada':
      limparTokenSessao();
      estadoAtual = null;
      idPartidaAnterior = null;
      voltarParaTelaInicial();
      break;

    case 'erro':
      mostrarNotificacao(mensagem.mensagem || 'Operação não permitida pelo servidor.');
      break;
  }
}

/**
 * Mostra o lobby se o usuário estiver logado; caso contrário, a tela de login.
 * @returns {void}
 */
function voltarParaTelaInicial() {
  exibirTela(usuarioLogado ? 'lobby' : 'login');
}

/**
 * Desenha a lista de jogadores online (com botão Desafiar) e a tabela de ranking.
 * @param {{ jogadores: Array<{nome: string, status: string}>, ranking: Array<{nome: string, vitorias: number, derrotas: number, empates: number}> }} dados - Mensagem "lobby" do servidor.
 * @returns {void}
 */
function renderizarLobby({ jogadores, ranking }) {
  obterElemento('listaJogadores').replaceChildren(...jogadores.map((jogador) => {
    const item = document.createElement('li');
    const nome = document.createElement('span');
    nome.textContent = jogador.nome === usuarioLogado ? `${jogador.nome} (você)` : jogador.nome;
    const status = document.createElement('span');
    status.className = 'status-jogador';
    status.textContent = ROTULOS_STATUS[jogador.status] || jogador.status;
    item.append(nome, status);
    if (jogador.nome !== usuarioLogado) {
      const botao = document.createElement('button');
      botao.type = 'button';
      botao.className = 'botao contorno pequeno';
      botao.textContent = 'Desafiar';
      botao.disabled = jogador.status !== 'livre';
      botao.onclick = () => {
        if (enviarMensagem({ tipo: 'desafiar', nome: jogador.nome })) {
          mostrarNotificacao(`Desafio enviado a ${jogador.nome}. Aguardando resposta...`, 'sucesso');
        }
      };
      item.append(botao);
    }
    return item;
  }));

  obterElemento('corpoRanking').replaceChildren(...ranking.map((linha, indice) => {
    const tr = document.createElement('tr');
    tr.className = linha.nome === usuarioLogado ? 'eu' : '';
    [indice + 1, linha.nome, linha.vitorias, linha.derrotas, linha.empates].forEach((valor) => {
      const td = document.createElement('td');
      td.textContent = valor; // textContent evita injeção de HTML
      tr.append(td);
    });
    return tr;
  }));
}

/**
 * Abre a conexão WebSocket com o servidor, tenta retomar eventual partida ativa
 * via token de sessão e configura reconexão automática do socket em caso de queda.
 * @returns {void}
 */
function conectarServidor() {
  clearTimeout(temporizadorReconexao);
  const protocoloWs = location.protocol === 'https:' ? 'wss' : 'ws';
  atualizarIndicadorConexao('conectando', 'Conectando...');

  socket = new WebSocket(`${protocoloWs}://${location.host}`);

  socket.onopen = () => {
    atualizarIndicadorConexao('conectado', 'Conectado');
    const tokenSalvo = sessionStorage.getItem(CHAVE_TOKEN_SESSAO);
    if (tokenSalvo) {
      enviarMensagem({ tipo: 'reconectar', token: tokenSalvo });
    }
  };

  socket.onmessage = tratarMensagemServidor;

  socket.onclose = () => {
    atualizarIndicadorConexao('desconectado', 'Reconectando...');
    usuarioLogado = null; // a nova conexão precisa autenticar de novo (ou retomar pelo token)
    const possuiSessaoAtiva = Boolean(sessionStorage.getItem(CHAVE_TOKEN_SESSAO));
    if (!possuiSessaoAtiva) {
      estadoAtual = null;
      idPartidaAnterior = null;
      exibirTela('login');
    }
    mostrarNotificacao('Conexão com o servidor perdida. Tentando reconectar em 2 segundos...');
    temporizadorReconexao = setTimeout(conectarServidor, 2000);
  };
}

/**
 * Registra todos os eventos de interação dos botões e formulários da interface.
 * @returns {void}
 */
function configurarEventosInterface() {
  obterElemento('formLogin').onsubmit = (evento) => {
    evento.preventDefault();
    enviarMensagem({ tipo: 'login', nome: obterElemento('campoUsuario').value.trim(), senha: obterElemento('campoSenha').value });
  };

  obterElemento('botaoCadastrar').onclick = () => {
    if (!obterElemento('formLogin').reportValidity()) return;
    enviarMensagem({ tipo: 'cadastrar', nome: obterElemento('campoUsuario').value.trim(), senha: obterElemento('campoSenha').value });
  };

  obterElemento('botaoEntrarFila').onclick = () => enviarMensagem({ tipo: 'entrar_fila' });
  obterElemento('botaoAceitarDesafio').onclick = () => {
    obterElemento('caixaDesafio').hidden = true;
    enviarMensagem({ tipo: 'aceitar_desafio' });
  };
  obterElemento('botaoRecusarDesafio').onclick = () => {
    obterElemento('caixaDesafio').hidden = true;
    enviarMensagem({ tipo: 'recusar_desafio' });
  };

  const voltarAoLobby = () => {
    limparTokenSessao();
    enviarMensagem({ tipo: 'sair_partida' });
    estadoAtual = null;
    idPartidaAnterior = null;
    voltarParaTelaInicial();
  };

  obterElemento('botaoCancelarEspera').onclick = voltarAoLobby;
  obterElemento('botaoSairPartida').onclick = voltarAoLobby;
  obterElemento('botaoVoltarLobby').onclick = voltarAoLobby;

  obterElemento('botaoRevanche').onclick = () => {
    if (enviarMensagem({ tipo: 'revanche' })) {
      const botao = obterElemento('botaoRevanche');
      botao.disabled = true;
      botao.textContent = 'Aguardando adversário...';
      adicionarMensagemSistema('Você pediu revanche. Aguardando o adversário aceitar...');
    }
  };

  obterElemento('formChat').onsubmit = (evento) => {
    evento.preventDefault();
    const campo = obterElemento('campoChat');
    const texto = campo.value.trim();
    if (texto && enviarMensagem({ tipo: 'chat', texto })) {
      campo.value = '';
    }
  };
}

inicializarIndicadoresColuna();
configurarEventosInterface();
conectarServidor();
