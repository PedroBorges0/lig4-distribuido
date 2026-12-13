/**
 * Arquivo: test/servidor.test.js
 * Descrição: Testes de integração da camada distribuída (HTTP + WebSocket),
 *            verificando emparceiramento FIFO, autenticação, desafios, ranking, partidas
 *            concorrentes isoladas, validação autoritativa, chat, revanche,
 *            desconexão e endpoint de monitoramento GET /status.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 10/12/2026
 * Data de atualização: 12/12/2026
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { criarServidor } = require('../servidor');

/**
 * Conecta um cliente WebSocket de teste com fila interna de mensagens recebidas.
 * @param {number} porta - Porta TCP em que o servidor está escutando.
 * @returns {Promise<{ ws: WebSocket, enviar: (obj: object) => void, aguardarTipo: (tipo: string) => Promise<object>, fechar: () => Promise<void> }>} Cliente auxiliar de teste.
 */
function conectarCliente(porta) {
  return new Promise((resolver, rejeitar) => {
    const ws = new WebSocket(`ws://127.0.0.1:${porta}`);
    const filaMensagens = [];
    const ouvintesPendentes = [];

    ws.on('message', (dados) => {
      const mensagem = JSON.parse(String(dados));
      const idxOuvinte = ouvintesPendentes.findIndex((o) => !o.tipo || o.tipo === mensagem.tipo);
      if (idxOuvinte >= 0) {
        const [ouvinte] = ouvintesPendentes.splice(idxOuvinte, 1);
        clearTimeout(ouvinte.temporizador);
        ouvinte.resolver(mensagem);
      } else {
        filaMensagens.push(mensagem);
      }
    });

    ws.on('open', () => {
      resolver({
        ws,
        enviar(objeto) {
          if (objeto.tipo === 'entrar_fila' && objeto.nome) {
            // Atalho de teste: cria a conta (que já faz login) e entra na fila; a ordem é garantida pelo servidor
            ws.send(JSON.stringify({ tipo: 'cadastrar', nome: objeto.nome, senha: 'senha123' }));
            ws.send(JSON.stringify({ tipo: 'entrar_fila' }));
            return;
          }
          ws.send(JSON.stringify(objeto));
        },
        aguardarTipo(tipoEsperado) {
          const idxFila = filaMensagens.findIndex((m) => m.tipo === tipoEsperado);
          if (idxFila >= 0) {
            return Promise.resolve(filaMensagens.splice(idxFila, 1)[0]);
          }
          return new Promise((res, rej) => {
            const temporizador = setTimeout(() => {
              rej(new Error(`Timeout aguardando mensagem do tipo "${tipoEsperado}"`));
            }, 3000);
            ouvintesPendentes.push({ tipo: tipoEsperado, resolver: res, temporizador });
          });
        },
        fechar() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.once('close', () => res());
            ws.close();
          });
        },
      });
    });

    ws.on('error', rejeitar);
  });
}

test('emparceiramento via fila, validação de turno, vitória, placar e revanche', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);

  const cliente1 = await conectarCliente(porta);
  const cliente2 = await conectarCliente(porta);

  try {
    cliente1.enviar({ tipo: 'entrar_fila', nome: 'Alice' });
    const espera = await cliente1.aguardarTipo('aguardando_fila');
    assert.equal(espera.posicao, 1);

    cliente2.enviar({ tipo: 'entrar_fila', nome: 'Bruno' });
    const [estado1, estado2] = await Promise.all([
      cliente1.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);

    assert.equal(estado1.voce, 1);
    assert.equal(estado2.voce, 2);
    assert.deepEqual(estado1.nomes, ['Alice', 'Bruno']);

    // Jogador 2 tenta jogar fora da vez -> servidor rejeita com erro FORA_DA_VEZ
    cliente2.enviar({ tipo: 'jogada', coluna: 0 });
    const erroTurno = await cliente2.aguardarTipo('erro');
    assert.equal(erroTurno.codigo, 'FORA_DA_VEZ');

    // Sequência até vitória vertical de Alice na coluna 0
    const jogadas = [
      [cliente1, 0], [cliente2, 1],
      [cliente1, 0], [cliente2, 1],
      [cliente1, 0], [cliente2, 1],
      [cliente1, 0],
    ];

    let estadoFinal;
    for (const [jogador, coluna] of jogadas) {
      jogador.enviar({ tipo: 'jogada', coluna });
      const [est1] = await Promise.all([
        cliente1.aguardarTipo('estado_partida'),
        cliente2.aguardarTipo('estado_partida'),
      ]);
      estadoFinal = est1;
    }

    assert.equal(estadoFinal.resultado, 1);
    assert.equal(estadoFinal.celulasVencedoras.length, 4);
    assert.equal(estadoFinal.placar.jogador1, 1);

    // Revanche: primeiro jogador pede, segundo é notificado e aceita
    cliente1.enviar({ tipo: 'revanche' });
    const avisoRevanche = await cliente2.aguardarTipo('revanche_solicitada');
    assert.equal(avisoRevanche.solicitante, 'Alice');

    cliente2.enviar({ tipo: 'revanche' });
    const [novaRodada1, novaRodada2] = await Promise.all([
      cliente1.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);
    assert.equal(novaRodada1.rodada, 2);
    assert.equal(novaRodada2.vez, 2); // alterna quem inicia na revanche
    assert.equal(novaRodada1.resultado, null);
  } finally {
    await cliente1.fechar();
    await cliente2.fechar();
    await servidor.encerrar();
  }
});

test('concorrência: múltiplas partidas simultâneas isoladas e endpoint GET /status', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);

  const [c1, c2, c3, c4] = await Promise.all([
    conectarCliente(porta),
    conectarCliente(porta),
    conectarCliente(porta),
    conectarCliente(porta),
  ]);

  try {
    // Partida 1 via fila rápida
    c1.enviar({ tipo: 'entrar_fila', nome: 'JogadorA' });
    await c1.aguardarTipo('aguardando_fila');
    c2.enviar({ tipo: 'entrar_fila', nome: 'JogadorB' });
    const [p1A] = await Promise.all([
      c1.aguardarTipo('estado_partida'),
      c2.aguardarTipo('estado_partida'),
    ]);

    // Partida 2 também via fila rápida
    c3.enviar({ tipo: 'entrar_fila', nome: 'JogadorC' });
    await c3.aguardarTipo('aguardando_fila');
    c4.enviar({ tipo: 'entrar_fila', nome: 'JogadorD' });
    const [p2C] = await Promise.all([
      c3.aguardarTipo('estado_partida'),
      c4.aguardarTipo('estado_partida'),
    ]);

    assert.notEqual(p1A.idPartida, p2C.idPartida);

    // Verifica métricas HTTP em GET /status
    const respostaStatus = await fetch(`http://127.0.0.1:${porta}/status`);
    assert.equal(respostaStatus.status, 200);
    const metricas = await respostaStatus.json();
    assert.equal(metricas.partidasAtivas, 2);
    assert.equal(metricas.clientesConectados, 4);
    assert.equal(metricas.jogadoresNaFila, 0);

    // Chat na Partida 1 chega apenas para c1 e c2
    c1.enviar({ tipo: 'chat', texto: 'Boa sorte!' });
    const [chat1, chat2] = await Promise.all([
      c1.aguardarTipo('chat'),
      c2.aguardarTipo('chat'),
    ]);
    assert.equal(chat1.texto, 'Boa sorte!');
    assert.equal(chat2.autor, 'JogadorA');

    // Saída voluntária de c3 notifica apenas c4 e reduz partidasAtivas para 1
    c3.enviar({ tipo: 'sair_partida' });
    const saida = await c4.aguardarTipo('adversario_saiu');
    assert.equal(saida.nome, 'JogadorC');
    assert.equal(saida.motivo, 'saida_voluntaria');

    const statusDepois = await (await fetch(`http://127.0.0.1:${porta}/status`)).json();
    assert.equal(statusDepois.partidasAtivas, 1);
  } finally {
    await Promise.all([c1.fechar(), c2.fechar(), c3.fechar(), c4.fechar()]);
    await servidor.encerrar();
  }
});

test('retorna erros padronizados para JSON malformado e uso sem login', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);
  const cliente = await conectarCliente(porta);

  try {
    cliente.ws.send('nao-eh-json');
    const erroJson = await cliente.aguardarTipo('erro');
    assert.equal(erroJson.codigo, 'JSON_INVALIDO');

    cliente.enviar({ tipo: 'entrar_fila' });
    const erroLogin = await cliente.aguardarTipo('erro');
    assert.equal(erroLogin.codigo, 'NAO_AUTENTICADO');
  } finally {
    await cliente.fechar();
    await servidor.encerrar();
  }
});

test('servidor HTTP entrega arquivos públicos permitidos e bloqueia arquivos internos', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);

  try {
    const respHtml = await fetch(`http://127.0.0.1:${porta}/`);
    assert.equal(respHtml.status, 200);
    assert.match(respHtml.headers.get('content-type') || '', /text\/html/);

    const respJs = await fetch(`http://127.0.0.1:${porta}/cliente.js`);
    assert.equal(respJs.status, 200);

    const respCss = await fetch(`http://127.0.0.1:${porta}/estilo.css`);
    assert.equal(respCss.status, 200);

    // Garante que arquivos do backend não podem ser baixados via HTTP
    const respPrivado = await fetch(`http://127.0.0.1:${porta}/servidor.js`);
    assert.equal(respPrivado.status, 404);
  } finally {
    await servidor.encerrar();
  }
});

test('tolerância a falhas: jogador reconecta dentro da janela mantendo tabuleiro e placar', async () => {
  const servidor = criarServidor({ silencioso: true, tempoToleranciaReconexaoMs: 2000 });
  const porta = await servidor.iniciar(0);

  const cliente1 = await conectarCliente(porta);
  const cliente2 = await conectarCliente(porta);
  let cliente1Reconectado = null;

  try {
    cliente1.enviar({ tipo: 'entrar_fila', nome: 'Pedro' });
    await cliente1.aguardarTipo('aguardando_fila');
    cliente2.enviar({ tipo: 'entrar_fila', nome: 'Maria' });

    const [estadoInicial1] = await Promise.all([
      cliente1.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);
    const tokenPedro = estadoInicial1.tokenSessao;
    assert.ok(tokenPedro);

    // Pedro faz uma jogada na coluna 2 antes de cair
    cliente1.enviar({ tipo: 'jogada', coluna: 2 });
    await Promise.all([
      cliente1.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);

    // Simula queda de rede ou F5 do Pedro
    await cliente1.fechar();
    const avisoQueda = await cliente2.aguardarTipo('adversario_desconectado');
    assert.equal(avisoQueda.nome, 'Pedro');

    // Partida permanece viva e visível em GET /status durante a janela de tolerância
    const statusDuranteQueda = await (await fetch(`http://127.0.0.1:${porta}/status`)).json();
    assert.equal(statusDuranteQueda.partidasAtivas, 1);
    assert.equal(statusDuranteQueda.sessoesAguardandoReconexao, 1);

    // Nova conexão envia o token salvo para retomar a mesma partida
    cliente1Reconectado = await conectarCliente(porta);
    cliente1Reconectado.enviar({ tipo: 'reconectar', token: tokenPedro });

    const [avisoRetorno, estadoRestaurado] = await Promise.all([
      cliente2.aguardarTipo('adversario_reconectado'),
      cliente1Reconectado.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);

    assert.equal(avisoRetorno.nome, 'Pedro');
    assert.equal(estadoRestaurado.idPartida, estadoInicial1.idPartida);
    assert.equal(estadoRestaurado.voce, 1);
    assert.equal(estadoRestaurado.vez, 2);
    assert.equal(estadoRestaurado.tabuleiro[5][2], 1); // peça preservada após reconexão

    // Maria continua jogando normalmente e Pedro reconectado recebe a atualização
    cliente2.enviar({ tipo: 'jogada', coluna: 3 });
    const [estadoAposRetorno] = await Promise.all([
      cliente1Reconectado.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);
    assert.equal(estadoAposRetorno.tabuleiro[5][3], 2);
    assert.equal(estadoAposRetorno.vez, 1);
  } finally {
    await cliente1.fechar();
    if (cliente1Reconectado) await cliente1Reconectado.fechar();
    await cliente2.fechar();
    await servidor.encerrar();
  }
});

test('tolerância a falhas: encerra partida após expirar janela de reconexão', async () => {
  const servidor = criarServidor({ silencioso: true, tempoToleranciaReconexaoMs: 120 });
  const porta = await servidor.iniciar(0);

  const cliente1 = await conectarCliente(porta);
  const cliente2 = await conectarCliente(porta);
  let clienteTardio = null;

  try {
    cliente1.enviar({ tipo: 'entrar_fila', nome: 'Carlos' });
    await cliente1.aguardarTipo('aguardando_fila');
    cliente2.enviar({ tipo: 'entrar_fila', nome: 'Diana' });

    const [estado1] = await Promise.all([
      cliente1.aguardarTipo('estado_partida'),
      cliente2.aguardarTipo('estado_partida'),
    ]);

    await cliente1.fechar();
    await cliente2.aguardarTipo('adversario_desconectado');

    // Após 120ms sem retorno, servidor encerra por timeout_reconexao
    const encerramento = await cliente2.aguardarTipo('adversario_saiu');
    assert.equal(encerramento.nome, 'Carlos');
    assert.equal(encerramento.motivo, 'timeout_reconexao');

    // Tentativa tardia com token expirado recebe sessao_expirada
    clienteTardio = await conectarCliente(porta);
    clienteTardio.enviar({ tipo: 'reconectar', token: estado1.tokenSessao });
    const expirada = await clienteTardio.aguardarTipo('sessao_expirada');
    assert.equal(expirada.tipo, 'sessao_expirada');
  } finally {
    await cliente1.fechar();
    if (clienteTardio) await clienteTardio.fechar();
    await cliente2.fechar();
    await servidor.encerrar();
  }
});

test('autenticação: cadastro duplicado, senha errada e conta já conectada', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);
  const [a, b] = await Promise.all([conectarCliente(porta), conectarCliente(porta)]);

  try {
    a.enviar({ tipo: 'cadastrar', nome: 'Pedro', senha: 'senha123' });
    assert.equal((await a.aguardarTipo('autenticado')).nome, 'Pedro');

    b.enviar({ tipo: 'cadastrar', nome: 'pedro', senha: 'outra' });
    assert.equal((await b.aguardarTipo('erro')).codigo, 'USUARIO_EXISTENTE');
    b.enviar({ tipo: 'login', nome: 'Pedro', senha: 'errada' });
    assert.equal((await b.aguardarTipo('erro')).codigo, 'CREDENCIAIS_INVALIDAS');
    b.enviar({ tipo: 'login', nome: 'Pedro', senha: 'senha123' });
    assert.equal((await b.aguardarTipo('erro')).codigo, 'JA_CONECTADO');
  } finally {
    await Promise.all([a.fechar(), b.fechar()]);
    await servidor.encerrar();
  }
});

test('desafio entre jogadores online e ranking por usuário', async () => {
  const servidor = criarServidor({ silencioso: true });
  const porta = await servidor.iniciar(0);
  const [a, b, c] = await Promise.all([conectarCliente(porta), conectarCliente(porta), conectarCliente(porta)]);

  try {
    a.enviar({ tipo: 'cadastrar', nome: 'Ana', senha: 'senha123' });
    b.enviar({ tipo: 'cadastrar', nome: 'Beto', senha: 'senha123' });
    await Promise.all([a.aguardarTipo('autenticado'), b.aguardarTipo('autenticado')]);

    a.enviar({ tipo: 'desafiar', nome: 'Beto' });
    assert.equal((await b.aguardarTipo('desafio_recebido')).de, 'Ana');
    b.enviar({ tipo: 'recusar_desafio' });
    assert.equal((await a.aguardarTipo('desafio_recusado')).de, 'Beto');

    a.enviar({ tipo: 'desafiar', nome: 'Beto' });
    await b.aguardarTipo('desafio_recebido');
    b.enviar({ tipo: 'aceitar_desafio' });
    await Promise.all([a.aguardarTipo('estado_partida'), b.aguardarTipo('estado_partida')]);

    // Ana (vermelho) empilha na coluna 0 e Beto na coluna 1; Ana vence na vertical
    for (const [jogador, coluna] of [[a, 0], [b, 1], [a, 0], [b, 1], [a, 0], [b, 1], [a, 0]]) {
      jogador.enviar({ tipo: 'jogada', coluna });
      await Promise.all([a.aguardarTipo('estado_partida'), b.aguardarTipo('estado_partida')]);
    }

    c.enviar({ tipo: 'cadastrar', nome: 'Carla', senha: 'senha123' });
    const { ranking } = await c.aguardarTipo('lobby');
    assert.deepEqual(ranking[0], { nome: 'Ana', vitorias: 1, derrotas: 0, empates: 0 });
    assert.deepEqual(ranking.find((u) => u.nome === 'Beto'), { nome: 'Beto', vitorias: 0, derrotas: 1, empates: 0 });
  } finally {
    await Promise.all([a.fechar(), b.fechar(), c.fechar()]);
    await servidor.encerrar();
  }
});
