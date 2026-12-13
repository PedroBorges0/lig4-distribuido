/**
 * Arquivo: test/jogo.test.js
 * Descrição: Testes unitários automatizados para validar todas as regras puras
 *            do jogo Lig 4 (vitórias em todas as direções, empate e validações).
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 08/12/2026
 * Data de atualização: 10/12/2026
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const regras = require('../jogo');

/**
 * Executa uma sequência de jogadas alternadas ou explícitas e retorna
 * o tabuleiro resultante e a posição da última peça inserida.
 * @param {Array<[number, number]>} jogadas - Lista de pares [coluna, numeroJogador].
 * @returns {{ tabuleiro: number[][], ultimaLinha: number, ultimaColuna: number }} Estado resultante.
 */
function executarJogadas(jogadas) {
  const tabuleiro = regras.criarTabuleiro();
  let ultimaLinha = -1;
  let ultimaColuna = -1;
  for (const [coluna, jogador] of jogadas) {
    ultimaLinha = regras.soltarPeca(tabuleiro, coluna, jogador);
    ultimaColuna = coluna;
  }
  return { tabuleiro, ultimaLinha, ultimaColuna };
}

test('cria tabuleiro vazio 6x7 preenchido com zeros', () => {
  const tabuleiro = regras.criarTabuleiro();
  assert.equal(tabuleiro.length, 6);
  assert.equal(tabuleiro[0].length, 7);
  assert.ok(tabuleiro.flat().every((casa) => casa === 0));
});

test('detecta vitória horizontal e retorna as 4 coordenadas', () => {
  const { tabuleiro, ultimaLinha, ultimaColuna } = executarJogadas([
    [0, 1], [1, 1], [2, 1], [3, 1],
  ]);
  const sequencia = regras.buscarSequenciaVencedora(tabuleiro, ultimaLinha, ultimaColuna);
  assert.ok(sequencia);
  assert.equal(sequencia.length, 4);
  assert.equal(regras.houveVitoria(tabuleiro, ultimaLinha, ultimaColuna), true);
});

test('detecta vitória vertical', () => {
  const { tabuleiro, ultimaLinha, ultimaColuna } = executarJogadas([
    [4, 2], [4, 2], [4, 2], [4, 2],
  ]);
  assert.equal(regras.houveVitoria(tabuleiro, ultimaLinha, ultimaColuna), true);
});

test('detecta vitória na diagonal ascendente (/)', () => {
  const { tabuleiro, ultimaLinha, ultimaColuna } = executarJogadas([
    [0, 1],
    [1, 2], [1, 1],
    [2, 2], [2, 2], [2, 1],
    [3, 2], [3, 2], [3, 2], [3, 1],
  ]);
  const sequencia = regras.buscarSequenciaVencedora(tabuleiro, ultimaLinha, ultimaColuna);
  assert.ok(sequencia);
  assert.equal(sequencia.length, 4);
});

test('detecta vitória na diagonal descendente (\\)', () => {
  const { tabuleiro, ultimaLinha, ultimaColuna } = executarJogadas([
    [3, 1],
    [2, 2], [2, 1],
    [1, 2], [1, 2], [1, 1],
    [0, 2], [0, 2], [0, 2], [0, 1],
  ]);
  const sequencia = regras.buscarSequenciaVencedora(tabuleiro, ultimaLinha, ultimaColuna);
  assert.ok(sequencia);
  assert.equal(sequencia.length, 4);
});

test('três peças alinhadas não configuram vitória', () => {
  const { tabuleiro, ultimaLinha, ultimaColuna } = executarJogadas([
    [0, 1], [1, 1], [2, 1],
  ]);
  assert.equal(regras.houveVitoria(tabuleiro, ultimaLinha, ultimaColuna), false);
});

test('recusa coluna cheia, coluna fora dos limites e jogador inválido', () => {
  const tabuleiro = regras.criarTabuleiro();
  for (let i = 0; i < regras.TOTAL_LINHAS; i++) {
    assert.notEqual(regras.soltarPeca(tabuleiro, 0, 1), -1);
  }
  assert.equal(regras.soltarPeca(tabuleiro, 0, 2), -1);
  assert.equal(regras.soltarPeca(tabuleiro, -1, 1), -1);
  assert.equal(regras.soltarPeca(tabuleiro, 7, 1), -1);
  assert.equal(regras.soltarPeca(tabuleiro, 1.5, 1), -1);
  assert.equal(regras.soltarPeca(tabuleiro, 1, 3), -1);
});

test('identifica corretamente quando o tabuleiro está cheio (empate)', () => {
  const tabuleiro = regras.criarTabuleiro();
  assert.equal(regras.tabuleiroCheio(tabuleiro), false);
  for (let c = 0; c < regras.TOTAL_COLUNAS; c++) {
    for (let l = 0; l < regras.TOTAL_LINHAS; l++) {
      regras.soltarPeca(tabuleiro, c, ((l + c) % 2) + 1);
    }
  }
  assert.equal(regras.tabuleiroCheio(tabuleiro), true);
});
