/**
 * Arquivo: jogo.js
 * Descrição: Regras puras do jogo Lig 4 (criação do tabuleiro, queda de peças,
 *            detecção de sequência vencedora e empate), sem dependência de rede.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 08/12/2026
 * Data de atualização: 10/12/2026
 */

const TOTAL_LINHAS = 6;
const TOTAL_COLUNAS = 7;
const PECAS_PARA_VENCER = 4;
const CASA_VAZIA = 0;

/**
 * Cria um tabuleiro vazio de Lig 4 (matriz 6x7 preenchida com 0).
 * @returns {number[][]} Matriz representando o tabuleiro inicial vazio.
 */
function criarTabuleiro() {
  return Array.from({ length: TOTAL_LINHAS }, () => Array(TOTAL_COLUNAS).fill(CASA_VAZIA));
}

/**
 * Retorna o índice da linha mais baixa ainda livre em uma coluna.
 * @param {number[][]} tabuleiro - Matriz atual do tabuleiro.
 * @param {number} coluna - Índice da coluna desejada (0 a 6).
 * @returns {number} Índice da linha livre (0 a 5) ou -1 se a coluna for inválida ou estiver cheia.
 */
function obterProximaLinhaLivre(tabuleiro, coluna) {
  if (!Number.isInteger(coluna) || coluna < 0 || coluna >= TOTAL_COLUNAS) {
    return -1;
  }
  for (let linha = TOTAL_LINHAS - 1; linha >= 0; linha--) {
    if (tabuleiro[linha][coluna] === CASA_VAZIA) {
      return linha;
    }
  }
  return -1;
}

/**
 * Solta uma peça na coluna informada, posicionando-a na casa livre mais baixa.
 * @param {number[][]} tabuleiro - Matriz do tabuleiro (modificada no local).
 * @param {number} coluna - Índice da coluna escolhida (0 a 6).
 * @param {number} numeroJogador - Identificador do jogador (1 ou 2).
 * @returns {number} Índice da linha onde a peça caiu, ou -1 se a jogada for inválida.
 */
function soltarPeca(tabuleiro, coluna, numeroJogador) {
  if (numeroJogador !== 1 && numeroJogador !== 2) {
    return -1;
  }
  const linhaLivre = obterProximaLinhaLivre(tabuleiro, coluna);
  if (linhaLivre < 0) {
    return -1;
  }
  tabuleiro[linhaLivre][coluna] = numeroJogador;
  return linhaLivre;
}

/**
 * Busca uma sequência vencedora (4 ou mais peças alinhadas) passando pela posição informada.
 * @param {number[][]} tabuleiro - Matriz atual do tabuleiro.
 * @param {number} linhaOrigem - Linha da última peça inserida.
 * @param {number} colunaOrigem - Coluna da última peça inserida.
 * @returns {number[][] | null} Lista de pares [linha, coluna] da sequência vencedora, ou null se não houver vitória.
 */
function buscarSequenciaVencedora(tabuleiro, linhaOrigem, colunaOrigem) {
  const jogador = tabuleiro[linhaOrigem]?.[colunaOrigem];
  if (jogador !== 1 && jogador !== 2) {
    return null;
  }

  // Direções avaliadas: horizontal, vertical, diagonal principal (\) e diagonal secundária (/)
  const direcoes = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  for (const [passoLinha, passoColuna] of direcoes) {
    const sequencia = [[linhaOrigem, colunaOrigem]];

    for (const sentido of [1, -1]) {
      let linhaAtual = linhaOrigem + passoLinha * sentido;
      let colunaAtual = colunaOrigem + passoColuna * sentido;

      while (tabuleiro[linhaAtual]?.[colunaAtual] === jogador) {
        sequencia.push([linhaAtual, colunaAtual]);
        linhaAtual += passoLinha * sentido;
        colunaAtual += passoColuna * sentido;
      }
    }

    if (sequencia.length >= PECAS_PARA_VENCER) {
      return sequencia;
    }
  }

  return null;
}

/**
 * Verifica se a peça na posição informada completou uma vitória.
 * @param {number[][]} tabuleiro - Matriz atual do tabuleiro.
 * @param {number} linhaOrigem - Linha da última peça inserida.
 * @param {number} colunaOrigem - Coluna da última peça inserida.
 * @returns {boolean} true se houve vitória; caso contrário, false.
 */
function houveVitoria(tabuleiro, linhaOrigem, colunaOrigem) {
  return buscarSequenciaVencedora(tabuleiro, linhaOrigem, colunaOrigem) !== null;
}

/**
 * Verifica se todas as colunas do tabuleiro estão completamente preenchidas.
 * @param {number[][]} tabuleiro - Matriz atual do tabuleiro.
 * @returns {boolean} true se não houver mais espaços livres (empate, caso sem vitória).
 */
function tabuleiroCheio(tabuleiro) {
  return tabuleiro[0].every((casa) => casa !== CASA_VAZIA);
}

module.exports = {
  TOTAL_LINHAS,
  TOTAL_COLUNAS,
  PECAS_PARA_VENCER,
  CASA_VAZIA,
  criarTabuleiro,
  obterProximaLinhaLivre,
  soltarPeca,
  buscarSequenciaVencedora,
  houveVitoria,
  tabuleiroCheio,
};
