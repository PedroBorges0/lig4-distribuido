/**
 * Arquivo: usuarios.js
 * Descrição: Cadastro, autenticação (senha com hash scrypt + sal) e ranking por usuário.
 *            Os dados são mantidos em memória e gravados em um arquivo JSON.
 * Autor: Pedro Borges de Araujo (RA: 2614960)
 * Data de criação: 12/12/2026
 * Data de atualização: 12/12/2026
 */

const fs = require('node:fs');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { CODIGOS_ERRO } = require('./protocolo');

const gerarScrypt = promisify(crypto.scrypt);
const PADRAO_NOME_USUARIO = /^[A-Za-z0-9_]{3,15}$/;
const TAMANHO_MINIMO_SENHA = 4;
const TAMANHO_MAXIMO_SENHA = 64;
const SAL_FALSO = '00'.repeat(16); // usado quando o usuário não existe, para manter o tempo de resposta parecido
const CAMPO_POR_RESULTADO = Object.freeze({ vitoria: 'vitorias', derrota: 'derrotas', empate: 'empates' });

/** Gerencia contas de usuário e o ranking de vitórias. */
class GerenciadorUsuarios {
  /**
   * @param {string | null} [caminhoArquivo=null] - Arquivo JSON de persistência; null mantém só em memória.
   */
  constructor(caminhoArquivo = null) {
    this.caminhoArquivo = caminhoArquivo;
    this.usuarios = new Map(); // chave: nome em minúsculas
    this.carregar();
  }

  /**
   * Lê o arquivo de persistência, se existir.
   * @returns {void}
   */
  carregar() {
    if (!this.caminhoArquivo || !fs.existsSync(this.caminhoArquivo)) return;
    try {
      const dados = JSON.parse(fs.readFileSync(this.caminhoArquivo, 'utf8'));
      Object.entries(dados).forEach(([chave, usuario]) => this.usuarios.set(chave, usuario));
    } catch (erro) {
      console.error(`Não foi possível ler ${this.caminhoArquivo}: ${erro.message}`);
    }
  }

  /**
   * Grava todos os usuários no arquivo (escreve em arquivo temporário e renomeia).
   * @returns {void}
   */
  salvar() {
    if (!this.caminhoArquivo) return;
    const temporario = `${this.caminhoArquivo}.tmp`;
    fs.writeFileSync(temporario, JSON.stringify(Object.fromEntries(this.usuarios), null, 2));
    fs.renameSync(temporario, this.caminhoArquivo);
  }

  /**
   * Calcula o hash scrypt da senha.
   * @param {string} senha - Senha em texto.
   * @param {string} salHexadecimal - Sal aleatório em hexadecimal.
   * @returns {Promise<string>} Hash em hexadecimal.
   */
  async calcularHash(senha, salHexadecimal) {
    const hash = await gerarScrypt(senha, Buffer.from(salHexadecimal, 'hex'), 64);
    return hash.toString('hex');
  }

  /**
   * Cria uma conta nova.
   * @param {unknown} nomeBruto - Nome de usuário (3 a 15 letras, números ou _).
   * @param {unknown} senhaBruta - Senha (4 a 64 caracteres).
   * @returns {Promise<{ok: true, nome: string} | {ok: false, codigo: string, mensagem: string}>} Resultado.
   */
  async cadastrar(nomeBruto, senhaBruta) {
    const nome = String(nomeBruto ?? '').trim();
    const senha = String(senhaBruta ?? '');
    if (!PADRAO_NOME_USUARIO.test(nome) || senha.length < TAMANHO_MINIMO_SENHA || senha.length > TAMANHO_MAXIMO_SENHA) {
      return {
        ok: false,
        codigo: CODIGOS_ERRO.DADOS_INVALIDOS,
        mensagem: 'Usuário: 3 a 15 letras, números ou _. Senha: 4 a 64 caracteres.',
      };
    }
    const chave = nome.toLowerCase();
    const sal = crypto.randomBytes(16).toString('hex');
    const hash = await this.calcularHash(senha, sal);
    if (this.usuarios.has(chave)) { // verificado após o await: outro cadastro pode ter ocorrido enquanto o hash era calculado
      return { ok: false, codigo: CODIGOS_ERRO.USUARIO_EXISTENTE, mensagem: 'Este usuário já existe.' };
    }
    this.usuarios.set(chave, { nome, sal, hash, vitorias: 0, derrotas: 0, empates: 0 });
    this.salvar();
    return { ok: true, nome };
  }

  /**
   * Confere usuário e senha.
   * @param {unknown} nomeBruto - Nome de usuário informado.
   * @param {unknown} senhaBruta - Senha informada.
   * @returns {Promise<{ok: true, nome: string} | {ok: false, codigo: string, mensagem: string}>} Resultado.
   */
  async autenticar(nomeBruto, senhaBruta) {
    const usuario = this.usuarios.get(String(nomeBruto ?? '').trim().toLowerCase());
    const hashCalculado = await this.calcularHash(String(senhaBruta ?? '').slice(0, TAMANHO_MAXIMO_SENHA), usuario?.sal ?? SAL_FALSO);
    const correta = usuario && crypto.timingSafeEqual(Buffer.from(hashCalculado, 'hex'), Buffer.from(usuario.hash, 'hex'));
    if (!correta) {
      return { ok: false, codigo: CODIGOS_ERRO.CREDENCIAIS_INVALIDAS, mensagem: 'Usuário ou senha incorretos.' };
    }
    return { ok: true, nome: usuario.nome };
  }

  /**
   * Soma um resultado ao histórico do usuário.
   * @param {string} nome - Nome do usuário.
   * @param {'vitoria' | 'derrota' | 'empate'} resultado - Resultado da rodada.
   * @returns {void}
   */
  registrarResultado(nome, resultado) {
    const usuario = this.usuarios.get(String(nome).toLowerCase());
    if (!usuario || !CAMPO_POR_RESULTADO[resultado]) return;
    usuario[CAMPO_POR_RESULTADO[resultado]] += 1;
    this.salvar();
  }

  /**
   * Monta o ranking ordenado por vitórias (desempate: menos derrotas, depois nome).
   * @param {number} [limite=10] - Quantidade máxima de posições.
   * @returns {Array<{nome: string, vitorias: number, derrotas: number, empates: number}>} Ranking.
   */
  obterRanking(limite = 10) {
    return [...this.usuarios.values()]
      .map(({ nome, vitorias, derrotas, empates }) => ({ nome, vitorias, derrotas, empates }))
      .sort((a, b) => b.vitorias - a.vitorias || a.derrotas - b.derrotas || a.nome.localeCompare(b.nome))
      .slice(0, limite);
  }
}

module.exports = { GerenciadorUsuarios };
